import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { imapService } from "@/lib/imap";
import { resolveAuthorizedMailbox } from "@/lib/mailbox-access";

const uidSchema = z.coerce.number().int().positive("Invalid message UID");

const getQuerySchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
  folder: z.string().trim().min(1).max(128).default("INBOX"),
  allowRemoteImages: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
  markSeen: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v !== "false" && v !== "0"),
});

const patchSchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
  folder: z.string().trim().min(1).max(128).default("INBOX"),
  seen: z.boolean().optional(),
  flagged: z.boolean().optional(),
});

const deleteSchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
  folder: z.string().trim().min(1).max(128).default("INBOX"),
  targetFolder: z.string().trim().min(1).max(128).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ uid: string }> },
) {
  try {
    const user = await requireUser();
    const { uid } = await context.params;
    const messageUid = uidSchema.parse(uid);

    const { searchParams } = new URL(request.url);
    const parsed = getQuerySchema.parse({
      mailboxId: searchParams.get("mailboxId"),
      folder: searchParams.get("folder") ?? "INBOX",
      allowRemoteImages: searchParams.get("allowRemoteImages") ?? undefined,
      markSeen: searchParams.get("markSeen") ?? undefined,
    });

    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);
    const message = await imapService.getMessage(
      {
        mailboxId: mailbox.id,
        email: mailbox.email,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      {
        folder: parsed.folder,
        uid: messageUid,
        allowRemoteImages: parsed.allowRemoteImages,
        markSeen: parsed.markSeen,
      },
    );

    return jsonOk({ message });
  } catch (err) {
    return handleApiError(err, "mail.messages.get.error");
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ uid: string }> },
) {
  try {
    const user = await requireUser();
    const { uid } = await context.params;
    const messageUid = uidSchema.parse(uid);

    const body = await request.json();
    const parsed = patchSchema.parse(body);

    if (parsed.seen === undefined && parsed.flagged === undefined) {
      throw new AppError(400, "NO_FLAGS_SPECIFIED", "Specify seen or flagged status to update");
    }

    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);
    await imapService.setMessageFlags(
      {
        mailboxId: mailbox.id,
        email: mailbox.email,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      {
        folder: parsed.folder,
        uid: messageUid,
        seen: parsed.seen,
        flagged: parsed.flagged,
      },
    );

    return jsonOk({ ok: true, uid: messageUid, seen: parsed.seen, flagged: parsed.flagged });
  } catch (err) {
    return handleApiError(err, "mail.messages.patch.error");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ uid: string }> },
) {
  try {
    const user = await requireUser();
    const { uid } = await context.params;
    const messageUid = uidSchema.parse(uid);

    const { searchParams } = new URL(request.url);
    const parsed = deleteSchema.parse({
      mailboxId: searchParams.get("mailboxId"),
      folder: searchParams.get("folder") ?? "INBOX",
      targetFolder: searchParams.get("targetFolder") ?? undefined,
    });

    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);
    const result = await imapService.moveOrDeleteMessage(
      {
        mailboxId: mailbox.id,
        email: mailbox.email,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      {
        folder: parsed.folder,
        uid: messageUid,
        targetFolder: parsed.targetFolder,
      },
    );

    return jsonOk({ ok: true, uid: messageUid, ...result });
  } catch (err) {
    return handleApiError(err, "mail.messages.delete.error");
  }
}
