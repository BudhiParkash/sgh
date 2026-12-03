"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { errorText, playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { Me } from "@/lib/play/types";

/** Where players find their Character ID in BGMI — shown wherever we ask for it. */
export function CharacterIdHelp() {
  return (
    <p className="flex items-start gap-2 rounded-md bg-surface-2 p-3 text-xs text-muted">
      <Info className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span>
        <strong className="text-text">Where to find it:</strong> open BGMI → tap your avatar (top-left) → the number under your name is your Character ID. Tap it to copy.
      </span>
    </p>
  );
}

/** Asked once, only when a feature needs it (registering a team, Quick Match, posting). */
export function BgmiDetailsDialog() {
  const { me, bgmiPrompt, finishBgmi, refresh } = usePlayer();
  const [ign, setIgn] = useState("");
  const [cid, setCid] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = Boolean(bgmiPrompt);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && finishBgmi(false)}>
      <DialogContent title="Your BGMI details" description={bgmiPrompt?.reason}>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr(null);
            try {
              await playerFetch<Me>("/me", { method: "PATCH", body: { ign: (ign || me?.ign || "").trim(), characterId: (cid || me?.characterId || "").trim() } });
              await refresh();
              finishBgmi(true);
            } catch (x) {
              setErr(errorText(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field id="bd-ign" label="BGMI name (in-game name)" required>
            {(a) => <Input {...a} value={ign || me?.ign || ""} onChange={(e) => setIgn(e.target.value)} maxLength={30} autoComplete="off" required />}
          </Field>
          <Field id="bd-cid" label="Character ID" required>
            {(a) => <Input {...a} value={cid || me?.characterId || ""} onChange={(e) => setCid(e.target.value.replace(/\D/g, ""))} inputMode="numeric" pattern="\d{6,15}" maxLength={15} placeholder="e.g. 5123456789" required />}
          </Field>
          <CharacterIdHelp />
          {err && <p role="alert" className="text-sm text-danger">{err}</p>}
          <Button type="submit" loading={busy}>Save and continue</Button>
          <p className="text-xs text-subtle">You enter these once. Change them any time in your account.</p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
