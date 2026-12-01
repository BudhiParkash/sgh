import Link from "next/link";
import { BookOpen, ChevronRight, Crosshair, Gift, Swords, Trophy, Users } from "lucide-react";
import { Container } from "@/components/ui/container";
import { featureTiles } from "@/lib/site";

const ICON = { tournaments: Trophy, rooms: Swords, squad: Users, rewards: Gift, sensitivity: Crosshair, guides: BookOpen } as const;

/** Every feature one tap away, each with a one-line explanation. */
export function FeatureTiles() {
  return (
    <section aria-labelledby="features-h" className="py-8 md:py-10">
      <Container>
        <h2 id="features-h" className="mb-4 text-xl font-bold md:text-2xl">What do you want to do?</h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {featureTiles.map((t) => {
            const Icon = ICON[t.key];
            return (
              <li key={t.key}>
                <Link
                  href={t.href}
                  className="group flex h-full items-center gap-4 rounded-xl border border-border bg-surface-1 p-4 shadow-sm transition-colors duration-[var(--dur-fast)] hover:border-primary/50"
                >
                  <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Icon className="size-6" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{t.label}</span>
                    <span className="block text-sm text-muted">{t.text}</span>
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-subtle group-hover:text-primary" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      </Container>
    </section>
  );
}
