"use client";

import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { MailboxesManager } from "@/components/mailboxes/MailboxesManager";

export default function MailboxesPage() {
  return (
    <AuthenticatedApp>
      {({ user }) => <MailboxesManager user={user} />}
    </AuthenticatedApp>
  );
}
