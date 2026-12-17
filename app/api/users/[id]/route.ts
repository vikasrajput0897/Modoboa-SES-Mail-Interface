import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { prisma } from "@/lib/prisma";

const idSchema = z.string().uuid("Invalid user ID");

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  role: z.enum(["ADMIN", "MEMBER"]).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(10, "Password must be at least 10 characters").max(128).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);
    const { id } = await context.params;
    const targetId = idSchema.parse(id);

    const body = await request.json();
    const parsed = updateUserSchema.parse(body);

    if (
      targetId === admin.id &&
      (parsed.role === "MEMBER" || parsed.isActive === false)
    ) {
      throw new AppError(
        400,
        "SELF_MODIFY_FORBIDDEN",
        "You cannot demote or disable your own administrator account",
      );
    }

    const existing = await prisma.user.findUnique({ where: { id: targetId } });
    if (!existing) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    const updated = await prisma.user.update({
      where: { id: targetId },
      data: {
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.role !== undefined ? { role: parsed.role } : {}),
        ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
        ...(parsed.password !== undefined
          ? { passwordHash: await hashPassword(parsed.password) }
          : {}),
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
        _count: { select: { mailboxes: true } },
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "user.update",
      targetType: "user",
      targetId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        email: updated.email,
        role: updated.role,
        isActive: updated.isActive,
        passwordReset: Boolean(parsed.password),
      },
    });

    const { _count, ...rest } = updated;
    return jsonOk({ user: { ...rest, mailboxCount: _count.mailboxes } });
  } catch (err) {
    return handleApiError(err, "users.update.error");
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
    const targetId = idSchema.parse(id);

    if (targetId === admin.id) {
      throw new AppError(
        400,
        "SELF_DELETE_FORBIDDEN",
        "You cannot delete your own active administrator account",
      );
    }

    const existing = await prisma.user.findUnique({ where: { id: targetId } });
    if (!existing) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    await prisma.user.delete({ where: { id: targetId } });

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "user.delete",
      targetType: "user",
      targetId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { email: existing.email },
    });

    return jsonOk({ deleted: true, id: targetId, email: existing.email });
  } catch (err) {
    return handleApiError(err, "users.delete.error");
  }
}
