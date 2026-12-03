"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Check, Mic, Shuffle, UserPlus, Users, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { errorText, playerFetch, publicFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { FinderOptions, RoomTeamup, TeamJoinRequests, TeamupCaptain } from "@/lib/play/types";
import { ChipGroup, labelOf, useFinderOptions } from "./finder-shared";

const TIER: Record<string, string> = { bronze: "Bronze", silver: "Silver", gold: "Gold", platinum: "Platinum", diamond: "Diamond", crown: "Crown", ace: "Ace", ace_master: "Ace Master", ace_dominator: "Ace Dominator", conqueror: "Conqueror" };

function PlayerLine({ p, opts }: { p: TeamupCaptain; opts: FinderOptions | null }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      {p.tier && (
        <span className="flex items-center gap-1">
          {p.tierVerified && <BadgeCheck className="size-3.5 text-success" aria-label="verified tier" />}
          {TIER[p.tier] ?? p.tier}
        </span>
      )}
      {p.languages.length > 0 && <span>{p.languages.map((l) => (opts ? labelOf(opts.languages, l) : l)).join(" / ")}</span>}
      {p.mic && <span className="flex items-center gap-1"><Mic className="size-3.5" aria-hidden="true" /> mic</span>}
    </span>
  );
}

/** Public on squad/duo room pages: teams with empty spots, and "I don't have a team". */
export function RoomTeamUp({ slug }: { slug: string }) {
  const { me, openSignIn, ensureBgmi } = usePlayer();
  const opts = useFinderOptions();
  const [data, setData] = useState<RoomTeamup | null>(null);
  const [langs, setLangs] = useState<string[]>(["hi"]);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(me ? await playerFetch<RoomTeamup>(`/rooms/${slug}/teamup`) : await publicFetch<RoomTeamup>(`/player/rooms/${slug}/teamup`));
    } catch {
      /* room gone */
    }
  }, [me, slug]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const id = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [load]);

  // Players already in a team use "Your team" instead.
  if (!data || data.registration !== "open" || data.me?.inTeam) return null;
  const mine = data.me;
  const pending = mine?.request?.status === "pending" ? mine.request : null;
  const waiting = mine?.solo?.status === "waiting";
  const ready = async (why: string) => {
    if (!me) {
      openSignIn(why);
      return false;
    }
    return ensureBgmi("Your team needs these to add you in BGMI and to check you in the room.");
  };
  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
      await load();
      window.dispatchEvent(new Event("sgh:room-team-changed"));
    }
  };

  return (
    <section aria-labelledby="teamup-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="teamup-h" className="flex items-center gap-2 text-xl font-bold"><Users className="size-5" aria-hidden="true" /> Need a team?</h2>
        {!pending && !waiting && (
          <Button size="sm" variant="secondary" onClick={async () => (await ready("Sign in to find a team for this room.")) && setChoosing((c) => !c)}>
            I don&apos;t have a team
          </Button>
        )}
      </div>

      {pending && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm" role="status">
          <span>Request sent to <strong>{data.teams.find((t) => t.entryId === pending.entryId)?.teamName ?? "a team"}</strong>. You&apos;ll get a notification when the captain answers.</span>
          <Button size="sm" variant="ghost" loading={busy === "cancel"} onClick={() => void run("cancel", async () => (await playerFetch(`/rooms/${slug}/join-request`, { method: "DELETE" }), "Request cancelled."))}>Cancel request</Button>
        </Card>
      )}
      {waiting && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm" role="status">
          <span>
            You&apos;re on the list — <strong>{data.soloWaiting}</strong> solo player{data.soloWaiting === 1 ? "" : "s"} waiting. At <strong>{formatDateTime(data.autoFillAt)} IST</strong> we put everyone into teams and notify you.
          </span>
          <Button size="sm" variant="ghost" loading={busy === "leave"} onClick={() => void run("leave", async () => (await playerFetch(`/rooms/${slug}/solo`, { method: "DELETE" }), "You left the list."))}>Leave the list</Button>
        </Card>
      )}

      {choosing && !pending && !waiting && (
        <Card className="flex flex-col gap-3 p-4">
          <p className="flex items-center gap-2 font-semibold"><Shuffle className="size-4 text-primary" aria-hidden="true" /> Put me in any team</p>
          <p className="text-sm text-muted">
            We fill teams with empty spots first, then make new teams of {data.size} from solo players. Happens at {formatDateTime(data.autoFillAt)} IST (1 hour before registration closes).
          </p>
          {opts && <ChipGroup legend="Languages you can talk in" options={opts.languages} value={langs} onChange={setLangs} max={5} required />}
          <Button
            className="self-start"
            disabled={!langs.length || data.autoFilled}
            loading={busy === "solo"}
            onClick={() => void run("solo", async () => (await playerFetch(`/rooms/${slug}/solo`, { method: "POST", body: { languages: langs } }), "You're on the list. We'll notify you when your team is ready."))}
          >
            Put me in a team
          </Button>
          {data.teams.length > 0 && <p className="text-sm text-muted">Or pick a team below and ask to join.</p>}
        </Card>
      )}

      {data.teams.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2">
          {data.teams.map((t) => (
            <li key={t.entryId}>
              <Card className="flex h-full flex-col gap-2 p-4">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  {t.teamTag && <span className="text-muted">[{t.teamTag}]</span>} {t.teamName}
                  <Badge tone="primary">needs {t.spotsLeft}</Badge>
                  {t.status === "waitlist" && <Badge tone="warning">waitlist</Badge>}
                </p>
                <p className="text-sm text-muted">{t.players}/{data.size} players · Captain {t.captain.name}</p>
                <PlayerLine p={t.captain} opts={opts} />
                {!pending && !waiting && (
                  <Button
                    size="sm"
                    className="mt-auto self-start"
                    loading={busy === t.entryId}
                    onClick={async () => {
                      if (!(await ready("Sign in to join a team."))) return;
                      void run(t.entryId, async () => {
                        const r = await playerFetch<{ status: string }>(`/rooms/${slug}/teams/${t.entryId}/join`, { method: "POST" });
                        return r.status === "accepted" ? `You're in ${t.teamName}! Your team and the room ID show in "Your team".` : "Request sent. The captain will accept or decline.";
                      });
                    }}
                  >
                    <UserPlus aria-hidden="true" /> {t.autoAccept ? "Join team" : "Ask to join"}
                  </Button>
                )}
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        !choosing && <p className="text-sm text-muted">No teams with empty spots right now. Tap &ldquo;I don&apos;t have a team&rdquo; and we&apos;ll put you in one.</p>
      )}
      {msg && <p role="status" className={msg.ok ? "text-sm text-success" : "text-sm text-danger"}>{msg.text}</p>}
    </section>
  );
}

