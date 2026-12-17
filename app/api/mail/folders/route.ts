import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { imapService } from "@/lib/imap";
import { resolveAuthorizedMailbox } from "@/lib/mailbox-access";

const querySchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const { searchParams } = new URL(request.url);
    const { mailboxId } = querySchema.parse({
      mailboxId: searchParams.get("mailboxId"),
    });

    const mailbox = await resolveAuthorizedMailbox(user, mailboxId);
    const folders = await imapService.listFolders({
      mailboxId: mailbox.id,
      email: mailbox.email,
      encryptedImapPassword: mailbox.encryptedImapPassword,
    });

    return jsonOk({ folders, mailboxEmail: mailbox.email });
  } catch (err) {
    return handleApiError(err, "mail.folders.error");
  }
}
