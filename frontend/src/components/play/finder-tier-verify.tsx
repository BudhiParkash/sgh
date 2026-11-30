"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Clock, ShieldCheck, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import type { FinderOptions, GamerProfile, TierVerification } from "@/lib/play/types";
import { gameOf, labelOf } from "./finder-shared";

/** Send a rank screenshot; an admin checks it and the Player Card gets a Verified tier badge. */
export function TierVerifyCard({ opts, profile }: { opts: FinderOptions; profile: GamerProfile }) {
  const g = gameOf(opts);
  const [last, setLast] = useState<TierVerification | null | undefined>(undefined);
  const [tier, setTier] = useState(profile.tier);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLast(await playerFetch<TierVerification | null>("/finder/tier-verification"));
    } catch {
      setLast(null);
    }
  }, []);
  useEffect(() => {
    const id = setTimeout(() => void load(), 0);
    return () => clearTimeout(id);
  }, [load]);

  if (last === undefined) return null;
  const pending = last?.status === "pending";

  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="flex items-center gap-2 text-lg font-bold"><BadgeCheck className="size-5 text-success" aria-hidden="true" /> Verify your tier</h2>
      {profile.tierVerified ? (
        <p className="text-sm text-success">Your {labelOf(g.tiers, profile.tier)} tier is verified — your card shows a Verified badge. Changing the tier on your card removes it; send a new screenshot when you rank up.</p>
      ) : (
        <p className="text-sm text-muted">Squads trust verified tiers. Send one screenshot of your rank (career or season screen). Our team checks it, usually within a day.</p>
      )}

      {pending ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-surface-2 p-3 text-sm" role="status">
          <Clock className="size-4 text-info" aria-hidden="true" />
          <span className="flex-1">Waiting for review: {labelOf(g.tiers, last!.tier)}</span>
          <Button size="sm" variant="ghost" onClick={async () => { await playerFetch("/finder/tier-verification", { method: "DELETE" }).catch((e) => setErr(errorText(e))); await load(); }}>Cancel</Button>
        </div>
      ) : (
        <>
          {last?.status === "rejected" && <p className="rounded-md border border-warning/50 p-3 text-sm text-warning">Last screenshot wasn&apos;t approved: {last.adminNote}</p>}
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!file) return setErr("Choose a screenshot first.");
              setBusy(true);
              setErr(null);
              try {
                const fd = new FormData();
                fd.set("game", "bgmi");
                fd.set("tier", tier);
                fd.set("screenshot", file);
                await playerFetch("/finder/tier-verification", { method: "POST", body: fd });
                setFile(null);
                await load();
              } catch (x) {
                setErr(errorText(x));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="tv-tier" label="Tier in the screenshot" required>
                {(a) => (
                  <Select {...a} value={tier} onChange={(e) => setTier(e.target.value)} required>
                    <option value="">Choose…</option>
                    {g.tiers.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </Select>
                )}
              </Field>
              <Field id="tv-file" label="Screenshot" hint="JPEG, PNG or WebP, up to 5 MB." required>
                {(a) => <input {...a} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm file:mr-3 file:rounded-md file:border file:border-border-strong file:bg-surface-2 file:px-3 file:py-2 file:text-text" />}
              </Field>
            </div>
            <Button type="submit" loading={busy} disabled={!tier || !file} className="self-start"><Upload aria-hidden="true" /> Send for review</Button>
          </form>
        </>
      )}
      {err && <p role="alert" className="text-sm text-danger">{err}</p>}
      <p className="flex items-start gap-2 text-xs text-subtle">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Only our moderators see the screenshot, and it&apos;s deleted as soon as they decide. Hide anything personal before uploading. Fake screenshots lead to a ban.
      </p>
    </Card>
  );
}
