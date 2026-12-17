"use client";

import { Suspense } from "react";
import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { WebmailClient } from "@/components/webmail/WebmailClient";

export default function WebmailPage() {
  return (
    <AuthenticatedApp>
      {({ sendMode }) => (
        <Suspense
          fallback={
            <div className="p-8 text-sm text-slate-500">Loading Webmail...</div>
          }
        >
          <WebmailClient sendMode={sendMode} />
        </Suspense>
      )}
    </AuthenticatedApp>
  );
}
