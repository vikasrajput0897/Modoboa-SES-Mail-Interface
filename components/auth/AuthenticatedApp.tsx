"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import type { SessionUser } from "@/lib/types";
import { AuthScreen } from "./AuthScreen";
import { AppShell } from "../layout/AppShell";

interface AuthMeResponse {
  user: SessionUser | null;
  needsBootstrap: boolean;
  config: {
    sendMode: "postfix_relay" | "ses_direct";
    mxHost: string;
  };
}

interface AuthenticatedAppProps {
  children: (ctx: {
    user: SessionUser;
    sendMode: "postfix_relay" | "ses_direct";
    mxHost: string;
  }) => React.ReactNode;
}

export function AuthenticatedApp({ children }: AuthenticatedAppProps) {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [sendMode, setSendMode] = useState<"postfix_relay" | "ses_direct">("postfix_relay");
  const [mxHost, setMxHost] = useState("mail.example.com");
  const [error, setError] = useState<string | null>(null);

  async function loadSession() {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<AuthMeResponse>("/api/auth/me");
      setUser(data.user);
      setNeedsBootstrap(data.needsBootstrap);
      setSendMode(data.config.sendMode);
      setMxHost(data.config.mxHost);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load session");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await apiFetch<AuthMeResponse>("/api/auth/me");
        if (!active) return;
        setUser(data.user);
        setNeedsBootstrap(data.needsBootstrap);
        setSendMode(data.config.sendMode);
        setMxHost(data.config.mxHost);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load session");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
          <span>Loading Modoboa & SES Control Plane...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 px-4">
        <div className="max-w-md rounded-xl border border-rose-500/30 bg-slate-900 p-6 text-center text-slate-200 space-y-3">
          <h2 className="text-base font-semibold text-rose-300">
            Service Unavailable
          </h2>
          <p className="text-xs text-slate-400">{error}</p>
          <button
            type="button"
            onClick={() => void loadSession()}
            className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        needsBootstrap={needsBootstrap}
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setNeedsBootstrap(false);
        }}
      />
    );
  }

  return (
    <AppShell
      user={user}
      sendMode={sendMode}
      mxHost={mxHost}
      onLogout={() => {
        setUser(null);
      }}
    >
      {children({ user, sendMode, mxHost })}
    </AppShell>
  );
}
