"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  Copy,
  Check,
  RefreshCw,
  X,
  AlertTriangle,
  FileCode2,
  KeyRound,
  Loader2,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { DnsRecordItem, DomainItem } from "@/lib/types";

interface DnsWizardModalProps {
  domain: DomainItem;
  isAdmin: boolean;
  onClose: () => void;
  onUpdated: (domain: DomainItem) => void;
}

export function DnsWizardModal({
  domain,
  isAdmin,
  onClose,
  onUpdated,
}: DnsWizardModalProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [registeringSes, setRegisteringSes] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // Fallback ignored if clipboard unavailable
    }
  }

  async function copyBindZone() {
    const lines = domain.dnsRecords.map((rec) => {
      if (rec.type === "MX") {
        return `${rec.fqdn}. ${rec.ttl} IN MX ${rec.priority ?? 10} ${rec.value}.`;
      }
      if (rec.type === "CNAME") {
        return `${rec.fqdn}. ${rec.ttl} IN CNAME ${rec.value}.`;
      }
      return `${rec.fqdn}. ${rec.ttl} IN TXT "${rec.value}"`;
    });
    await copyText("bind-zone", lines.join("\n"));
  }

  async function handleVerify() {
    setVerifying(true);
    setErrors([]);
    try {
      const res = await apiFetch<{
        domain: DomainItem;
        dnsRecords: DnsRecordItem[];
        verification: {
          status: string;
          modoboaVerified: boolean;
          sesVerified: boolean;
          dkimStatus: string;
          errors: string[];
        };
      }>(`/api/domains/${domain.id}/verify`, {
        method: "POST",
      });

      setErrors(res.verification.errors ?? []);
      onUpdated({
        ...res.domain,
        dnsRecords: res.dnsRecords,
      });
    } catch (err) {
      setErrors([err instanceof Error ? err.message : "DNS verification failed"]);
    } finally {
      setVerifying(false);
    }
  }

  async function handleRegisterSes() {
    setRegisteringSes(true);
    setErrors([]);
    try {
      const res = await apiFetch<{
        domain: DomainItem;
        dnsRecords: DnsRecordItem[];
      }>(`/api/domains/${domain.id}/ses`, {
        method: "POST",
      });
      onUpdated({
        ...res.domain,
        dnsRecords: res.dnsRecords,
      });
    } catch (err) {
      setErrors([
        err instanceof Error
          ? err.message
          : "Failed to register domain in AWS SES",
      ]);
    } finally {
      setRegisteringSes(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-semibold text-slate-900">
                Unified DNS Setup Wizard —{" "}
                <span className="font-mono text-indigo-600">{domain.name}</span>
              </h2>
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
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure all MX, combined SPF, AWS SES Easy DKIM CNAMEs, and DMARC records at your DNS provider.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div
              className={`rounded-xl border p-4 ${
                domain.modoboaVerified
                  ? "border-emerald-200 bg-emerald-50/70"
                  : "border-amber-200 bg-amber-50/60"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  1. Modoboa Inbound DNS
                </span>
                {domain.modoboaVerified ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" /> Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                    <Clock className="h-4 w-4" /> Pending
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 mt-1.5">
                Validates MX ({domain.mxHost}), SPF, and DMARC via Modoboa REST API v2.
              </p>
            </div>

            <div
              className={`rounded-xl border p-4 ${
                domain.sesVerified
                  ? "border-emerald-200 bg-emerald-50/70"
                  : "border-amber-200 bg-amber-50/60"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  2. AWS SES Easy DKIM
                </span>
                {domain.sesVerified ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" /> DKIM {domain.dkimStatus}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                    <Clock className="h-4 w-4" /> DKIM {domain.dkimStatus}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 mt-1.5">
                Checks <code className="font-mono text-[11px]">GetEmailIdentity</code> until{" "}
                <code className="font-mono text-[11px]">DkimAttributes.Status === SUCCESS</code>.
              </p>
              {domain.dkimTokens.length === 0 ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white/80 px-2.5 py-2 text-[11px] text-amber-800">
                  <span>Imported from Modoboa — not yet registered in AWS SES.</span>
                  {isAdmin ? (
                    <button
                      type="button"
                      disabled={registeringSes}
                      onClick={handleRegisterSes}
                      className="inline-flex items-center gap-1 rounded-md bg-amber-600 hover:bg-amber-500 disabled:opacity-60 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      {registeringSes ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <KeyRound className="h-3 w-3" />
                      )}
                      {registeringSes ? "Registering..." : "Register in AWS SES"}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {errors.length > 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Verification Diagnostics
              </div>
              <ul className="list-disc pl-5 space-y-0.5">
                {errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="text-xs text-slate-600">
              Add all <strong>{domain.dnsRecords.length}</strong> DNS records below. Domain becomes{" "}
              <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">VERIFIED</code> only when both Modoboa and AWS SES pass.
            </div>
            <button
              type="button"
              onClick={copyBindZone}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
            >
              {copiedId === "bind-zone" ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <FileCode2 className="h-3.5 w-3.5 text-slate-500" />
              )}
              {copiedId === "bind-zone" ? "Copied BIND Zone!" : "Copy All (BIND Zone)"}
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100/80 text-slate-600 uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="px-3.5 py-2.5">Purpose</th>
                  <th className="px-3.5 py-2.5">Type</th>
                  <th className="px-3.5 py-2.5">Host / Name</th>
                  <th className="px-3.5 py-2.5">Priority</th>
                  <th className="px-3.5 py-2.5">Value / Target</th>
                  <th className="px-3.5 py-2.5 text-right">Copy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {domain.dnsRecords.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-3 font-medium text-slate-800 whitespace-nowrap">
                      {rec.purpose}
                    </td>
                    <td className="px-3.5 py-3">
                      <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                        {rec.type}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 font-mono text-[11px] text-slate-700">
                      <div className="flex items-center gap-1.5">
                        <span className="max-w-[180px] truncate" title={rec.fqdn}>
                          {rec.host}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText(`${rec.id}-host`, rec.host)}
                          title={`Copy host (${rec.fqdn})`}
                          className="text-slate-400 hover:text-indigo-600 cursor-pointer"
                        >
                          {copiedId === `${rec.id}-host` ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-3.5 py-3 font-mono text-slate-600">
                      {rec.priority ?? "—"}
                    </td>
                    <td className="px-3.5 py-3 font-mono text-[11px] text-slate-800 break-all max-w-xs">
                      {rec.value}
                    </td>
                    <td className="px-3.5 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => copyText(`${rec.id}-val`, rec.value)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700 cursor-pointer"
                      >
                        {copiedId === `${rec.id}-val` ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" /> Copy Value
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-slate-200 bg-slate-50">
          <div className="text-xs text-slate-500">
            Last checked:{" "}
            {domain.lastCheckedAt
              ? new Date(domain.lastCheckedAt).toLocaleString()
              : "Never"}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Close
            </button>
            {isAdmin && domain.dkimTokens.length === 0 ? (
              <button
                type="button"
                disabled={registeringSes}
                onClick={handleRegisterSes}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-amber-800 cursor-pointer"
              >
                {registeringSes ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                {registeringSes ? "Registering SES..." : "Register in AWS SES"}
              </button>
            ) : null}
            {isAdmin ? (
              <button
                type="button"
                disabled={verifying}
                onClick={handleVerify}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white shadow-sm cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${verifying ? "animate-spin" : ""}`}
                />
                {verifying ? "Checking Modoboa & SES..." : "Verify Domain"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
