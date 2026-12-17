import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin, requireUser } from "@/lib/auth";
import { buildDomainDnsSpecs } from "@/lib/dns";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { logger } from "@/lib/logger";
import { modoboaClient, ModoboaApiError } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";
import { removeDnsVerificationJob } from "@/lib/redis";
import { sesService } from "@/lib/ses";

const idSchema = z.string().uuid("Invalid domain ID");

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireUser();
    const { id } = await context.params;
    const domainId = idSchema.parse(id);

    const domainWithRelations = await prisma.domain.findUnique({
      where: { id: domainId },
      include: {
        mailboxes: {
          select: {
            id: true,
            domainId: true,
            ownerUserId: true,
            email: true,
            localPart: true,
            displayName: true,
            modoboaAccountId: true,
            quotaMb: true,
            isActive: true,
            lastSyncedAt: true,
            createdAt: true,
          },
        },
        aliases: true,
      },
    });

    if (!domainWithRelations) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    const { mailboxes, aliases, ...domain } = domainWithRelations;

    return jsonOk({
      domain,
      dnsRecords: buildDomainDnsSpecs(domain),
      mailboxes,
      aliases,
    });
  } catch (err) {
    return handleApiError(err, "domains.get.error");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);
    const { id } = await context.params;
    const domainId = idSchema.parse(id);

    const domain = await prisma.domain.findUnique({
      where: { id: domainId },
    });

    if (!domain) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    // Delete from Modoboa (ignore 404 if already removed upstream)
    if (domain.modoboaId !== null) {
      try {
        await modoboaClient.deleteDomain(domain.modoboaId);
      } catch (err) {
        if (!(err instanceof ModoboaApiError && err.status === 404)) {
          throw err;
        }
        logger.warn("domains.delete.modoboa_missing", "Domain missing in Modoboa during delete", {
          domain: domain.name,
          modoboaId: domain.modoboaId,
        });
      }
    }

    // Delete from AWS SES (ignore NotFoundException)
    try {
      await sesService.deleteDomainIdentity(domain.name);
    } catch (err) {
      const errName = (err as { name?: string })?.name;
      if (errName !== "NotFoundException") {
        throw err;
      }
    }

    await removeDnsVerificationJob(domain.id);
    await prisma.domain.delete({ where: { id: domainId } });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "domain.delete",
      targetType: "domain",
      targetId: domainId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { name: domain.name },
    });

    return jsonOk({ deleted: true, id: domainId, name: domain.name });
  } catch (err) {
    return handleApiError(err, "domains.delete.error");
  }
}
