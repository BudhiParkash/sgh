"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Ban, Clock, Flag, Mic, Swords, UserPlus, Users, Venus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Select, Textarea } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/states";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { FinderOptions, GamerProfile, LfgPost, PostKind, Squad } from "@/lib/play/types";
import { ago, gameOf, labelOf, labelsOf, PlayerCardView, timeLeft } from "./finder-shared";

const PAGE = 20;
type Filters = { kind: "" | PostKind; mode: string; role: string; language: string; playTime: string; perspective: string; tier: string; mic: boolean; womenOnly: boolean };
const NO_FILTERS: Filters = { kind: "", mode: "", role: "", language: "", playTime: "", perspective: "", tier: "", mic: false, womenOnly: false };

export function PostCard({ post, opts, actions }: { post: LfgPost; opts: FinderOptions; actions?: React.ReactNode }) {
  const g = gameOf(opts, post.game);
  const squadPost = post.kind === "squad_needs_players";
  return (
    <Card className="flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={squadPost ? "primary" : "info"}>{squadPost ? `Squad needs ${post.needCount - post.filled}` : "Looking for a squad"}</Badge>
        {post.womenOnly && <Badge tone="accent"><Venus className="mr-1 size-3.5" aria-hidden="true" />Women-only</Badge>}
        {post.mic && <Badge><Mic className="mr-1 size-3.5" aria-hidden="true" />{squadPost ? "Mic required" : "Has mic"}</Badge>}
        <span className="ml-auto flex items-center gap-1 text-xs text-subtle"><Clock className="size-3.5" aria-hidden="true" />{post.status === "open" ? timeLeft(post.expiresAt) : post.status}</span>
      </div>
      {post.room && (
        <Link href={`/custom-rooms/${post.room.slug}`} className="flex items-center gap-2 rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-sm text-accent [@media(hover:hover)]:hover:underline">
          <Swords className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">For custom room: <strong>{post.room.title}</strong></span>
        </Link>
      )}
      {post.squad && (
        <p className="flex items-center gap-2 font-semibold"><Users className="size-4 text-primary" aria-hidden="true" /><span className="text-muted">[{post.squad.tag}]</span> {post.squad.name} <span className="text-sm font-normal text-muted">· {post.squad.members}/5</span></p>
      )}
      <PlayerCardView card={post.author} opts={opts} game={post.game} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {post.roles.length > 0 && (<><dt className="text-muted">{squadPost ? "Wants" : "Plays"}</dt><dd>{labelsOf(g.roles, post.roles).join(", ")}</dd></>)}
        <dt className="text-muted">Mode</dt>
        <dd>{labelsOf(g.modes, post.modes).join(", ")}{post.perspective && ` · ${labelOf(g.perspectives, post.perspective)}`}</dd>
        <dt className="text-muted">Language</dt>
        <dd>{labelsOf(opts.languages, post.languages).join(", ")}</dd>
        {post.playTimes.length > 0 && (<><dt className="text-muted">Time</dt><dd>{labelsOf(opts.playTimes, post.playTimes).join(", ")}</dd></>)}
        {post.tier && (<><dt className="text-muted">{squadPost ? "Min. tier" : "Tier"}</dt><dd>{labelOf(g.tiers, post.tier)}</dd></>)}
      </dl>
      {post.note && <p className="rounded-md bg-surface-2 p-3 text-sm break-words">{post.note}</p>}
      <p className="text-xs text-subtle">Posted {ago(post.createdAt)}</p>
      {actions && <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">{actions}</div>}
    </Card>
  );
}

function RequestDialog({ post, onClose, onSent }: { post: LfgPost | null; onClose: () => void; onSent: () => void }) {
  const [message, setMessage] = useState("");
  const [squads, setSquads] = useState<Squad[]>([]);
  const [squadId, setSquadId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const invite = post?.kind === "player_needs_squad";
  useEffect(() => {
    if (!invite) return;
    playerFetch<Squad[]>("/squads")
      .then((s) => {
        const mine = s.filter((x) => x.isCaptain && x.members.length < 5);
        setSquads(mine);
        setSquadId(mine[0]?.id ?? "");
      })
      .catch(() => undefined);
  }, [invite]);
  return (
    <Dialog open={Boolean(post)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={invite ? `Invite ${post?.author.name} to your squad` : `Ask to join ${post?.squad?.name ?? "this squad"}`} description="The other player sees your Player Card and this message. Your Character ID is shared only after they accept.">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await playerFetch(`/finder/posts/${post!.id}/requests`, { method: "POST", body: { message, ...(invite && { squadId }) } });
              setMessage("");
              onSent();
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          {invite && (
            <Field id="rq-squad" label="Your squad" hint={squads.length ? undefined : "You need to be the captain of a squad with a free spot. Create one in your account."} required>
              {(a) => (
                <Select {...a} value={squadId} onChange={(e) => setSquadId(e.target.value)}>
                  {squads.map((s) => <option key={s.id} value={s.id}>[{s.tag}] {s.name} · {s.members.length}/5</option>)}
                </Select>
              )}
            </Field>
          )}
          <Field id="rq-msg" label="Message (optional)" hint={`${message.length}/150 · No phone numbers, links or social handles.`}>
            {(a) => <Textarea {...a} className="min-h-20" maxLength={150} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={invite ? "We play Classic every night 9–12, need a sniper." : "IGL main, free tonight after 9."} />}
          </Field>
          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <Button type="submit" loading={busy} disabled={invite && !squadId}>{invite ? "Send invite" : "Send request"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReportDialog({ target, opts, onClose, onDone }: { target: { playerId: string; name: string; postId?: string; messageId?: string } | null; opts: FinderOptions; onClose: () => void; onDone: (blocked: boolean) => void }) {
  const [reason, setReason] = useState("harassment");
  const [details, setDetails] = useState("");
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Report ${target?.name ?? "player"}`} description="Reports are private. Our team reviews them and can remove posts or ban accounts.">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await playerFetch("/finder/reports", { method: "POST", body: { playerId: target!.playerId, postId: target!.postId, messageId: target!.messageId, reason, details, block } });
              onDone(block);
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field id="rp-reason" label="What happened?" required>
            {(a) => (
              <Select {...a} value={reason} onChange={(e) => setReason(e.target.value)}>
                {opts.reportReasons.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select>
            )}
          </Field>
          <Field id="rp-details" label="Details (optional)">
            {(a) => <Textarea {...a} maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)} />}
          </Field>
          <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={block} onChange={(e) => setBlock(e.target.checked)} /> Also block this player</label>
          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <Button type="submit" variant="danger" loading={busy}>Send report</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FinderBoard({
  opts,
  profile,
  room,
  onClearRoom,
  onPostForRoom,
}: {
  opts: FinderOptions;
  profile: GamerProfile | null;
  /** When set, only posts for this custom room are shown. */
  room?: { slug: string; title: string } | null;
  onClearRoom?: () => void;
  onPostForRoom?: () => void;
}) {
  const { me, openSignIn, ensureBgmi } = usePlayer();
  const g = gameOf(opts);
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [posts, setPosts] = useState<LfgPost[] | null>(null);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [requestFor, setRequestFor] = useState<LfgPost | null>(null);
  const [reportFor, setReportFor] = useState<{ playerId: string; name: string; postId?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isWoman = profile?.gender === "woman";

  const load = useCallback(
    async (p: number) => {
      const qs = new URLSearchParams({ game: "bgmi", page: String(p), limit: String(PAGE) });
      for (const [k, val] of Object.entries(f)) if (val) qs.set(k, String(val));
      if (room) qs.set("room", room.slug);
      try {
        const data = await playerFetch<LfgPost[]>(`/finder/posts?${qs}`);
        setPosts((old) => (p === 1 ? data : [...(old ?? []), ...data]));
        setMore(data.length === PAGE);
        setPage(p);
        setErr(null);
      } catch (x) {
        setErr(errorText(x));
        setPosts((old) => old ?? []);
      }
    },
    [f, room],
  );
  useEffect(() => {
    const id = setTimeout(() => void load(1), 0);
    return () => clearTimeout(id);
  }, [load, me?.id]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((x) => ({ ...x, [k]: v }));
  const act = async (post: LfgPost) => {
    if (!me) return openSignIn("Sign in to team up with other players.");
    if (!(await ensureBgmi("Teammates use these to add you in BGMI once you're in the same squad."))) return;
    setRequestFor(post);
  };
  const block = async (playerId: string) => {
    if (!confirm("Block this player? You won't see each other's posts or requests.")) return;
    try {
      await playerFetch("/finder/blocks", { method: "POST", body: { playerId } });
      setNotice("Player blocked.");
      void load(1);
    } catch (x) {
      setNotice(errorText(x));
    }
  };
  const select = (id: string, label: string, k: keyof Filters, list: { key: string; label: string }[]) => (
    <Field id={id} label={label}>
      {(a) => (
        <Select {...a} value={String(f[k])} onChange={(e) => set(k, e.target.value as never)}>
          <option value="">Any</option>
          {list.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
      )}
    </Field>
  );

  return (
    <div className="flex flex-col gap-6">
      {room && (
        <Card className="flex flex-wrap items-center gap-3 border-accent/50 p-4">
          <Swords className="size-5 shrink-0 text-accent" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm">Showing teammates for <Link href={`/custom-rooms/${room.slug}`} className="font-semibold underline">{room.title}</Link>. Squad up here, then the captain registers the squad on the room page.</p>
          {onPostForRoom && <Button size="sm" onClick={onPostForRoom}>Post for this room</Button>}
          {onClearRoom && <Button size="sm" variant="ghost" onClick={onClearRoom}><X aria-hidden="true" /> All posts</Button>}
        </Card>
      )}
      <Card className="flex flex-col gap-4 p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {select("ff-kind", "Show", "kind", [{ key: "squad_needs_players", label: "Squads with open spots" }, { key: "player_needs_squad", label: "Players looking" }])}
          {select("ff-role", "Role", "role", g.roles)}
          {select("ff-mode", "Mode", "mode", g.modes)}
          {select("ff-lang", "Language", "language", opts.languages)}
          {select("ff-time", "Play time", "playTime", opts.playTimes)}
          {select("ff-persp", "Perspective", "perspective", g.perspectives)}
          {select("ff-tier", "Tier", "tier", g.tiers)}
          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={f.mic} onChange={(e) => set("mic", e.target.checked)} /> Mic only</label>
            {isWoman && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={f.womenOnly} onChange={(e) => set("womenOnly", e.target.checked)} /> Women-only squads</label>}
          </div>
        </div>
        {JSON.stringify(f) !== JSON.stringify(NO_FILTERS) && <Button size="sm" variant="ghost" className="self-start" onClick={() => setF(NO_FILTERS)}>Clear filters</Button>}
      </Card>

      {notice && <p role="status" className="text-sm text-muted">{notice}</p>}
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
      {posts === null ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-72" />)}</div>
      ) : posts.length === 0 ? (
        <EmptyState
          title={room ? "No posts for this room yet" : "No posts match yet"}
          description={room ? "Be the first: post that you need a squad for this room, or that your squad needs players for it." : "Be the first: post that you need a squad (or that your squad needs players). Posts stay up for up to 24 hours."}
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {posts.map((p) => (
            <li key={p.id}>
              <PostCard
                post={p}
                opts={opts}
                actions={
                  p.mine ? (
                    <Badge>Your post</Badge>
                  ) : (
                    <>
                      {p.myRequest?.status === "pending" ? (
                        <Badge tone="info">Request sent</Badge>
                      ) : p.myRequest?.status === "accepted" ? (
                        <Badge tone="success">Accepted</Badge>
                      ) : (
                        <Button size="sm" onClick={() => void act(p)}><UserPlus aria-hidden="true" /> {p.kind === "squad_needs_players" ? "Ask to join" : "Invite to squad"}</Button>
                      )}
                      {me && (
                        <span className="ml-auto flex">
                          <Button size="sm" variant="ghost" aria-label={`Report ${p.author.name}`} onClick={() => setReportFor({ playerId: p.author.id, name: p.author.name, postId: p.id })}><Flag aria-hidden="true" /></Button>
                          <Button size="sm" variant="ghost" aria-label={`Block ${p.author.name}`} onClick={() => block(p.author.id)}><Ban aria-hidden="true" /></Button>
                        </span>
                      )}
                    </>
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
      {more && <Button variant="secondary" className="self-center" onClick={() => void load(page + 1)}>Load more</Button>}

      <RequestDialog post={requestFor} onClose={() => setRequestFor(null)} onSent={() => { setRequestFor(null); setNotice("Sent! You'll see the answer under “My posts & requests”."); void load(1); }} />
      <ReportDialog target={reportFor} opts={opts} onClose={() => setReportFor(null)} onDone={(blocked) => { setReportFor(null); setNotice(blocked ? "Thanks — reported and blocked." : "Thanks — our team will review it."); void load(1); }} />
    </div>
  );
}
