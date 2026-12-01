"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { DropdownMenu as M } from "radix-ui";
import { ChevronDown, Search } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { mainNav } from "@/lib/site";
import { cn } from "@/lib/utils";
import { MobileNav } from "./mobile-nav";
import { SavedLink } from "@/components/retention/saved-link";
import { isActivePath, NavLink } from "./nav-link";
import { AccountButton } from "@/components/play/account-button";

const TOP = mainNav.filter((i) => i.desktop !== false && !i.more);
const MORE = mainNav.filter((i) => i.more);

/** Desktop "More" dropdown for the secondary pages. */
function MoreMenu() {
  const pathname = usePathname();
  const active = MORE.some((i) => isActivePath(pathname, i.href));
  return (
    <M.Root modal={false}>
      <M.Trigger className={cn("flex items-center gap-1 rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap", active ? "text-text" : "text-muted hover:text-text")}>
        More <ChevronDown className="size-4" aria-hidden="true" />
      </M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={8} className="z-50 min-w-48 rounded-lg border border-border bg-surface-1 p-1 shadow-lg">
          {MORE.map((i) => (
            <M.Item key={i.href} asChild>
              <Link href={i.href} aria-current={isActivePath(pathname, i.href) ? "page" : undefined} className="flex min-h-10 items-center rounded-md px-3 text-sm text-text outline-none data-[highlighted]:bg-surface-2 aria-[current=page]:font-semibold aria-[current=page]:text-primary">
                {i.label}
              </Link>
            </M.Item>
          ))}
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}

/** Solid dark header, always visible (no hide-on-scroll, no see-through effect). */
export function Header() {
  return (
    <header className="theme-dark sticky top-0 z-40 h-[var(--header-h)] border-b border-border bg-bg">
      <Container className="flex h-full items-center justify-between gap-4">
        <Link href="/" className="shrink-0 rounded-md">
          <Logo />
        </Link>

        <nav aria-label="Main" className="hidden min-[1180px]:block">
          <ul className="flex items-center gap-0.5">
            {TOP.map((item) => (
              <li key={item.href}>
                <NavLink href={item.href} className="block px-3 py-2 whitespace-nowrap aria-[current=page]:bg-surface-2">
                  {item.label}
                </NavLink>
              </li>
            ))}
            <li><MoreMenu /></li>
          </ul>
        </nav>

        <div className="flex items-center gap-1 sm:gap-2">
          <SavedLink />
          <Button asChild variant="ghost" size="icon">
            <Link href="/search" aria-label="Search"><Search className="size-5" aria-hidden="true" /></Link>
          </Button>
          <AccountButton />
          <MobileNav />
        </div>
      </Container>
    </header>
  );
}
