"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Globe,
  Plus,
  CheckCircle2,
  Clock,
  AlertCircle,
  RefreshCw,
  Trash2,
  Settings2,
  ShieldCheck,
  Loader2,
  Activity,
  KeyRound,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { DomainItem, SessionUser } from "@/lib/types";
import { DnsWizardModal } from "./DnsWizardModal";

interface DomainsManagerProps {
  user: SessionUser;
  sendMode: "postfix_relay" | "ses_direct";
  mxHost: string;
}

export function DomainsManager({ user, sendMode, mxHost }: DomainsManagerProps) {
  const [domains, setDomains] = useState<DomainItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newDomain, setNewDomain] = useState("");
  const [quotaMb, setQuotaMb] = useState("1024");
  const [dmarcPolicy, setDmarcPolicy] = useState<"quarantine" | "reject" | "none">("quarantine");
  const [creating, setCreating] = useState(false);

  const [wizardDomain, setWizardDomain] = useState<DomainItem | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [syncingModoboa, setSyncingModoboa] = useState(false);
  const [registeringSesId, setRegisteringSesId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const isAdmin = user.role === "ADMIN";

  const loadDomains = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ domains: DomainItem[] }>("/api/domains");
      setDomains(res.domains);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load domains");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch<{ domains: DomainItem[] }>("/api/domains");
        if (!active) return;
        setDomains(res.domains);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load domains");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function handleCreateDomain(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setBanner(null);

    try {
      const res = await apiFetch<{ domain: DomainItem; dnsRecords: DomainItem["dnsRecords"] }>(
        "/api/domains",
        {
          method: "POST",
          body: JSON.stringify({
            name: newDomain.trim().toLowerCase(),
            defaultMailboxQuotaMb: Number(quotaMb) || 1024,
            dmarcPolicy,
          }),
        },
      );

      const enriched: DomainItem = {
        ...res.domain,
        mailboxCount: 0,
        aliasCount: 0,
        dnsRecords: res.dnsRecords,
      };
      setDomains((prev) => [enriched, ...prev]);
      setNewDomain("");
      setWizardDomain(enriched);
      setBanner(`Provisioned ${enriched.name} in Modoboa & AWS SES (status: PENDING_DNS).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Domain provisioning failed");
    } finally {
      setCreating(false);
    }
  }

  async function handleQuickVerify(domain: DomainItem) {
    setVerifyingId(domain.id);
    setError(null);
    try {
      const res = await apiFetch<{
        domain: DomainItem;
        dnsRecords: DomainItem["dnsRecords"];
        verification: { status: string; modoboaVerified: boolean; sesVerified: boolean; errors: string[] };
      }>(`/api/domains/${domain.id}/verify`, { method: "POST" });

      const updated: DomainItem = {
        ...domain,
        ...res.domain,
        dnsRecords: res.dnsRecords,
      };
      setDomains((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      if (res.verification.status === "VERIFIED") {
        setBanner(`Domain ${updated.name} is now VERIFIED on both Modoboa and AWS SES.`);
      } else {
        setWizardDomain(updated);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification request failed");
    } finally {
      setVerifyingId(null);
    }
  }

  async function handlePollDueJobs() {
    setPolling(true);
    setError(null);
    try {
      const res = await apiFetch<{ processed: number }>("/api/domains/poll", {
        method: "POST",
      });
      setBanner(`Background DNS poll processed ${res.processed} queued domain(s).`);
      await loadDomains();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run DNS poll");
    } finally {
      setPolling(false);
    }
  }

  async function handleSyncModoboa() {
    setSyncingModoboa(true);
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{
        synced: number;
        created: number;
        updated: number;
        awsConfigured: boolean;
        errors: Array<string | { domain: string; message: string }>;
        domains: DomainItem[];
      }>("/api/domains/sync", {
        method: "POST",
        body: JSON.stringify({ registerMissingInSes: false }),
      });
      setDomains(res.domains);
      const awsNote = res.awsConfigured
        ? "AWS SES DKIM status checked."
        : "Add AWS SES credentials in .env to generate DKIM CNAMEs.";
      setBanner(
        `Synced ${res.synced} domain(s) from Modoboa (${res.created} imported, ${res.updated} updated). ${awsNote}`
      );
      if (res.errors.length > 0) {
        setError(
          res.errors
            .slice(0, 3)
            .map((e) => (typeof e === "string" ? e : `${e.domain}: ${e.message}`))
            .join(" | "),
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to sync domains from Modoboa"
      );
    } finally {
      setSyncingModoboa(false);
    }
  }

  async function handleRegisterSes(domain: DomainItem) {
    setRegisteringSesId(domain.id);
    setError(null);
    setBanner(null);
    try {
      const res = await apiFetch<{
        domain: DomainItem;
        dnsRecords: DomainItem["dnsRecords"];
      }>(`/api/domains/${domain.id}/ses`, {
        method: "POST",
      });
      const updatedDomain: DomainItem = {
        ...res.domain,
        dnsRecords: res.dnsRecords,
      };
      setDomains((prev) =>
        prev.map((d) => (d.id === domain.id ? updatedDomain : d))
      );
      setBanner(
        `Registered ${domain.name} in AWS SES v2 and fetched DKIM CNAME tokens.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to register domain in AWS SES"
      );
    } finally {
      setRegisteringSesId(null);
    }
  }

  async function handleDeleteDomain(domain: DomainItem) {
    if (!confirm(`Delete domain "${domain.name}" from Modoboa, AWS SES, and dashboard DB?`)) {
      return;
    }
    setError(null);
    try {
      await apiFetch(`/api/domains/${domain.id}`, { method: "DELETE" });
      setDomains((prev) => prev.filter((d) => d.id !== domain.id));
      setBanner(`Removed domain ${domain.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete domain");
    }
  }

  const verifiedCount = domains.filter((d) => d.status === "VERIFIED").length;
  const pendingCount = domains.filter((d) => d.status === "PENDING_DNS").length;
  const totalMailboxes = domains.reduce((acc, d) => acc + (d.mailboxCount ?? 0), 0);

  return (
    <div className="p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Domain Provisioning & DNS Control
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Dual-sync inbound Modoboa domains and outbound AWS SES Easy DKIM identities.
          </p>
        </div>
        {isAdmin ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingModoboa}
              onClick={handleSyncModoboa}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-indigo-700 shadow-xs cursor-pointer"
            >
              <RefreshCw
                className={`h-4 w-4 ${syncingModoboa ? "animate-spin" : ""}`}
              />
              {syncingModoboa ? "Syncing Modoboa..." : "Sync from Modoboa"}
            </button>
            <button
              type="button"
              disabled={polling}
              onClick={handlePollDueJobs}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 shadow-xs cursor-pointer"
            >
              <Activity className={`h-4 w-4 text-indigo-600 ${polling ? "animate-pulse" : ""}`} />
              {polling ? "Polling Redis Queue..." : "Poll Pending DNS Queue"}
            </button>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Total Domains</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{domains.length}</div>
          <div className="text-[11px] text-slate-400 mt-1">Synced Modoboa + SES</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Verified Domains</div>
          <div className="text-2xl font-bold text-emerald-600 mt-1">{verifiedCount}</div>
          <div className="text-[11px] text-slate-400 mt-1">Ready for mailboxes & sending</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Pending DNS</div>
          <div className="text-2xl font-bold text-amber-600 mt-1">{pendingCount}</div>
          <div className="text-[11px] text-slate-400 mt-1">Awaiting MX / SPF / DKIM</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Mailboxes · Relay</div>
          <div className="text-2xl font-bold text-indigo-600 mt-1">{totalMailboxes}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-1 truncate">
            {sendMode} · {mxHost}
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

      {isAdmin ? (
        <form
          onSubmit={handleCreateDomain}
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <Plus className="h-4 w-4 text-indigo-600" />
            Provision New Domain (Modoboa + AWS SES v2)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Domain Name
              </label>
              <input
                type="text"
                required
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
                placeholder="acme.io"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Default Quota (MB)
              </label>
              <input
                type="number"
                min={10}
                max={102400}
                value={quotaMb}
                onChange={(e) => setQuotaMb(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                DMARC Policy
              </label>
              <select
                value={dmarcPolicy}
                onChange={(e) =>
                  setDmarcPolicy(e.target.value as "quarantine" | "reject" | "none")
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="quarantine">p=quarantine</option>
                <option value="reject">p=reject</option>
                <option value="none">p=none</option>
              </select>
            </div>
            <div className="md:col-span-3">
              <button
                type="submit"
                disabled={creating}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-sm font-medium text-white shadow-xs cursor-pointer"
              >
                {creating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Provisioning...
                  </>
                ) : (
                  <>
                    <Globe className="h-4 w-4" /> Provision Domain
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      ) : null}

      <div className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-800">
            Provisioned Domains
          </h2>
          <button
            type="button"
            onClick={() => void loadDomains()}
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Loading domains...
          </div>
        ) : domains.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Globe className="h-8 w-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-700">
              No domains provisioned yet
            </div>
            <p className="text-xs text-slate-500">
              Add a domain above to create it in Modoboa and generate AWS SES Easy DKIM DNS records.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[11px] border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Domain</th>
                  <th className="px-5 py-3">Overall Status</th>
                  <th className="px-5 py-3">Modoboa DNS</th>
                  <th className="px-5 py-3">AWS SES DKIM</th>
                  <th className="px-5 py-3">Mailboxes / Aliases</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {domains.map((domain) => (
                  <tr key={domain.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-mono font-semibold text-sm text-slate-900">
                        {domain.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Modoboa ID: {domain.modoboaId ?? "—"} · MX: {domain.mxHost}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          domain.status === "VERIFIED"
                            ? "bg-emerald-100 text-emerald-800"
                            : domain.status === "FAILED"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {domain.status === "VERIFIED" ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <Clock className="h-3.5 w-3.5" />
                        )}
                        {domain.status}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          domain.modoboaVerified ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        {domain.modoboaVerified ? "Passed" : "Pending"}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium ${
                          domain.sesVerified ? "text-emerald-700" : "text-amber-700"
                        }`}
                      >
                        {domain.dkimStatus}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-slate-600">
                      {domain.mailboxCount ?? 0} mailboxes · {domain.aliasCount ?? 0} aliases
                    </td>
                    <td className="px-5 py-3.5 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setWizardDomain(domain)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                      >
                        <Settings2 className="h-3.5 w-3.5 text-indigo-600" />
                        DNS Setup
                      </button>
                      {isAdmin ? (
                        <>
                          {domain.dkimTokens.length === 0 ? (
                            <button
                              type="button"
                              disabled={registeringSesId === domain.id}
                              onClick={() => handleRegisterSes(domain)}
                              title="Register domain in AWS SES v2 to generate DKIM CNAME tokens"
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 px-2.5 py-1.5 text-xs font-medium text-amber-800 cursor-pointer"
                            >
                              {registeringSesId === domain.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <KeyRound className="h-3.5 w-3.5" />
                              )}
                              Register SES
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={verifyingId === domain.id}
                            onClick={() => handleQuickVerify(domain)}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                verifyingId === domain.id ? "animate-spin" : ""
                              }`}
                            />
                            Verify Domain
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteDomain(domain)}
                            title="Delete domain"
                            className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 p-1.5 text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {wizardDomain ? (
        <DnsWizardModal
          domain={wizardDomain}
          isAdmin={isAdmin}
          onClose={() => setWizardDomain(null)}
          onUpdated={(updated) => {
            setWizardDomain(updated);
            setDomains((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
          }}
        />
      ) : null}
    </div>
  );
}
