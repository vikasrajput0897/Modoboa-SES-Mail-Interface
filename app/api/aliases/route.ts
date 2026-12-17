import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin, requireUser } from "@/lib/auth";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { modoboaClient } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";

const LOCAL_PART_REGEX = /^[a-z0-9._+-]{1,64}$/;

const createAliasSchema = z.object({
  domainId: z.string().uuid("Valid domainId is required"),
  localPart: z
    .string()
    .trim()
    .toLowerCase()
    .regex(LOCAL_PART_REGEX, "Invalid alias local-part"),
  recipients: z
    .array(z.string().trim().email("Each recipient must be a valid email").toLowerCase())
    .min(1, "At least one destination email is required")
    .max(50),
  enabled: z.boolean().optional().default(true),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const { searchParams } = new URL(request.url);
    const domainIdFilter = searchParams.get("domainId")?.trim();

    const where: Prisma.AliasWhereInput = {
      ...(domainIdFilter ? { domainId: domainIdFilter } : {}),
      ...(user.role !== "ADMIN"
        ? { domain: { mailboxes: { some: { ownerUserId: user.id } } } }
        : {}),
    };

    const rows = await prisma.alias.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        domain: {
          select: { name: true },
        },
      },
    });

    const formatted = rows.map(({ domain, ...rest }) => ({
      ...rest,
      domainName: domain.name,
    }));

    return jsonOk({ aliases: formatted });
  } catch (err) {
    return handleApiError(err, "aliases.list.error");
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    const body = await request.json();
    const parsed = createAliasSchema.parse(body);

    const domain = await prisma.domain.findUnique({
      where: { id: parsed.domainId },
    });

    if (!domain) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    if (domain.status !== "VERIFIED") {
      throw new AppError(
        400,
        "DOMAIN_NOT_VERIFIED",
        `Domain ${domain.name} must be VERIFIED before creating aliases`,
      );
    }

    const address = `${parsed.localPart}@${domain.name}`;

    const existing = await prisma.alias.findUnique({
      where: { address },
      select: { id: true },
    });

    if (existing) {
      throw new AppError(409, "ALIAS_EXISTS", `Alias ${address} already exists`);
    }

    const modoboaAlias = await modoboaClient.createAlias({
      address,
      recipients: parsed.recipients,
      enabled: parsed.enabled,
    });

    const created = await prisma.alias.create({
      data: {
        domainId: domain.id,
        address,
        recipients: parsed.recipients as Prisma.InputJsonValue,
        modoboaAliasId: modoboaAlias.resolvedId,
        enabled: parsed.enabled,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "alias.create",
      targetType: "alias",
      targetId: created.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        address: created.address,
        recipients: parsed.recipients,
        modoboaAliasId: created.modoboaAliasId,
      },
    });

    return jsonOk({ alias: created }, 201);
  } catch (err) {
    return handleApiError(err, "aliases.create.error");
  }
}
