"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  Users,
  Plus,
  Trash2,
  PauseCircle,
  PlayCircle,
  Mail,
  Forward,
  KeyRound,
  AlertCircle,
  ShieldCheck,
  Loader2,
  Wand2,
  RefreshCw,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { AliasItem, DomainItem, MailboxItem, SessionUser } from "@/lib/types";

interface DashboardUserItem {
  id: string;
  email: string;
  name: string;
  role: "ADMIN" | "MEMBER";
}

function generateClientPassword(length = 20): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_";
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  return Array.from(arr, (x) => chars[x % chars.length]).join("");
}

export function MailboxesManager({ user }: { user: SessionUser }) {
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [mailboxes, setMailboxes] = useState<MailboxItem[]>([]);
  const [aliases, setAliases] = useState<AliasItem[]>([]);
  const [dashboardUsers, setDashboardUsers] = useState<DashboardUserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingMb, setSyncingMb] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [tab, setTab] = useState<"mailboxes" | "aliases">("mailboxes");

  // Create Mailbox form
  const [mbDomainId, setMbDomainId] = useState("");
  const [mbLocalPart, setMbLocalPart] = useState("");
  const [mbDisplayName, setMbDisplayName] = useState("");
  const [mbPassword, setMbPassword] = useState("");
  const [mbQuota, setMbQuota] = useState("1024");
  const [mbOwnerId, setMbOwnerId] = useState("");
  const [creatingMb, setCreatingMb] = useState(false);

  // Create Alias form
  const [alDomainId, setAlDomainId] = useState("");
  const [alLocalPart, setAlLocalPart] = useState("");
  const [alRecipientsText, setAlRecipientsText] = useState("");
  const [creatingAl, setCreatingAl] = useState(false);

  const isAdmin = user.role === "ADMIN";
  const verifiedDomains = domains.filter((d) => d.status === "VERIFIED");

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [domRes, mbRes, alRes] = await Promise.all([
        apiFetch<{ domains: DomainItem[] }>("/api/domains"),
        apiFetch<{ mailboxes: MailboxItem[] }>("/api/mailboxes"),
        apiFetch<{ aliases: AliasItem[] }>("/api/aliases"),
      ]);
      setDomains(domRes.domains);
      setMailboxes(mbRes.mailboxes);
      setAliases(alRes.aliases);

      const firstVerified = domRes.domains.find((d) => d.status === "VERIFIED");
      if (firstVerified) {
        setMbDomainId((prev) => prev || firstVerified.id);
        setAlDomainId((prev) => prev || firstVerified.id);
      }

      if (isAdmin) {
        const usersRes = await apiFetch<{ users: DashboardUserItem[] }>("/api/users");
        setDashboardUsers(usersRes.users);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load mailbox resources");
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [domRes, mbRes, alRes] = await Promise.all([
          apiFetch<{ domains: DomainItem[] }>("/api/domains"),
          apiFetch<{ mailboxes: MailboxItem[] }>("/api/mailboxes"),
          apiFetch<{ aliases: AliasItem[] }>("/api/aliases"),
        ]);
        if (!active) return;
        setDomains(domRes.domains);
        setMailboxes(mbRes.mailboxes);
        setAliases(alRes.aliases);

        const firstVerified = domRes.domains.find((d) => d.status === "VERIFIED");
        if (firstVerified) {
          setMbDomainId((prev) => prev || firstVerified.id);
          setAlDomainId((prev) => prev || firstVerified.id);
        }

        if (isAdmin) {
          const usersRes = await apiFetch<{ users: DashboardUserItem[] }>("/api/users");
          if (active) setDashboardUsers(usersRes.users);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load mailbox resources");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [isAdmin]);

  async function handleCreateMailbox(e: React.FormEvent) {
    e.preventDefault();
    setCreatingMb(true);
    setError(null);
    setBanner(null);

    try {
      const res = await apiFetch<{ mailbox: MailboxItem }>("/api/mailboxes", {
        method: "POST",
        body: JSON.stringify({
          domainId: mbDomainId,
          localPart: mbLocalPart.trim().toLowerCase(),
          displayName: mbDisplayName.trim(),
          password: mbPassword,
          quotaMb: Number(mbQuota) || 1024,
          ownerUserId: mbOwnerId || undefined,
        }),
      });
      setBanner(
        `Created mailbox ${res.mailbox.email} in Modoboa and encrypted IMAP credentials with AES-256-GCM.`,
      );
      setMbLocalPart("");
      setMbDisplayName("");
      setMbPassword("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create mailbox");
    } finally {
      setCreatingMb(false);
    }
  }

  async function handleToggleSuspend(mb: MailboxItem) {
    setError(null);
    setBanner(null);
    try {
      const nextActive = !mb.isActive;
      await apiFetch(`/api/mailboxes/${mb.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextActive }),
      });
      setMailboxes((prev) =>
        prev.map((m) => (m.id === mb.id ? { ...m, isActive: nextActive } : m)),
      );
      setBanner(
        `${nextActive ? "Activated" : "Suspended"} mailbox ${mb.email} in Modoboa & dashboard.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update mailbox");
    }
  }

  async function handleRotatePassword(mb: MailboxItem) {
    const newPassword = prompt(`Enter new IMAP/SMTP password for ${mb.email} (min 8 chars):`);
    if (!newPassword) return;
    setError(null);
    try {
      await apiFetch(`/api/mailboxes/${mb.id}`, {
        method: "PATCH",
        body: JSON.stringify({ password: newPassword }),
      });
      setMailboxes((prev) =>
        prev.map((m) => (m.id === mb.id ? { ...m, needsPasswordLink: false } : m))
      );
      setBanner(`Rotated Modoboa password & re-encrypted IMAP secret for ${mb.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rotate password");
    }
  }

  async function handleLinkPassword(mb: MailboxItem) {
    const existingPassword = prompt(
      `Enter existing IMAP/SMTP password for ${mb.email} to store encrypted in the dashboard vault (this will not change the Modoboa password):`
    );
    if (!existingPassword) return;
    setError(null);
    try {
      await apiFetch(`/api/mailboxes/${mb.id}`, {
        method: "PATCH",
        body: JSON.stringify({ password: existingPassword, linkOnly: true }),
      });
      setMailboxes((prev) =>
        prev.map((m) => (m.id === mb.id ? { ...m, needsPasswordLink: false } : m))
      );
      setBanner(`Linked encrypted IMAP/SMTP password for ${mb.email}. Webmail is now unlocked.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to link IMAP password");
    }
  }

  async function handleSyncMailboxes() {
    setSyncingMb(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{
        mailboxesSynced: number;
        mailboxesCreated: number;
        aliasesSynced: number;
      }>("/api/mailboxes/sync", {
        method: "POST",
      });
      setBanner(
        `Synced ${res.mailboxesSynced} mailbox(es) (${res.mailboxesCreated} new) and ${res.aliasesSynced} alias(es) from Modoboa.`
      );
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to sync mailboxes from Modoboa"
      );
    } finally {
      setSyncingMb(false);
    }
  }

  async function handleDeleteMailbox(mb: MailboxItem) {
    if (!confirm(`Permanently delete mailbox ${mb.email} from Modoboa and database?`)) return;
    setError(null);
    try {
      await apiFetch(`/api/mailboxes/${mb.id}`, { method: "DELETE" });
      setMailboxes((prev) => prev.filter((m) => m.id !== mb.id));
      setBanner(`Deleted mailbox ${mb.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete mailbox");
    }
  }

  async function handleCreateAlias(e: React.FormEvent) {
    e.preventDefault();
    setCreatingAl(true);
    setError(null);
    setBanner(null);
    try {
      const recipients = alRecipientsText
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      const res = await apiFetch<{ alias: AliasItem }>("/api/aliases", {
        method: "POST",
        body: JSON.stringify({
          domainId: alDomainId,
          localPart: alLocalPart.trim().toLowerCase(),
          recipients,
          enabled: true,
        }),
      });
      setBanner(`Created forwarding alias ${res.alias.address} in Modoboa.`);
      setAlLocalPart("");
      setAlRecipientsText("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create alias");
    } finally {
      setCreatingAl(false);
    }
  }

  async function handleToggleAlias(al: AliasItem) {
    setError(null);
    try {
      await apiFetch(`/api/aliases/${al.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !al.enabled }),
      });
      setAliases((prev) =>
        prev.map((a) => (a.id === al.id ? { ...a, enabled: !al.enabled } : a)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update alias");
    }
  }

  async function handleDeleteAlias(al: AliasItem) {
    if (!confirm(`Delete alias ${al.address}?`)) return;
    setError(null);
    try {
      await apiFetch(`/api/aliases/${al.id}`, { method: "DELETE" });
      setAliases((prev) => prev.filter((a) => a.id !== al.id));
      setBanner(`Deleted alias ${al.address}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete alias");
    }
  }

  return (
    <div className="p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Mailboxes & Forwarding Aliases
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Provision Modoboa mailboxes and aliases under verified domains with AES-256-GCM credential vaulting.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin ? (
            <button
              type="button"
              disabled={syncingMb}
              onClick={handleSyncMailboxes}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-indigo-700 shadow-2xs cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingMb ? "animate-spin" : ""}`} />
              {syncingMb ? "Syncing Modoboa..." : "Sync from Modoboa"}
            </button>
          ) : null}

          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setTab("mailboxes")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium cursor-pointer transition ${
                tab === "mailboxes"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              Mailboxes ({mailboxes.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("aliases")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium cursor-pointer transition ${
                tab === "aliases"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Forward className="h-3.5 w-3.5" />
              Aliases ({aliases.length})
            </button>
          </div>
        </div>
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

      {isAdmin && verifiedDomains.length === 0 && !loading ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 flex items-center justify-between gap-4">
          <span>
            No verified domains are available yet. Verify a domain in the DNS Setup Wizard before creating mailboxes or aliases.
          </span>
          <Link
            href="/"
            className="shrink-0 rounded-lg bg-amber-600 hover:bg-amber-500 px-3 py-1.5 font-medium text-white"
          >
            Go to Domains
          </Link>
        </div>
      ) : null}

      {tab === "mailboxes" ? (
        <>
          {isAdmin && verifiedDomains.length > 0 ? (
            <form
              onSubmit={handleCreateMailbox}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Plus className="h-4 w-4 text-indigo-600" />
                Create Mailbox (Modoboa Account + Encrypted IMAP Vault)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Local Part
                  </label>
                  <input
                    type="text"
                    required
                    value={mbLocalPart}
                    onChange={(e) => setMbLocalPart(e.target.value)}
                    placeholder="alice"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Verified Domain
                  </label>
                  <select
                    value={mbDomainId}
                    onChange={(e) => setMbDomainId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-mono focus:border-indigo-500 focus:outline-none"
                  >
                    {verifiedDomains.map((d) => (
                      <option key={d.id} value={d.id}>
                        @{d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={mbDisplayName}
                    onChange={(e) => setMbDisplayName(e.target.value)}
                    placeholder="Alice Rivera"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    IMAP / SMTP Password
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      required
                      minLength={8}
                      value={mbPassword}
                      onChange={(e) => setMbPassword(e.target.value)}
                      placeholder="Min 8 chars"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-indigo-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setMbPassword(generateClientPassword())}
                      title="Generate strong password"
                      className="rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 px-2.5 text-slate-600 cursor-pointer"
                    >
                      <Wand2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Quota (MB)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={102400}
                    value={mbQuota}
                    onChange={(e) => setMbQuota(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500">Assign Webmail Owner:</span>
                  <select
                    value={mbOwnerId}
                    onChange={(e) => setMbOwnerId(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="">Current Admin ({user.email})</option>
                    {dashboardUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={creatingMb}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-sm font-medium text-white cursor-pointer"
                >
                  {creatingMb ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Creating...
                    </>
                  ) : (
                    <>
                      <Plus className="h-4 w-4" /> Create Mailbox
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : null}

          <div className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Mailbox Address</th>
                    <th className="px-5 py-3">Display Name</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3">Quota</th>
                    <th className="px-5 py-3">Modoboa ID</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-slate-500">
                        Loading mailboxes...
                      </td>
                    </tr>
                  ) : mailboxes.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center text-slate-500">
                        No mailboxes provisioned yet.
                      </td>
                    </tr>
                  ) : (
                    mailboxes.map((mb) => (
                      <tr key={mb.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 font-mono font-semibold text-slate-900">
                          {mb.email}
                        </td>
                        <td className="px-5 py-3.5 text-slate-600">
                          {mb.displayName || "—"}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                mb.isActive
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-slate-200 text-slate-700"
                              }`}
                            >
                              {mb.isActive ? "Active" : "Suspended"}
                            </span>
                            {mb.needsPasswordLink ? (
                              <span
                                title="Imported from Modoboa without plaintext password — link password to enable Webmail"
                                className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800"
                              >
                                Needs Password Link
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-slate-600">{mb.quotaMb} MB</td>
                        <td className="px-5 py-3.5 font-mono text-slate-500">
                          {mb.modoboaAccountId ?? "—"}
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2 whitespace-nowrap">
                          {mb.isActive && !mb.needsPasswordLink ? (
                            <Link
                              href={`/webmail?mailboxId=${mb.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1.5 text-xs font-medium text-indigo-700"
                            >
                              <Mail className="h-3.5 w-3.5" /> Webmail
                            </Link>
                          ) : mb.isActive && mb.needsPasswordLink && isAdmin ? (
                            <button
                              type="button"
                              onClick={() => handleLinkPassword(mb)}
                              title="Store existing Modoboa IMAP/SMTP password encrypted in dashboard vault"
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 text-xs font-medium text-amber-800 cursor-pointer"
                            >
                              <KeyRound className="h-3.5 w-3.5" /> Link Password
                            </button>
                          ) : mb.isActive && mb.needsPasswordLink ? (
                            <span className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-500">
                              Awaiting Link
                            </span>
                          ) : null}
                          {isAdmin ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleSuspend(mb)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                              >
                                {mb.isActive ? (
                                  <>
                                    <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                                    Suspend
                                  </>
                                ) : (
                                  <>
                                    <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                                    Activate
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotatePassword(mb)}
                                title="Rotate password"
                                className="inline-flex items-center rounded-lg border border-slate-300 bg-white hover:bg-slate-50 p-1.5 text-slate-600 cursor-pointer"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteMailbox(mb)}
                                title="Delete mailbox"
                                className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 p-1.5 text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        <>
          {isAdmin && verifiedDomains.length > 0 ? (
            <form
              onSubmit={handleCreateAlias}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Plus className="h-4 w-4 text-indigo-600" />
                Create Forwarding Alias (Modoboa Aliases API)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Alias Local Part
                  </label>
                  <input
                    type="text"
                    required
                    value={alLocalPart}
                    onChange={(e) => setAlLocalPart(e.target.value)}
                    placeholder="support"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Verified Domain
                  </label>
                  <select
                    value={alDomainId}
                    onChange={(e) => setAlDomainId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white font-mono focus:border-indigo-500 focus:outline-none"
                  >
                    {verifiedDomains.map((d) => (
                      <option key={d.id} value={d.id}>
                        @{d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-5">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Destination Recipients (comma-separated)
                  </label>
                  <input
                    type="text"
                    required
                    value={alRecipientsText}
                    onChange={(e) => setAlRecipientsText(e.target.value)}
                    placeholder="alice@acme.io, bob@acme.io"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-2">
                  <button
                    type="submit"
                    disabled={creatingAl}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-sm font-medium text-white cursor-pointer"
                  >
                    {creatingAl ? "Saving..." : "Create Alias"}
                  </button>
                </div>
              </div>
            </form>
          ) : null}

          <div className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Alias Address</th>
                    <th className="px-5 py-3">Forwards To</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3">Modoboa ID</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {aliases.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-10 text-center text-slate-500">
                        No aliases configured yet.
                      </td>
                    </tr>
                  ) : (
                    aliases.map((al) => (
                      <tr key={al.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 font-mono font-semibold text-slate-900">
                          {al.address}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-slate-600">
                          {al.recipients.join(", ")}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                              al.enabled
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-slate-200 text-slate-700"
                            }`}
                          >
                            {al.enabled ? "Enabled" : "Disabled"}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-slate-500">
                          {al.modoboaAliasId ?? "—"}
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2 whitespace-nowrap">
                          {isAdmin ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleAlias(al)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                              >
                                {al.enabled ? "Disable" : "Enable"}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteAlias(al)}
                                className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 p-1.5 text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
