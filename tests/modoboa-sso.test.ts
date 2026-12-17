import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as loginHandler } from "@/app/api/auth/login/route";
import { decryptSecret } from "@/lib/crypto";
import { AppError } from "@/lib/http";
import { imapService } from "@/lib/imap";
import { authenticateWithModoboaMailbox } from "@/lib/modoboa-sso";
import { modoboaClient } from "@/lib/modoboa";
import { clearInMemoryRateLimits } from "@/lib/rate-limit";

const mockUserFindUnique = vi.fn();
const mockUserUpsert = vi.fn();
const mockMailboxFindUnique = vi.fn();
const mockMailboxUpsert = vi.fn();
const mockDomainFindUnique = vi.fn();
const mockDomainCreate = vi.fn();
const mockSetSessionCookie = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      upsert: (...args: unknown[]) => mockUserUpsert(...args),
    },
    mailbox: {
      findUnique: (...args: unknown[]) => mockMailboxFindUnique(...args),
      upsert: (...args: unknown[]) => mockMailboxUpsert(...args),
    },
    domain: {
      findUnique: (...args: unknown[]) => mockDomainFindUnique(...args),
      create: (...args: unknown[]) => mockDomainCreate(...args),
    },
  },
}));

vi.mock("@/lib/auth", () => ({
  createSessionToken: vi.fn().mockResolvedValue("signed-jwt-token"),
  setSessionCookie: (...args: unknown[]) => mockSetSessionCookie(...args),
  getClientIp: () => "10.0.0.8",
}));

vi.mock("@/db/audit", () => ({
  recordAuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/redis", () => ({
  getRedisClient: () => null,
}));

describe("Modoboa IMAPS mailbox SSO login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearInMemoryRateLimits();
    process.env.ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.MODOBOA_MX_HOST = "mail.web3task.org";
  });

  it("provisions MEMBER user and vaults IMAP password on valid Modoboa login", async () => {
    mockMailboxFindUnique.mockResolvedValueOnce({
      id: "mb-1",
      domainId: "dom-1",
      ownerUserId: "admin-1",
      email: "info@traversevpn.com",
      localPart: "info",
      displayName: "Info Desk",
      modoboaAccountId: 42,
      quotaMb: 2048,
      isActive: true,
      encryptedImapPassword: "",
    });
    mockDomainFindUnique.mockResolvedValueOnce({
      id: "dom-1",
      name: "traversevpn.com",
      status: "PENDING_DNS",
    });

    vi.spyOn(imapService, "verifyCredentials").mockResolvedValueOnce(true);

    mockUserUpsert.mockResolvedValueOnce({
      id: "member-1",
      email: "info@traversevpn.com",
      name: "Info Desk",
      role: "MEMBER",
      isActive: true,
      passwordHash: "hashed",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockMailboxUpsert.mockResolvedValueOnce({ id: "mb-1" });

    const user = await authenticateWithModoboaMailbox(
      "info@traversevpn.com",
      "MailboxSecret!99",
      null,
    );

    expect(user?.role).toBe("MEMBER");
    expect(mockUserUpsert).toHaveBeenCalledTimes(1);
    expect(mockMailboxUpsert).toHaveBeenCalledTimes(1);

    const mbCall = mockMailboxUpsert.mock.calls[0][0] as {
      update: { encryptedImapPassword: string; ownerUserId: string };
    };
    expect(mbCall.update.ownerUserId).toBe("member-1");
    expect(decryptSecret(mbCall.update.encryptedImapPassword)).toBe("MailboxSecret!99");
  });

  it("never falls back to Modoboa IMAP for ADMIN accounts", async () => {
    const verifySpy = vi.spyOn(imapService, "verifyCredentials");

    const res = await authenticateWithModoboaMailbox("admin@web3task.com", "any", {
      id: "admin-1",
      email: "admin@web3task.com",
      name: "Admin",
      passwordHash: "hash",
      role: "ADMIN",
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(res).toBeNull();
    expect(verifySpy).not.toHaveBeenCalled();
  });

  it("blocks suspended mailboxes during Modoboa SSO", async () => {
    mockMailboxFindUnique.mockResolvedValueOnce({
      id: "mb-2",
      email: "locked@traversevpn.com",
      isActive: false,
    });

    await expect(
      authenticateWithModoboaMailbox("locked@traversevpn.com", "pass", null),
    ).rejects.toMatchObject({
      status: 403,
      code: "MAILBOX_SUSPENDED",
    } satisfies Partial<AppError>);
  });

  it("authenticates unknown local user via POST /api/auth/login when Modoboa IMAPS succeeds", async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockMailboxFindUnique.mockResolvedValueOnce(null);
    mockDomainFindUnique.mockResolvedValueOnce({
      id: "dom-2",
      name: "talesfm.com",
      status: "PENDING_DNS",
    });

    vi.spyOn(imapService, "verifyCredentials").mockResolvedValueOnce(true);
    vi.spyOn(modoboaClient, "listAccounts").mockResolvedValueOnce([]);

    mockUserUpsert.mockResolvedValueOnce({
      id: "member-2",
      email: "hello@talesfm.com",
      name: "hello",
      role: "MEMBER",
      isActive: true,
      passwordHash: "hashed",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockMailboxUpsert.mockResolvedValueOnce({ id: "mb-new" });

    const req = new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "hello@talesfm.com",
        password: "HelloPassword123!",
      }),
    });

    const res = await loginHandler(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.user.email).toBe("hello@talesfm.com");
    expect(json.user.role).toBe("MEMBER");
    expect(mockSetSessionCookie).toHaveBeenCalledWith("signed-jwt-token");
  });
});
