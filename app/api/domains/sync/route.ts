import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { buildDefaultDnsValues, buildDomainDnsSpecs } from "@/lib/dns";
import { handleApiError, jsonOk } from "@/lib/http";
import { logger } from "@/lib/logger";
import { modoboaClient } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";
import { hasConfiguredAwsCredentials, sesService } from "@/lib/ses";

const syncSchema = z
  .object({
    registerMissingInSes: z.boolean().optional().default(false),
  })
  .optional()
  .default({ registerMissingInSes: false });

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const { registerMissingInSes } = syncSchema.parse(body);

    const modoboaDomains = await modoboaClient.listDomains();
    const awsConfigured = hasConfiguredAwsCredentials();

    let createdCount = 0;
    let updatedCount = 0;
    const errors: Array<{ domain: string; message: string }> = [];

    for (const md of modoboaDomains) {
      const domainName = md.name.trim().toLowerCase();
      const modoboaId = typeof md.pk === "number" ? md.pk : Number(md.id);
      const modoboaVerified =
        String(md.dns_global_status ?? "").toLowerCase() === "ok";

      const existing = await prisma.domain.findUnique({
        where: { name: domainName },
      });

      let sesVerified = existing?.sesVerified ?? false;
      let dkimStatus = existing?.dkimStatus ?? "NOT_STARTED";
      let dkimTokens: unknown = existing?.dkimTokens ?? [];
      let sesSyncState: unknown = existing?.sesSyncState ?? undefined;

      if (awsConfigured) {
        try {
          const sesInfo = await sesService.getDomainIdentity(domainName);
          sesVerified = sesInfo.sesVerified;
          dkimStatus = sesInfo.dkimStatus;
          if (sesInfo.dkimTokens.length > 0) {
            dkimTokens = sesInfo.dkimTokens;
          }
          sesSyncState = sesInfo.raw;
        } catch (err) {
          const errName = (err as { name?: string })?.name;
          if (errName === "NotFoundException" && registerMissingInSes) {
            try {
              const createdSes = await sesService.createDomainIdentity(domainName);
              sesVerified = createdSes.sesVerified;
              dkimStatus = createdSes.dkimStatus;
              dkimTokens = createdSes.dkimTokens;
              sesSyncState = createdSes.raw;
            } catch (createErr) {
              errors.push({
                domain: domainName,
                message:
                  createErr instanceof Error ? createErr.message : "SES registration failed",
              });
            }
          } else if (errName === "NotFoundException") {
            sesVerified = false;
            dkimStatus = "NOT_STARTED";
          } else {
            errors.push({
              domain: domainName,
              message: err instanceof Error ? err.message : "SES status check failed",
            });
          }
        }
      }

      const bothVerified = modoboaVerified && sesVerified;
      const status = bothVerified
        ? "VERIFIED"
        : dkimStatus === "FAILED"
          ? "FAILED"
          : "PENDING_DNS";

      const now = new Date();

      if (existing) {
        await prisma.domain.update({
          where: { id: existing.id },
          data: {
            modoboaId: Number.isFinite(modoboaId) ? modoboaId : existing.modoboaId,
            modoboaVerified,
            sesVerified,
            dkimStatus,
            dkimTokens: dkimTokens as Prisma.InputJsonValue,
            sesSyncState: sesSyncState
              ? (sesSyncState as Prisma.InputJsonValue)
              : undefined,
            modoboaSyncState: {
              dns_global_status: md.dns_global_status ?? null,
              enabled: md.enabled ?? true,
              syncedAt: now.toISOString(),
            } as Prisma.InputJsonValue,
            status,
            lastCheckedAt: now,
            verifiedAt: bothVerified ? (existing.verifiedAt ?? now) : null,
          },
        });
        updatedCount += 1;
      } else {
        const defaults = buildDefaultDnsValues(domainName);
        await prisma.domain.create({
          data: {
            name: domainName,
            modoboaId: Number.isFinite(modoboaId) ? modoboaId : null,
            status,
            modoboaVerified,
            sesVerified,
            dkimStatus,
            dkimTokens: dkimTokens as Prisma.InputJsonValue,
            mxHost: defaults.mxHost,
            spfRecord: defaults.spfRecord,
            dmarcRecord: defaults.dmarcRecord,
            modoboaSyncState: {
              dns_global_status: md.dns_global_status ?? null,
              enabled: md.enabled ?? true,
              syncedAt: now.toISOString(),
            } as Prisma.InputJsonValue,
            sesSyncState: sesSyncState
              ? (sesSyncState as Prisma.InputJsonValue)
              : undefined,
            lastCheckedAt: now,
            verifiedAt: bothVerified ? now : null,
            createdByUserId: admin.id,
          },
        });
        createdCount += 1;
      }
    }

    const domainRows = await prisma.domain.findMany({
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

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "domain.sync",
      targetType: "domain",
      status: errors.length === 0 ? "SUCCESS" : "FAILURE",
      ipAddress: ip,
      metadata: {
        totalFromModoboa: modoboaDomains.length,
        createdCount,
        updatedCount,
        awsConfigured,
        registerMissingInSes,
        errorCount: errors.length,
      },
    });

    logger.info("domains.sync.completed", "Synced domains from Modoboa", {
      totalFromModoboa: modoboaDomains.length,
      createdCount,
      updatedCount,
      awsConfigured,
    });

    return jsonOk({
      synced: modoboaDomains.length,
      created: createdCount,
      updated: updatedCount,
      awsConfigured,
      errors,
      domains: enriched,
    });
  } catch (err) {
    return handleApiError(err, "domains.sync.error");
  }
}
