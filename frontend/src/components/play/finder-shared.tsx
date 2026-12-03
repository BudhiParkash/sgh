"use client";

import { useEffect, useState } from "react";
import { BadgeCheck, Mic, MicOff, Sparkles, ThumbsUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { publicFetch } from "@/lib/play/client";
import type { FinderGame, FinderOption, FinderOptions, GamerProfile, PlayerCardInfo } from "@/lib/play/types";
import { cn } from "@/lib/utils";

let cached: FinderOptions | null = null;
let pending: Promise<FinderOptions> | null = null;

/** Squad Finder option lists (roles, modes, languages…) come from the API, so new games need no frontend change. */
export function useFinderOptions(): FinderOptions | null {
  const [opts, setOpts] = useState<FinderOptions | null>(cached);
  useEffect(() => {
    if (cached) return;
    pending ??= publicFetch<FinderOptions>("/squad-finder/options");
    let alive = true;
    pending
      .then((o) => {
        cached = o;
        if (alive) setOpts(o);
      })
      .catch(() => {
        pending = null;
      });
    return () => {
      alive = false;
    };
  }, []);
  return opts;
}

/** Used before a player has a Player Card (it's created automatically on their first post or Quick Match). */
export const DEFAULT_PROFILE: GamerProfile = {
  game: "bgmi",
  roles: [],
  playStyle: "",
  modes: [],
  perspectives: [],
  maps: [],
  tier: "",
  languages: ["hi"],
  region: "",
  playTimes: [],
  mic: false,
  about: "",
  gender: "undisclosed",
  showGenderBadge: false,
  complete: true,
};

export const gameOf = (o: FinderOptions, key = "bgmi"): FinderGame => o.games.find((g) => g.key === key) ?? o.games[0]!;
export const labelOf = (list: FinderOption[], key: string) => list.find((x) => x.key === key)?.label ?? key;
export const labelsOf = (list: FinderOption[], keys: string[]) => keys.map((k) => labelOf(list, k));

/** Multi-select as toggle chips (a fieldset of pressed/unpressed buttons). */
export function ChipGroup({
  legend,
  options,
  value,
  onChange,
  max,
  hint,
  required,
}: {
  legend: string;
  options: FinderOption[];
  value: string[];
  onChange: (v: string[]) => void;
  max?: number;
  hint?: string;
  required?: boolean;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-text">
        {legend}
        {required && <span className="ml-0.5 text-danger" aria-hidden="true">*</span>}
        {max && <span className="ml-2 text-xs font-normal text-muted">up to {max}</span>}
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value.includes(o.key);
          const full = !on && max !== undefined && value.length >= max;
          return (
            <button
              key={o.key}
              type="button"
              aria-pressed={on}
              disabled={full}
              onClick={() => onChange(on ? value.filter((x) => x !== o.key) : [...value, o.key])}
              className={cn(
                "min-h-9 rounded-full border px-3 py-1.5 text-sm transition-colors duration-[var(--dur-fast)] disabled:opacity-40",
                on ? "border-primary bg-primary/15 text-text" : "border-border-strong bg-surface-1 text-muted [@media(hover:hover)]:hover:text-text",
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </fieldset>
  );
}

export const GENDER_BADGE: Record<string, string> = { woman: "Woman gamer", man: "Man", nonbinary: "Non-binary" };

/** Compact player card used on posts and requests. */
export function PlayerCardView({ card, opts, game = "bgmi", className }: { card: PlayerCardInfo; opts: FinderOptions; game?: string; className?: string }) {
  const g = gameOf(opts, game);
  return (
    <div className={cn("flex min-w-0 items-start gap-3", className)}>
      {card.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- Google avatar, tiny
        <img src={card.avatarUrl} alt="" width={40} height={40} className="size-10 shrink-0 rounded-full" referrerPolicy="no-referrer" />
      ) : (
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-3 font-bold text-muted">{card.name.slice(0, 1).toUpperCase()}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          <span className="truncate">{card.name}</span>
          {card.genderBadge && <Badge tone="accent">{GENDER_BADGE[card.genderBadge] ?? card.genderBadge}</Badge>}
          {card.tier && (
            <Badge tone={card.tierVerified ? "success" : "info"} title={card.tierVerified ? "Tier checked by our team from a screenshot" : "Self-reported tier"}>
              {card.tierVerified && <BadgeCheck className="mr-1 size-3.5" aria-hidden="true" />}
              {labelOf(g.tiers, card.tier)}
              {card.tierVerified && <span className="sr-only"> (verified)</span>}
            </Badge>
          )}
          <span className="text-muted" title={card.mic ? "Uses a mic" : "No mic"}>
            {card.mic ? <Mic className="size-4" aria-label="Uses a mic" /> : <MicOff className="size-4" aria-label="No mic" />}
          </span>
        </p>
        <p className="mt-0.5 text-sm text-muted">
          {[labelsOf(g.roles, card.roles).join(", "), card.playStyle && labelOf(g.playStyles, card.playStyle), labelsOf(opts.languages, card.languages).join(" / ")].filter(Boolean).join(" · ") || "No card details yet"}
        </p>
        {card.about && <p className="mt-1 text-sm break-words"><Sparkles className="mr-1 inline size-3.5 text-accent" aria-hidden="true" />{card.about}</p>}
        <EndorsementBadges list={card.endorsements} opts={opts} className="mt-2" />
      </div>
    </div>
  );
}

/** "Clutch player ×3" chips from teammates' endorsements. */
export function EndorsementBadges({ list, opts, className }: { list?: { tag: string; count: number }[]; opts: FinderOptions; className?: string }) {
  if (!list?.length) return null;
  return (
    <ul className={cn("flex flex-wrap gap-1.5", className)} aria-label="Endorsed by teammates for">
      {list.map((e) => (
        <li key={e.tag} className="flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs text-success">
          <ThumbsUp className="size-3" aria-hidden="true" />
          {labelOf(opts.endorsements ?? [], e.tag)}
          <span className="font-semibold">×{e.count}</span>
        </li>
      ))}
    </ul>
  );
}

export function timeLeft(iso: string): string {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "expired";
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? `${h}h left` : `${Math.max(1, Math.round(ms / 60_000))}m left`;
}
export function ago(iso: string): string {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
