import { ImapFlow, type FetchMessageObject, type ListResponse } from "imapflow";
import { simpleParser, type ParsedMail, type Attachment } from "mailparser";
import crypto from "node:crypto";
import { decryptSecret } from "./crypto";
import { logger } from "./logger";
import { deleteCacheByPrefix, getCachedJson, setCachedJson } from "./redis";
import { sanitizeEmailHtml } from "./sanitize";

const imapLogger = logger.child({ component: "imap" });

export interface ImapMailboxCredentials {
  mailboxId: string;
  email: string;
  encryptedImapPassword: string;
}

export interface MailFolderSummary {
  name: string;
  path: string;
  specialUse?: string;
  canonical: "INBOX" | "Sent" | "Drafts" | "Trash" | "Spam" | "Other";
  totalMessages: number;
  unseenMessages: number;
}

export interface MailAddressInfo {
  name?: string;
  address?: string;
}

export interface MailMessageSummary {
  uid: number;
  messageId?: string;
  subject: string;
  from: MailAddressInfo[];
  to: MailAddressInfo[];
  date: string;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  size: number;
}

export interface MailAttachmentMeta {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  contentId?: string;
  contentDisposition: string;
}

export interface MailMessageDetail {
  uid: number;
  folder: string;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  subject: string;
  from: MailAddressInfo[];
  to: MailAddressInfo[];
  cc: MailAddressInfo[];
  replyTo: MailAddressInfo[];
  date: string;
  seen: boolean;
  flagged: boolean;
  sanitizedHtml: string;
  textBody: string;
  hasBlockedImages: boolean;
  blockedImageCount: number;
  attachments: MailAttachmentMeta[];
}

function getImapConfig() {
  const host = process.env.MODOBOA_IMAP_HOST?.trim();
  if (!host) {
    throw new Error("MODOBOA_IMAP_HOST environment variable is not configured");
  }
  const port = Number(process.env.MODOBOA_IMAP_PORT ?? "993");
  const rejectUnauthorized =
    process.env.MODOBOA_IMAP_TLS_REJECT_UNAUTHORIZED !== "false" &&
    process.env.MODOBOA_IMAP_TLS_REJECT_UNAUTHORIZED !== "0";

  return { host, port, rejectUnauthorized };
}

export function createImapClient(email: string, password: string): ImapFlow {
  const { host, port, rejectUnauthorized } = getImapConfig();
  return new ImapFlow({
    host,
    port,
    secure: port === 993 || process.env.MODOBOA_IMAP_SECURE !== "false",
    auth: {
      user: email,
      pass: password,
    },
    tls: {
      rejectUnauthorized,
    },
    logger: false,
  });
}

