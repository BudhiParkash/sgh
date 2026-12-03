"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, KeyRound, Lock, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import { MAP_LABEL, type MyRoomStatus, type RoomMode } from "@/lib/play/types";
import { CaptainTeamupPanel } from "./room-teamup";
import { TeamRegisterForm } from "./team-register-form";

function CopyValue({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-3 py-2">
      <div>
        <p className="text-xs text-muted">{label}</p>
        <p className="font-mono text-lg font-bold tracking-wider">{value || "—"}</p>
      </div>
      {value && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          }}
        >
          {done ? <CheckCircle2 aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      )}
    </div>
  );
}

export function RoomActions({ slug, mode, registration }: { slug: string; mode: RoomMode; registration: "not_open" | "open" | "closed" }) {
  const { me, ready, openSignIn } = usePlayer();
  const router = useRouter();
  const [status, setStatus] = useState<MyRoomStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!me) return;
    try {
      setStatus(await playerFetch<MyRoomStatus>(`/rooms/${slug}/me`));
    } catch {
      /* signed out or room gone */
    }
  }, [me, slug]);

  useEffect(() => {
    if (!me) return;
    const first = setTimeout(() => void load(), 0);
    // Room ID/password appear shortly before each match — refresh every minute while the tab is visible.
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    // Joining a team from "Need a team?" updates this box straight away.
    const onChange = () => void load();
    window.addEventListener("sgh:room-team-changed", onChange);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      window.removeEventListener("sgh:room-team-changed", onChange);
    };
  }, [me, load, mode]);

  const withdraw = async () => {
    if (!confirm("Withdraw your team from this room?")) return;
    setBusy(true);
    try {
      await playerFetch(`/rooms/${slug}/entry`, { method: "DELETE" });
      setMsg({ tone: "ok", text: "Your team has been withdrawn." });
      await load();
      router.refresh();
    } catch (e) {
      setMsg({ tone: "err", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const entry = status?.entry && status.entry.status !== "withdrawn" ? status.entry : null;

  return (
    <Card className="flex flex-col gap-4 p-5" aria-labelledby="room-actions-h">
      <h2 id="room-actions-h" className="text-lg font-bold">Your team</h2>

      {!ready ? null : !me ? (
        <>
          <p className="text-sm text-muted">Sign in to register for this room and get the room ID and password before the match.</p>
          <Button onClick={() => openSignIn("Sign in to register for this custom room.")}>Sign in to register</Button>
        </>
      ) : entry ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{entry.teamName}</span>
            {entry.status === "confirmed" && <Badge tone="success">Confirmed · Slot #{entry.slot}</Badge>}
            {entry.status === "waitlist" && <Badge tone="warning">Waitlist</Badge>}
            {entry.status === "disqualified" && <Badge tone="danger">Disqualified</Badge>}
          </div>
          {entry.dqReason && <p className="text-sm text-danger">Reason: {entry.dqReason}</p>}
          {entry.roster && entry.roster.length > 0 && (
            <ul className="flex flex-col gap-1 rounded-md bg-surface-2 p-3 text-sm">
              {entry.roster.map((r, i) => (
                <li key={r.characterId} className="flex flex-wrap items-center justify-between gap-2">
                  <span>{r.ign}{r.substitute && <span className="text-muted"> (sub)</span>}{i === 0 && <span className="text-muted"> (captain)</span>}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-xs text-muted">{r.characterId}</span>
                    {entry.isCaptain && i > 0 && registration === "open" && (
                      <button
                        type="button"
                        className="rounded p-1 text-subtle hover:text-danger"
                        aria-label={`Remove ${r.ign}`}
                        onClick={async () => {
                          if (!confirm(`Remove ${r.ign} from your team?`)) return;
                          await playerFetch(`/rooms/${slug}/entry/remove`, { method: "POST", body: { characterId: r.characterId } }).catch((e) => setMsg({ tone: "err", text: errorText(e) }));
                          await load();
                          router.refresh();
                        }}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {entry.isCaptain && registration === "open" && mode !== "solo" && <CaptainTeamupPanel slug={slug} onChange={() => void load()} />}
          {entry.status === "confirmed" &&
            (status!.credentials.length ? (
              <div className="flex flex-col gap-3">
                {status!.credentials.map((c) => (
                  <div key={c.no} className="flex flex-col gap-2 rounded-lg border border-primary/40 p-3">
                    <p className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4 text-primary" aria-hidden="true" /> Match {c.no} · {MAP_LABEL[c.map] ?? c.map} · {formatDateTime(c.scheduledAt)} IST</p>
                    <CopyValue label="Room ID" value={c.roomId} />
                    <CopyValue label="Password" value={c.roomPassword} />
                    <p className="text-xs text-subtle">Don&apos;t share these. Join with your registered Character ID and take slot #{entry.slot}.</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="flex items-start gap-2 rounded-md bg-surface-2 p-3 text-sm text-muted">
                <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> The room ID and password appear here {status!.revealMinutes} minutes before each match. Keep this page open — it refreshes automatically.
              </p>
            ))}
          {entry.isCaptain && registration === "open" && (entry.status === "confirmed" || entry.status === "waitlist") && (
            <Button variant="ghost" size="sm" className="self-start text-danger" onClick={withdraw} loading={busy}>Withdraw team</Button>
          )}
        </>
      ) : registration !== "open" ? (
        <p className="text-sm text-muted">{registration === "not_open" ? "Registration hasn't opened yet." : "Registration is closed for this room."}</p>
      ) : (
        <TeamRegisterForm
          slug={slug}
          mode={mode}
          onDone={async (text) => {
            setMsg({ tone: "ok", text });
            await load();
            router.refresh();
          }}
        />
      )}
      {msg && <p role="status" className={msg.tone === "ok" ? "text-sm text-success" : "text-sm text-danger"}>{msg.text}</p>}
      <p className="text-xs text-subtle">Free entry. By registering you agree to the <Link href="/legal/custom-room-rules" className="underline">Custom Room Rules</Link>.</p>
    </Card>
  );
}
