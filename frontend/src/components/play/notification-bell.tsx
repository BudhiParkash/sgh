"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Popover as P } from "radix-ui";
import { BadgeCheck, Bell, Coins, HeartHandshake, ShieldX, UserCheck, UserPlus, Users, UserX, Zap } from "lucide-react";
import { playerFetch } from "@/lib/play/client";
import type { PlayerNotification } from "@/lib/play/types";
import { cn } from "@/lib/utils";
import { ago } from "./finder-shared";

const ICON: Record<PlayerNotification["type"], typeof Bell> = {
  finder_request: UserPlus,
  finder_accepted: UserCheck,
  finder_declined: UserX,
  finder_endorsed: HeartHandshake,
  coins_bonus: Coins,
  quick_match_found: Zap,
  tier_verified: BadgeCheck,
  tier_rejected: ShieldX,
  roster_claim: UserPlus,
  roster_confirmed: UserCheck,
  roster_rejected: UserX,
  room_join_request: UserPlus,
  room_join_accepted: UserCheck,
  room_join_declined: UserX,
  room_team_placed: Users,
  room_team_unplaced: UserX,
};
const POLL_MS = 60_000;

/** Header bell for signed-in players: unread count (polled while the tab is visible) and the latest 30 notifications. */
export function NotificationBell() {
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<PlayerNotification[] | null>(null);
  const [open, setOpen] = useState(false);

  const poll = useCallback(async () => {
    try {
      setUnread((await playerFetch<{ unread: number }>("/notifications/count")).unread);
    } catch {
      /* signed out or offline */
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void poll(), 0);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  const onOpenChange = async (o: boolean) => {
    setOpen(o);
    if (!o) return;
    try {
      const res = await playerFetch<{ items: PlayerNotification[]; unread: number }>("/notifications");
      setItems(res.items);
      if (res.unread > 0) setUnread((await playerFetch<{ unread: number }>("/notifications/read", { method: "POST", body: {} })).unread);
    } catch {
      setItems((x) => x ?? []);
    }
  };

  return (
    <P.Root open={open} onOpenChange={(o) => void onOpenChange(o)}>
      <P.Trigger
        className="relative flex size-10 items-center justify-center rounded-full border border-border-strong bg-surface-2 text-muted [@media(hover:hover)]:hover:text-text"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      >
        <Bell className="size-5" aria-hidden="true" />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute -top-1 -right-1 grid min-w-5 place-items-center rounded-full bg-primary-solid px-1 text-[11px] leading-5 font-bold text-primary-fg">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </P.Trigger>
      <P.Portal>
        <P.Content align="end" sideOffset={8} collisionPadding={16} className="z-50 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-border-strong bg-surface-1 shadow-lg data-[state=open]:animate-fade-in">
          <p className="border-b border-border px-4 py-3 text-sm font-semibold">Notifications</p>
          {items === null ? (
            <p className="px-4 py-6 text-sm text-muted">Loading…</p>
          ) : items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">Nothing yet. Requests, squad updates and endorsements show up here.</p>
          ) : (
            <ul className="max-h-[60dvh] overflow-y-auto overscroll-contain">
              {items.map((n) => {
                const Icon = ICON[n.type] ?? Bell;
                const body = (
                  <>
                    <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm break-words">{n.title}</span>
                      {n.body && <span className="mt-0.5 block text-xs break-words text-muted">{n.body}</span>}
                      <span className="mt-0.5 block text-xs text-subtle">{ago(n.createdAt)}</span>
                    </span>
                    {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label="unread" />}
                  </>
                );
                const cls = cn("flex gap-3 px-4 py-3", !n.read && "bg-primary/5");
                return (
                  <li key={n.id} className="border-b border-border last:border-0">
                    {n.link ? (
                      <Link href={n.link} className={cn(cls, "[@media(hover:hover)]:hover:bg-surface-2")} onClick={() => setOpen(false)}>
                        {body}
                      </Link>
                    ) : (
                      <div className={cls}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
