import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { decryptSecret } from "./crypto";
import { getSendMode } from "./env";
import { imapService, type ImapMailboxCredentials } from "./imap";
import { logger } from "./logger";
import { sesService } from "./ses";

const mailerLogger = logger.child({ component: "mailer" });

export interface OutboundAttachmentInput {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendMailInput {
  mailbox: ImapMailboxCredentials & { displayName?: string };
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html?: string;
  text?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: OutboundAttachmentInput[];
}

export interface SendMailResult {
  mode: "postfix_relay" | "ses_direct";
  messageId: string;
  appendedToSent: boolean;
  sentFolder?: string;
}

export async function buildRawMimeMessage(input: SendMailInput): Promise<Buffer> {
  const fromAddress = input.mailbox.displayName
    ? `"${input.mailbox.displayName.replace(/"/g, '\\"')}" <${input.mailbox.email}>`
    : input.mailbox.email;

  const composer = new MailComposer({
    from: fromAddress,
    to: input.to.join(", "),
    cc: input.cc && input.cc.length > 0 ? input.cc.join(", ") : undefined,
    bcc: input.bcc && input.bcc.length > 0 ? input.bcc.join(", ") : undefined,
    subject: input.subject,
    text: input.text,
    html: input.html,
    inReplyTo: input.inReplyTo,
    references: input.references && input.references.length > 0 ? input.references : undefined,
    attachments: input.attachments?.map((att) => ({
      filename: att.filename,
      content: att.content,
      contentType: att.contentType,
    })),
  });

  return composer.compile().build();
}

function getSmtpConfig(mailboxEmail: string, encryptedImapPassword: string) {
  const host = process.env.MODOBOA_SMTP_HOST?.trim();
  if (!host) {
    throw new Error("MODOBOA_SMTP_HOST environment variable is not configured");
  }
  const port = Number(process.env.MODOBOA_SMTP_PORT ?? "587");
  const secure = process.env.MODOBOA_SMTP_SECURE === "true" || port === 465;
  const rejectUnauthorized =
    process.env.MODOBOA_SMTP_TLS_REJECT_UNAUTHORIZED !== "false" &&
    process.env.MODOBOA_SMTP_TLS_REJECT_UNAUTHORIZED !== "0";

  const globalUser = process.env.MODOBOA_SMTP_USER?.trim();
  const globalPass = process.env.MODOBOA_SMTP_PASS?.trim();

  const auth =
    globalUser && globalPass
      ? { user: globalUser, pass: globalPass }
      : { user: mailboxEmail, pass: decryptSecret(encryptedImapPassword) };

  return {
    host,
    port,
    secure,
    auth,
    tls: { rejectUnauthorized },
  };
}

export const mailerService = {
  async sendMail(input: SendMailInput): Promise<SendMailResult> {
    const mode = getSendMode();
    const rawMime = await buildRawMimeMessage(input);
    const allDestinations = Array.from(
      new Set([...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])]),
    );

    if (mode === "ses_direct") {
      const { messageId } = await sesService.sendRawEmail({
        from: input.mailbox.email,
        destinations: allDestinations,
        rawMime,
      });

      let appendedToSent = false;
      let sentFolder: string | undefined;
      try {
        const appended = await imapService.appendSentMessage(input.mailbox, rawMime);
        appendedToSent = true;
        sentFolder = appended.folder;
      } catch (err) {
        mailerLogger.error("mailer.imap_append_failed", "Sent via SES but failed IMAP APPEND", {
          email: input.mailbox.email,
          messageId,
          err,
        });
      }

      mailerLogger.info("mailer.sent.ses_direct", "Dispatched outbound mail via SES direct", {
        from: input.mailbox.email,
        recipientCount: allDestinations.length,
        messageId,
        appendedToSent,
      });

      return {
        mode,
        messageId,
        appendedToSent,
        sentFolder,
      };
    }

    // postfix_relay: send via Modoboa SMTP (port 587 -> Postfix -> AWS SES)
    const smtpConfig = getSmtpConfig(input.mailbox.email, input.mailbox.encryptedImapPassword);
    const transporter = nodemailer.createTransport(smtpConfig);

    const fromHeader = input.mailbox.displayName
      ? `"${input.mailbox.displayName.replace(/"/g, '\\"')}" <${input.mailbox.email}>`
      : input.mailbox.email;

    const info = await transporter.sendMail({
      envelope: {
        from: input.mailbox.email,
        to: allDestinations,
      },
      raw: rawMime,
      from: fromHeader,
    });

    let appendedToSent = false;
    let sentFolder: string | undefined;
    try {
      const appended = await imapService.appendSentMessage(input.mailbox, rawMime);
      appendedToSent = true;
      sentFolder = appended.folder;
    } catch (err) {
      mailerLogger.warn(
        "mailer.postfix_sent_append_skipped",
        "Relayed via Modoboa SMTP; Sent folder IMAP append skipped/failed",
        { email: input.mailbox.email, messageId: info.messageId, err },
      );
    }

    mailerLogger.info("mailer.sent.postfix_relay", "Dispatched outbound mail via Modoboa SMTP", {
      from: input.mailbox.email,
      recipientCount: allDestinations.length,
      messageId: info.messageId,
    });

    return {
      mode,
      messageId: info.messageId ?? "",
      appendedToSent,
      sentFolder,
    };
  },
};
