"use client";

import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { DomainsManager } from "@/components/domains/DomainsManager";

export default function HomePage() {
  return (
    <AuthenticatedApp>
      {({ user, sendMode, mxHost }) => (
        <DomainsManager user={user} sendMode={sendMode} mxHost={mxHost} />
      )}
    </AuthenticatedApp>
  );
}
