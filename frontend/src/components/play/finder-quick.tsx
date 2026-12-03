"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, PartyPopper, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { FinderOptions, GamerProfile, QuickTicket } from "@/lib/play/types";
import { ChipGroup, DEFAULT_PROFILE, gameOf, labelOf, labelsOf, timeLeft } from "./finder-shared";

const POLL_MS = 10_000;

function QuickDialog({ open, onOpenChange, opts, profile, onStarted }: { open: boolean; onOpenChange: (o: boolean) => void; opts: FinderOptions; profile: GamerProfile; onStarted: (t: QuickTicket) => void }) {
  const g = gameOf(opts);
  const [mode, setMode] = useState(profile.modes[0] ?? "classic");
  const [perspective, setPerspective] = useState(profile.perspectives.length === 1 ? profile.perspectives[0]! : "");
  const [languages, setLanguages] = useState<string[]>(profile.languages);
  const [womenOnly, setWomenOnly] = useState(false);
  const [minutes, setMinutes] = useState(30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Quick Match" description={`Answer a few questions and we'll put you in a squad of ${g.squadSize} with players who share your mode and language.`}>
        <form
          className="flex flex-col gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              onStarted(await playerFetch<QuickTicket>("/finder/quick", { method: "POST", body: { game: "bgmi", mode, perspective, languages, womenOnly, minutes } }));
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field id="qm-mode" label="Mode" required>
              {(a) => (
                <Select {...a} value={mode} onChange={(e) => setMode(e.target.value)}>
                  {g.modes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </Select>
              )}
            </Field>
            <Field id="qm-persp" label="Perspective">
              {(a) => (
                <Select {...a} value={perspective} onChange={(e) => setPerspective(e.target.value)}>
                  <option value="">Any</option>
                  {g.perspectives.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <ChipGroup legend="Languages you can talk in" options={opts.languages} value={languages} onChange={setLanguages} max={5} required hint="Everyone in the squad will share at least one of these." />
          {profile.gender === "woman" && (
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="size-5 accent-[var(--primary)]" checked={womenOnly} onChange={(e) => setWomenOnly(e.target.checked)} /> Women-only squad</label>
          )}
          <Field id="qm-min" label="Keep searching for">
            {(a) => (
              <Select {...a} value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))}>
                {(opts.quickMatchMinutes ?? [15, 30, 60]).map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </Select>
            )}
          </Field>
          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <Button type="submit" loading={busy} disabled={!languages.length}><Zap aria-hidden="true" /> Start searching</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Board banner: start Quick Match, show the live search, or the squad that was found. */
export function QuickMatchCard({ opts, profile }: { opts: FinderOptions; profile: GamerProfile | null }) {
  const { me, openSignIn, ensureBgmi } = usePlayer();
  const g = gameOf(opts);
  const [ticket, setTicket] = useState<QuickTicket | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [recent, setRecent] = useState(false);
  const load = useCallback(async () => {
    const t = await playerFetch<QuickTicket | null>("/finder/quick").catch(() => undefined); // undefined = signed out / offline
    if (t === undefined) return;
    setTicket(t);
    // A found squad stays highlighted for a day.
    setRecent(Boolean(t && Date.now() - Date.parse(t.createdAt) < 24 * 3_600_000));
  }, [setTicket, setRecent]);
  useEffect(() => {
    if (!me) return;
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [me, load]);
  const searching = ticket?.status === "waiting";
  useEffect(() => {
    if (!searching) return;
    // Polling also lets the server retry the match.
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [searching, load]);

  const start = async () => {
    if (!me) return openSignIn("Sign in to use Quick Match.");
    if (!(await ensureBgmi("Your new squad uses these to add you in BGMI."))) return;
    setOpen(true);
  };
  const justMatched = ticket?.status === "matched" && ticket.squad && recent;

  return (
    <Card className="flex flex-col gap-3 border-primary/40 bg-primary/5 p-4 sm:flex-row sm:items-center">
      {searching ? (
        <>
          <Loader2 className="size-6 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
          <div className="min-w-0 flex-1" role="status" aria-live="polite">
            <p className="font-semibold">Searching for your squad… {ticket.waiting}/{ticket.needed} players</p>
            <p className="text-sm text-muted">
              {labelOf(g.modes, ticket.mode)}
              {ticket.perspective && ` · ${labelOf(g.perspectives, ticket.perspective)}`} · {labelsOf(opts.languages, ticket.languages).join(" / ")} · {timeLeft(ticket.expiresAt)}. You can keep browsing; we&apos;ll notify you.
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              await playerFetch("/finder/quick", { method: "DELETE" }).catch((e) => setErr(errorText(e)));
              await load();
            }}
          >
            Cancel
          </Button>
        </>
      ) : justMatched ? (
        <>
          <PartyPopper className="size-6 shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Squad found: [{ticket.squad!.tag}] {ticket.squad!.name}</p>
            <p className="text-sm text-muted">Say hi in squad chat, then add each other in BGMI with the Character IDs in your squad.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" asChild><Link href="/squad-finder?tab=teammates">Open squad chat</Link></Button>
            <Button size="sm" variant="ghost" onClick={() => void start()}>Search again</Button>
          </div>
        </>
      ) : (
        <>
          <Zap className="size-6 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Quick Match</p>
            <p className="text-sm text-muted">
              {ticket?.status === "expired" ? "Your last search timed out — not enough players yet. Try again or post on the board." : `Don't want to browse? Pick a mode and language and we'll group you into a squad of ${g.squadSize} automatically.`}
            </p>
          </div>
          <Button onClick={() => void start()}><Zap aria-hidden="true" /> Quick Match</Button>
        </>
      )}
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
      {me && (
        <QuickDialog
          open={open}
          onOpenChange={setOpen}
          opts={opts}
          profile={profile ?? DEFAULT_PROFILE}
          onStarted={(t) => {
            setOpen(false);
            setTicket(t);
            setRecent(true);
          }}
        />
      )}
    </Card>
  );
}
