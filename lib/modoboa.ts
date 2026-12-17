import { logger } from "./logger";

const modoboaLogger = logger.child({ component: "modoboa" });

export class ModoboaApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly body: unknown;

  constructor(status: number, endpoint: string, message: string, body?: unknown) {
    super(message);
    this.name = "ModoboaApiError";
    this.status = status;
    this.endpoint = endpoint;
    this.body = body;
  }
}

export interface ModoboaDomain {
  pk: number;
  name: string;
  quota?: number;
  default_mailbox_quota?: number;
  enabled?: boolean;
  dns_global_status?: string;
  mx_record_count?: number;
  spf?: unknown;
  dmarc?: unknown;
  dkim?: unknown;
  [key: string]: unknown;
}

export interface ModoboaDnsCheckResult {
  verified: boolean;
  mxValid: boolean;
  spfValid: boolean;
  dmarcValid: boolean;
  status: string;
  raw: Record<string, unknown>;
}

export interface ModoboaAccount {
  pk: number;
  username: string;
  first_name?: string;
  last_name?: string;
  role?: string;
  is_active: boolean;
  mailbox?: {
    pk?: number;
    full_address?: string;
    quota?: number | string;
    use_domain_quota?: boolean;
  };
  [key: string]: unknown;
}

export interface ModoboaAlias {
  pk: number;
  address: string;
  recipients: string[];
  enabled: boolean;
  [key: string]: unknown;
}

function getBaseUrl(): string {
  const raw = process.env.MODOBOA_API_URL?.trim();
  if (!raw) {
    throw new Error("MODOBOA_API_URL environment variable is not configured");
  }
  return raw.replace(/\/(admin|api\/v2)\/?$/i, "").replace(/\/+$/, "");
}

function getApiToken(): string {
  const token = process.env.MODOBOA_API_TOKEN?.trim();
  if (!token) {
    throw new Error("MODOBOA_API_TOKEN environment variable is not configured");
  }
  return token;
}

async function modoboaRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const baseUrl = getBaseUrl();
  const token = getApiToken();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${baseUrl}${normalizedPath}`;
  const method = init.method ?? "GET";

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Token ${token}`);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  modoboaLogger.debug("modoboa.request", `${method} ${normalizedPath}`);

  const response = await fetch(url, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(15000),
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    modoboaLogger.warn("modoboa.response_error", `Modoboa API error ${response.status}`, {
      method,
      path: normalizedPath,
      status: response.status,
      response: parsed,
    });
    const detail =
      typeof parsed === "object" && parsed !== null
        ? JSON.stringify(parsed)
        : String(parsed || response.statusText);
    throw new ModoboaApiError(
      response.status,
      normalizedPath,
      `Modoboa API ${method} ${normalizedPath} failed (${response.status}): ${detail}`,
      parsed,
    );
  }

  return parsed as T;
}

async function fetchAllPaginated<T>(initialPath: string): Promise<T[]> {
  const results: T[] = [];
  let nextUrl: string | null = initialPath;
  let pages = 0;

  while (nextUrl && pages < 50) {
    pages += 1;
    let requestPath: string = nextUrl;
    if (/^https?:\/\//i.test(nextUrl)) {
      const parsedUrl = new URL(nextUrl);
      requestPath = `${parsedUrl.pathname}${parsedUrl.search}`;
    }

    const res: T[] | { results?: T[]; next?: string | null } =
      await modoboaRequest<T[] | { results?: T[]; next?: string | null }>(requestPath);

    if (Array.isArray(res)) {
      results.push(...res);
      break;
    }

    if (Array.isArray(res.results)) {
      results.push(...res.results);
    }
    nextUrl = res.next ?? null;
  }

  return results;
}

function extractPk(record: { pk?: number; id?: number }): number {
  if (typeof record.pk === "number") return record.pk;
  if (typeof record.id === "number") return record.id;
  throw new Error("Modoboa API response did not include numeric pk/id");
}

