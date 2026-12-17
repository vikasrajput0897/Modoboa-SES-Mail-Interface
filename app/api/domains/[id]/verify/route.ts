import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { buildDomainDnsSpecs, verifyDomainUnified } from "@/lib/dns";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";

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

    const existing = await prisma.domain.findUnique({
      where: { id: domainId },
      select: { id: true, name: true },
    });

    if (!existing) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    const outcome = await verifyDomainUnified(domainId, {
      rescheduleOnPending: true,
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "domain.verify",
      targetType: "domain",
      targetId: domainId,
      status: outcome.status === "VERIFIED" ? "SUCCESS" : "FAILURE",
      ipAddress: ip,
      metadata: {
        domain: existing.name,
        modoboaVerified: outcome.modoboaVerified,
        sesVerified: outcome.sesVerified,
        dkimStatus: outcome.dkimStatus,
        errors: outcome.errors,
      },
    });

    return jsonOk({
      domain: outcome.domain,
      dnsRecords: buildDomainDnsSpecs(outcome.domain),
      verification: {
        status: outcome.status,
        modoboaVerified: outcome.modoboaVerified,
        sesVerified: outcome.sesVerified,
        dkimStatus: outcome.dkimStatus,
        errors: outcome.errors,
      },
    });
  } catch (err) {
    return handleApiError(err, "domains.verify.error");
  }
}
