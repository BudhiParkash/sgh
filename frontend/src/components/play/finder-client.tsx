"use client";

import { useCallback, useEffect, useState } from "react";
import { IdCard, Inbox, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { playerFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { GamerProfile } from "@/lib/play/types";
import { FinderBoard } from "./finder-board";
import { PlayerCardForm } from "./finder-card-form";
import { FinderMine } from "./finder-mine";
import { useFinderOptions } from "./finder-shared";

type Tab = "board" | "card" | "mine";

export function FinderClient() {
  const opts = useFinderOptions();
  const { me, ready, openSignIn } = usePlayer();
  const [profile, setProfile] = useState<GamerProfile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>("board");
  const [pending, setPending] = useState(0);

  useEffect(() => {
    if (!me) return;
    let alive = true;
    playerFetch<GamerProfile | null>("/finder/profile?game=bgmi")
      .then((p) => {
        if (!alive) return;
        setProfile(p);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      alive = false;
    };
  }, [me]);
  const onCount = useCallback((n: number) => setPending(n), []);

  if (!opts || !ready) return <Skeleton className="h-96" />;

  const gate = (label: string) => (
    <Card className="flex flex-col items-start gap-4 p-6">
      <p className="text-muted">{label}</p>
      <Button onClick={() => openSignIn("Sign in to create your Player Card and team up.")}>Sign in with Google</Button>
    </Card>
  );

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
      <TabsList aria-label="Squad Finder">
        <TabsTrigger value="board"><Search className="mr-2 size-4" aria-hidden="true" />Find teammates</TabsTrigger>
        <TabsTrigger value="card"><IdCard className="mr-2 size-4" aria-hidden="true" />My Player Card</TabsTrigger>
        <TabsTrigger value="mine"><Inbox className="mr-2 size-4" aria-hidden="true" />My posts &amp; requests{pending > 0 && <Badge tone="primary" className="ml-2">{pending}</Badge>}</TabsTrigger>
      </TabsList>

      <TabsContent value="board">
        {me && loaded && !profile && (
          <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-primary/40 p-4">
            <p className="text-sm">Create your Player Card (roles, language, play time) so squads know who you are.</p>
            <Button size="sm" onClick={() => setTab("card")}>Create my card</Button>
          </Card>
        )}
        <FinderBoard opts={opts} profile={profile} onNeedCard={() => setTab("card")} />
      </TabsContent>

      <TabsContent value="card">
        {me ? !loaded ? <Skeleton className="h-96" /> : <PlayerCardForm opts={opts} profile={profile} onSaved={setProfile} /> : gate("Sign in to create your Player Card. 18+ only.")}
      </TabsContent>

      <TabsContent value="mine">
        {!me ? gate("Sign in to post and see your requests.") : !profile ? (
          <Card className="flex flex-col items-start gap-3 p-6">
            <p className="text-muted">Create your Player Card first, then you can post on the board.</p>
            <Button onClick={() => setTab("card")}>Create my card</Button>
          </Card>
        ) : (
          <FinderMine opts={opts} profile={profile} onCount={onCount} />
        )}
      </TabsContent>
    </Tabs>
  );
}