function evaluateModoboaDnsPayload(raw: Record<string, unknown>): ModoboaDnsCheckResult {
  const globalStatus = String(
    raw.dns_global_status ?? raw.global_status ?? raw.status ?? "",
  ).toLowerCase();

  const mxRecords = Array.isArray(raw.mx_records) ? raw.mx_records : null;
  const mxStatus = String(
    (raw.mx_status ?? raw.mx ?? (mxRecords && mxRecords.length > 0 ? "ok" : "")) as string,
  ).toLowerCase();

  const spfObj =
    typeof raw.spf_record === "object" && raw.spf_record !== null
      ? (raw.spf_record as Record<string, unknown>)
      : typeof raw.spf === "object" && raw.spf !== null
        ? (raw.spf as Record<string, unknown>)
        : null;
  const spfStatus = String(spfObj?.status ?? raw.spf_status ?? raw.spf ?? "").toLowerCase();

  const dmarcObj =
    typeof raw.dmarc_record === "object" && raw.dmarc_record !== null
      ? (raw.dmarc_record as Record<string, unknown>)
      : typeof raw.dmarc === "object" && raw.dmarc !== null
        ? (raw.dmarc as Record<string, unknown>)
        : null;
  const dmarcStatus = String(
    dmarcObj?.status ?? raw.dmarc_status ?? raw.dmarc ?? "",
  ).toLowerCase();

  const isOk = (val: string) =>
    val === "ok" || val === "valid" || val === "success" || val === "true" || val === "passed";

  const mxValid = isOk(mxStatus) || (mxRecords !== null && mxRecords.length > 0) || isOk(globalStatus);
  const spfValid = spfObj?.is_valid === true || isOk(spfStatus) || isOk(globalStatus);
  const dmarcValid = dmarcObj?.is_valid === true || isOk(dmarcStatus) || isOk(globalStatus);

  const verified =
    raw.verified === true ||
    isOk(globalStatus) ||
    (mxValid && spfValid);

  return {
    verified,
    mxValid,
    spfValid,
    dmarcValid,
    status: globalStatus || (verified ? "ok" : "pending"),
    raw,
  };
}

