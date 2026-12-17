"use client";

import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { AuditLogsViewer } from "@/components/audit/AuditLogsViewer";

export default function AuditPage() {
  return (
    <AuthenticatedApp>
      {({ user }) =>
        user.role === "ADMIN" ? (
          <AuditLogsViewer />
        ) : (
          <div className="p-8 text-sm text-rose-600">
            Administrator privileges are required to view audit logs.
          </div>
        )
      }
    </AuthenticatedApp>
  );
}
