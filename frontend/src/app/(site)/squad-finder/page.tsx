import type { Metadata } from "next";
import Link from "next/link";
import { IdCard, ShieldCheck, UserPlus, Users } from "lucide-react";
import { FinderClient } from "@/components/play/finder-client";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Card } from "@/components/ui/card";
import { Container } from "@/components/ui/container";
import { JsonLd, breadcrumbLd } from "@/lib/seo/jsonld";
import { buildMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = buildMetadata({
  title: "BGMI Squad Finder — find teammates for squad matches",
  description:
    "No squad? Find BGMI (PUBG Mobile India) teammates by role, language, play time and tier. Post that you need a squad or that your squad needs players. Free, 18+, women-only squads available.",
  path: "/squad-finder",
});

const FAQ = [
  { q: "Is the Squad Finder free?", a: "Yes. Everything on Shivanshi Gaming Hub is free — no entry fees, no paid slots, no real money." },
  { q: "How do we play together after matching?", a: "When a request is accepted, the player joins the squad on this site. Squad members can see each other's BGMI name and Character ID, so you add each other in BGMI and play." },
  { q: "What are women-only squads?", a: "Posts that only players whose Player Card says “Woman” can see and join. Gender is optional and private — it's never shown unless you turn on the badge." },
  { q: "What are endorsements and bonus coins?", a: "After you squad up, teammates can endorse each other (Good comms, Clutch player, Shows up on time…) and the badges show on your Player Card. You also get bonus SGC coins for your first teammate found, and when your squad plays a custom room together. SGC coins have no cash value." },
  { q: "What is Quick Match?", a: "Pick a mode, perspective and the languages you speak, and we group you with 3 other players who match. A new squad is created for you with its own squad chat." },
  { q: "What does the Verified tier badge mean?", a: "The player sent a screenshot of their rank and our team checked it. Screenshots are private and deleted right after the check." },
  { q: "Can I find teammates for a specific custom room?", a: "Yes. Open the room and tap “Find teammates for this room”. Posts for a room come down automatically when its registration closes." },
  { q: "Why can't I share my number or Instagram in a post?", a: "To keep players safe from spam and harassment, contact details stay off the board. Character IDs are shared automatically once you're in the same squad." },
];

export default function SquadFinderPage() {
  return (
    <Container className="py-8 md:py-12">
      <JsonLd data={breadcrumbLd([{ name: "Home", path: "/" }, { name: "Squad Finder", path: "/squad-finder" }])} />
      <JsonLd data={{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: FAQ.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }} />
      <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Squad Finder" }]} />
      <header className="mt-4 mb-8 max-w-3xl">
        <p className="mb-2 text-xs font-semibold tracking-[0.2em] text-primary-hover uppercase">Squad Finder</p>
        <h1 className="text-display font-bold">No squad? Find your BGMI teammates</h1>
        <p className="mt-3 text-muted md:text-lg">
          Stop dropping with randoms. Find players who match your role, language and play time — or fill the open spots in your squad. Free, 18+ only, with women-only squads.
        </p>
      </header>

      <ul className="mb-10 grid gap-3 sm:grid-cols-3" aria-label="How it works">
        {[
          { icon: IdCard, t: "1. Make your Player Card", d: "Roles, tier, languages, play time and mic. Takes a minute." },
          { icon: UserPlus, t: "2. Post or request", d: "Say you need a squad, or that your squad needs players. Ask to join posts that fit you." },
          { icon: Users, t: "3. Squad up", d: "Accepted? You're in the same squad here — add each other in BGMI and play, or join a custom room together." },
        ].map((s) => (
          <li key={s.t}>
            <Card className="h-full p-4">
              <s.icon className="mb-2 size-6 text-primary" aria-hidden="true" />
              <h2 className="font-semibold">{s.t}</h2>
              <p className="mt-1 text-sm text-muted">{s.d}</p>
            </Card>
          </li>
        ))}
      </ul>

      <FinderClient />

      <section aria-labelledby="faq-h" className="mt-14 max-w-3xl">
        <h2 id="faq-h" className="mb-4 text-2xl font-bold">Questions</h2>
        <dl className="flex flex-col gap-4">
          {FAQ.map((f) => (
            <div key={f.q}>
              <dt className="font-semibold">{f.q}</dt>
              <dd className="mt-1 text-muted">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <p className="mt-10 flex items-start gap-2 text-sm text-subtle">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          18+ only. Be respectful — report or block anyone who isn&apos;t. Free to play: no entry fees, betting or real money. Read the <Link href="/legal/custom-room-rules" className="underline">community rules</Link>. Not affiliated with KRAFTON.
        </span>
      </p>
    </Container>
  );
}