export const modoboaClient = {
  async listDomains(): Promise<ModoboaDomain[]> {
    return fetchAllPaginated<ModoboaDomain>("/api/v2/domains/");
  },

  async createDomain(input: {
    name: string;
    quota?: number;
    defaultMailboxQuota?: number;
    enabled?: boolean;
  }): Promise<ModoboaDomain & { resolvedId: number }> {
    const payload = {
      name: input.name,
      quota: input.quota ?? 0,
      default_mailbox_quota: input.defaultMailboxQuota ?? 1024,
      enabled: input.enabled ?? true,
      type: "domain",
      enable_dkim: false,
      enable_dns_checks: true,
    };

    const created = await modoboaRequest<ModoboaDomain & { id?: number }>("/api/v2/domains/", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    const resolvedId = extractPk(created);
    modoboaLogger.info("modoboa.domain.created", "Created domain in Modoboa", {
      domain: input.name,
      modoboaId: resolvedId,
    });

    return { ...created, resolvedId };
  },

  async getDomain(domainId: number): Promise<ModoboaDomain> {
    return modoboaRequest<ModoboaDomain>(`/api/v2/domains/${domainId}/`);
  },

  async deleteDomain(domainId: number): Promise<void> {
    await modoboaRequest<unknown>(`/api/v2/domains/${domainId}/`, {
      method: "DELETE",
    });
    modoboaLogger.info("modoboa.domain.deleted", "Deleted domain from Modoboa", {
      modoboaId: domainId,
    });
  },

  /**
   * Queries Modoboa's DNS verification endpoint (`/api/v2/domains/{id}/dns_detail/`)
   * with fallback to `/api/v2/domains/{id}/` if `dns_detail` is unavailable.
   */
  async verifyDomainDns(domainId: number): Promise<ModoboaDnsCheckResult> {
    try {
      const detail = await modoboaRequest<Record<string, unknown>>(
        `/api/v2/domains/${domainId}/dns_detail/`,
      );
      return evaluateModoboaDnsPayload(detail);
    } catch (err) {
      if (err instanceof ModoboaApiError && err.status === 404) {
        const domain = await modoboaRequest<Record<string, unknown>>(
          `/api/v2/domains/${domainId}/`,
        );
        return evaluateModoboaDnsPayload(domain);
      }
      throw err;
    }
  },

  async listAccounts(search?: string): Promise<ModoboaAccount[]> {
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    return fetchAllPaginated<ModoboaAccount>(`/api/v2/accounts/${query}`);
  },

  async createAccount(input: {
    email: string;
    password: string;
    displayName?: string;
    quotaMb?: number;
    isActive?: boolean;
  }): Promise<ModoboaAccount & { resolvedId: number }> {
    const parts = (input.displayName ?? "").trim().split(/\s+/).filter(Boolean);
    const firstName = parts[0] ?? "";
    const lastName = parts.slice(1).join(" ");

    const payload = {
      username: input.email,
      password: input.password,
      first_name: firstName,
      last_name: lastName,
      role: "SimpleUsers",
      is_active: input.isActive ?? true,
      mailbox: {
        full_address: input.email,
        quota: String(input.quotaMb ?? 1024),
        use_domain_quota: false,
      },
    };

    const created = await modoboaRequest<ModoboaAccount & { id?: number }>(
      "/api/v2/accounts/",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );

    const resolvedId = extractPk(created);
    modoboaLogger.info("modoboa.account.created", "Created mailbox account in Modoboa", {
      email: input.email,
      modoboaAccountId: resolvedId,
    });

    return { ...created, resolvedId };
  },

  async updateAccount(
    accountId: number,
    patch: {
      isActive?: boolean;
      quotaMb?: number;
      displayName?: string;
      password?: string;
    },
  ): Promise<ModoboaAccount> {
    const body: Record<string, unknown> = {};
    if (patch.isActive !== undefined) {
      body.is_active = patch.isActive;
    }
    if (patch.password !== undefined) {
      body.password = patch.password;
    }
    if (patch.displayName !== undefined) {
      const parts = patch.displayName.trim().split(/\s+/).filter(Boolean);
      body.first_name = parts[0] ?? "";
      body.last_name = parts.slice(1).join(" ");
    }
    if (patch.quotaMb !== undefined) {
      body.mailbox = { quota: String(patch.quotaMb), use_domain_quota: false };
    }

    return modoboaRequest<ModoboaAccount>(`/api/v2/accounts/${accountId}/`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  async deleteAccount(accountId: number): Promise<void> {
    await modoboaRequest<unknown>(`/api/v2/accounts/${accountId}/`, {
      method: "DELETE",
    });
    modoboaLogger.info("modoboa.account.deleted", "Deleted mailbox account from Modoboa", {
      modoboaAccountId: accountId,
    });
  },

  async listAliases(search?: string): Promise<ModoboaAlias[]> {
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    return fetchAllPaginated<ModoboaAlias>(`/api/v2/aliases/${query}`);
  },

  async createAlias(input: {
    address: string;
    recipients: string[];
    enabled?: boolean;
  }): Promise<ModoboaAlias & { resolvedId: number }> {
    const created = await modoboaRequest<ModoboaAlias & { id?: number }>(
      "/api/v2/aliases/",
      {
        method: "POST",
        body: JSON.stringify({
          address: input.address,
          recipients: input.recipients,
          enabled: input.enabled ?? true,
        }),
      },
    );

    const resolvedId = extractPk(created);
    modoboaLogger.info("modoboa.alias.created", "Created alias in Modoboa", {
      address: input.address,
      modoboaAliasId: resolvedId,
    });

    return { ...created, resolvedId };
  },

  async updateAlias(
    aliasId: number,
    patch: { recipients?: string[]; enabled?: boolean },
  ): Promise<ModoboaAlias> {
    return modoboaRequest<ModoboaAlias>(`/api/v2/aliases/${aliasId}/`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  },

  async deleteAlias(aliasId: number): Promise<void> {
    await modoboaRequest<unknown>(`/api/v2/aliases/${aliasId}/`, {
      method: "DELETE",
    });
    modoboaLogger.info("modoboa.alias.deleted", "Deleted alias from Modoboa", {
      modoboaAliasId: aliasId,
    });
  },
};
