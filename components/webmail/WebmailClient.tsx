"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Inbox,
  Send,
  FileText,
  Trash2,
  ShieldAlert,
  Folder,
  Search,
  RefreshCw,
  Paperclip,
  Star,
  MailOpen,
  Mail,
  Reply,
  ReplyAll,
  Forward,
  Download,
  ImageOff,
  Eye,
  ChevronLeft,
  ChevronRight,
  PenSquare,
  AlertCircle,
  CheckCircle2,
  Loader2,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/client-api";
import type {
  FolderItem,
  MailboxItem,
  MessageDetailItem,
  MessageSummaryItem,
} from "@/lib/types";
import { ComposeModal, type ComposeMode } from "./ComposeModal";

const DEFAULT_FOLDERS: Array<{
  key: string;
  label: string;
  canonical: FolderItem["canonical"];
}> = [
  { key: "INBOX", label: "Inbox", canonical: "INBOX" },
  { key: "Sent", label: "Sent", canonical: "Sent" },
  { key: "Drafts", label: "Drafts", canonical: "Drafts" },
  { key: "Trash", label: "Trash", canonical: "Trash" },
  { key: "Spam", label: "Spam", canonical: "Spam" },
];

function FolderIcon({ canonical }: { canonical: FolderItem["canonical"] }) {
  switch (canonical) {
    case "INBOX":
      return <Inbox className="h-4 w-4" />;
    case "Sent":
      return <Send className="h-4 w-4" />;
    case "Drafts":
      return <FileText className="h-4 w-4" />;
    case "Trash":
      return <Trash2 className="h-4 w-4" />;
    case "Spam":
      return <ShieldAlert className="h-4 w-4" />;
    default:
      return <Folder className="h-4 w-4" />;
  }
}

