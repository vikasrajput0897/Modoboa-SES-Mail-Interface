import type { Prisma } from "@/generated/prisma/client";
import { recordAuditLog } from "@/db/audit";
import { getClientIp, requireAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { modoboaClient } from "@/lib/modoboa";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const ip = getClientIp(request);

    const [domains, modoboaAccounts, modoboaAliases] = await Promise.all([
      prisma.domain.findMany({ select: { id: true, name: true } }),
      modoboaClient.listAccounts(),
      modoboaClient.listAliases(),
    ]);

    const domainMap = new Map(domains.map((d) => [d.name.toLowerCase(), d.id]));

    let mailboxesSynced = 0;
    let mailboxesCreated = 0;
    let aliasesSynced = 0;

    for (const acc of modoboaAccounts) {
      const fullAddress = (acc.mailbox?.full_address ?? acc.username ?? "").trim().toLowerCase();
      if (!fullAddress.includes("@")) continue;

      const [localPart, domainName] = fullAddress.split("@");
      const domainId = domainMap.get(domainName);
      if (!domainId) continue;

      const quotaRaw = Number(acc.mailbox?.quota ?? 1024);
      const quotaMb = Number.isFinite(quotaRaw) && quotaRaw > 0 ? Math.round(quotaRaw) : 1024;
      const displayName = [acc.first_name, acc.last_name].filter(Boolean).join(" ").trim();

      const existing = await prisma.mailbox.findUnique({
        where: { email: fullAddress },
        select: { id: true },
      });

      if (existing) {
        await prisma.mailbox.update({
          where: { id: existing.id },
          data: {
            modoboaAccountId: acc.pk,
            displayName,
            quotaMb,
            isActive: acc.is_active,
          },
        });
      } else {
        await prisma.mailbox.create({
          data: {
            domainId,
            ownerUserId: admin.id,
            email: fullAddress,
            localPart,
            displayName,
            modoboaAccountId: acc.pk,
            quotaMb,
            isActive: acc.is_active,
            encryptedImapPassword: "",
          },
        });
        mailboxesCreated += 1;
      }
      mailboxesSynced += 1;
    }

    for (const al of modoboaAliases) {
      const address = al.address.trim().toLowerCase();
      if (!address.includes("@")) continue;
      const domainName = address.split("@")[1];
      const domainId = domainMap.get(domainName);
      if (!domainId) continue;

      await prisma.alias.upsert({
        where: { address },
        update: {
          modoboaAliasId: al.pk,
          recipients: (al.recipients ?? []) as Prisma.InputJsonValue,
          enabled: al.enabled ?? true,
        },
        create: {
          domainId,
          address,
          modoboaAliasId: al.pk,
          recipients: (al.recipients ?? []) as Prisma.InputJsonValue,
          enabled: al.enabled ?? true,
        },
      });
      aliasesSynced += 1;
    }

    await recordAuditLog({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: "mailbox.sync",
      targetType: "mailbox",
      status: "SUCCESS",
      ipAddress: ip,
      metadata: {
        modoboaAccountsTotal: modoboaAccounts.length,
        mailboxesSynced,
        mailboxesCreated,
        aliasesSynced,
      },
    });

    return jsonOk({
      mailboxesSynced,
      mailboxesCreated,
      aliasesSynced,
    });
  } catch (err) {
    return handleApiError(err, "mailboxes.sync.error");
  }
}
