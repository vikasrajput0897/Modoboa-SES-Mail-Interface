import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { imapService } from "@/lib/imap";
import { resolveAuthorizedMailbox } from "@/lib/mailbox-access";

const listQuerySchema = z.object({
  mailboxId: z.string().uuid("Valid mailboxId is required"),
  folder: z.string().trim().min(1).max(128).default("INBOX"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(200).optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const { searchParams } = new URL(request.url);
    const parsed = listQuerySchema.parse({
      mailboxId: searchParams.get("mailboxId"),
      folder: searchParams.get("folder") ?? "INBOX",
      page: searchParams.get("page") ?? 1,
      pageSize: searchParams.get("pageSize") ?? 25,
      search: searchParams.get("search") ?? undefined,
    });

    const mailbox = await resolveAuthorizedMailbox(user, parsed.mailboxId);
    const result = await imapService.listMessages(
      {
        mailboxId: mailbox.id,
        email: mailbox.email,
        encryptedImapPassword: mailbox.encryptedImapPassword,
      },
      {
        folder: parsed.folder,
        page: parsed.page,
        pageSize: parsed.pageSize,
        search: parsed.search,
      },
    );

    return jsonOk(result);
  } catch (err) {
    return handleApiError(err, "mail.messages.list.error");
  }
}
