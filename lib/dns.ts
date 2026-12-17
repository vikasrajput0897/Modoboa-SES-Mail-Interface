import type { Domain, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getModoboaMxHost } from "./env";
import { modoboaClient } from "./modoboa";
import { sesService } from "./ses";
import { enqueueDnsVerificationJob, removeDnsVerificationJob } from "./redis";
import { logger } from "./logger";

const dnsLogger = logger.child({ component: "dns-verifier" });

export interface DnsRecordSpec {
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

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item));
}

export function asRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function buildDomainDnsSpecs(domain: {
  name: string;
  mxHost: string;
  spfRecord: string;
  dmarcRecord: string;
  dkimTokens: unknown;
  modoboaVerified?: boolean;
  sesVerified?: boolean;
  modoboaSyncState?: unknown;
}): DnsRecordSpec[] {
  const syncState = asRecordOrNull(domain.modoboaSyncState) ?? {};
  const mxValid = Boolean(syncState.mxValid ?? domain.modoboaVerified);
  const spfValid = Boolean(syncState.spfValid ?? domain.modoboaVerified);
  const dmarcValid = Boolean(syncState.dmarcValid ?? domain.modoboaVerified);
  const tokens = asStringArray(domain.dkimTokens);

  const records: DnsRecordSpec[] = [
    {
      id: "mx-primary",
      purpose: "MX (Inbound)",
      type: "MX",
      host: "@",
      fqdn: domain.name,
      priority: 10,
      value: domain.mxHost,
      ttl: 3600,
      verified: mxValid,
    },
    {
      id: "txt-spf",
      purpose: "SPF (Combined)",
      type: "TXT",
      host: "@",
      fqdn: domain.name,
      value: domain.spfRecord,
      ttl: 3600,
      verified: spfValid,
    },
  ];

  tokens.forEach((token, idx) => {
    records.push({
      id: `cname-dkim-${idx + 1}`,
      purpose: "DKIM (AWS SES)",
      type: "CNAME",
      host: `${token}._domainkey`,
      fqdn: `${token}._domainkey.${domain.name}`,
      value: `${token}.dkim.amazonses.com`,
      ttl: 3600,
      verified: Boolean(domain.sesVerified),
    });
  });

  records.push({
    id: "txt-dmarc",
    purpose: "DMARC",
    type: "TXT",
    host: "_dmarc",
    fqdn: `_dmarc.${domain.name}`,
    value: domain.dmarcRecord,
    ttl: 3600,
    verified: dmarcValid,
  });

  return records;
}

export function buildDefaultDnsValues(domainName: string): {
  mxHost: string;
  spfRecord: string;
  dmarcRecord: string;
} {
  const mxHost = getModoboaMxHost();
  const dmarcEmail = process.env.DMARC_REPORT_EMAIL?.trim() || `dmarc@${domainName}`;
  return {
    mxHost,
    spfRecord: "v=spf1 include:amazonses.com mx ~all",
    dmarcRecord: `v=DMARC1; p=quarantine; rua=mailto:${dmarcEmail}; pct=100; adkim=r; aspf=r`,
  };
}

export interface UnifiedVerificationOutcome {
  domain: Domain;
  modoboaVerified: boolean;
  sesVerified: boolean;
  dkimStatus: string;
  status: "PENDING_DNS" | "VERIFIED" | "FAILED";
  errors: string[];
}

/**
 * Checks both Modoboa's DNS verification endpoint and AWS SES GetEmailIdentity.
 * Marks the domain as VERIFIED only when BOTH checks pass.
 */
