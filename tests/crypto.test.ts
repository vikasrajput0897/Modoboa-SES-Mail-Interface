import { describe, expect, it } from "vitest";
import { createSessionToken, verifySessionToken } from "@/lib/auth";
import {
  decryptSecret,
  encryptSecret,
  generateStrongPassword,
  hashPassword,
  resolveEncryptionKey,
  verifyPassword,
} from "@/lib/crypto";
import { revokeJwtId } from "@/lib/redis";

const TEST_HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("AES-256-GCM credential encryption & scrypt passwords", () => {
  it("encrypts and decrypts secrets roundtrip with unique IVs", () => {
    const plaintext = "S3cr3t-IMAP-P@ssword!";
    const c1 = encryptSecret(plaintext, TEST_HEX_KEY);
    const c2 = encryptSecret(plaintext, TEST_HEX_KEY);

    expect(c1).not.toBe(c2);
    expect(c1.startsWith("v1:")).toBe(true);
    expect(decryptSecret(c1, TEST_HEX_KEY)).toBe(plaintext);
    expect(decryptSecret(c2, TEST_HEX_KEY)).toBe(plaintext);
  });

  it("supports 32-byte base64 encryption keys", () => {
    const b64Key = Buffer.from(TEST_HEX_KEY, "hex").toString("base64");
    expect(resolveEncryptionKey(b64Key).length).toBe(32);

    const encrypted = encryptSecret("mailbox-pass", b64Key);
    expect(decryptSecret(encrypted, b64Key)).toBe("mailbox-pass");
  });

  it("rejects tampered ciphertext or authentication tags", () => {
    const encrypted = encryptSecret("sensitive-pass", TEST_HEX_KEY);
    const parts = encrypted.split(":");
    const tamperedTag =
      parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA");
    const tampered = [parts[0], parts[1], tamperedTag, parts[3]].join(":");

    expect(() => decryptSecret(tampered, TEST_HEX_KEY)).toThrow();
  });

  it("rejects weak or malformed encryption keys", () => {
    expect(() => resolveEncryptionKey("short-key")).toThrow(/32 bytes/);
    expect(() => encryptSecret("test", "1234")).toThrow();
  });

  it("hashes and verifies user passwords with scrypt", async () => {
    const hash = await hashPassword("CorrectHorseBatteryStaple!");
    expect(hash.startsWith("scrypt:")).toBe(true);
    await expect(verifyPassword("CorrectHorseBatteryStaple!", hash)).resolves.toBe(
      true,
    );
    await expect(verifyPassword("WrongPassword", hash)).resolves.toBe(false);
  });

  it("generates strong random passwords of requested length", () => {
    const pw = generateStrongPassword(24);
    expect(pw.length).toBe(24);
  });

  it("revokes session JWTs server-side by jti on logout", async () => {
    process.env.AUTH_SECRET = TEST_HEX_KEY;
    delete process.env.REDIS_URL;

    const token = await createSessionToken({
      sub: "user-123",
      email: "admin@example.com",
      name: "Admin",
      role: "ADMIN",
    });

    const claims = await verifySessionToken(token);
    expect(claims).not.toBeNull();
    expect(claims?.jti).toBeTruthy();

    await revokeJwtId(claims!.jti!, 3600);
    await expect(verifySessionToken(token)).resolves.toBeNull();
  });
});
