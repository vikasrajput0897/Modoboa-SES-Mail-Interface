import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createDomainHandler } from "@/app/api/domains/route";
import { POST as verifyDomainHandler } from "@/app/api/domains/[id]/verify/route";
import { POST as createMailboxHandler } from "@/app/api/mailboxes/route";
import { POST as sendMailHandler } from "@/app/api/mail/send/route";
import { AppError } from "@/lib/http";
import { modoboaClient } from "@/lib/modoboa";
import { clearInMemoryRateLimits } from "@/lib/rate-limit";
import { sesService } from "@/lib/ses";

const mockRequireAdmin = vi.fn();
const mockRequireUser = vi.fn();
const mockDomainFindUnique = vi.fn();
const mockDomainCreate = vi.fn();
const mockDomainUpdate = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireAdmin: () => mockRequireAdmin(),
  requireUser: () => mockRequireUser(),
  getClientIp: () => "10.0.0.5",
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    domain: {
      findUnique: (...args: unknown[]) => mockDomainFindUnique(...args),
      create: (...args: unknown[]) => mockDomainCreate(...args),
      update: (...args: unknown[]) => mockDomainUpdate(...args),
    },
  },
}));

vi.mock("@/db/audit", () => ({
  recordAuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/redis", () => ({
  getRedisClient: () => null,
  enqueueDnsVerificationJob: vi.fn().mockResolvedValue(undefined),
  removeDnsVerificationJob: vi.fn().mockResolvedValue(undefined),
}));

describe("API Route validation, RBAC, and rollback guards", () => {
  beforeEach(() => {
    process.env.MODOBOA_MX_HOST = "mail.example.com";
    process.env.ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  });

  it("rejects non-admin users on POST /api/domains with 403", async () => {
    mockRequireAdmin.mockRejectedValueOnce(
      new AppError(403, "FORBIDDEN", "Administrator privileges required"),
    );

    const req = new Request("http://localhost/api/domains", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "acme.io" }),
    });

    const res = await createDomainHandler(req);
    expect(res.status).toBe(403);
  });

  it("validates domain name format with Zod on POST /api/domains", async () => {
    mockRequireAdmin.mockResolvedValueOnce({
      id: "u-1",
      email: "admin@example.com",
      name: "Admin",
      role: "ADMIN",
    });

    const req = new Request("http://localhost/api/domains", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "not a valid domain!" }),
    });

    const res = await createDomainHandler(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("VALIDATION_ERROR");
  });

  it("rolls back Modoboa domain if AWS SES identity creation fails", async () => {
    mockRequireAdmin.mockResolvedValueOnce({
      id: "u-1",
      email: "admin@example.com",
      name: "Admin",
      role: "ADMIN",
    });

    mockDomainFindUnique.mockResolvedValueOnce(null);

    vi.spyOn(modoboaClient, "createDomain").mockResolvedValueOnce({
      pk: 91,
      resolvedId: 91,
      name: "rollback.io",
    });
    const deleteSpy = vi
      .spyOn(modoboaClient, "deleteDomain")
      .mockResolvedValueOnce(undefined);
    vi.spyOn(sesService, "createDomainIdentity").mockRejectedValueOnce(
      new Error("SES throttled"),
    );

    const req = new Request("http://localhost/api/domains", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "rollback.io" }),
    });

    const res = await createDomainHandler(req);
    expect(res.status).toBe(500);
    expect(deleteSpy).toHaveBeenCalledWith(91);
  });

  it("blocks mailbox creation on unverified domains", async () => {
    mockRequireAdmin.mockResolvedValueOnce({
      id: "u-1",
      email: "admin@example.com",
      name: "Admin",
      role: "ADMIN",
    });

    mockDomainFindUnique.mockResolvedValueOnce({
      id: "11111111-1111-4111-8111-111111111111",
      name: "pending.io",
      status: "PENDING_DNS",
    });

    const req = new Request("http://localhost/api/mailboxes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        domainId: "11111111-1111-4111-8111-111111111111",
        localPart: "alice",
        password: "StrongPassword123!",
      }),
    });

    const res = await createMailboxHandler(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("DOMAIN_NOT_VERIFIED");
  });

  it("validates send payload with Zod on POST /api/mail/send", async () => {
    clearInMemoryRateLimits();
    mockRequireUser.mockResolvedValueOnce({
      id: "u-1",
      email: "alice@example.com",
      name: "Alice",
      role: "MEMBER",
    });

    const req = new Request("http://localhost/api/mail/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mailboxId: "not-a-uuid",
        to: ["invalid-email"],
        subject: "",
      }),
    });

    const res = await sendMailHandler(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error.code).toBe("VALIDATION_ERROR");
  });

  it("verifies domain via POST /api/domains/[id]/verify when both Modoboa and SES succeed", async () => {
    mockRequireAdmin.mockResolvedValueOnce({
      id: "u-1",
      email: "admin@example.com",
      name: "Admin",
      role: "ADMIN",
    });

    const domainRow = {
      id: "22222222-2222-4222-8222-222222222222",
      name: "verify.io",
      modoboaId: 88,
      status: "PENDING_DNS" as const,
      modoboaVerified: false,
      sesVerified: false,
      dkimStatus: "PENDING",
      dkimTokens: ["k1", "k2", "k3"],
      mxHost: "mail.example.com",
      spfRecord: "v=spf1 include:amazonses.com mx ~all",
      dmarcRecord: "v=DMARC1; p=quarantine",
      modoboaSyncState: null,
      sesSyncState: null,
      lastCheckedAt: null,
      verifiedAt: null,
      createdByUserId: "u-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mockDomainFindUnique.mockResolvedValue(domainRow);
    mockDomainUpdate.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...domainRow,
        ...data,
      }),
    );

    vi.spyOn(modoboaClient, "verifyDomainDns").mockResolvedValueOnce({
      verified: true,
      mxValid: true,
      spfValid: true,
      dmarcValid: true,
      status: "ok",
      raw: {},
    });
    vi.spyOn(sesService, "getDomainIdentity").mockResolvedValueOnce({
      domain: "verify.io",
      dkimTokens: ["k1", "k2", "k3"],
      dkimStatus: "SUCCESS",
      verifiedForSending: true,
      sesVerified: true,
      raw: {},
    });

    const req = new Request(
      "http://localhost/api/domains/22222222-2222-4222-8222-222222222222/verify",
      { method: "POST" },
    );
    const res = await verifyDomainHandler(req, {
      params: Promise.resolve({ id: "22222222-2222-4222-8222-222222222222" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.verification.status).toBe("VERIFIED");
    expect(json.verification.modoboaVerified).toBe(true);
    expect(json.verification.sesVerified).toBe(true);
    expect(json.dnsRecords).toHaveLength(6);
  });
});
