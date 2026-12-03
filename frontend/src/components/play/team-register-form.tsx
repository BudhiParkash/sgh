"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Crown, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import { ROOM_MODE_SIZE, type RoomMode, type RosterPlayer, type SavedTeam, type Squad } from "@/lib/play/types";
import { CharacterIdHelp } from "./bgmi-details-dialog";

const EMPTY: RosterPlayer = { ign: "", characterId: "" };

/**
 * One-form team registration: the captain types each teammate's BGMI name + Character ID.
 * Teammates don't need an account. Saved teams and squads fill the form in one tap.
 */
export function TeamRegisterForm({ slug, mode, onDone }: { slug: string; mode: RoomMode; onDone: (msg: string) => void }) {
  const { me, ensureBgmi } = usePlayer();
  const size = ROOM_MODE_SIZE[mode];
  const [teamName, setTeamName] = useState("");
  const [tag, setTag] = useState("");
  const [rows, setRows] = useState<RosterPlayer[]>(() => Array.from({ length: size - 1 }, () => ({ ...EMPTY })));
  const [sub, setSub] = useState<RosterPlayer>({ ...EMPTY });
  const [saveTeam, setSaveTeam] = useState(true);
  const [findPlayers, setFindPlayers] = useState(false);
  const [autoAccept, setAutoAccept] = useState(false);
  const [saved, setSaved] = useState<SavedTeam[]>([]);
  const [squads, setSquads] = useState<Squad[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!me || size === 1) return;
    void playerFetch<SavedTeam[]>("/teams").then(setSaved).catch(() => undefined);
    void playerFetch<Squad[]>("/squads").then(setSquads).catch(() => undefined);
  }, [me, size]);

  const fill = (players: RosterPlayer[], name: string, t: string) => {
    setTeamName(name);
    setTag(t);
    setRows(Array.from({ length: size - 1 }, (_, i) => ({ ...(players[i] ?? EMPTY) })));
    setSub(mode === "squad" ? { ...(players[size - 1] ?? EMPTY) } : { ...EMPTY });
  };
  const sources = [
    ...saved.map((t) => ({ key: `t:${t.id}`, label: `Saved: ${t.tag ? `[${t.tag}] ` : ""}${t.name}`, apply: () => fill(t.players, t.name, t.tag) })),
    ...squads.map((s) => ({
      key: `s:${s.id}`,
      label: `Squad: [${s.tag}] ${s.name}`,
      apply: () => fill(s.members.filter((m) => m.id !== me?.id && m.ign && m.characterId).map((m) => ({ ign: m.ign!, characterId: m.characterId! })), s.name, s.tag),
    })),
  ];

  if (!me) return null;
  const meReady = Boolean(me.ign && me.characterId);
  const setRow = (i: number, k: keyof RosterPlayer, v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: k === "characterId" ? v.replace(/\D/g, "") : v } : x)));

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await ensureBgmi("Add your own BGMI name and Character ID first — they go on the team list."))) return;
        setBusy(true);
        setErr(null);
        try {
          const body =
            size === 1
              ? { teammates: [] }
              : {
                  teamName,
                  teamTag: tag,
                  // With "find players", empty rows are left for players who join from the room page.
                  teammates: findPlayers ? rows.filter((r) => r.ign.trim() && r.characterId) : rows,
                  ...(mode === "squad" && sub.ign && sub.characterId && { substitutePlayer: sub }),
                  saveTeam,
                  findPlayers,
                  autoAccept: findPlayers && autoAccept,
                };
          const r = await playerFetch<{ status: string; slot: number | null }>(`/rooms/${slug}/register`, { method: "POST", body });
          onDone(r.status === "confirmed" ? `You're in! Slot #${r.slot}. Share the room page with your team.` : "The room is full — you're on the waitlist and move up automatically if a slot frees.");
        } catch (x) {
          setErr(errorText(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      {size > 1 && sources.length > 0 && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Fill from</span>
          <Select defaultValue="" onChange={(e) => sources.find((s) => s.key === e.target.value)?.apply()}>
            <option value="">Type a new team…</option>
            {sources.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </Select>
        </label>
      )}

      {size > 1 && (
        <div className="grid grid-cols-[1fr_5rem] gap-2">
          <Input aria-label="Team name" placeholder="Team name" value={teamName} onChange={(e) => setTeamName(e.target.value)} maxLength={40} required />
          <Input aria-label="Team tag (optional)" placeholder="Tag" value={tag} onChange={(e) => setTag(e.target.value.toUpperCase())} maxLength={5} />
        </div>
      )}

      <ol className="flex flex-col gap-2">
        <li className="flex items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-sm">
          <Crown className="size-4 shrink-0 text-accent" aria-hidden="true" />
          {meReady ? (
            <span className="min-w-0 flex-1 truncate">You · <strong>{me.ign}</strong> · <span className="font-mono">{me.characterId}</span></span>
          ) : (
            <button type="button" className="text-left text-primary underline" onClick={() => void ensureBgmi()}>Add your BGMI name and Character ID</button>
          )}
        </li>
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[1fr_1fr] gap-2">
            <Input aria-label={`Player ${i + 2} BGMI name`} placeholder={findPlayers ? `Player ${i + 2} (or leave empty)` : `Player ${i + 2} BGMI name`} value={r.ign} onChange={(e) => setRow(i, "ign", e.target.value)} maxLength={30} required={!findPlayers} />
            <Input aria-label={`Player ${i + 2} Character ID`} placeholder="Character ID" inputMode="numeric" pattern="\d{6,15}" value={r.characterId} onChange={(e) => setRow(i, "characterId", e.target.value)} maxLength={15} required={!findPlayers || Boolean(r.ign.trim())} />
          </li>
        ))}
        {mode === "squad" && (
          <li className="grid grid-cols-[1fr_1fr] gap-2">
            <Input aria-label="Substitute BGMI name (optional)" placeholder="Substitute (optional)" value={sub.ign} onChange={(e) => setSub((s) => ({ ...s, ign: e.target.value }))} maxLength={30} />
            <Input aria-label="Substitute Character ID (optional)" placeholder="Character ID" inputMode="numeric" pattern="\d{6,15}" value={sub.characterId} onChange={(e) => setSub((s) => ({ ...s, characterId: e.target.value.replace(/\D/g, "") }))} maxLength={15} />
          </li>
        )}
      </ol>
      {size > 1 && (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <label className="flex items-center gap-3 text-sm font-medium"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={findPlayers} onChange={(e) => setFindPlayers(e.target.checked)} /> Short of players? Find players for the empty spots</label>
          {findPlayers && (
            <>
              <p className="text-xs text-muted">Leave empty rows blank. Your team is listed on this room page and solo players can ask to join. You keep your slot either way.</p>
              <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={autoAccept} onChange={(e) => setAutoAccept(e.target.checked)} /> Accept players automatically (don&apos;t ask me)</label>
            </>
          )}
        </div>
      )}
      {size > 1 && <CharacterIdHelp />}
      {size > 1 && (
        <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={saveTeam} onChange={(e) => setSaveTeam(e.target.checked)} /> Save this team for next time</label>
      )}
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
      <Button type="submit" loading={busy}><UserPlus aria-hidden="true" /> {size === 1 ? "Register (solo)" : "Register team"}</Button>
      {size > 1 && (
        <p className="text-xs text-subtle">
          Teammates don&apos;t need an account. If they sign in later with the same Character ID, you&apos;ll be asked to confirm them so they see room IDs too. No team? <Link href="/squad-finder" className="underline">Find teammates</Link>.
        </p>
      )}
    </form>
  );
}
