"use client";

import { useState } from "react";
import { EyeOff, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Select, Textarea } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import type { FinderOptions, GamerProfile, Gender } from "@/lib/play/types";
import { ChipGroup, gameOf } from "./finder-shared";

const EMPTY: Omit<GamerProfile, "game" | "complete"> = {
  roles: [],
  playStyle: "",
  modes: [],
  perspectives: [],
  maps: [],
  tier: "",
  languages: [],
  region: "",
  playTimes: [],
  mic: false,
  about: "",
  gender: "undisclosed",
  showGenderBadge: false,
};

/** The Player Card: what other players see on the board. Gender is private unless the player shows it. */
export function PlayerCardForm({ opts, profile, onSaved }: { opts: FinderOptions; profile: GamerProfile | null; onSaved: (p: GamerProfile) => void }) {
  const g = gameOf(opts);
  const [f, setF] = useState({ ...EMPTY, ...profile });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          const saved = await playerFetch<GamerProfile>("/finder/profile?game=bgmi", {
            method: "PUT",
            body: { roles: f.roles, playStyle: f.playStyle, modes: f.modes, perspectives: f.perspectives, maps: f.maps, tier: f.tier, languages: f.languages, region: f.region, playTimes: f.playTimes, mic: f.mic, about: f.about, gender: f.gender, showGenderBadge: f.gender !== "undisclosed" && f.showGenderBadge },
          });
          onSaved(saved);
          setMsg({ ok: true, text: "Player Card saved." });
        } catch (err) {
          setMsg({ ok: false, text: errorText(err) });
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm text-muted">Only languages are needed — everything else is optional and helps squads pick you.</p>
      <ChipGroup legend="Languages you speak in-game" options={opts.languages} value={f.languages} onChange={(v) => set("languages", v)} max={5} required />
      <ChipGroup legend="Your roles" options={g.roles} value={f.roles} onChange={(v) => set("roles", v)} max={3} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="fc-tier" label="Current tier" hint="Self-reported — or verify it below with a screenshot.">
          {(a) => (
            <Select {...a} value={f.tier} onChange={(e) => set("tier", e.target.value)}>
              <option value="">—</option>
              {g.tiers.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </Select>
          )}
        </Field>
        <label className="flex min-h-11 items-center gap-3 self-end rounded-md border border-border-strong px-3.5">
          <input type="checkbox" className="size-5 accent-[var(--primary)]" checked={f.mic} onChange={(e) => set("mic", e.target.checked)} />
          <span className="text-sm">I use a mic</span>
        </label>
      </div>

      <details className="group rounded-lg border border-border bg-surface-1 p-4">
        <summary className="cursor-pointer text-sm font-semibold">More details (optional)</summary>
        <div className="mt-4 flex flex-col gap-6">
          <Field id="fc-style" label="Play style">
            {(a) => (
              <Select {...a} value={f.playStyle} onChange={(e) => set("playStyle", e.target.value)}>
                <option value="">—</option>
                {g.playStyles.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select>
            )}
          </Field>
          <ChipGroup legend="Modes" options={g.modes} value={f.modes} onChange={(v) => set("modes", v)} />
          <ChipGroup legend="Perspective" options={g.perspectives} value={f.perspectives} onChange={(v) => set("perspectives", v)} />
          <ChipGroup legend="When you usually play (IST)" options={opts.playTimes} value={f.playTimes} onChange={(v) => set("playTimes", v)} />
          <ChipGroup legend="Favourite maps" options={g.maps} value={f.maps} onChange={(v) => set("maps", v)} />
          <Field id="fc-region" label="Region" hint="Helps squads with ping. No exact location is shown.">
            {(a) => (
              <Select {...a} value={f.region} onChange={(e) => set("region", e.target.value)}>
                <option value="">—</option>
                {opts.regions.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select>
            )}
          </Field>
          <Field id="fc-about" label="About you" hint={`${f.about.length}/160 · No phone numbers, links or social handles.`}>
            {(a) => <Textarea {...a} className="min-h-20" maxLength={160} value={f.about} onChange={(e) => set("about", e.target.value)} placeholder="e.g. Calm IGL, I call rotations early. Looking for a regular night squad." />}
          </Field>
          <Card className="flex flex-col gap-3 border-dashed p-4">
            <p className="flex items-center gap-2 text-sm font-semibold"><EyeOff className="size-4" aria-hidden="true" /> Private: gender (optional)</p>
            <p className="text-sm text-muted">Never shown to anyone unless you turn on the badge. Choosing “Woman” unlocks <strong className="text-text">women-only squads</strong>: posts only other women can see and join.</p>
            <Field id="fc-gender" label="Gender">
              {(a) => (
                <Select {...a} value={f.gender} onChange={(e) => set("gender", e.target.value as Gender)}>
                  {opts.genders.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </Select>
              )}
            </Field>
            {f.gender !== "undisclosed" && (
              <label className="flex items-center gap-3 text-sm">
                <input type="checkbox" className="size-5 accent-[var(--primary)]" checked={f.showGenderBadge} onChange={(e) => set("showGenderBadge", e.target.checked)} />
                Show a badge on my card
              </label>
            )}
            <p className="flex items-start gap-2 text-xs text-subtle"><ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> Fake profiles in women-only squads can be reported and are removed by our team.</p>
          </Card>
        </div>
      </details>

      {msg && <p role="status" className={msg.ok ? "text-sm text-success" : "text-sm text-danger"}>{msg.text}</p>}
      <Button type="submit" loading={busy} className="self-start">Save Player Card</Button>
    </form>
  );
}
