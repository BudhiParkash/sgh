"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Trash2, UserCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { errorText, playerFetch } from "@/lib/play/client";
import type { RosterClaim, SavedTeam } from "@/lib/play/types";

/** "Is this your teammate?" — players who signed up with a Character ID the captain typed into a team. */
export function RosterClaims() {
  const [claims, setClaims] = useState<RosterClaim[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => setClaims(await playerFetch<RosterClaim[]>("/roster-claims").catch(() => [])), []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);
  if (!claims.length && !msg) return null;
  const act = async (c: RosterClaim, action: "confirm" | "reject") => {
    setMsg(null);
    try {
      const r = await playerFetch<{ coins?: number }>(`/roster-claims/${action}`, { method: "POST", body: { entryId: c.entryId, characterId: c.row.characterId } });
      setMsg(action === "confirm" ? `${c.claimant.name} is confirmed in ${c.teamName}.${r?.coins ? ` They received ${r.coins} SGC.` : ""}` : "Claim declined.");
    } catch (e) {
      setMsg(errorText(e));
    }
    await load();
  };
  return (
    <section id="claims" aria-labelledby="claims-h" className="flex scroll-mt-24 flex-col gap-3 lg:col-span-2">
      <h2 id="claims-h" className="flex items-center gap-2 text-2xl font-bold"><UserCheck className="size-6" aria-hidden="true" /> Teammates to confirm</h2>
      {msg && <p role="status" className="text-sm text-muted">{msg}</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {claims.map((c) => (
          <li key={c.entryId + c.row.characterId}>
            <Card className="flex flex-col gap-3 p-4">
              <p className="text-sm">
                <strong>{c.claimant.name}</strong> says they&apos;re <strong>{c.row.ign}</strong> (ID <span className="font-mono">{c.row.characterId}</span>) in <strong>{c.teamName}</strong>
                {c.room && <> · <Link href={`/custom-rooms/${c.room.slug}`} className="underline">{c.room.title}</Link></>}
              </p>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void act(c, "confirm")}><Check aria-hidden="true" /> Yes, that&apos;s them</Button>
                <Button size="sm" variant="secondary" onClick={() => void act(c, "reject")}><X aria-hidden="true" /> No</Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Teams saved from room registrations (one-tap fill next time). */
export function SavedTeams() {
  const [teams, setTeams] = useState<SavedTeam[] | null>(null);
  const load = useCallback(async () => setTeams(await playerFetch<SavedTeam[]>("/teams").catch(() => [])), []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);
  if (!teams?.length) return null;
  return (
    <section aria-labelledby="saved-teams-h" className="flex flex-col gap-3">
      <h2 id="saved-teams-h" className="text-2xl font-bold">Saved teams</h2>
      <p className="text-sm text-muted">Saved when you register for a room. Pick one under “Fill from” next time.</p>
      <ul className="flex flex-col gap-2">
        {teams.map((t) => (
          <li key={t.id}>
            <Card className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0 text-sm">
                <p className="font-semibold">{t.tag && <span className="text-muted">[{t.tag}] </span>}{t.name}</p>
                <p className="text-muted">{t.players.map((p) => p.ign).join(", ")}</p>
              </div>
              <Button size="sm" variant="ghost" aria-label={`Delete saved team ${t.name}`} onClick={async () => { await playerFetch(`/teams/${t.id}`, { method: "DELETE" }).catch(() => undefined); await load(); }}>
                <Trash2 aria-hidden="true" />
              </Button>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
