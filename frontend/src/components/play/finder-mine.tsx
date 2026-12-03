"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Flag, Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/states";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import { formatDateTime } from "@/lib/format";
import { MODE_LABEL, type FinderOptions, type GamerProfile, type JoinRequest, type LfgPost, type PostKind, type RoomMode, type Squad } from "@/lib/play/types";
import { PostCard, ReportDialog } from "./finder-board";
import { ago, ChipGroup, gameOf, PlayerCardView } from "./finder-shared";

const STATUS_TONE = { pending: "info", accepted: "success", declined: "warning", cancelled: "neutral", expired: "neutral" } as const;

export type RoomContext = { slug: string; title: string; mode: RoomMode; perspective: string; registrationClosesAt: string };

export function NewPostDialog({
  open,
  onOpenChange,
  opts,
  profile,
  onCreated,
  room,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  opts: FinderOptions;
  profile: GamerProfile;
  onCreated: () => void;
  /** Pre-fills the post for a custom room (it expires when the room's registration closes). */
  room?: RoomContext | null;
}) {
  const g = gameOf(opts);
  const { ensureBgmi } = usePlayer();
  const [kind, setKind] = useState<PostKind>("player_needs_squad");
  const [squads, setSquads] = useState<Squad[]>([]);
  const [squadId, setSquadId] = useState("");
  const [needCount, setNeedCount] = useState(1);
  const [roles, setRoles] = useState<string[]>(profile.roles);
  const [modes, setModes] = useState<string[]>(profile.modes.length ? profile.modes : ["classic"]);
  const [perspective, setPerspective] = useState(profile.perspectives.length === 1 ? profile.perspectives[0]! : "");
  const [languages, setLanguages] = useState<string[]>(profile.languages);
  const [playTimes, setPlayTimes] = useState<string[]>(profile.playTimes);
  const [tier, setTier] = useState(profile.tier);
  const [mic, setMic] = useState(profile.mic);
  const [womenOnly, setWomenOnly] = useState(false);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [forRoom, setForRoom] = useState(Boolean(room));
  const [roomSlug, setRoomSlug] = useState<string | undefined>(undefined);
  // Opening the dialog for a (different) room re-applies the room's settings.
  if (room?.slug !== roomSlug) {
    setRoomSlug(room?.slug);
    setForRoom(Boolean(room));
    if (room) {
      setModes(["custom"]);
      if (room.perspective) setPerspective(room.perspective);
    }
  }
  const linkRoom = Boolean(room && forRoom);

  useEffect(() => {
    if (!open) return;
    playerFetch<Squad[]>("/squads")
      .then((s) => {
        const mine = s.filter((x) => x.isCaptain && x.members.length < 5);
        setSquads(mine);
        setSquadId((cur) => cur || mine[0]?.id || "");
      })
      .catch(() => undefined);
  }, [open]);
  const squad = squads.find((s) => s.id === squadId);
  const space = squad ? 5 - squad.members.length : 1;
  const squadKind = kind === "squad_needs_players";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New post" description="Posts stay on the board for up to 24 hours. Keep it about the game — no contact details." className="max-h-[90dvh] overflow-y-auto">
        <form
          className="flex flex-col gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!(await ensureBgmi("Squads use these to add you in BGMI."))) return;
            setBusy(true);
            setErr(null);
            try {
              await playerFetch("/finder/posts", {
                method: "POST",
                body: { game: "bgmi", kind, ...(squadKind && { squadId, needCount: Math.min(needCount, space) }), ...(linkRoom && { roomSlug: room!.slug }), roles, modes, perspective, languages, playTimes, tier, mic, womenOnly, note, hours },
              });
              setNote("");
              onCreated();
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          {room && (
            <label className="flex items-start gap-3 rounded-md border border-accent/50 bg-accent/10 p-3 text-sm">
              <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--primary)]" checked={forRoom} onChange={(e) => setForRoom(e.target.checked)} />
              <span>
                For the custom room <strong>{room.title}</strong> ({MODE_LABEL[room.mode]}). The post comes down when registration closes ({formatDateTime(room.registrationClosesAt)} IST).
              </span>
            </label>
          )}
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-2 text-sm font-medium">I am…</legend>
            {([["player_needs_squad", "Looking for a squad"], ["squad_needs_players", "A squad that needs players"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setRoles(k === "player_needs_squad" ? profile.roles : []); }} className={`min-h-11 rounded-md border px-3 text-sm ${kind === k ? "border-primary bg-primary/15" : "border-border-strong text-muted"}`}>
                {l}
              </button>
            ))}
          </fieldset>

          {squadKind &&
            (squads.length ? (
              <div className="grid grid-cols-[1fr_auto] gap-3">
                <Field id="np-squad" label="Squad" required>
                  {(a) => (
                    <Select {...a} value={squadId} onChange={(e) => setSquadId(e.target.value)}>
                      {squads.map((s) => <option key={s.id} value={s.id}>[{s.tag}] {s.name} · {s.members.length}/5</option>)}
                    </Select>
                  )}
                </Field>
                <Field id="np-need" label="Players needed">
                  {(a) => (
                    <Select {...a} value={String(Math.min(needCount, space))} onChange={(e) => setNeedCount(Number(e.target.value))}>
                      {Array.from({ length: Math.min(4, space) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </Select>
                  )}
                </Field>
              </div>
            ) : (
              <p className="rounded-md border border-warning/50 p-3 text-sm text-warning">You need to be the captain of a squad with a free spot. <Link href="/account#squads" className="underline">Create a squad</Link> first.</p>
            ))}

          <ChipGroup legend={squadKind ? "Roles you need" : "Roles you play"} options={g.roles} value={roles} onChange={setRoles} />
          <ChipGroup legend="Mode" options={g.modes} value={modes} onChange={setModes} required />
          <ChipGroup legend="Language" options={opts.languages} value={languages} onChange={setLanguages} max={5} required />
          <ChipGroup legend="Play time (IST)" options={opts.playTimes} value={playTimes} onChange={setPlayTimes} />
          <div className="grid grid-cols-2 gap-3">
            <Field id="np-persp" label="Perspective">
              {(a) => (
                <Select {...a} value={perspective} onChange={(e) => setPerspective(e.target.value)}>
                  <option value="">Any</option>
                  {g.perspectives.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </Select>
              )}
            </Field>
            <Field id="np-tier" label={squadKind ? "Minimum tier" : "Your tier"}>
              {(a) => (
                <Select {...a} value={tier} onChange={(e) => setTier(e.target.value)}>
                  <option value="">Any</option>
                  {g.tiers.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={mic} onChange={(e) => setMic(e.target.checked)} /> {squadKind ? "Mic required" : "I use a mic"}</label>
          {profile.gender === "woman" && (
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={womenOnly} onChange={(e) => setWomenOnly(e.target.checked)} /> Women-only (only women can see and join)</label>
          )}
          <Field id="np-note" label="Note" hint={`${note.length}/200 · No phone numbers, IDs, links or social handles.`}>
            {(a) => <Textarea {...a} className="min-h-20" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={squadKind ? "Regular night squad, chill comms, we push top 10." : "Assaulter, free every night after 9. Want a serious squad."} />}
          </Field>
          <Field id="np-hours" label="Keep it up for">
            {(a) => (
              <Select {...a} value={String(hours)} onChange={(e) => setHours(Number(e.target.value))}>
                {opts.postHours.map((h) => <option key={h} value={h}>{h} hours</option>)}
              </Select>
            )}
          </Field>
          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <Button type="submit" loading={busy} disabled={squadKind && !squadId}>Post to the board</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RequestRow({ r, opts, incoming, onAct, onReport }: { r: JoinRequest; opts: FinderOptions; incoming: boolean; onAct: (id: string, action: "accept" | "decline" | "cancel") => void; onReport: () => void }) {
  const what = incoming
    ? r.type === "join" ? `wants to join ${r.squad ? `[${r.squad.tag}] ${r.squad.name}` : "your squad"}` : `invites you to ${r.squad ? `[${r.squad.tag}] ${r.squad.name}` : "their squad"}`
    : r.type === "join" ? `You asked to join ${r.squad ? `[${r.squad.tag}] ${r.squad.name}` : "a squad"}` : `You invited this player to ${r.squad ? `[${r.squad.tag}] ${r.squad.name}` : "your squad"}`;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <PlayerCardView card={r.player} opts={opts} />
      <p className="text-sm"><span className="text-muted">{incoming ? r.player.name : ""} {what}</span> · <span className="text-subtle">{ago(r.createdAt)}</span></p>
      {r.message && <p className="rounded-md bg-surface-2 p-3 text-sm break-words">“{r.message}”</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
        {r.status === "pending" && incoming && (
          <>
            <Button size="sm" onClick={() => onAct(r.id, "accept")}><Check aria-hidden="true" /> Accept</Button>
            <Button size="sm" variant="secondary" onClick={() => onAct(r.id, "decline")}><X aria-hidden="true" /> Decline</Button>
          </>
        )}
        {r.status === "pending" && !incoming && <Button size="sm" variant="secondary" onClick={() => onAct(r.id, "cancel")}>Cancel</Button>}
        {r.status === "accepted" && <Button size="sm" variant="link" asChild><Link href="/account#squads">Open squad → add each other in BGMI</Link></Button>}
        <Button size="sm" variant="ghost" className="ml-auto" aria-label={`Report ${r.player.name}`} onClick={onReport}><Flag aria-hidden="true" /></Button>
      </div>
    </Card>
  );
}

export function FinderMine({
  opts,
  profile,
  onCount,
  room,
  openNew,
  onOpenNewChange,
}: {
  opts: FinderOptions;
  profile: GamerProfile;
  onCount: (n: number) => void;
  room?: RoomContext | null;
  /** The new-post dialog is controlled by the parent so the board's "Post for this room" can open it. */
  openNew: boolean;
  onOpenNewChange: (o: boolean) => void;
}) {
  const [posts, setPosts] = useState<LfgPost[]>([]);
  const [reqs, setReqs] = useState<{ incoming: JoinRequest[]; outgoing: JoinRequest[] }>({ incoming: [], outgoing: [] });
  const open = openNew;
  const setOpen = onOpenNewChange;
  const [msg, setMsg] = useState<string | null>(null);
  const [reportFor, setReportFor] = useState<{ playerId: string; name: string } | null>(null);

  const load = useCallback(async () => {
    const [p, r] = await Promise.all([playerFetch<LfgPost[]>("/finder/posts/mine"), playerFetch<{ incoming: JoinRequest[]; outgoing: JoinRequest[] }>("/finder/requests")]);
    setPosts(p);
    setReqs(r);
    onCount(r.incoming.filter((x) => x.status === "pending").length);
  }, [onCount]);
  useEffect(() => {
    const id = setTimeout(() => void load().catch((e) => setMsg(errorText(e))), 0);
    return () => clearTimeout(id);
  }, [load]);

  const act = async (id: string, action: "accept" | "decline" | "cancel") => {
    setMsg(null);
    try {
      const res = await playerFetch<{ squad?: { name: string } }>(`/finder/requests/${id}/${action}`, { method: "POST" });
      if (action === "accept") setMsg(`Done! ${res.squad ? `Squad ${res.squad.name}` : "The squad"} is updated. Open it in your account to see BGMI names and Character IDs, then add each other in-game.`);
      await load();
    } catch (e) {
      setMsg(errorText(e));
      await load().catch(() => undefined);
    }
  };
  const openPosts = posts.filter((p) => p.status === "open");

  return (
    <div className="flex flex-col gap-8">
      {msg && <p role="status" className="rounded-md bg-surface-2 p-3 text-sm">{msg}</p>}
      <section aria-labelledby="in-h" className="flex flex-col gap-3">
        <h2 id="in-h" className="text-xl font-bold">Requests for you</h2>
        {reqs.incoming.length ? (
          <ul className="grid gap-3 md:grid-cols-2">{reqs.incoming.map((r) => <li key={r.id}><RequestRow r={r} opts={opts} incoming onAct={act} onReport={() => setReportFor({ playerId: r.player.id, name: r.player.name })} /></li>)}</ul>
        ) : (
          <p className="text-sm text-muted">No requests yet. Requests to your posts and invites from captains show up here.</p>
        )}
      </section>

      <section aria-labelledby="posts-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="posts-h" className="text-xl font-bold">My posts</h2>
          <Button size="sm" onClick={() => setOpen(true)} disabled={openPosts.length >= opts.limits.openPostsPerPlayer}><Plus aria-hidden="true" /> New post</Button>
        </div>
        {posts.length ? (
          <ul className="grid gap-4 md:grid-cols-2">
            {posts.map((p) => (
              <li key={p.id}>
                <PostCard
                  post={p}
                  opts={opts}
                  actions={p.status === "open" ? <Button size="sm" variant="secondary" onClick={async () => { await playerFetch(`/finder/posts/${p.id}/close`, { method: "POST" }).catch((e) => setMsg(errorText(e))); await load(); }}>Close post</Button> : <Badge>{p.closedReason === "filled" ? "Squad filled" : p.status}</Badge>}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No posts yet" description="Post that you're looking for a squad, or that your squad needs players." />
        )}
      </section>

      <section aria-labelledby="out-h" className="flex flex-col gap-3">
        <h2 id="out-h" className="text-xl font-bold">Requests you sent</h2>
        {reqs.outgoing.length ? (
          <ul className="grid gap-3 md:grid-cols-2">{reqs.outgoing.map((r) => <li key={r.id}><RequestRow r={r} opts={opts} incoming={false} onAct={act} onReport={() => setReportFor({ playerId: r.player.id, name: r.player.name })} /></li>)}</ul>
        ) : (
          <p className="text-sm text-muted">Nothing sent in the last 7 days.</p>
        )}
      </section>

      <NewPostDialog open={open} onOpenChange={setOpen} opts={opts} profile={profile} room={room} onCreated={() => { setOpen(false); setMsg("Posted! It's now on the board."); void load(); }} />
      <ReportDialog target={reportFor} opts={opts} onClose={() => setReportFor(null)} onDone={() => { setReportFor(null); setMsg("Thanks — our team will review it."); void load(); }} />
    </div>
  );
}
