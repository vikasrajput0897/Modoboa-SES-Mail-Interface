"use client";

import { useEffect, useRef, useState } from "react";
import DOMPurify from "dompurify";
import {
  X,
  Send,
  Paperclip,
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Link2,
  Trash2,
  Loader2,
  AlertCircle,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/client-api";
import type { MailboxItem, MessageDetailItem } from "@/lib/types";

export type ComposeMode = "new" | "reply" | "replyAll" | "forward";

interface ComposeModalProps {
  mailbox: MailboxItem;
  sendMode: "postfix_relay" | "ses_direct";
  mode: ComposeMode;
  originalMessage?: MessageDetailItem | null;
  onClose: () => void;
  onSent: (info: { mode: string; messageId: string; appendedToSent: boolean }) => void;
}

function formatAddresses(list?: Array<{ name?: string; address?: string }>): string {
  return (list ?? [])
    .map((item) => item.address)
    .filter((addr): addr is string => Boolean(addr))
    .join(", ");
}

function buildInitialState(
  mode: ComposeMode,
  mailboxEmail: string,
  msg?: MessageDetailItem | null,
) {
  if (!msg || mode === "new") {
    return {
      to: "",
      cc: "",
      subject: "",
      html: "<p></p>",
      inReplyTo: undefined as string | undefined,
      references: [] as string[],
    };
  }

  const senderList = msg.replyTo.length > 0 ? msg.replyTo : msg.from;
  const senderAddrs = formatAddresses(senderList);
  const allRecipients = Array.from(
    new Set(
      [...msg.to, ...msg.cc]
        .map((a) => a.address?.toLowerCase())
        .filter((a): a is string => Boolean(a) && a !== mailboxEmail.toLowerCase()),
    ),
  ).join(", ");

  const cleanSubj = msg.subject || "(No Subject)";
  const dateStr = new Date(msg.date).toLocaleString();
  const quotedBody = `<br><br><blockquote style="border-left:2px solid #cbd5e1;padding-left:12px;color:#475569;margin:8px 0;"><div>On ${dateStr}, ${senderAddrs} wrote:</div>${msg.sanitizedHtml}</blockquote>`;

  const refs = msg.messageId
    ? Array.from(new Set([...msg.references, msg.messageId]))
    : msg.references;

  if (mode === "reply") {
    return {
      to: senderAddrs,
      cc: "",
      subject: /^re:/i.test(cleanSubj) ? cleanSubj : `Re: ${cleanSubj}`,
      html: quotedBody,
      inReplyTo: msg.messageId,
      references: refs,
    };
  }

  if (mode === "replyAll") {
    return {
      to: senderAddrs,
      cc: allRecipients,
      subject: /^re:/i.test(cleanSubj) ? cleanSubj : `Re: ${cleanSubj}`,
      html: quotedBody,
      inReplyTo: msg.messageId,
      references: refs,
    };
  }

  // forward
  return {
    to: "",
    cc: "",
    subject: /^fwd?:/i.test(cleanSubj) ? cleanSubj : `Fwd: ${cleanSubj}`,
    html: `<br><br><div style="border-top:1px solid #cbd5e1;padding-top:10px;color:#475569;"><strong>---------- Forwarded message ----------</strong><br>From: ${senderAddrs}<br>Date: ${dateStr}<br>Subject: ${cleanSubj}<br><br>${msg.sanitizedHtml}</div>`,
    inReplyTo: undefined,
    references: [],
  };
}

export function ComposeModal({
  mailbox,
  sendMode,
  mode,
  originalMessage,
  onClose,
  onSent,
}: ComposeModalProps) {
  const initial = buildInitialState(mode, mailbox.email, originalMessage);
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(Boolean(initial.cc));
  const [subject, setSubject] = useState(initial.subject);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.innerHTML = DOMPurify.sanitize(initial.html);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyFormat(command: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
  }

  function handleAddLink() {
    const url = prompt("Enter URL (https://...):");
    if (!url || !/^https?:\/\//i.test(url)) return;
    applyFormat("createLink", url);
  }

  function handleFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(e.target.files ?? []);
    if (selected.length > 0) {
      setFiles((prev) => [...prev, ...selected].slice(0, 10));
    }
    e.target.value = "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const rawHtml = editorRef.current?.innerHTML ?? "";
    const cleanHtml = DOMPurify.sanitize(rawHtml);
    const plainText = (editorRef.current?.innerText ?? "").trim();

    if (!plainText && !cleanHtml.replace(/<[^>]+>/g, "").trim()) {
      setError("Please enter a message body.");
      return;
    }

    setSending(true);
    try {
      const formData = new FormData();
      formData.set("mailboxId", mailbox.id);
      formData.set("to", to);
      if (cc.trim()) formData.set("cc", cc);
      if (bcc.trim()) formData.set("bcc", bcc);
      formData.set("subject", subject);
      formData.set("html", cleanHtml);
      formData.set("text", plainText || cleanHtml.replace(/<[^>]+>/g, " "));
      if (initial.inReplyTo) formData.set("inReplyTo", initial.inReplyTo);
      if (initial.references.length > 0) {
        formData.set("references", JSON.stringify(initial.references));
      }

      for (const file of files) {
        formData.append("attachments", file);
      }

      const res = await apiFetch<{
        sent: boolean;
        mode: string;
        messageId: string;
        appendedToSent: boolean;
      }>("/api/mail/send", {
        method: "POST",
        body: formData,
      });

      onSent(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-3xl max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold">
              {mode === "new"
                ? "New Message"
                : mode === "reply"
                  ? "Reply"
                  : mode === "replyAll"
                    ? "Reply All"
                    : "Forward Message"}
            </span>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
              {sendMode === "ses_direct"
                ? "SES Direct + IMAP Sent"
                : "Modoboa SMTP -> SES"}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 flex-1">
          {error ? (
            <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="text-xs text-slate-500 flex items-center justify-between">
            <div>
              From:{" "}
              <span className="font-mono font-medium text-slate-800">
                {mailbox.displayName ? `${mailbox.displayName} <${mailbox.email}>` : mailbox.email}
              </span>
            </div>
            {!showCcBcc ? (
              <button
                type="button"
                onClick={() => setShowCcBcc(true)}
                className="text-indigo-600 hover:text-indigo-500 font-medium cursor-pointer"
              >
                + Cc / Bcc
              </button>
            ) : null}
          </div>

          <input
            type="text"
            required
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="To (comma-separated emails)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />

          {showCcBcc ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={cc}
                onChange={(e) => setCc(e.target.value)}
                placeholder="Cc (optional)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
              <input
                type="text"
                value={bcc}
                onChange={(e) => setBcc(e.target.value)}
                placeholder="Bcc (optional)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>
          ) : null}

          <input
            type="text"
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium focus:border-indigo-500 focus:outline-none"
          />

          <div className="rounded-xl border border-slate-300 overflow-hidden">
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => applyFormat("bold")}
                title="Bold"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => applyFormat("italic")}
                title="Italic"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => applyFormat("underline")}
                title="Underline"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <Underline className="h-3.5 w-3.5" />
              </button>
              <div className="h-4 w-px bg-slate-300 mx-1" />
              <button
                type="button"
                onClick={() => applyFormat("insertUnorderedList")}
                title="Bullet list"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => applyFormat("insertOrderedList")}
                title="Numbered list"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <ListOrdered className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleAddLink}
                title="Insert link"
                className="rounded p-1.5 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <Link2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <div
              ref={editorRef}
              contentEditable
              suppressContentEditableWarning
              className="min-h-[220px] max-h-[340px] overflow-y-auto p-3.5 text-sm text-slate-800 focus:outline-none prose prose-sm max-w-none"
            />
          </div>

          {files.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {files.map((file, idx) => (
                <div
                  key={`${file.name}-${idx}`}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700"
                >
                  <Paperclip className="h-3 w-3 text-slate-400" />
                  <span className="max-w-[160px] truncate">{file.name}</span>
                  <span className="text-slate-400">{formatBytes(file.size)}</span>
                  <button
                    type="button"
                    onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-t border-slate-200 bg-slate-50">
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer">
            <Paperclip className="h-3.5 w-3.5" />
            Attach Files
            <input
              type="file"
              multiple
              onChange={handleFilesSelected}
              className="hidden"
            />
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {sending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" /> Send Email
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
