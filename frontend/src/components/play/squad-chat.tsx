"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Flag, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import type { ChatMessage, FinderOptions } from "@/lib/play/types";
import { cn } from "@/lib/utils";
import { ReportDialog } from "./finder-board";
import { ago } from "./finder-shared";

const POLL_MS = 5_000;

/** Squad chat (members only). Polls while open; the same no-contact-details rule as the board applies. */
export function SquadChatDialog({ squad, opts, onClose }: { squad: { id: string; name: string; tag: string } | null; opts: FinderOptions; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reportFor, setReportFor] = useState<{ playerId: string; name: string; messageId: string } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const lastAt = useRef<string | null>(null);
  const squadId = squad?.id;

  const load = useCallback(
    async (full = false) => {
      if (!squadId) return;
      try {
        const qs = !full && lastAt.current ? `?after=${encodeURIComponent(lastAt.current)}` : "";
        const res = await playerFetch<{ messages: ChatMessage[] }>(`/finder/squads/${squadId}/messages${qs}`);
        setMessages((old) => {
          const merged = full ? res.messages : [...old, ...res.messages.filter((m) => !old.some((o) => o.id === m.id))];
          lastAt.current = merged.at(-1)?.createdAt ?? lastAt.current;
          return merged;
        });
      } catch (e) {
        setErr(errorText(e));
      }
    },
    [squadId],
  );

  useEffect(() => {
    if (!squadId) return;
    lastAt.current = null;
    const first = setTimeout(() => void load(true), 0);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      setMessages([]);
    };
  }, [squadId, load]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  return (
    <Dialog open={Boolean(squad)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={squad ? `[${squad.tag}] ${squad.name}` : "Squad chat"} description="Only your squad sees this chat. No phone numbers, links or social handles. Messages are deleted after 30 days." className="flex max-h-[90dvh] flex-col">
        <ol ref={listRef} className="-mx-2 flex min-h-48 flex-1 flex-col gap-2 overflow-y-auto px-2 py-1" aria-live="polite" aria-label="Messages">
          {messages.length === 0 && <li className="m-auto text-sm text-muted">No messages yet. Plan your next match!</li>}
          {messages.map((m) => (
            <li key={m.id} className={cn("group flex max-w-[85%] flex-col gap-0.5", m.mine ? "self-end items-end" : "self-start")}>
              {!m.mine && <span className="text-xs font-semibold text-muted">{m.author.name}</span>}
              <span className={cn("rounded-2xl px-3 py-2 text-sm break-words", m.mine ? "bg-primary-solid text-primary-fg" : "bg-surface-2")}>{m.text}</span>
              <span className="flex items-center gap-1 text-[11px] text-subtle">
                {ago(m.createdAt)}
                {!m.mine && (
                  <button type="button" className="rounded p-1 text-subtle [@media(hover:hover)]:hover:text-danger" aria-label={`Report message from ${m.author.name}`} onClick={() => setReportFor({ playerId: m.author.id, name: m.author.name, messageId: m.id })}>
                    <Flag className="size-3" aria-hidden="true" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ol>
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim() || !squadId) return;
            setBusy(true);
            setErr(null);
            try {
              const m = await playerFetch<ChatMessage>(`/finder/squads/${squadId}/messages`, { method: "POST", body: { text } });
              setMessages((old) => (old.some((o) => o.id === m.id) ? old : [...old, m]));
              lastAt.current = m.createdAt;
              setText("");
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder="Classic at 9? I'll IGL" className="flex-1" autoComplete="off" />
          <Button type="submit" size="icon" loading={busy} aria-label="Send" disabled={!text.trim()}><Send aria-hidden="true" /></Button>
        </form>
        {err && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}
        <ReportDialog target={reportFor} opts={opts} onClose={() => setReportFor(null)} onDone={(blocked) => { setReportFor(null); setErr(blocked ? "Reported and blocked — you won't see their messages." : "Thanks — our team will review it."); void load(true); }} />
      </DialogContent>
    </Dialog>
  );
}
