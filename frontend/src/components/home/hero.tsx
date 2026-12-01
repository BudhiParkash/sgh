import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Container } from "@/components/ui/container";

/** Plain, static homepage header (no animation, no 3D): what the site is + the two main actions. */
export function Hero() {
  return (
    <section aria-labelledby="hero-heading" className="theme-dark border-b border-border bg-bg">
      <Container className="py-10 md:py-14">
        <p className="mb-3 text-sm font-semibold text-primary">BGMI &amp; PUBG Mobile · free for players</p>
        <h1 id="hero-heading" className="max-w-3xl text-display font-bold tracking-tight">
          Tournaments, custom rooms and teammates — all in one place
        </h1>
        <p className="mt-4 max-w-2xl text-base text-muted md:text-lg">
          Join free custom rooms, find a squad, check tournament dates and get the right sensitivity for your phone.
        </p>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <Button asChild size="lg">
            <Link href="/custom-rooms">
              Join a custom room <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="secondary">
            <Link href="/squad-finder">Find a squad</Link>
          </Button>
        </div>
        <p className="mt-6 text-xs text-subtle">Independent fan platform · not affiliated with KRAFTON or Tencent Games.</p>
      </Container>
    </section>
  );
}
