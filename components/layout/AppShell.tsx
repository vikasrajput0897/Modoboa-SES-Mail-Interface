"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Globe,
  Inbox,
  Users,
  ScrollText,
  LogOut,
  Mail,
  Send,
  Shield,
  UserCog,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { SessionUser } from "@/lib/types";

interface AppShellProps {
  user: SessionUser;
  sendMode: "postfix_relay" | "ses_direct";
  mxHost: string;
  onLogout: () => void;
  children: React.ReactNode;
}

export function AppShell({
  user,
  sendMode,
  mxHost,
  onLogout,
  children,
}: AppShellProps) {
  const pathname = usePathname();

  const isAdmin = user.role === "ADMIN";

  const navItems = [
    { href: "/", label: "Domains & DNS", icon: Globe, adminOnly: true },
    {
      href: "/mailboxes",
      label: isAdmin ? "Mailboxes & Aliases" : "My Mailboxes",
      icon: Users,
      adminOnly: false,
    },
    { href: "/webmail", label: "Webmail Client", icon: Inbox, adminOnly: false },
    { href: "/users", label: "Users & Roles", icon: UserCog, adminOnly: true },
    { href: "/audit", label: "Audit Logs", icon: ScrollText, adminOnly: true },
  ].filter((item) => !item.adminOnly || isAdmin);

  async function handleLogout() {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      onLogout();
    }
  }

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden flex flex-col md:flex-row bg-slate-50">
      <aside className="w-full md:w-64 md:h-full md:overflow-y-auto shrink-0 bg-slate-950 text-slate-200 flex flex-col border-b md:border-b-0 md:border-r border-slate-800">
        <div className="p-5 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
              <Mail className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">
                Modoboa × SES
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                Mail Operations Hub
              </div>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 flex md:flex-col overflow-x-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === "/"
                ? pathname === "/"
                : item.href === "/webmail"
                  ? pathname.startsWith("/webmail") || (!isAdmin && pathname === "/")
                  : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition ${
                  active
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-slate-300 hover:bg-slate-900 hover:text-white"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 space-y-3 text-xs">
          {isAdmin ? (
            <div className="rounded-lg bg-slate-900/90 border border-slate-800 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-slate-400">
                <span className="flex items-center gap-1">
                  <Send className="h-3 w-3 text-indigo-400" /> Send Mode
                </span>
                <span className="font-mono text-[11px] text-emerald-400">
                  {sendMode}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>MX Host</span>
                <span className="font-mono text-[11px] text-slate-200 truncate max-w-[125px]">
                  {mxHost}
                </span>
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-white truncate">{user.name}</div>
              <div className="flex items-center gap-1 text-[11px] text-slate-400 truncate">
                <Shield className="h-3 w-3 text-indigo-400 shrink-0" />
                <span>{user.role}</span>
                <span className="truncate">· {user.email}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-900 hover:text-white transition cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <main className="flex-1 min-w-0 min-h-0 flex flex-col md:h-full md:overflow-y-auto">
        {children}
      </main>
    </div>
  );
}
