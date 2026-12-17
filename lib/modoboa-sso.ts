import type { Domain, Prisma, User } from "@/generated/prisma/client";
import { encryptSecret, hashPassword } from "./crypto";
import { buildDefaultDnsValues } from "./dns";
import { AppError } from "./http";
import { imapService } from "./imap";
import { logger } from "./logger";
import { modoboaClient } from "./modoboa";
import { prisma } from "./prisma";
import { hasConfiguredAwsCredentials, sesService } from "./ses";

const ssoLogger = logger.child({ component: "modoboa-sso" });

async function ensureDomainRecord(domainName: string): Promise<Domain | null> {
  const existing = await prisma.domain.findUnique({
    where: { name: domainName },
  });
  if (existing) {
    return existing;
  }

  let modoboaDomains;
  try {
    modoboaDomains = await modoboaClient.listDomains();
  } catch (err) {
    ssoLogger.warn("sso.domain_lookup_failed", "Failed to query Modoboa domains during login", {
      domainName,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  const matched = modoboaDomains.find(
    (d) => d.name.trim().toLowerCase() === domainName,
  );
  if (!matched) {
    return null;
  }

  const modoboaId = typeof matched.pk === "number" ? matched.pk : Number(matched.id);
  const modoboaVerified =
    String(matched.dns_global_status ?? "").toLowerCase() === "ok";

  let sesVerified = false;
  let dkimStatus = "NOT_STARTED";
  let dkimTokens: unknown = [];
  let sesSyncState: unknown = undefined;

  if (hasConfiguredAwsCredentials()) {
    try {
      const sesInfo = await sesService.getDomainIdentity(domainName);
      sesVerified = sesInfo.sesVerified;
      dkimStatus = sesInfo.dkimStatus;
      dkimTokens = sesInfo.dkimTokens;
      sesSyncState = sesInfo.raw;
    } catch {
      // Domain may not be registered in SES yet; still permit mailbox login
    }
  }

  const defaults = buildDefaultDnsValues(domainName);
  const bothVerified = modoboaVerified && sesVerified;
  const now = new Date();

  return prisma.domain.create({
    data: {
      name: domainName,
      modoboaId: Number.isFinite(modoboaId) ? modoboaId : null,
      status: bothVerified ? "VERIFIED" : "PENDING_DNS",
      modoboaVerified,
      sesVerified,
      dkimStatus,
      dkimTokens: dkimTokens as Prisma.InputJsonValue,
      mxHost: defaults.mxHost,
      spfRecord: defaults.spfRecord,
      dmarcRecord: defaults.dmarcRecord,
      modoboaSyncState: {
        dns_global_status: matched.dns_global_status ?? null,
        enabled: matched.enabled ?? true,
        syncedAt: now.toISOString(),
      } as Prisma.InputJsonValue,
      sesSyncState: sesSyncState
        ? (sesSyncState as Prisma.InputJsonValue)
        : undefined,
      lastCheckedAt: now,
      verifiedAt: bothVerified ? now : null,
    },
  });
}

async function fetchModoboaAccountMeta(email: string): Promise<{
  modoboaAccountId: number | null;
  displayName: string;
  quotaMb: number;
}> {
  try {
    const accounts = await modoboaClient.listAccounts();
    const match = accounts.find(
      (acc) =>
        (acc.mailbox?.full_address ?? acc.username ?? "").trim().toLowerCase() ===
        email,
    );
    if (!match) {
      return { modoboaAccountId: null, displayName: "", quotaMb: 1024 };
    }
    const quotaRaw = Number(match.mailbox?.quota ?? 1024);
    return {
      modoboaAccountId: typeof match.pk === "number" ? match.pk : null,
      displayName: [match.first_name, match.last_name].filter(Boolean).join(" ").trim(),
      quotaMb: Number.isFinite(quotaRaw) && quotaRaw > 0 ? Math.round(quotaRaw) : 1024,
    };
  } catch {
    return { modoboaAccountId: null, displayName: "", quotaMb: 1024 };
  }
}

/**
 * Authenticates an individual Modoboa mailbox user directly against Dovecot
 * IMAPS, provisions/syncs their MEMBER account and mailbox vault, and assigns
 * mailbox ownership so they can immediately read and send mail.
 */
export async function authenticateWithModoboaMailbox(
  email: string,
  password: string,
  existingUser: User | null,
): Promise<User | null> {
  if (existingUser?.role === "ADMIN") {
    return null;
  }

  if (existingUser && !existingUser.isActive) {
    throw new AppError(403, "ACCOUNT_DISABLED", "User account is disabled");
  }

  const existingMailbox = await prisma.mailbox.findUnique({
    where: { email },
  });

  if (existingMailbox && !existingMailbox.isActive) {
    throw new AppError(403, "MAILBOX_SUSPENDED", "This mailbox is currently suspended");
  }

  const verifiedViaImap = await imapService.verifyCredentials(email, password);
  if (!verifiedViaImap) {
    return null;
  }

  const atIndex = email.indexOf("@");
  if (atIndex <= 0) {
    return null;
  }
  const localPart = email.slice(0, atIndex);
  const domainName = email.slice(atIndex + 1);

  const domain = await ensureDomainRecord(domainName);
  if (!domain) {
    return null;
  }

  const meta = existingMailbox
    ? {
        modoboaAccountId: existingMailbox.modoboaAccountId,
        displayName: existingMailbox.displayName,
        quotaMb: existingMailbox.quotaMb,
      }
    : await fetchModoboaAccountMeta(email);

  const passwordHash = await hashPassword(password);
  const encryptedImapPassword = encryptSecret(password);
  const displayName = meta.displayName || existingUser?.name || localPart;

  const memberUser = await prisma.user.upsert({
    where: { email },
    update: {
      passwordHash,
      ...(!existingUser?.name && displayName ? { name: displayName } : {}),
    },
    create: {
      email,
      name: displayName,
      passwordHash,
      role: "MEMBER",
      isActive: true,
    },
  });

  await prisma.mailbox.upsert({
    where: { email },
    update: {
      encryptedImapPassword,
      ownerUserId: memberUser.id,
      ...(meta.displayName ? { displayName: meta.displayName } : {}),
    },
    create: {
      domainId: domain.id,
      ownerUserId: memberUser.id,
      email,
      localPart,
      displayName,
      modoboaAccountId: meta.modoboaAccountId,
      quotaMb: meta.quotaMb,
      isActive: true,
      encryptedImapPassword,
    },
  });

  ssoLogger.info("sso.mailbox_login.provisioned", "Authenticated mailbox via Modoboa IMAPS", {
    email,
    userId: memberUser.id,
    domain: domain.name,
  });

  return memberUser;
}
