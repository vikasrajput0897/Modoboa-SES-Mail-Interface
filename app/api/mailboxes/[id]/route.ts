import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { invalidateMailboxCache } from "@/lib/imap";
import { modoboaClient, ModoboaApiError } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";

const idSchema = z.string().uuid("Invalid mailbox ID");

const updateMailboxSchema = z
  .object({
    isActive: z.boolean().optional(),
    quotaMb: z.coerce.number().int().min(10).max(102400).optional(),
    displayName: z.string().trim().max(120).optional(),
    password: z.string().min(1).max(128).optional(),
    linkOnly: z.boolean().optional(),
    ownerUserId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (data) => data.linkOnly || !data.password || data.password.length >= 8,
    {
      message: "New password must be at least 8 characters",
      path: ["password"],
    },
  );

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);
    const { id } = await context.params;
    const mailboxId = idSchema.parse(id);

    const body = await request.json();
    const parsed = updateMailboxSchema.parse(body);

    const mailbox = await prisma.mailbox.findUnique({
      where: { id: mailboxId },
    });

    if (!mailbox) {
      throw new AppError(404, "MAILBOX_NOT_FOUND", "Mailbox not found");
    }

    if (
      mailbox.modoboaAccountId !== null &&
      (parsed.isActive !== undefined ||
        parsed.quotaMb !== undefined ||
        parsed.displayName !== undefined ||
        (parsed.password !== undefined && !parsed.linkOnly))
    ) {
      await modoboaClient.updateAccount(mailbox.modoboaAccountId, {
        isActive: parsed.isActive,
        quotaMb: parsed.quotaMb,
        displayName: parsed.displayName,
        password: parsed.linkOnly ? undefined : parsed.password,
      });
    }

    const updated = await prisma.mailbox.update({
      where: { id: mailboxId },
      data: {
        ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
        ...(parsed.quotaMb !== undefined ? { quotaMb: parsed.quotaMb } : {}),
        ...(parsed.displayName !== undefined ? { displayName: parsed.displayName } : {}),
        ...(parsed.ownerUserId !== undefined ? { ownerUserId: parsed.ownerUserId } : {}),
        ...(parsed.password !== undefined
          ? { encryptedImapPassword: encryptSecret(parsed.password) }
          : {}),
      },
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
        updatedAt: true,
      },
    });

    const needsPasswordLink =
      parsed.password !== undefined ? false : !mailbox.encryptedImapPassword;

    await invalidateMailboxCache(mailboxId);

    const action =
      parsed.isActive === false
        ? "mailbox.suspend"
        : parsed.isActive === true && !mailbox.isActive
          ? "mailbox.activate"
          : "mailbox.update";

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action,
      targetType: "mailbox",
      targetId: mailboxId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        email: mailbox.email,
        isActive: updated.isActive,
        quotaMb: updated.quotaMb,
        passwordRotated: Boolean(parsed.password && !parsed.linkOnly),
        passwordLinked: Boolean(parsed.password && parsed.linkOnly),
      },
    });

    return jsonOk({
      mailbox: {
        ...updated,
        needsPasswordLink,
      },
    });
  } catch (err) {
    return handleApiError(err, "mailboxes.update.error");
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
    const mailboxId = idSchema.parse(id);

    const mailbox = await prisma.mailbox.findUnique({
      where: { id: mailboxId },
    });

    if (!mailbox) {
      throw new AppError(404, "MAILBOX_NOT_FOUND", "Mailbox not found");
    }

    if (mailbox.modoboaAccountId !== null) {
      try {
        await modoboaClient.deleteAccount(mailbox.modoboaAccountId);
      } catch (err) {
        if (!(err instanceof ModoboaApiError && err.status === 404)) {
          throw err;
        }
      }
    }

    await prisma.mailbox.delete({ where: { id: mailboxId } });
    await invalidateMailboxCache(mailboxId);

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "mailbox.delete",
      targetType: "mailbox",
      targetId: mailboxId,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: { email: mailbox.email },
    });

    return jsonOk({ deleted: true, id: mailboxId, email: mailbox.email });
  } catch (err) {
    return handleApiError(err, "mailboxes.delete.error");
  }
}