export function WebmailClient({
  sendMode,
}: {
  sendMode: "postfix_relay" | "ses_direct";
}) {
  const searchParams = useSearchParams();
  const initialMailboxId = searchParams.get("mailboxId") ?? "";

  const [mailboxes, setMailboxes] = useState<MailboxItem[]>([]);
  const [selectedMailboxId, setSelectedMailboxId] = useState(initialMailboxId);
  const [loadingMailboxes, setLoadingMailboxes] = useState(true);

  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [activeFolder, setActiveFolder] = useState("INBOX");

  const [searchInput, setSearchInput] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [totalMessages, setTotalMessages] = useState(0);
  const [messages, setMessages] = useState<MessageSummaryItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);

  const [selectedUid, setSelectedUid] = useState<number | null>(null);
  const [messageDetail, setMessageDetail] = useState<MessageDetailItem | null>(null);
  const [loadingMessage, setLoadingMessage] = useState(false);
  const [allowRemoteImages, setAllowRemoteImages] = useState(false);
  const [viewPlainText, setViewPlainText] = useState(false);

  const [composeState, setComposeState] = useState<{
    open: boolean;
    mode: ComposeMode;
  }>({ open: false, mode: "new" });

  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const activeMailbox = useMemo(
    () => mailboxes.find((m) => m.id === selectedMailboxId) ?? null,
    [mailboxes, selectedMailboxId],
  );

  useEffect(() => {
    async function loadBoxes() {
      setLoadingMailboxes(true);
      try {
        const res = await apiFetch<{ mailboxes: MailboxItem[] }>("/api/mailboxes");
        const activeBoxes = res.mailboxes.filter((m) => m.isActive);
        setMailboxes(activeBoxes);
        if (activeBoxes.length > 0) {
          const preferred =
            activeBoxes.find((m) => !m.needsPasswordLink) ?? activeBoxes[0];
          setSelectedMailboxId((curr) =>
            curr && activeBoxes.some((m) => m.id === curr) ? curr : preferred.id,
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load mailboxes");
      } finally {
        setLoadingMailboxes(false);
      }
    }
    void loadBoxes();
  }, []);

  const loadFoldersAndMessages = useCallback(async () => {
    if (!selectedMailboxId || activeMailbox?.needsPasswordLink) {
      setFolders([]);
      setMessages([]);
      setTotalMessages(0);
      return;
    }
    setLoadingList(true);
    setError(null);
    try {
      const [folderRes, msgRes] = await Promise.all([
        apiFetch<{ folders: FolderItem[] }>(
          `/api/mail/folders?mailboxId=${encodeURIComponent(selectedMailboxId)}`,
        ),
        apiFetch<{
          folder: string;
          page: number;
          pageSize: number;
          total: number;
          messages: MessageSummaryItem[];
        }>(
          `/api/mail/messages?mailboxId=${encodeURIComponent(selectedMailboxId)}&folder=${encodeURIComponent(activeFolder)}&page=${page}&pageSize=${pageSize}&search=${encodeURIComponent(activeSearch)}`,
        ),
      ]);
      setFolders(folderRes.folders);
      setMessages(msgRes.messages);
      setTotalMessages(msgRes.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync IMAP mailbox");
      setMessages([]);
    } finally {
      setLoadingList(false);
    }
  }, [selectedMailboxId, activeMailbox?.needsPasswordLink, activeFolder, page, activeSearch]);

  useEffect(() => {
    if (!selectedMailboxId || activeMailbox?.needsPasswordLink) return;
    let active = true;
    (async () => {
      try {
        const [folderRes, msgRes] = await Promise.all([
          apiFetch<{ folders: FolderItem[] }>(
            `/api/mail/folders?mailboxId=${encodeURIComponent(selectedMailboxId)}`,
          ),
          apiFetch<{
            folder: string;
            page: number;
            pageSize: number;
            total: number;
            messages: MessageSummaryItem[];
          }>(
            `/api/mail/messages?mailboxId=${encodeURIComponent(selectedMailboxId)}&folder=${encodeURIComponent(activeFolder)}&page=${page}&pageSize=${pageSize}&search=${encodeURIComponent(activeSearch)}`,
          ),
        ]);
        if (!active) return;
        setFolders(folderRes.folders);
        setMessages(msgRes.messages);
        setTotalMessages(msgRes.total);
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to sync IMAP mailbox");
        setMessages([]);
      } finally {
        if (active) setLoadingList(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedMailboxId, activeMailbox?.needsPasswordLink, activeFolder, page, activeSearch]);

  const fetchMessageDetail = useCallback(
    async (uid: number, loadImages: boolean) => {
      if (!selectedMailboxId) return;
      setLoadingMessage(true);
      setError(null);
      try {
        const res = await apiFetch<{ message: MessageDetailItem }>(
          `/api/mail/messages/${uid}?mailboxId=${encodeURIComponent(selectedMailboxId)}&folder=${encodeURIComponent(activeFolder)}&allowRemoteImages=${loadImages}&markSeen=true`,
        );
        setMessageDetail(res.message);
        setMessages((prev) =>
          prev.map((m) => (m.uid === uid ? { ...m, seen: true } : m)),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load message");
      } finally {
        setLoadingMessage(false);
      }
    },
    [selectedMailboxId, activeFolder],
  );

  function handleSelectMessage(msg: MessageSummaryItem) {
    setSelectedUid(msg.uid);
    setAllowRemoteImages(false);
    setViewPlainText(false);
    void fetchMessageDetail(msg.uid, false);
  }

  async function handleToggleSeen(uid: number, nextSeen: boolean) {
    if (!selectedMailboxId) return;
    try {
      await apiFetch(`/api/mail/messages/${uid}`, {
        method: "PATCH",
        body: JSON.stringify({
          mailboxId: selectedMailboxId,
          folder: activeFolder,
          seen: nextSeen,
        }),
      });
      setMessages((prev) =>
        prev.map((m) => (m.uid === uid ? { ...m, seen: nextSeen } : m)),
      );
      if (messageDetail?.uid === uid) {
        setMessageDetail({ ...messageDetail, seen: nextSeen });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update flag");
    }
  }

  async function handleToggleFlagged(uid: number, nextFlagged: boolean) {
    if (!selectedMailboxId) return;
    try {
      await apiFetch(`/api/mail/messages/${uid}`, {
        method: "PATCH",
        body: JSON.stringify({
          mailboxId: selectedMailboxId,
          folder: activeFolder,
          flagged: nextFlagged,
        }),
      });
      setMessages((prev) =>
        prev.map((m) => (m.uid === uid ? { ...m, flagged: nextFlagged } : m)),
      );
      if (messageDetail?.uid === uid) {
        setMessageDetail({ ...messageDetail, flagged: nextFlagged });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update star flag");
    }
  }

  async function handleDeleteMessage(uid: number) {
    if (!selectedMailboxId) return;
    try {
      await apiFetch(
        `/api/mail/messages/${uid}?mailboxId=${encodeURIComponent(selectedMailboxId)}&folder=${encodeURIComponent(activeFolder)}`,
        { method: "DELETE" },
      );
      setMessages((prev) => prev.filter((m) => m.uid !== uid));
      if (selectedUid === uid) {
        setSelectedUid(null);
        setMessageDetail(null);
      }
      setToast("Message moved/deleted.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete message");
    }
  }

  const sidebarFolders = useMemo(() => {
    const byCanonical = new Map<string, FolderItem>();
    for (const f of folders) {
      if (!byCanonical.has(f.canonical)) {
        byCanonical.set(f.canonical, f);
      }
    }
    return DEFAULT_FOLDERS.map((def) => {
      const matched = byCanonical.get(def.canonical);
      return {
        label: def.label,
        path: matched?.path ?? def.key,
        canonical: def.canonical,
        unseen: matched?.unseenMessages ?? 0,
      };
    });
  }, [folders]);

  const iframeSrcDoc = useMemo(() => {
    if (!messageDetail) return "";
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; padding: 16px; font-family: system-ui, -apple-system, sans-serif; font-size: 14px; line-height: 1.55; color: #0f172a; word-break: break-word; }
  img[data-image-blocked="true"] { display: inline-block; padding: 4px 8px; border: 1px dashed #cbd5e1; border-radius: 6px; background: #f8fafc; color: #64748b; font-size: 11px; }
  a { color: #4f46e5; }
  pre { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 13px; }
</style>
</head>
<body>${messageDetail.sanitizedHtml}</body>
</html>`;
  }, [messageDetail]);

  if (loadingMailboxes) {
    return (
      <div className="flex-1 flex items-center justify-center p-12 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin mr-2 text-indigo-600" />
        Loading mailboxes...
      </div>
    );
  }

  if (mailboxes.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-3 shadow-2xs">
          <Mail className="h-10 w-10 text-slate-300 mx-auto" />
          <h2 className="text-base font-semibold text-slate-900">
            No Active Mailboxes Found
          </h2>
          <p className="text-xs text-slate-500">
            Verify a domain and create an active mailbox before launching the Webmail Client.
          </p>
          <Link
            href="/mailboxes"
            className="inline-flex items-center rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-medium text-white"
          >
            Manage Mailboxes
          </Link>
        </div>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(totalMessages / pageSize));

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-slate-200 bg-white shrink-0">
        <div className="flex items-center gap-3">
          <select
            value={selectedMailboxId}
            onChange={(e) => {
              setSelectedMailboxId(e.target.value);
              setFolders([]);
              setMessages([]);
              setTotalMessages(0);
              setError(null);
              setSelectedUid(null);
              setMessageDetail(null);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
          >
            {mailboxes.map((mb) => (
              <option key={mb.id} value={mb.id}>
                {mb.email}
                {mb.needsPasswordLink ? " (Needs password link)" : ""}
              </option>
            ))}
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setActiveSearch(searchInput.trim());
            }}
            className="relative"
          >
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search mail (subject, sender, body)..."
              className="w-64 sm:w-80 rounded-lg border border-slate-300 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:bg-white focus:border-indigo-500 focus:outline-none"
            />
          </form>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={Boolean(activeMailbox?.needsPasswordLink)}
            onClick={() => void loadFoldersAndMessages()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`} />
            Sync IMAP
          </button>
          <button
            type="button"
            disabled={Boolean(activeMailbox?.needsPasswordLink)}
            onClick={() => setComposeState({ open: true, mode: "new" })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
          >
            <PenSquare className="h-3.5 w-3.5" />
            Compose
          </button>
        </div>
      </header>

      {activeMailbox?.needsPasswordLink ? (
        <div className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <span>
            <strong className="font-mono">{activeMailbox.email}</strong> was synced from Modoboa and needs its IMAP password linked before incoming emails can load.
          </span>
          <Link
            href="/mailboxes"
            className="inline-flex items-center rounded-md bg-amber-600 hover:bg-amber-500 px-3 py-1 text-[11px] font-semibold text-white"
          >
            Link Password in Mailboxes
          </Link>
        </div>
      ) : null}

      {toast ? (
        <div className="mx-5 mt-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {toast}
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="mx-5 mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Folders Column */}
        <div className="w-48 shrink-0 border-r border-slate-200 bg-white p-3 space-y-1 overflow-y-auto hidden sm:block">
          {sidebarFolders.map((f) => {
            const active =
              activeFolder.toLowerCase() === f.path.toLowerCase() ||
              activeFolder.toLowerCase() === f.label.toLowerCase();
            return (
              <button
                key={f.label}
                type="button"
                onClick={() => {
                  setActiveFolder(f.path);
                  setPage(1);
                  setSelectedUid(null);
                  setMessageDetail(null);
                }}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium cursor-pointer transition ${
                  active
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <span className="flex items-center gap-2">
                  <FolderIcon canonical={f.canonical} />
                  <span>{f.label}</span>
                </span>
                {f.unseen > 0 ? (
                  <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    {f.unseen}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Message List Column */}
        <div className="w-full md:w-96 shrink-0 border-r border-slate-200 bg-white flex flex-col min-h-0">
          <div className="shrink-0 px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs text-slate-500 bg-slate-50/70">
            <span className="font-medium text-slate-700">
              {activeFolder} ({totalMessages})
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded p-1 hover:bg-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span>
                {page}/{totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="rounded p-1 hover:bg-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {loadingList ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Fetching IMAP messages...
              </div>
            ) : messages.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No messages in {activeFolder}.
              </div>
            ) : (
              messages.map((msg) => {
                const isSelected = selectedUid === msg.uid;
                const senderLabel =
                  msg.from[0]?.name || msg.from[0]?.address || "Unknown sender";
                return (
                  <div
                    key={msg.uid}
                    onClick={() => handleSelectMessage(msg)}
                    className={`px-4 py-3 cursor-pointer transition ${
                      isSelected
                        ? "bg-indigo-50/90 border-l-2 border-indigo-600"
                        : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs truncate ${
                          msg.seen
                            ? "text-slate-600 font-normal"
                            : "text-slate-900 font-bold"
                        }`}
                      >
                        {senderLabel}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {msg.hasAttachments ? (
                          <Paperclip className="h-3 w-3 text-slate-400" />
                        ) : null}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleFlagged(msg.uid, !msg.flagged);
                          }}
                          className={`cursor-pointer ${
                            msg.flagged
                              ? "text-amber-500"
                              : "text-slate-300 hover:text-amber-400"
                          }`}
                        >
                          <Star
                            className="h-3.5 w-3.5"
                            fill={msg.flagged ? "currentColor" : "none"}
                          />
                        </button>
                        <span className="text-[11px] text-slate-400">
                          {new Date(msg.date).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                    <div
                      className={`text-xs mt-1 truncate ${
                        msg.seen
                          ? "text-slate-700 font-normal"
                          : "text-slate-900 font-semibold"
                      }`}
                    >
                      {msg.subject}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Message Reader Column */}
        <div className="flex-1 flex flex-col bg-slate-50 min-w-0 min-h-0">
          {loadingMessage ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin mr-2 text-indigo-600" />
              Parsing & sanitizing MIME message...
            </div>
          ) : !messageDetail ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-slate-400 space-y-2">
              <MailOpen className="h-10 w-10 text-slate-300" />
              <div className="text-sm font-medium text-slate-600">
                Select a message to read
              </div>
              <p className="text-xs max-w-sm">
                Emails are parsed server-side with mailparser, sanitized with DOMPurify, and rendered with remote tracking images blocked by default.
              </p>
            </div>
          ) : (
            <div className="flex-1 flex flex-col min-h-0 bg-white">
              <div className="shrink-0 px-6 py-4 border-b border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold text-slate-900">
                    {messageDetail.subject}
                  </h2>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setComposeState({ open: true, mode: "reply" })}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      <Reply className="h-3.5 w-3.5" /> Reply
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposeState({ open: true, mode: "replyAll" })}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      <ReplyAll className="h-3.5 w-3.5" /> Reply All
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposeState({ open: true, mode: "forward" })}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      <Forward className="h-3.5 w-3.5" /> Forward
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleToggleSeen(messageDetail.uid, !messageDetail.seen)
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      {messageDetail.seen ? "Mark Unread" : "Mark Read"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewPlainText((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      {viewPlainText ? "HTML View" : "Plain Text"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteMessage(messageDetail.uid)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 px-2.5 py-1.5 text-xs font-medium text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>

                <div className="text-xs text-slate-600 space-y-1">
                  <div>
                    <span className="font-medium text-slate-800">From:</span>{" "}
                    {messageDetail.from
                      .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
                      .join(", ")}
                  </div>
                  <div>
                    <span className="font-medium text-slate-800">To:</span>{" "}
                    {messageDetail.to
                      .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
                      .join(", ")}
                  </div>
                  {messageDetail.cc.length > 0 ? (
                    <div>
                      <span className="font-medium text-slate-800">Cc:</span>{" "}
                      {messageDetail.cc
                        .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
                        .join(", ")}
                    </div>
                  ) : null}
                  <div className="text-slate-400">
                    {new Date(messageDetail.date).toLocaleString()}
                  </div>
                </div>

                {messageDetail.hasBlockedImages && !allowRemoteImages ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <div className="flex items-center gap-2">
                      <ImageOff className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>
                        Remote tracking images blocked by default ({messageDetail.blockedImageCount}{" "}
                        blocked).
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAllowRemoteImages(true);
                        void fetchMessageDetail(messageDetail.uid, true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 hover:bg-amber-500 px-3 py-1 text-xs font-medium text-white cursor-pointer shrink-0"
                    >
                      <Eye className="h-3.5 w-3.5" /> Load images
                    </button>
                  </div>
                ) : null}

                {messageDetail.attachments.length > 0 ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {messageDetail.attachments.map((att) => (
                      <a
                        key={att.index}
                        href={`/api/mail/messages/${messageDetail.uid}/attachments?mailboxId=${encodeURIComponent(selectedMailboxId)}&folder=${encodeURIComponent(messageDetail.folder)}&index=${att.index}`}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3 py-1.5 text-xs text-slate-700"
                      >
                        <Download className="h-3.5 w-3.5 text-indigo-600" />
                        <span className="font-medium max-w-[180px] truncate">
                          {att.filename}
                        </span>
                        <span className="text-slate-400">{formatBytes(att.size)}</span>
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {viewPlainText ? (
                  <pre className="h-full overflow-y-auto p-6 text-xs font-mono text-slate-800 whitespace-pre-wrap">
                    {messageDetail.textBody || "(Empty plain-text body)"}
                  </pre>
                ) : (
                  <iframe
                    title={`Email ${messageDetail.uid}`}
                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                    srcDoc={iframeSrcDoc}
                    className="w-full h-full border-0 bg-white"
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {composeState.open && activeMailbox ? (
        <ComposeModal
          mailbox={activeMailbox}
          sendMode={sendMode}
          mode={composeState.mode}
          originalMessage={composeState.mode === "new" ? null : messageDetail}
          onClose={() => setComposeState({ open: false, mode: "new" })}
          onSent={(info) => {
            setComposeState({ open: false, mode: "new" });
            setToast(
              `Sent via ${info.mode}${info.appendedToSent ? " & saved to Sent folder" : ""}.`,
            );
            void loadFoldersAndMessages();
          }}
        />
      ) : null}
    </div>
  );
}
