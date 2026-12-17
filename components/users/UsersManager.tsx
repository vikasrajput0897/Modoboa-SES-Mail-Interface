"use client";

import { useCallback, useEffect, useState } from "react";
import {
  UserPlus,
  Shield,
  User as UserIcon,
  Trash2,
  KeyRound,
  PauseCircle,
  PlayCircle,
  AlertCircle,
  ShieldCheck,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { SessionUser } from "@/lib/types";

interface ManagedUserItem {
  id: string;
  email: string;
  name: string;
  role: "ADMIN" | "MEMBER";
  isActive: boolean;
  createdAt: string;
  mailboxCount?: number;
}

export function UsersManager({ currentUser }: { currentUser: SessionUser }) {
  const [users, setUsers] = useState<ManagedUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"MEMBER" | "ADMIN">("MEMBER");
  const [creating, setCreating] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ users: ManagedUserItem[] }>("/api/users");
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load users");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ users: ManagedUserItem[] }>("/api/users");
        if (!active) return;
        setUsers(res.users);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load users");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setBanner(null);

    try {
      const res = await apiFetch<{ user: ManagedUserItem }>("/api/users", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          password,
          role,
        }),
      });
      setUsers((prev) => [...prev, res.user].sort((a, b) => a.email.localeCompare(b.email)));
      setName("");
      setEmail("");
      setPassword("");
      setRole("MEMBER");
      setBanner(`Provisioned ${res.user.role} user ${res.user.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create user");
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleRole(u: ManagedUserItem) {
    const nextRole = u.role === "ADMIN" ? "MEMBER" : "ADMIN";
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{ user: ManagedUserItem }>(`/api/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ role: nextRole }),
      });
      setUsers((prev) => prev.map((x) => (x.id === u.id ? res.user : x)));
      setBanner(`Updated ${u.email} role to ${nextRole}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change role");
    }
  }

  async function handleToggleActive(u: ManagedUserItem) {
    const nextActive = !u.isActive;
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{ user: ManagedUserItem }>(`/api/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextActive }),
      });
      setUsers((prev) => prev.map((x) => (x.id === u.id ? res.user : x)));
      setBanner(`${nextActive ? "Activated" : "Disabled"} account ${u.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update account status");
    }
  }

  async function handleResetPassword(u: ManagedUserItem) {
    const newPassword = prompt(`Enter new password for ${u.email} (min 10 characters):`);
    if (!newPassword) return;
    setError(null);
    setBanner(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ password: newPassword }),
      });
      setBanner(`Password updated for ${u.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset password");
    }
  }

  async function handleDelete(u: ManagedUserItem) {
    if (!confirm(`Delete dashboard user ${u.email}?`)) return;
    setError(null);
    setBanner(null);
    try {
      await apiFetch(`/api/users/${u.id}`, { method: "DELETE" });
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
      setBanner(`Deleted user ${u.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user");
    }
  }

  return (
    <div className="p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Dashboard Users & Access Control
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Create Administrator and Normal Member accounts, manage roles, and control mailbox access.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadUsers()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {banner ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{banner}</span>
        </div>
      ) : null}

      {error ? (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      ) : null}

      <form
        onSubmit={handleCreateUser}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <UserPlus className="h-4 w-4 text-indigo-600" />
          Create Dashboard User (Admin or Normal Member)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Full Name
            </label>
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Team Member"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="member@web3task.com"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Password (min 10 chars)
            </label>
            <input
              type="password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="StrongPassword!123"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Role
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as "ADMIN" | "MEMBER")}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm bg-white focus:border-indigo-500 focus:outline-none"
            >
              <option value="MEMBER">Normal</option>
              <option value="ADMIN">Admin</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-sm font-medium text-white cursor-pointer"
            >
              {creating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Creating...
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4" /> Add User
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">User</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Owned Mailboxes</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-slate-500">
                    Loading users...
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-slate-500">
                    No dashboard users found.
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-slate-900">
                          {u.name}{" "}
                          {isSelf ? (
                            <span className="ml-1 text-[10px] font-medium text-indigo-600">
                              (You)
                            </span>
                          ) : null}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{u.email}</div>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            u.role === "ADMIN"
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {u.role === "ADMIN" ? (
                            <Shield className="h-3 w-3" />
                          ) : (
                            <UserIcon className="h-3 w-3" />
                          )}
                          {u.role === "ADMIN" ? "ADMIN" : "NORMAL (MEMBER)"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            u.isActive
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-rose-100 text-rose-800"
                          }`}
                        >
                          {u.isActive ? "Active" : "Disabled"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-slate-600">{u.mailboxCount ?? 0}</td>
                      <td className="px-5 py-3.5 text-right space-x-2 whitespace-nowrap">
                        {!isSelf ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleToggleRole(u)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                            >
                              {u.role === "ADMIN" ? "Make Normal" : "Make Admin"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleActive(u)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                            >
                              {u.isActive ? (
                                <>
                                  <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                                  Disable
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                                  Enable
                                </>
                              )}
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => handleResetPassword(u)}
                          title="Reset password"
                          className="inline-flex items-center rounded-lg border border-slate-300 bg-white hover:bg-slate-50 p-1.5 text-slate-600 cursor-pointer"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        {!isSelf ? (
                          <button
                            type="button"
                            onClick={() => handleDelete(u)}
                            title="Delete user"
                            className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 p-1.5 text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
