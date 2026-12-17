import { z } from "zod";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin, requireUser } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { AppError, handleApiError, jsonOk } from "@/lib/http";
import { logger } from "@/lib/logger";
import { modoboaClient } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";

const LOCAL_PART_REGEX = /^[a-z0-9._+-]{1,64}$/;

const createMailboxSchema = z.object({
  domainId: z.string().uuid("Valid domainId is required"),
  localPart: z
    .string()
    .trim()
    .toLowerCase()
    .regex(LOCAL_PART_REGEX, "Invalid email local-part (use lowercase letters, numbers, . _ + -)"),
  displayName: z.string().trim().max(120).optional().default(""),
  password: z.string().min(8, "Mailbox password must be at least 8 characters").max(128),
  quotaMb: z.coerce.number().int().min(10).max(102400).optional().default(1024),
  ownerUserId: z.string().uuid().nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const { searchParams } = new URL(request.url);
    const domainIdFilter = searchParams.get("domainId")?.trim();

    const rows = await prisma.mailbox.findMany({
      where: {
        ...(user.role !== "ADMIN" ? { ownerUserId: user.id } : {}),
        ...(domainIdFilter ? { domainId: domainIdFilter } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        domainId: true,
        ownerUserId: true,
        email: true,
        localPart: true,
        displayName: true,
        modoboaAccountId: true,
        quotaMb: true,
        isActive: true,
        encryptedImapPassword: true,
        lastSyncedAt: true,
        createdAt: true,
        updatedAt: true,
        domain: {
          select: {
            name: true,
            status: true,
          },
        },
      },
    });

    const formatted = rows.map(({ domain, encryptedImapPassword, ...rest }) => ({
      ...rest,
      needsPasswordLink: !encryptedImapPassword,
      domainName: domain.name,
      domainStatus: domain.status,
    }));

    return jsonOk({ mailboxes: formatted });
  } catch (err) {
    return handleApiError(err, "mailboxes.list.error");
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    const body = await request.json();
    const parsed = createMailboxSchema.parse(body);

    const domain = await prisma.domain.findUnique({
      where: { id: parsed.domainId },
    });

    if (!domain) {
      throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found");
    }

    if (domain.status !== "VERIFIED") {
      throw new AppError(
        400,
        "DOMAIN_NOT_VERIFIED",
        `Domain ${domain.name} must be VERIFIED before creating mailboxes`,
      );
    }

    const email = `${parsed.localPart}@${domain.name}`;

    const existing = await prisma.mailbox.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      throw new AppError(409, "MAILBOX_EXISTS", `Mailbox ${email} already exists`);
    }

    const modoboaAccount = await modoboaClient.createAccount({
      email,
      password: parsed.password,
      displayName: parsed.displayName,
      quotaMb: parsed.quotaMb,
      isActive: true,
    });

    const encryptedImapPassword = encryptSecret(parsed.password);

    let created;
    try {
      created = await prisma.mailbox.create({
        data: {
          domainId: domain.id,
          ownerUserId: parsed.ownerUserId ?? admin.id,
          email,
          localPart: parsed.localPart,
          displayName: parsed.displayName,
          modoboaAccountId: modoboaAccount.resolvedId,
          quotaMb: parsed.quotaMb,
          isActive: true,
          encryptedImapPassword,
        },
        select: {
          id: true,
          domainId: true,
          ownerUserId: true,
          email: true,
          localPart: true,
          displayName: true,
          modoboaAccountId: true,
          quotaMb: true,
          isActive: true,
          createdAt: true,
        },
      });
    } catch (dbErr) {
      logger.error("mailboxes.create.rollback", "DB insert failed; rolling back Modoboa account", {
        email,
        modoboaAccountId: modoboaAccount.resolvedId,
        err: dbErr,
      });
      try {
        await modoboaClient.deleteAccount(modoboaAccount.resolvedId);
      } catch {
        // Ignore rollback failure
      }
      throw dbErr;
    }

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "mailbox.create",
      targetType: "mailbox",
      targetId: created.id,
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        email: created.email,
        modoboaAccountId: created.modoboaAccountId,
        quotaMb: created.quotaMb,
      },
    });

    return jsonOk({ mailbox: created }, 201);
  } catch (err) {
    return handleApiError(err, "mailboxes.create.error");
  }
}
