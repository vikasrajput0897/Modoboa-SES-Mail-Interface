import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { handleApiError } from "@/lib/http";
import { imapService } from "@/lib/imap";
import { resolveAuthorizedMailbox } from "@/lib/mailbox-access";

const querySchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
  folder: z.string().trim().min(1).max(128).default("INBOX"),
  index: z.coerce.number().int().min(0),
  inline: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ uid: string }> },
) {
  try {
    const user = await requireUser();
    const { uid } = await context.params;
    const messageUid = z.coerce.number().int().positive().parse(uid);

    const { searchParams } = new URL(request.url);
    const parsed = querySchema.parse({
      mailboxId: searchParams.get("mailboxId"),
      folder: searchParams.get("folder") ?? "INBOX",
      index: searchParams.get("index"),
      inline: searchParams.get("inline") ?? undefined,
    });

    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);
    const attachment = await imapService.getAttachment(
      {
        mailboxId: mailbox.id,
        email: mailbox.email,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      {
        folder: parsed.folder,
        uid: messageUid,
        attachmentIndex: parsed.index,
      },
    );

    const safeFilename = attachment.filename.replace(/[\r\n"\\]/g, "_");
    const safeInlineTypes = new Set([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "application/pdf",
    ]);

    const disposition =
      parsed.inline && safeInlineTypes.has(attachment.contentType.toLowerCase())
        ? "inline"
        : "attachment";

    return new NextResponse(new Uint8Array(attachment.content), {
      status: 200,
      headers: {
        "Content-Type": attachment.contentType,
        "Content-Disposition": `${disposition}; filename="${safeFilename}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (err) {
    return handleApiError(err, "mail.attachment.download.error");
  }
}
