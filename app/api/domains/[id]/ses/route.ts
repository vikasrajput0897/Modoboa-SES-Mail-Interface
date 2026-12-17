import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { buildDomainDnsSpecs } from "@/lib/dns";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { enqueueDnsVerificationJob } from "@/lib/redis";
import { hasConfiguredAwsCredentials, sesService } from "@/lib/ses";

const idSchema = z.string().uuid("Invalid domain ID");

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);
    const { id } = await context.params;
    const domainId = idSchema.parse(id);

    const domain = await prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    if (!hasConfiguredAwsCredentials()) {
      throw new AppError(
        400,
        "AWS_CREDENTIALS_NOT_CONFIGURED",
        "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in .env are not configured yet. Add valid AWS IAM credentials with SES permissions before registering DKIM identities.",
      );
    }

    const sesIdentity = await sesService.createDomainIdentity(domain.name);
    const bothVerified = domain.modoboaVerified && sesIdentity.sesVerified;
    const now = new Date();

    const updated = await prisma.domain.update({
      where: { id: domain.id },
      data: {
        sesVerified: sesIdentity.sesVerified,
        dkimStatus: sesIdentity.dkimStatus,
        dkimTokens: sesIdentity.dkimTokens as Prisma.InputJsonValue,
        sesSyncState: sesIdentity.raw as Prisma.InputJsonValue,
        status: bothVerified ? "VERIFIED" : "PENDING_DNS",
        verifiedAt: bothVerified ? (domain.verifiedAt ?? now) : null,
      },
    });

    if (!bothVerified) {
      await enqueueDnsVerificationJob(updated.id, updated.name, 15000, 0);
    }

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "domain.ses_register",
      targetType: "domain",
      targetId: updated.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        name: updated.name,
        dkimStatus: updated.dkimStatus,
        dkimTokenCount: sesIdentity.dkimTokens.length,
      },
    });

    return jsonOk({
      domain: updated,
      dnsRecords: buildDomainDnsSpecs(updated),
    });
  } catch (err) {
    return handleApiError(err, "domains.ses_register.error");
  }
}
