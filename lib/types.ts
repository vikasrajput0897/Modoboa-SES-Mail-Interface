export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: "ADMIN" | "MEMBER";
}

export interface DnsRecordItem {
  id: string;
  purpose: "MX (Inbound)" | "SPF (Combined)" | "DKIM (AWS SES)" | "DMARC";
  type: "MX" | "TXT" | "CNAME";
  host: string;
  fqdn: string;
  priority?: number;
  value: string;
  ttl: number;
  verified?: boolean;
}

export interface DomainItem {
  id: string;
  name: string;
  modoboaId: number | null;
  status: "PENDING_DNS" | "VERIFIED" | "FAILED";
  modoboaVerified: boolean;
  sesVerified: boolean;
  dkimStatus: string;
  dkimTokens: string[];
  mxHost: string;
  spfRecord: string;
  dmarcRecord: string;
  lastCheckedAt: string | null;
  verifiedAt: string | null;
  createdAt: string;
  mailboxCount?: number;
  aliasCount?: number;
  dnsRecords: DnsRecordItem[];
}

export interface MailboxItem {
  id: string;
  domainId: string;
  ownerUserId: string | null;
  email: string;
  localPart: string;
  displayName: string;
  modoboaAccountId: number | null;
  quotaMb: number;
  isActive: boolean;
  needsPasswordLink?: boolean;
  lastSyncedAt: string | null;
  createdAt: string;
  domainName?: string;
  domainStatus?: "PENDING_DNS" | "VERIFIED" | "FAILED";
}

export interface AliasItem {
  id: string;
  domainId: string;
  address: string;
  recipients: string[];
  modoboaAliasId: number | null;
  enabled: boolean;
  createdAt: string;
  domainName?: string;
}

export interface AuditLogItem {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  status: string;
  ipAddress: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface FolderItem {
  name: string;
  path: string;
  specialUse?: string;
  canonical: "INBOX" | "Sent" | "Drafts" | "Trash" | "Spam" | "Other";
  totalMessages: number;
  unseenMessages: number;
}

export interface MailAddress {
  name?: string;
  address?: string;
}

export interface MessageSummaryItem {
  uid: number;
  messageId?: string;
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  date: string;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  size: number;
}

export interface MessageAttachmentItem {
  index: number;
  filename: string;
  contentType: string;
  size: number;
  contentId?: string;
  contentDisposition: string;
}

export interface MessageDetailItem {
  uid: number;
  folder: string;
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  date: string;
  seen: boolean;
  flagged: boolean;
  sanitizedHtml: string;
  textBody: string;
  hasBlockedImages: boolean;
  blockedImageCount: number;
  attachments: MessageAttachmentItem[];
}
