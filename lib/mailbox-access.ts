import type { Mailbox } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import type { SafeUser } from "./auth";
import { AppError } from "./http";

export async function resolveAuthorizedMailbox(
  user: SafeUser,
  mailboxId: string,
): Promise<Mailbox> {
  const mailbox = await prisma.mailbox.findUnique({
    where: { id: mailboxId },
  });

  if (!mailbox) {
    throw new AppError(404, "MAILBOX_NOT_FOUND", "Mailbox not found");
  }

  if (user.role !== "ADMIN" && mailbox.ownerUserId !== user.id) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this mailbox");
  }

  if (!mailbox.isActive) {
    throw new AppError(403, "MAILBOX_SUSPENDED", "This mailbox is currently suspended");
  }

  if (!mailbox.encryptedImapPassword) {
    throw new AppError(
      400,
      "IMAP_PASSWORD_NOT_LINKED",
      `Mailbox ${mailbox.email} was synced from Modoboa and needs its IMAP password linked in Mailboxes before opening Webmail.`,
    );
  }

  return mailbox;
}
