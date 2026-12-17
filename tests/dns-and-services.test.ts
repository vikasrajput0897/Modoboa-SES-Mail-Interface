import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDomainDnsSpecs, verifyDomainUnified } from "@/lib/dns";
import { modoboaClient } from "@/lib/modoboa";
import { resetSesClientForTesting, sesService } from "@/lib/ses";

const mockDomainFindUnique = vi.fn();
const mockDomainUpdate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    domain: {
      findUnique: (...args: unknown[]) => mockDomainFindUnique(...args),
      update: (...args: unknown[]) => mockDomainUpdate(...args),
    },
  },
}));

vi.mock("@/lib/redis", () => ({
  enqueueDnsVerificationJob: vi.fn().mockResolvedValue(undefined),
  removeDnsVerificationJob: vi.fn().mockResolvedValue(undefined),
}));

describe("Unified DNS Setup Wizard & Modoboa/SES verification", () => {
  beforeEach(() => {
    process.env.MODOBOA_API_URL = "https://mail.modoboa.test";
    process.env.MODOBOA_API_TOKEN = "modoboa-secret-token";
    process.env.MODOBOA_MX_HOST = "mail.modoboa.test";
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "AKIA_TEST";
    process.env.AWS_SECRET_ACCESS_KEY = "SECRET_TEST";
  });

  it("builds complete copyable DNS specs (MX, combined SPF, 3 DKIM CNAMEs, DMARC)", () => {
    const specs = buildDomainDnsSpecs({
      name: "acme.io",
      mxHost: "mail.modoboa.test",
      spfRecord: "v=spf1 include:amazonses.com mx ~all",
      dmarcRecord:
        "v=DMARC1; p=quarantine; rua=mailto:dmarc@acme.io; pct=100; adkim=r; aspf=r",
      dkimTokens: ["tok1", "tok2", "tok3"],
      modoboaVerified: false,
      sesVerified: false,
    });

    expect(specs).toHaveLength(6);
    expect(specs[0]).toMatchObject({
      type: "MX",
      host: "@",
      priority: 10,
      value: "mail.modoboa.test",
    });
    expect(specs[1]).toMatchObject({
      type: "TXT",
      host: "@",
      value: "v=spf1 include:amazonses.com mx ~all",
    });
    const dkimRows = specs.filter((s) => s.type === "CNAME");
    expect(dkimRows).toHaveLength(3);
    expect(dkimRows[0].host).toBe("tok1._domainkey");
    expect(dkimRows[0].value).toBe("tok1.dkim.amazonses.com");
    expect(specs[5]).toMatchObject({
      type: "TXT",
      host: "_dmarc",
    });
  });

  it("calls Modoboa v2 REST endpoints with Token header and falls back on dns_detail 404", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ pk: 77, name: "acme.io" }), { status: 201 }),
      )
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ pk: 77, dns_global_status: "ok" }), {
          status: 200,
        }),
      );

    const created = await modoboaClient.createDomain({ name: "acme.io" });
    expect(created.resolvedId).toBe(77);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://mail.modoboa.test/api/v2/domains/",
      expect.objectContaining({
        method: "POST",
      }),
    );

    const check = await modoboaClient.verifyDomainDns(77);
    expect(check.verified).toBe(true);
    expect(check.status).toBe("ok");

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          mx_records: [{ name: "mail.acme.io", address: "1.2.3.4" }],
          spf_record: { type: "spf", is_valid: true },
          dmarc_record: { type: "dmarc", is_valid: true },
        }),
        { status: 200 },
      ),
    );
    const detailCheck = await modoboaClient.verifyDomainDns(78);
    expect(detailCheck.verified).toBe(true);
    expect(detailCheck.mxValid).toBe(true);
    expect(detailCheck.spfValid).toBe(true);
    expect(detailCheck.dmarcValid).toBe(true);
  });

  it("creates and checks AWS SES v2 domain identity with Easy DKIM status", async () => {
    const sendMock = vi
      .fn()
      .mockResolvedValueOnce({
        IdentityType: "DOMAIN",
        VerifiedForSendingStatus: false,
        DkimAttributes: {
          Status: "PENDING",
          Tokens: ["dkimA", "dkimB", "dkimC"],
        },
      })
      .mockResolvedValueOnce({
        IdentityType: "DOMAIN",
        VerifiedForSendingStatus: true,
        DkimAttributes: {
          Status: "SUCCESS",
          Tokens: ["dkimA", "dkimB", "dkimC"],
        },
      });

    resetSesClientForTesting({ send: sendMock } as unknown as never);

    const created = await sesService.createDomainIdentity("acme.io");
    expect(created.dkimTokens).toEqual(["dkimA", "dkimB", "dkimC"]);
    expect(created.sesVerified).toBe(false);

    const checked = await sesService.getDomainIdentity("acme.io");
    expect(checked.sesVerified).toBe(true);
    expect(checked.dkimStatus).toBe("SUCCESS");

    resetSesClientForTesting(null);
  });

  it("marks domain VERIFIED only when BOTH Modoboa and AWS SES checks pass", async () => {
    const baseDomain = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "acme.io",
      modoboaId: 42,
      status: "PENDING_DNS" as const,
      modoboaVerified: false,
      sesVerified: false,
      dkimStatus: "PENDING",
      dkimTokens: ["t1", "t2", "t3"],
      mxHost: "mail.modoboa.test",
      spfRecord: "v=spf1 include:amazonses.com mx ~all",
      dmarcRecord: "v=DMARC1; p=quarantine",
      modoboaSyncState: null,
      sesSyncState: null,
      lastCheckedAt: null,
      verifiedAt: null,
      createdByUserId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    mockDomainFindUnique.mockResolvedValue(baseDomain);
    mockDomainUpdate.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...baseDomain,
        ...data,
      }),
    );

    // Case 1: Modoboa passes, SES still PENDING -> remains PENDING_DNS
    vi.spyOn(modoboaClient, "verifyDomainDns").mockResolvedValueOnce({
      verified: true,
      mxValid: true,
      spfValid: true,
      dmarcValid: true,
      status: "ok",
      raw: {},
    });
    vi.spyOn(sesService, "getDomainIdentity").mockResolvedValueOnce({
      domain: "acme.io",
      dkimTokens: ["t1", "t2", "t3"],
      dkimStatus: "PENDING",
      verifiedForSending: false,
      sesVerified: false,
      raw: {},
    });

    const partial = await verifyDomainUnified(baseDomain.id);
    expect(partial.status).toBe("PENDING_DNS");
    expect(partial.modoboaVerified).toBe(true);
    expect(partial.sesVerified).toBe(false);

    // Case 2: Both pass -> becomes VERIFIED
    vi.spyOn(modoboaClient, "verifyDomainDns").mockResolvedValueOnce({
      verified: true,
      mxValid: true,
      spfValid: true,
      dmarcValid: true,
      status: "ok",
      raw: {},
    });
    vi.spyOn(sesService, "getDomainIdentity").mockResolvedValueOnce({
      domain: "acme.io",
      dkimTokens: ["t1", "t2", "t3"],
      dkimStatus: "SUCCESS",
      verifiedForSending: true,
      sesVerified: true,
      raw: {},
    });

    const verified = await verifyDomainUnified(baseDomain.id);
    expect(verified.status).toBe("VERIFIED");
    expect(verified.modoboaVerified).toBe(true);
    expect(verified.sesVerified).toBe(true);
    expect(verified.dkimStatus).toBe("SUCCESS");
  });
});
