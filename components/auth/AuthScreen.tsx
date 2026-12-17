"use client";

import { useState } from "react";
import { ShieldCheck, Mail, Lock, UserPlus, LogIn, AlertCircle } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { SessionUser } from "@/lib/types";

interface AuthScreenProps {
  needsBootstrap: boolean;
  onAuthenticated: (user: SessionUser) => void;
}

const INPUT_CLASS =
  "w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 autofill:shadow-[inset_0_0_0_1000px_#020617] autofill:[-webkit-text-fill-color:#ffffff]";

export function AuthScreen({ needsBootstrap, onAuthenticated }: AuthScreenProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBootstrapMode = needsBootstrap;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const endpoint = isBootstrapMode ? "/api/auth/register" : "/api/auth/login";
      const payload = isBootstrapMode
        ? { name, email, password }
        : { email, password };

      const res = await apiFetch<{ user: SessionUser }>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl backdrop-blur">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
            <Mail className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white">
              Modoboa & SES Control Plane
            </h1>
            <p className="text-xs text-slate-400">
              Domain Provisioning · Mailbox Ops · Webmail
            </p>
          </div>
        </div>

        {isBootstrapMode ? (
          <div className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
            <div className="flex items-center gap-2 font-medium text-emerald-300 mb-1">
              <ShieldCheck className="h-4 w-4" />
              First-Time Setup Required
            </div>
            Create the initial administrator account to unlock domain provisioning,
            Modoboa sync, and webmail access.
          </div>
        ) : null}

        {error ? (
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{error}</span>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          {isBootstrapMode ? (
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Administrator Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Platform Admin"
                className={INPUT_CLASS}
              />
            </div>
          ) : null}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourdomain.com"
              className={INPUT_CLASS}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="password"
                required
                minLength={isBootstrapMode ? 10 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  isBootstrapMode ? "At least 10 characters" : "Enter password"
                }
                className={`${INPUT_CLASS} pl-9`}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-white transition cursor-pointer"
          >
            {isBootstrapMode ? (
              <UserPlus className="h-4 w-4" />
            ) : (
              <LogIn className="h-4 w-4" />
            )}
            {loading
              ? "Authenticating..."
              : isBootstrapMode
                ? "Create Admin & Continue"
                : "Sign In"}
          </button>
        </form>

        {!isBootstrapMode ? (
          <div className="mt-5 pt-4 border-t border-slate-800 text-center text-xs text-slate-400">
            Sign in with your administrator account or any active Modoboa mailbox email &amp; password.
          </div>
        ) : null}
      </div>
    </div>
  );
}