export async function verifyDomainUnified(
  domainId: string,
  options: { attempt?: number; rescheduleOnPending?: boolean } = {},
): Promise<UnifiedVerificationOutcome> {
  const domain = await prisma.domain.findUnique({ where: { id: domainId } });
  if (!domain) {
    throw new Error(`Domain ${domainId} not found`);
  }

  const errors: string[] = [];
  let modoboaVerified = domain.modoboaVerified;
  let modoboaSyncState = asRecordOrNull(domain.modoboaSyncState);

  let sesVerified = domain.sesVerified;
  let dkimStatus = domain.dkimStatus;
  let dkimTokens = asStringArray(domain.dkimTokens);
  let sesSyncState = asRecordOrNull(domain.sesSyncState);

  const [modoboaResult, sesResult] = await Promise.allSettled([
    domain.modoboaId !== null
      ? modoboaClient.verifyDomainDns(domain.modoboaId)
      : Promise.reject(new Error("Domain is missing modoboaId")),
    sesService.getDomainIdentity(domain.name),
  ]);

  if (modoboaResult.status === "fulfilled") {
    modoboaVerified = modoboaResult.value.verified;
    modoboaSyncState = {
      ...modoboaResult.value.raw,
      mxValid: modoboaResult.value.mxValid,
      spfValid: modoboaResult.value.spfValid,
      dmarcValid: modoboaResult.value.dmarcValid,
      checkedStatus: modoboaResult.value.status,
    };
  } else {
    const msg =
      modoboaResult.reason instanceof Error
        ? modoboaResult.reason.message
        : String(modoboaResult.reason);
    errors.push(`Modoboa DNS check failed: ${msg}`);
    modoboaVerified = false;
  }

  if (sesResult.status === "fulfilled") {
    sesVerified = sesResult.value.sesVerified;
    dkimStatus = sesResult.value.dkimStatus;
    if (sesResult.value.dkimTokens.length > 0) {
      dkimTokens = sesResult.value.dkimTokens;
    }
    sesSyncState = sesResult.value.raw;
  } else {
    const msg =
      sesResult.reason instanceof Error
        ? sesResult.reason.message
        : String(sesResult.reason);
    errors.push(`AWS SES check failed: ${msg}`);
    sesVerified = false;
  }

  const bothVerified = modoboaVerified && sesVerified;
  const nextStatus: "PENDING_DNS" | "VERIFIED" | "FAILED" = bothVerified
    ? "VERIFIED"
    : dkimStatus === "FAILED"
      ? "FAILED"
      : "PENDING_DNS";

  const now = new Date();
  const updated = await prisma.domain.update({
    where: { id: domain.id },
    data: {
      status: nextStatus,
      modoboaVerified,
      sesVerified,
      dkimStatus,
      dkimTokens: dkimTokens as Prisma.InputJsonValue,
      modoboaSyncState: modoboaSyncState
        ? (modoboaSyncState as Prisma.InputJsonValue)
        : undefined,
      sesSyncState: sesSyncState
        ? (sesSyncState as Prisma.InputJsonValue)
        : undefined,
      lastCheckedAt: now,
      verifiedAt: bothVerified ? (domain.verifiedAt ?? now) : null,
    },
  });

  if (bothVerified) {
    await removeDnsVerificationJob(domain.id);
    dnsLogger.info("dns.verify.completed", "Domain verified on both Modoboa and AWS SES", {
      domain: domain.name,
      domainId: domain.id,
    });
  } else if (options.rescheduleOnPending) {
    const attempt = (options.attempt ?? 0) + 1;
    const backoffMs = Math.min(30000 * Math.pow(2, Math.min(attempt - 1, 4)), 5 * 60 * 1000);
    await enqueueDnsVerificationJob(domain.id, domain.name, backoffMs, attempt);
    dnsLogger.info("dns.verify.pending", "Domain still pending DNS verification; rescheduled", {
      domain: domain.name,
      modoboaVerified,
      sesVerified,
      dkimStatus,
      attempt,
      nextDelayMs: backoffMs,
    });
  }

  return {
    domain: updated,
    modoboaVerified,
    sesVerified,
    dkimStatus,
    status: nextStatus,
    errors,
  };
}
