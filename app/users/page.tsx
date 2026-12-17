"use client";

import { AuthenticatedApp } from "@/components/auth/AuthenticatedApp";
import { UsersManager } from "@/components/users/UsersManager";

export default function UsersPage() {
  return (
    <AuthenticatedApp>
      {({ user }) =>
        user.role === "ADMIN" ? (
          <UsersManager currentUser={user} />
        ) : (
          <div className="p-8 text-sm text-rose-600">
            Administrator privileges are required to manage users.
          </div>
        )
      }
    </AuthenticatedApp>
  );
}
