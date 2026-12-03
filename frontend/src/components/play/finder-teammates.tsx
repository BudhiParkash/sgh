"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, MessageCircle, ThumbsUp, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/states";
import { errorText, playerFetch } from "@/lib/play/client";
import type { FinderOptions, Squad, Teammate } from "@/lib/play/types";
import { ChipGroup, PlayerCardView } from "./finder-shared";
import { SquadChatDialog } from "./squad-chat";

function TeammateRow({ t, opts, onSaved }: { t: Teammate; opts: FinderOptions; onSaved: () => void }) {
  const [tags, setTags] = useState<string[]>(t.myTags);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = [...tags].sort().join() !== [...t.myTags].sort().join();
  return (
    <Card className="flex flex-col gap-3 p-4">
      <PlayerCardView card={t.player} opts={opts} />
      <p className="text-xs text-muted">Squad: {t.squads.map((s) => `[${s.tag}] ${s.name}`).join(", ")}</p>
      <ChipGroup legend="Endorse for" options={opts.endorsements} value={tags} onChange={setTags} max={opts.maxEndorsementTags} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          loading={busy}
          disabled={!changed}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            try {
              await playerFetch(`/finder/endorsements/${t.player.id}`, { method: "PUT", body: { game: "bgmi", tags } });
              setMsg({ ok: true, text: tags.length ? "Endorsement saved." : "Endorsement removed." });
              onSaved();
            } catch (e) {
              setMsg({ ok: false, text: errorText(e) });
            } finally {
              setBusy(false);
            }
          }}
        >
          <ThumbsUp aria-hidden="true" /> {t.myTags.length ? "Update" : "Endorse"}
        </Button>
        {msg && <p role="status" className={msg.ok ? "text-sm text-success" : "text-sm text-danger"}>{msg.text}</p>}
      </div>
    </Card>
  );
}

/** Character ID with a copy button (to add each other as friends in BGMI). */
function CopyId({ id, name }: { id: string; name: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="flex shrink-0 items-center gap-1.5 rounded-md border border-border-strong px-2 py-1 font-mono text-xs hover:border-primary/60"
      aria-label={`Copy ${name}'s Character ID ${id}`}
      onClick={async () => {
        await navigator.clipboard.writeText(id).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {id} {done ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
    </button>
  );
}

/** Squad-mates the player can endorse. Endorsements show on their Player Card. */
export function FinderTeammates({ opts }: { opts: FinderOptions }) {
  const [list, setList] = useState<Teammate[] | null>(null);
  const [squads, setSquads] = useState<Squad[]>([]);
  const [chat, setChat] = useState<Squad | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [t, s] = await Promise.all([playerFetch<Teammate[]>("/finder/teammates?game=bgmi"), playerFetch<Squad[]>("/squads")]);
      setList(t);
      setSquads(s);
    } catch (e) {
      setErr(errorText(e));
      setList([]);
    }
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  if (list === null) return <Skeleton className="h-64" />;
  return (
    <div className="flex flex-col gap-4">
      {squads.length > 0 && (
        <section aria-labelledby="my-squads-h" className="flex flex-col gap-3">
          <h2 id="my-squads-h" className="text-xl font-bold">Your squads</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {squads.map((s) => (
              <li key={s.id}>
                <Card className="flex h-full flex-col gap-3 p-4">
                  <p className="flex items-center gap-2 font-semibold"><Users className="size-4 text-primary" aria-hidden="true" /><span className="text-muted">[{s.tag}]</span> {s.name}</p>
                  <ul className="flex flex-col gap-1.5">
                    {s.members.map((m) => (
                      <li key={m.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 truncate">{m.ign || m.name}</span>
                        {m.characterId ? <CopyId id={m.characterId} name={m.ign || m.name} /> : <span className="text-xs text-subtle">no ID yet</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-subtle">Copy an ID → in BGMI tap Add friend → paste.</p>
                  <div className="mt-auto flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setChat(s)}><MessageCircle aria-hidden="true" /> Squad chat</Button>
                    <Button size="sm" variant="secondary" asChild><Link href="/custom-rooms#rooms">Play a room</Link></Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}
      <h2 className="mt-2 text-xl font-bold">Endorse your teammates</h2>
      <p className="max-w-3xl text-sm text-muted">
        Played with your squad? Give each teammate up to {opts.maxEndorsementTags} endorsements. They show on their Player Card, so good teammates are easy to spot on the board. You can change yours any time.
      </p>
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
      {list.length ? (
        <ul className="grid gap-4 md:grid-cols-2">
          {list.map((t) => (
            <li key={t.player.id}>
              <TeammateRow t={t} opts={opts} onSaved={() => void load()} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title="No teammates yet"
          description="Join a squad from the board (or with an invite code in your account). Your squad-mates show up here so you can endorse them."
          action={<Button asChild variant="secondary" size="sm"><Link href="/account#squads">My squads</Link></Button>}
        />
      )}
      <SquadChatDialog squad={chat} opts={opts} onClose={() => setChat(null)} />
    </div>
  );
}
