import { beforeEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import { encryptSecret } from "@/lib/crypto";
import { imapService } from "@/lib/imap";
import { buildRawMimeMessage, mailerService } from "@/lib/mailer";
import { checkRateLimit, clearInMemoryRateLimits } from "@/lib/rate-limit";
import { sesService } from "@/lib/ses";

const TEST_HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("Mailer dual send modes & rate limiter", () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = TEST_HEX_KEY;
    process.env.MODOBOA_SMTP_HOST = "mail.modoboa.test";
    process.env.MODOBOA_SMTP_PORT = "587";
    clearInMemoryRateLimits();
  });

  it("builds valid RFC-2822 raw MIME message with attachments and reply headers", async () => {
    const raw = await buildRawMimeMessage({
      mailbox: {
        mailboxId: "mb-1",
        email: "alice@acme.io",
        displayName: "Alice",
        encryptedImapPassword: encryptSecret("imap-pw", TEST_HEX_KEY),
      },
      to: ["bob@example.com"],
      cc: ["carol@example.com"],
      subject: "Re: Quarterly Report",
      text: "Please find attached.",
      html: "<p>Please find attached.</p>",
      inReplyTo: "<orig-123@example.com>",
      references: ["<orig-123@example.com>"],
      attachments: [
        {
          filename: "note.txt",
          content: Buffer.from("hello world"),
          contentType: "text/plain",
        },
      ],
    });

    const str = raw.toString("utf8");
    expect(str).toContain("From: Alice <alice@acme.io>");
    expect(str).toContain("To: bob@example.com");
    expect(str).toContain("Cc: carol@example.com");
    expect(str).toContain("Subject: Re: Quarterly Report");
    expect(str).toContain("In-Reply-To: <orig-123@example.com>");
    expect(str).toContain("note.txt");
  });

  it("dispatches via SES v2 raw send and appends to IMAP Sent in ses_direct mode", async () => {
    process.env.SEND_MODE = "ses_direct";

    const sesSpy = vi
      .spyOn(sesService, "sendRawEmail")
      .mockResolvedValueOnce({ messageId: "ses-msg-999" });
    const appendSpy = vi
      .spyOn(imapService, "appendSentMessage")
      .mockResolvedValueOnce({ folder: "Sent" });

    const res = await mailerService.sendMail({
      mailbox: {
        mailboxId: "mb-1",
        email: "alice@acme.io",
        encryptedImapPassword: encryptSecret("imap-pw", TEST_HEX_KEY),
      },
      to: ["bob@example.com"],
      subject: "Direct SES Test",
      text: "Hello via SES",
    });

    expect(sesSpy).toHaveBeenCalledOnce();
    expect(appendSpy).toHaveBeenCalledOnce();
    expect(res).toEqual({
      mode: "ses_direct",
      messageId: "ses-msg-999",
      appendedToSent: true,
      sentFolder: "Sent",
    });
  });

  it("dispatches via Modoboa SMTP (port 587) in postfix_relay mode", async () => {
    process.env.SEND_MODE = "postfix_relay";

    const sendMailMock = vi.fn().mockResolvedValueOnce({ messageId: "<smtp-123@modoboa>" });
    const createTransportSpy = vi
      .spyOn(nodemailer, "createTransport")
      .mockReturnValueOnce({ sendMail: sendMailMock } as unknown as ReturnType<
        typeof nodemailer.createTransport
      >);
    vi.spyOn(imapService, "appendSentMessage").mockResolvedValueOnce({
      folder: "Sent",
    });

    const res = await mailerService.sendMail({
      mailbox: {
        mailboxId: "mb-1",
        email: "alice@acme.io",
        encryptedImapPassword: encryptSecret("imap-pw", TEST_HEX_KEY),
      },
      to: ["bob@example.com"],
      subject: "Postfix Relay Test",
      text: "Hello via Modoboa",
    });

    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "mail.modoboa.test",
        port: 587,
        secure: false,
      }),
    );
    expect(sendMailMock).toHaveBeenCalledOnce();
    expect(res.mode).toBe("postfix_relay");
    expect(res.messageId).toBe("<smtp-123@modoboa>");
  });

  it("enforces in-memory rate limits cleanly when Redis is not configured", async () => {
    delete process.env.REDIS_URL;

    const r1 = await checkRateLimit("test-auth", "127.0.0.1", 2, 60);
    const r2 = await checkRateLimit("test-auth", "127.0.0.1", 2, 60);
    const r3 = await checkRateLimit("test-auth", "127.0.0.1", 2, 60);

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);
  });
});