/** Captain's panel (inside "Your team"): join requests, open-spot settings. */
export function CaptainTeamupPanel({ slug, onChange }: { slug: string; onChange: () => void }) {
  const opts = useFinderOptions();
  const [data, setData] = useState<TeamJoinRequests | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await playerFetch<TeamJoinRequests>(`/rooms/${slug}/entry/requests`));
    } catch {
      setData(null);
    }
  }, [slug]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const id = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [load]);
  if (!data) return null;
  const act = async (path: string, body?: unknown, method: "POST" | "PATCH" = "POST") => {
    setErr(null);
    try {
      await playerFetch(`/rooms/${slug}${path}`, { method, body });
      onChange();
    } catch (e) {
      setErr(errorText(e));
    }
    await load();
  };
  if (data.spotsLeft < 1 && !data.requests.length) return null;
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <p className="text-sm font-semibold">Empty spots: {data.spotsLeft}</p>
      <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={data.lookingForPlayers} onChange={(e) => void act("/entry", { lookingForPlayers: e.target.checked }, "PATCH")} /> List my team on this page</label>
      {data.lookingForPlayers && <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={data.autoAccept} onChange={(e) => void act("/entry", { autoAccept: e.target.checked }, "PATCH")} /> Accept players automatically</label>}
      {data.requests.length > 0 && (
        <ul className="flex flex-col gap-2">
          {data.requests.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 rounded-md bg-surface-2 p-3 text-sm">
              <span className="font-semibold">{r.player.name} wants to join</span>
              <PlayerLine p={r.player} opts={opts} />
              <span className="flex gap-2">
                <Button size="sm" onClick={() => void act(`/entry/requests/${r.id}/accept`)}><Check aria-hidden="true" /> Accept</Button>
                <Button size="sm" variant="secondary" onClick={() => void act(`/entry/requests/${r.id}/decline`)}><X aria-hidden="true" /> Decline</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
    </div>
  );
}
