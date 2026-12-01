"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Gift, Home, Swords, UserRound, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { isActivePath } from "./nav-link";

const TABS = [
  { href: "/", label: "Home", icon: Home },
  { href: "/custom-rooms", label: "Rooms", icon: Swords },
  { href: "/squad-finder", label: "Squad", icon: Users },
  { href: "/rewards", label: "Rewards", icon: Gift },
  { href: "/account", label: "Account", icon: UserRound },
] as const;

/** Phone-only tab bar: the main features where the thumb reaches. Everything else is in the ☰ menu. */
export function BottomTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Quick links" className="theme-dark fixed inset-x-0 bottom-0 z-40 border-t border-border bg-bg pb-[env(safe-area-inset-bottom)] md:hidden">
      <ul className="grid grid-cols-5">
        {TABS.map(({ href, label, icon: Icon }) => {
          const active = isActivePath(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn("flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium", active ? "text-primary" : "text-muted hover:text-text")}
              >
                <Icon className="size-5" aria-hidden="true" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