async function withImapConnection<T>(
  creds: ImapMailboxCredentials,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const password = decryptSecret(creds.encryptedImapPassword);
  const client = createImapClient(creds.email, password);

  await client.connect();
  try {
    return await fn(client);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

function classifyFolder(entry: ListResponse): MailFolderSummary["canonical"] {
  if (entry.path.toUpperCase() === "INBOX") return "INBOX";
  const su = (entry.specialUse ?? "").toLowerCase();
  const name = entry.name.toLowerCase();
  if (su === "\\sent" || name === "sent" || name === "sent items" || name === "sent messages") {
    return "Sent";
  }
  if (su === "\\drafts" || name === "drafts" || name === "draft") {
    return "Drafts";
  }
  if (su === "\\trash" || name === "trash" || name === "deleted" || name === "deleted items") {
    return "Trash";
  }
  if (su === "\\junk" || name === "junk" || name === "spam" || name === "junk e-mail") {
    return "Spam";
  }
  return "Other";
}

async function resolveFolderPath(
  client: ImapFlow,
  requestedFolder: string,
): Promise<string> {
  const normalized = requestedFolder.trim().toLowerCase();
  if (normalized === "inbox") return "INBOX";

  const list = await client.list();
  const exact = list.find((f) => f.path.toLowerCase() === normalized);
  if (exact) return exact.path;

  const targetCanonical: Record<string, MailFolderSummary["canonical"]> = {
    sent: "Sent",
    drafts: "Drafts",
    trash: "Trash",
    spam: "Spam",
    junk: "Spam",
  };

  const desired = targetCanonical[normalized];
  if (desired) {
    const matched = list.find((f) => classifyFolder(f) === desired);
    if (matched) return matched.path;
  }

  return requestedFolder;
}

function mapAddresses(
  list?: Array<{ name?: string; address?: string }> | null,
): MailAddressInfo[] {
  if (!list) return [];
  return list.map((item) => ({
    name: item.name || undefined,
    address: item.address || undefined,
  }));
}

function hasAttachmentsInStructure(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const struct = node as {
    disposition?: string;
    childNodes?: unknown[];
    type?: string;
  };
  if (struct.disposition?.toLowerCase() === "attachment") return true;
  if (Array.isArray(struct.childNodes)) {
    return struct.childNodes.some((child) => hasAttachmentsInStructure(child));
  }
  return false;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function extractAddressList(parsed: ParsedMail, field: "from" | "to" | "cc" | "replyTo"): MailAddressInfo[] {
  const value = parsed[field];
  if (!value) return [];
  const entries = Array.isArray(value) ? value : [value];
  const result: MailAddressInfo[] = [];
  for (const entry of entries) {
    if (entry.value) {
      for (const addr of entry.value) {
        result.push({ name: addr.name || undefined, address: addr.address || undefined });
      }
    }
  }
  return result;
}

export async function invalidateMailboxCache(mailboxId: string): Promise<void> {
  await deleteCacheByPrefix(`imap:folders:${mailboxId}`);
  await deleteCacheByPrefix(`imap:msgs:${mailboxId}`);
}

export const imapService = {
  async listFolders(creds: ImapMailboxCredentials): Promise<MailFolderSummary[]> {
    const cacheKey = `imap:folders:${creds.mailboxId}`;
    const cached = await getCachedJson<MailFolderSummary[]>(cacheKey);
    if (cached) return cached;

    const folders = await withImapConnection(creds, async (client) => {
      const list = await client.list();
      const results: MailFolderSummary[] = [];

      for (const entry of list) {
        let totalMessages = 0;
        let unseenMessages = 0;
        try {
          const status = await client.status(entry.path, {
            messages: true,
            unseen: true,
          });
          if (status && typeof status === "object") {
            totalMessages = status.messages ?? 0;
            unseenMessages = status.unseen ?? 0;
          }
        } catch {
          // Non-selectable folder
        }

        results.push({
          name: entry.name,
          path: entry.path,
          specialUse: entry.specialUse,
          canonical: classifyFolder(entry),
          totalMessages,
          unseenMessages,
        });
      }
      return results;
    });

    await setCachedJson(cacheKey, folders, 45);
    return folders;
  },

  async listMessages(
    creds: ImapMailboxCredentials,
    options: {
      folder?: string;
      page?: number;
      pageSize?: number;
      search?: string;
    } = {},
  ): Promise<{
    folder: string;
    page: number;
    pageSize: number;
    total: number;
    messages: MailMessageSummary[];
  }> {
    const folder = options.folder?.trim() || "INBOX";
    const page = Math.max(1, options.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
    const search = options.search?.trim() || "";

    const searchHash = crypto.createHash("sha256").update(search).digest("hex").slice(0, 12);
    const cacheKey = `imap:msgs:${creds.mailboxId}:${folder}:${page}:${pageSize}:${searchHash}`;
    const cached = await getCachedJson<{
      folder: string;
      page: number;
      pageSize: number;
      total: number;
      messages: MailMessageSummary[];
    }>(cacheKey);
    if (cached) return cached;

    const result = await withImapConnection(creds, async (client) => {
      const resolvedPath = await resolveFolderPath(client, folder);
      const lock = await client.getMailboxLock(resolvedPath);

      try {
        const query = search
          ? {
              or: [
                { subject: search },
                { from: search },
                { to: search },
                { body: search },
              ],
            }
          : { all: true };

        const uidsResult = await client.search(query, { uid: true });
        const allUids = Array.isArray(uidsResult) ? [...uidsResult] : [];
        allUids.sort((a, b) => b - a);

        const total = allUids.length;
        const start = (page - 1) * pageSize;
        const pageUids = allUids.slice(start, start + pageSize);

        if (pageUids.length === 0) {
          return {
            folder: resolvedPath,
            page,
            pageSize,
            total,
            messages: [] as MailMessageSummary[],
          };
        }

        const fetched: MailMessageSummary[] = [];
        for await (const msg of client.fetch(
          pageUids,
          {
            uid: true,
            flags: true,
            envelope: true,
            size: true,
            internalDate: true,
            bodyStructure: true,
          },
          { uid: true },
        ) as AsyncIterable<FetchMessageObject>) {
          const flags = msg.flags ?? new Set<string>();
          const env = msg.envelope;
          fetched.push({
            uid: msg.uid,
            messageId: env?.messageId,
            subject: env?.subject || "(No Subject)",
            from: mapAddresses(env?.from),
            to: mapAddresses(env?.to),
            date: new Date(env?.date ?? msg.internalDate ?? Date.now()).toISOString(),
            seen: flags.has("\\Seen"),
            flagged: flags.has("\\Flagged"),
            hasAttachments: hasAttachmentsInStructure(msg.bodyStructure),
            size: msg.size ?? 0,
          });
        }

        fetched.sort((a, b) => b.uid - a.uid);

        return {
          folder: resolvedPath,
          page,
          pageSize,
          total,
          messages: fetched,
        };
      } finally {
        lock.release();
      }
    });

    await setCachedJson(cacheKey, result, 30);
    return result;
  },

  async getMessage(
    creds: ImapMailboxCredentials,
    options: {
      folder?: string;
      uid: number;
      allowRemoteImages?: boolean;
      markSeen?: boolean;
    },
  ): Promise<MailMessageDetail> {
    const folder = options.folder?.trim() || "INBOX";

    const detail = await withImapConnection(creds, async (client) => {
      const resolvedPath = await resolveFolderPath(client, folder);
      const lock = await client.getMailboxLock(resolvedPath);

      try {
        const msg = await client.fetchOne(
          String(options.uid),
          {
            uid: true,
            flags: true,
            source: true,
          },
          { uid: true },
        );

        if (!msg || !msg.source) {
          throw new Error(`Message UID ${options.uid} not found in ${resolvedPath}`);
        }

        const parsed = await simpleParser(msg.source);

        if (options.markSeen && !(msg.flags?.has("\\Seen") ?? false)) {
          await client.messageFlagsAdd(String(options.uid), ["\\Seen"], { uid: true });
          await invalidateMailboxCache(creds.mailboxId);
        }

        const cidMap: Record<string, string> = {};
        const attachments: MailAttachmentMeta[] = parsed.attachments.map(
          (att: Attachment, idx: number) => {
            const cleanCid = att.cid?.replace(/^<|>$/g, "").trim();
            if (cleanCid) {
              cidMap[cleanCid] =
                `/api/mail/messages/${options.uid}/attachments?mailboxId=${encodeURIComponent(creds.mailboxId)}&folder=${encodeURIComponent(resolvedPath)}&index=${idx}&inline=1`;
            }
            return {
              index: idx,
              filename: att.filename || `attachment-${idx + 1}`,
              contentType: att.contentType || "application/octet-stream",
              size: att.size ?? att.content.length,
              contentId: cleanCid,
              contentDisposition: att.contentDisposition || "attachment",
            };
          },
        );

        const rawHtml =
          typeof parsed.html === "string" && parsed.html.trim().length > 0
            ? parsed.html
            : `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(parsed.text || "")}</pre>`;

        const sanitized = sanitizeEmailHtml(rawHtml, {
          allowRemoteImages: options.allowRemoteImages ?? false,
          cidMap,
        });

        const refs = parsed.references
          ? Array.isArray(parsed.references)
            ? parsed.references
            : [parsed.references]
          : [];

        return {
          uid: options.uid,
          folder: resolvedPath,
          messageId: parsed.messageId,
          inReplyTo: parsed.inReplyTo,
          references: refs,
          subject: parsed.subject || "(No Subject)",
          from: extractAddressList(parsed, "from"),
          to: extractAddressList(parsed, "to"),
          cc: extractAddressList(parsed, "cc"),
          replyTo: extractAddressList(parsed, "replyTo"),
          date: (parsed.date ?? new Date()).toISOString(),
          seen: options.markSeen ? true : (msg.flags?.has("\\Seen") ?? false),
          flagged: msg.flags?.has("\\Flagged") ?? false,
          sanitizedHtml: sanitized.html,
          textBody: parsed.text || "",
          hasBlockedImages: sanitized.hasBlockedImages,
          blockedImageCount: sanitized.blockedImageCount,
          attachments,
        };
      } finally {
        lock.release();
      }
    });

    return detail;
  },

  async getAttachment(
    creds: ImapMailboxCredentials,
    options: { folder?: string; uid: number; attachmentIndex: number },
  ): Promise<{ filename: string; contentType: string; content: Buffer }> {
    const folder = options.folder?.trim() || "INBOX";

    return withImapConnection(creds, async (client) => {
      const resolvedPath = await resolveFolderPath(client, folder);
      const lock = await client.getMailboxLock(resolvedPath);

      try {
        const msg = await client.fetchOne(
          String(options.uid),
          { uid: true, source: true },
          { uid: true },
        );
        if (!msg || !msg.source) {
          throw new Error(`Message UID ${options.uid} not found`);
        }

        const parsed = await simpleParser(msg.source);
        const att = parsed.attachments[options.attachmentIndex];
        if (!att) {
          throw new Error(`Attachment index ${options.attachmentIndex} not found`);
        }

        return {
          filename: att.filename || `attachment-${options.attachmentIndex + 1}`,
          contentType: att.contentType || "application/octet-stream",
          content: att.content,
        };
      } finally {
        lock.release();
      }
    });
  },

  async setMessageFlags(
    creds: ImapMailboxCredentials,
    options: { folder?: string; uid: number; seen?: boolean; flagged?: boolean },
  ): Promise<void> {
    const folder = options.folder?.trim() || "INBOX";

    await withImapConnection(creds, async (client) => {
      const resolvedPath = await resolveFolderPath(client, folder);
      const lock = await client.getMailboxLock(resolvedPath);
      try {
        if (options.seen === true) {
          await client.messageFlagsAdd(String(options.uid), ["\\Seen"], { uid: true });
        } else if (options.seen === false) {
          await client.messageFlagsRemove(String(options.uid), ["\\Seen"], { uid: true });
        }

        if (options.flagged === true) {
          await client.messageFlagsAdd(String(options.uid), ["\\Flagged"], { uid: true });
        } else if (options.flagged === false) {
          await client.messageFlagsRemove(String(options.uid), ["\\Flagged"], { uid: true });
        }
      } finally {
        lock.release();
      }
    });

    await invalidateMailboxCache(creds.mailboxId);
  },

  async moveOrDeleteMessage(
    creds: ImapMailboxCredentials,
    options: { folder?: string; uid: number; targetFolder?: string },
  ): Promise<{ action: "moved" | "deleted"; targetFolder?: string }> {
    const folder = options.folder?.trim() || "INBOX";

    const result = await withImapConnection(creds, async (client) => {
      const resolvedSource = await resolveFolderPath(client, folder);
      const lock = await client.getMailboxLock(resolvedSource);

      try {
        if (options.targetFolder) {
          const resolvedTarget = await resolveFolderPath(client, options.targetFolder);
          await client.messageMove(String(options.uid), resolvedTarget, { uid: true });
          return { action: "moved" as const, targetFolder: resolvedTarget };
        }

        const list = await client.list();
        const trashFolder = list.find((f) => classifyFolder(f) === "Trash")?.path;
        if (trashFolder && trashFolder.toLowerCase() !== resolvedSource.toLowerCase()) {
          await client.messageMove(String(options.uid), trashFolder, { uid: true });
          return { action: "moved" as const, targetFolder: trashFolder };
        }

        await client.messageDelete(String(options.uid), { uid: true });
        return { action: "deleted" as const };
      } finally {
        lock.release();
      }
    });

    await invalidateMailboxCache(creds.mailboxId);
    return result;
  },

  /**
   * Appends a sent raw MIME message into the mailbox's Sent folder on Modoboa Dovecot.
   */
  async appendSentMessage(
    creds: ImapMailboxCredentials,
    rawMime: Buffer,
  ): Promise<{ folder: string }> {
    const folder = await withImapConnection(creds, async (client) => {
      const list = await client.list();
      let sentFolder = list.find((f) => classifyFolder(f) === "Sent")?.path;

      if (!sentFolder) {
        sentFolder = "Sent";
        try {
          await client.mailboxCreate(sentFolder);
        } catch {
          // Folder might already exist
        }
      }

      await client.append(sentFolder, rawMime, ["\\Seen"], new Date());
      imapLogger.info("imap.sent.appended", "Appended sent email to Modoboa Sent folder", {
        email: creds.email,
        folder: sentFolder,
      });

      return sentFolder;
    });

    await invalidateMailboxCache(creds.mailboxId);
    return { folder };
  },

  /**
   * Verifies mailbox credentials directly against Modoboa Dovecot over IMAPS.
   */
  async verifyCredentials(email: string, password: string): Promise<boolean> {
    const client = createImapClient(email, password);
    try {
      await client.connect();
      return true;
    } catch (err) {
      imapLogger.warn(
        "imap.verify_credentials.failed",
        "Modoboa IMAPS login verification failed",
        {
          email,
          message: err instanceof Error ? err.message : String(err),
        },
      );
      return false;
    } finally {
      try {
        await client.logout();
      } catch {
        client.close();
      }
    }
  },
};
