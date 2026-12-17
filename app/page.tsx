"use client";

import { Suspense } from "react";
import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { DomainsManager } from "@/components/domains/DomainsManager";
import { WebmailClient } from "@/components/webmail/WebmailClient";

export default function HomePage() {
  return (
    <AuthenticatedApp>
      {({ user, sendMode, mxHost }) =>
        user.role === "ADMIN" ? (
          <DomainsManager user={user} sendMode={sendMode} mxHost={mxHost} />
        ) : (
          <Suspense
            fallback={
              <div className="p-8 text-sm text-slate-500">Loading Webmail...</div>
            }
          >
            <WebmailClient sendMode={sendMode} />
          </Suspense>
        )
      }
    </AuthenticatedApp>
  );
}
