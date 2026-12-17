import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireUser } from "@/lib/auth";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { resolveAuthorizedMailbox } from "@/lib/mailbox-access";
import { mailerService, type OutboundAttachmentInput } from "@/lib/mailer";
import {
  RATE_LIMIT_POLICIES,
  checkRateLimit,
  rateLimitHeaders,
} from "@/lib/rate-limit";

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB per file
const MAX_TOTAL_ATTACHMENTS = 10;

const sendSchema = z
  .object({
    mailboxId: z.string().uuid("Valid mailboxId is required"),
    to: z.array(z.string().trim().email("Invalid recipient email")).min(1, "At least one recipient is required").max(50),
    cc: z.array(z.string().trim().email("Invalid CC email")).max(50).optional().default([]),
    bcc: z.array(z.string().trim().email("Invalid BCC email")).max(50).optional().default([]),
    subject: z.string().trim().min(1, "Subject is required").max(500),
    html: z.string().max(1_000_000).optional(),
    text: z.string().max(1_000_000).optional(),
    inReplyTo: z.string().trim().max(500).optional(),
    references: z.array(z.string().trim().max(500)).max(50).optional(),
  })
  .refine((data) => Boolean(data.html?.trim() || data.text?.trim()), {
    message: "Message body (text or html) is required",
    path: ["text"],
  });

function parseAddressListField(value: FormDataEntryValue | null): string[] {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  }
  return trimmed
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  let rateHeaders: Record<string, string> = {};

  try {
    const user = await requireUser();

    const rate = await checkRateLimit(
      "mail-send",
      `${user.id}:${ip}`,
      RATE_LIMIT_POLICIES.send.limit,
      RATE_LIMIT_POLICIES.send.windowSeconds,
    );
    rateHeaders = rateLimitHeaders(rate);
    if (!rate.allowed) {
      throw new AppError(
        429,
        "RATE_LIMITED",
        `Outbound send rate limit exceeded. Retry in ${rate.retryAfterSeconds}s.`,
      );
    }

    const contentType = request.headers.get("content-type") ?? "";
    let payloadInput: unknown;
    const attachments: OutboundAttachmentInput[] = [];

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const refsRaw = formData.get("references");
      let references: string[] | undefined;
      if (typeof refsRaw === "string" && refsRaw.trim()) {
        references = refsRaw.trim().startsWith("[")
          ? (JSON.parse(refsRaw) as string[])
          : refsRaw.split(/\s+/).filter(Boolean);
      }

      payloadInput = {
        mailboxId: formData.get("mailboxId"),
        to: parseAddressListField(formData.get("to")),
        cc: parseAddressListField(formData.get("cc")),
        bcc: parseAddressListField(formData.get("bcc")),
        subject: formData.get("subject"),
        html: typeof formData.get("html") === "string" ? formData.get("html") : undefined,
        text: typeof formData.get("text") === "string" ? formData.get("text") : undefined,
        inReplyTo:
          typeof formData.get("inReplyTo") === "string" && formData.get("inReplyTo")
            ? formData.get("inReplyTo")
            : undefined,
        references,
      };

      const files = formData.getAll("attachments");
      if (files.length > MAX_TOTAL_ATTACHMENTS) {
        throw new AppError(400, "TOO_MANY_ATTACHMENTS", `Maximum ${MAX_TOTAL_ATTACHMENTS} attachments allowed`);
      }

      for (const item of files) {
        if (item instanceof File && item.size > 0) {
          if (item.size > MAX_ATTACHMENT_BYTES) {
            throw new AppError(
              400,
              "ATTACHMENT_TOO_LARGE",
              `Attachment ${item.name} exceeds 15MB limit`,
            );
          }
          const arrayBuf = await item.arrayBuffer();
          attachments.push({
            filename: item.name || "attachment",
            content: Buffer.from(arrayBuf),
            contentType: item.type || "application/octet-stream",
          });
        }
      }
    } else {
      const jsonBody = await request.json();
      payloadInput = jsonBody;

      if (Array.isArray(jsonBody?.attachments)) {
        for (const att of jsonBody.attachments.slice(0, MAX_TOTAL_ATTACHMENTS)) {
          if (att?.filename && att?.contentBase64) {
            const buf = Buffer.from(String(att.contentBase64), "base64");
            if (buf.length > MAX_ATTACHMENT_BYTES) {
              throw new AppError(400, "ATTACHMENT_TOO_LARGE", `Attachment ${att.filename} exceeds 15MB`);
            }
            attachments.push({
              filename: String(att.filename),
              content: buf,
              contentType: att.contentType ? String(att.contentType) : "application/octet-stream",
            });
          }
        }
      }
    }

    const parsed = sendSchema.parse(payloadInput);
    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);

    const result = await mailerService.sendMail({
      mailbox: {
        mailboxId: mailbox.id,
        email: mailbox.email,
        displayName: mailbox.displayName,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      to: parsed.to,
      cc: parsed.cc,
      bcc: parsed.bcc,
      subject: parsed.subject,
      html: parsed.html,
      text: parsed.text,
      inReplyTo: parsed.inReplyTo,
      references: parsed.references,
      attachments,
    });

    await recordAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      action: "mail.send",
      targetType: "email",
      targetId: result.messageId || mailbox.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        from: mailbox.email,
        toCount: parsed.to.length,
        ccCount: parsed.cc.length,
        bccCount: parsed.bcc.length,
        subject: parsed.subject,
        mode: result.mode,
        appendedToSent: result.appendedToSent,
        attachmentCount: attachments.length,
      },
    });

    return jsonOk({ sent: true, ...result }, 200, rateHeaders);
  } catch (err) {
    return handleApiError(err, "mail.send.error", rateHeaders);
  }
}
