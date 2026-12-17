import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { modoboaClient, ModoboaApiError } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";

const idSchema = z.string().uuid("Invalid alias ID");

const updateAliasSchema = z.object({
  recipients: z
    .array(z.string().trim().email("Each recipient must be a valid email").toLowerCase())
    .min(1)
    .max(50)
    .optional(),
  enabled: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);
    const { id } = await context.params;
    const aliasId = idSchema.parse(id);

    const body = await request.json();
    const parsed = updateAliasSchema.parse(body);

    const alias = await prisma.alias.findUnique({ where: { id: aliasId } });
    if (!alias) {
      throw new AppError(404, "ALIAS_NOT_FOUND", "Alias not found");
    }

    if (alias.modoboaAliasId !== null) {
      await modoboaClient.updateAlias(alias.modoboaAliasId, {
        recipients: parsed.recipients,
        enabled: parsed.enabled,
      });
    }

    const updated = await prisma.alias.update({
      where: { id: aliasId },
      data: {
        ...(parsed.recipients !== undefined
          ? { recipients: parsed.recipients as Prisma.InputJsonValue }
          : {}),
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "alias.update",
      targetType: "alias",
      targetId: aliasId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        address: alias.address,
        enabled: updated.enabled,
        recipients: updated.recipients,
      },
    });

    return jsonOk({ alias: updated });
  } catch (err) {
    return handleApiError(err, "aliases.update.error");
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
    const aliasId = idSchema.parse(id);

    const alias = await prisma.alias.findUnique({ where: { id: aliasId } });
    if (!alias) {
      throw new AppError(404, "ALIAS_NOT_FOUND", "Alias not found");
    }

    if (alias.modoboaAliasId !== null) {
      try {
        await modoboaClient.deleteAlias(alias.modoboaAliasId);
      } catch (err) {
        if (!(err instanceof ModoboaApiError && err.status === 404)) {
          throw err;
        }
      }
    }

    await prisma.alias.delete({ where: { id: aliasId } });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "alias.delete",
      targetType: "alias",
      targetId: aliasId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { address: alias.address },
    });

    return jsonOk({ deleted: true, id: aliasId, address: alias.address });
  } catch (err) {
    return handleApiError(err, "aliases.delete.error");
  }
}
