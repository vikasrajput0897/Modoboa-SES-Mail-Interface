import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin, requireUser } from "@/lib/auth";
import { buildDefaultDnsValues, buildDomainDnsSpecs } from "@/lib/dns";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { logger } from "@/lib/logger";
import { modoboaClient } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";
import { enqueueDnsVerificationJob } from "@/lib/redis";
import { sesService } from "@/lib/ses";

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const createDomainSchema = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .regex(DOMAIN_REGEX, "Enter a valid domain name (e.g. example.com)"),
  defaultMailboxQuotaMb: z.coerce.number().int().min(10).max(102400).optional().default(1024),
  dmarcPolicy: z.enum(["none", "quarantine", "reject"]).optional().default("quarantine"),
});

export async function GET() {
  try {
    const user = await requireUser();

    const domainRows = await prisma.domain.findMany({
      where:
        user.role === "ADMIN"
          ? undefined
          : { mailboxes: { some: { ownerUserId: user.id } } },
      orderBy: { createdAt: "desc" },
      include: {
        _count: {
          select: {
            mailboxes: true,
            aliases: true,
          },
        },
      },
    });

    const enriched = domainRows.map(({ _count, ...d }) => ({
      ...d,
      mailboxCount: _count.mailboxes,
      aliasCount: _count.aliases,
      dnsRecords: buildDomainDnsSpecs(d),
    }));

    return jsonOk({ domains: enriched });
  } catch (err) {
    return handleApiError(err, "domains.list.error");
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    const body = await request.json();
    const parsed = createDomainSchema.parse(body);

    const existing = await prisma.domain.findUnique({
      where: { name: parsed.name },
      select: { id: true },
    });

    if (existing) {
      throw new AppError(409, "DOMAIN_EXISTS", `Domain ${parsed.name} is already provisioned`);
    }

    // Step 1: Create domain in Modoboa for inbound mail routing
    const modoboaDomain = await modoboaClient.createDomain({
      name: parsed.name,
      defaultMailboxQuota: parsed.defaultMailboxQuotaMb,
      enabled: true,
    });

    // Step 2: Register domain identity in AWS SES v2 to generate Easy DKIM tokens
    let sesIdentity;
    try {
      sesIdentity = await sesService.createDomainIdentity(parsed.name);
    } catch (sesErr) {
      logger.error("domains.create.ses_rollback", "SES creation failed; rolling back Modoboa", {
        domain: parsed.name,
        modoboaId: modoboaDomain.resolvedId,
        err: sesErr,
      });
      try {
        await modoboaClient.deleteDomain(modoboaDomain.resolvedId);
      } catch (rollbackErr) {
        logger.error("domains.create.rollback_failed", "Modoboa rollback failed", {
          domain: parsed.name,
          modoboaId: modoboaDomain.resolvedId,
          err: rollbackErr,
        });
      }
      throw sesErr;
    }

    const dnsDefaults = buildDefaultDnsValues(parsed.name);
    const dmarcRecord = dnsDefaults.dmarcRecord.replace(
      "p=quarantine",
      `p=${parsed.dmarcPolicy}`,
    );

    // Step 3: Persist in PostgreSQL with status PENDING_DNS
    const created = await prisma.domain.create({
      data: {
        name: parsed.name,
        modoboaId: modoboaDomain.resolvedId,
        status: "PENDING_DNS",
        modoboaVerified: false,
        sesVerified: false,
        dkimStatus: sesIdentity.dkimStatus,
        dkimTokens: sesIdentity.dkimTokens as Prisma.InputJsonValue,
        mxHost: dnsDefaults.mxHost,
        spfRecord: dnsDefaults.spfRecord,
        dmarcRecord,
        modoboaSyncState: {
          modoboaId: modoboaDomain.resolvedId,
          createdAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
        sesSyncState: sesIdentity.raw as Prisma.InputJsonValue,
        createdByUserId: admin.id,
      },
    });

    // Enqueue background DNS verification polling in Redis
    await enqueueDnsVerificationJob(created.id, created.name, 15000, 0);

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "domain.create",
      targetType: "domain",
      targetId: created.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        name: created.name,
        modoboaId: created.modoboaId,
        dkimTokenCount: sesIdentity.dkimTokens.length,
      },
    });

    return jsonOk(
      {
        domain: created,
        dnsRecords: buildDomainDnsSpecs(created),
      },
      201,
    );
  } catch (err) {
    return handleApiError(err, "domains.create.error");
  }
}
