"use client";

import { useCallback, useEffect, useState } from "react";
import { HeartHandshake, IdCard, Inbox, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { playerFetch, publicFetch } from "@/lib/play/client";
import { usePlayer } from "@/lib/play/context";
import type { GamerProfile, RoomDetail } from "@/lib/play/types";
import { FinderBoard } from "./finder-board";
import { PlayerCardForm } from "./finder-card-form";
import { FinderMine, type RoomContext } from "./finder-mine";
import { EndorsementBadges, useFinderOptions } from "./finder-shared";
import { QuickMatchCard } from "./finder-quick";
import { FinderTeammates } from "./finder-teammates";
import { TierVerifyCard } from "./finder-tier-verify";

const TABS = ["board", "card", "mine", "teammates"] as const;
type Tab = (typeof TABS)[number];

/** Keeps ?tab= and ?room= in the address bar so notifications and room pages can link straight in. */
function setQuery(patch: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(patch)) {
    if (v) url.searchParams.set(k, v);
    else url.searchParams.delete(k);
  }
  window.history.replaceState(null, "", url);
}

export function FinderClient() {
  const opts = useFinderOptions();
  const { me, ready, openSignIn } = usePlayer();
  const [profile, setProfile] = useState<GamerProfile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTabState] = useState<Tab>("board");
  const [pending, setPending] = useState(0);
  const [room, setRoom] = useState<RoomContext | null>(null);
  const [openNew, setOpenNew] = useState(false);

  // Read ?tab= and ?room= once on load (no useSearchParams, so the page stays static).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tab");
    const id = setTimeout(() => {
      if (t && (TABS as readonly string[]).includes(t)) setTabState(t as Tab);
    }, 0);
    const slug = q.get("room");
    if (slug) {
      publicFetch<RoomDetail>(`/rooms/${encodeURIComponent(slug)}`)
        .then((r) => {
          if (r.mode !== "solo" && r.registration !== "closed") setRoom({ slug: r.slug, title: r.title, mode: r.mode, perspective: r.perspective, registrationClosesAt: r.registrationClosesAt });
          else setQuery({ room: null });
        })
        .catch(() => setQuery({ room: null }));
    }
    return () => clearTimeout(id);
  }, []);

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
  const setTab = (t: Tab) => {
    setTabState(t);
    setQuery({ tab: t === "board" ? null : t });
  };

  if (!opts || !ready) return <Skeleton className="h-96" />;

  const gate = (label: string) => (
    <Card className="flex flex-col items-start gap-4 p-6">
      <p className="text-muted">{label}</p>
      <Button onClick={() => openSignIn("Sign in to create your Player Card and team up.")}>Sign in with Google</Button>
    </Card>
  );
  const needCard = (
    <Card className="flex flex-col items-start gap-3 p-6">
      <p className="text-muted">Create your Player Card first, then you can post on the board.</p>
      <Button onClick={() => setTab("card")}>Create my card</Button>
    </Card>
  );
  const postForRoom = () => {
    if (!me) return openSignIn("Sign in to find teammates for this room.");
    if (!profile) return setTab("card");
    setTab("mine");
    setOpenNew(true);
  };

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
      <TabsList aria-label="Squad Finder">
        <TabsTrigger value="board"><Search className="mr-2 size-4" aria-hidden="true" />Find teammates</TabsTrigger>
        <TabsTrigger value="card"><IdCard className="mr-2 size-4" aria-hidden="true" />My Player Card</TabsTrigger>
        <TabsTrigger value="mine"><Inbox className="mr-2 size-4" aria-hidden="true" />My posts &amp; requests{pending > 0 && <Badge tone="primary" className="ml-2">{pending}</Badge>}</TabsTrigger>
        <TabsTrigger value="teammates"><HeartHandshake className="mr-2 size-4" aria-hidden="true" />Teammates</TabsTrigger>
      </TabsList>

      <TabsContent value="board">
        {me && loaded && !profile && (
          <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-primary/40 p-4">
            <p className="text-sm">Create your Player Card (roles, language, play time) so squads know who you are.</p>
            <Button size="sm" onClick={() => setTab("card")}>Create my card</Button>
          </Card>
        )}
        <QuickMatchCard opts={opts} profile={profile} onNeedCard={() => setTab("card")} />
        <div className="h-4" aria-hidden="true" />
        <FinderBoard
          opts={opts}
          profile={profile}
          onNeedCard={() => setTab("card")}
          room={room}
          onClearRoom={() => {
            setRoom(null);
            setQuery({ room: null });
          }}
          onPostForRoom={postForRoom}
        />
      </TabsContent>

      <TabsContent value="card">
        {me ? (
          !loaded ? (
            <Skeleton className="h-96" />
          ) : (
            <div className="flex flex-col gap-6">
              {profile?.endorsements?.length ? (
                <Card className="flex flex-col gap-2 p-4">
                  <p className="text-sm font-semibold">Your endorsements from teammates</p>
                  <EndorsementBadges list={profile.endorsements} opts={opts} />
                </Card>
              ) : null}
              <PlayerCardForm opts={opts} profile={profile} onSaved={setProfile} />
              {profile && <TierVerifyCard opts={opts} profile={profile} />}
            </div>
          )
        ) : (
          gate("Sign in to create your Player Card. 18+ only.")
        )}
      </TabsContent>

      <TabsContent value="mine">
        {!me ? gate("Sign in to post and see your requests.") : !profile ? needCard : <FinderMine opts={opts} profile={profile} onCount={onCount} room={room} openNew={openNew} onOpenNewChange={setOpenNew} />}
      </TabsContent>

      <TabsContent value="teammates">{!me ? gate("Sign in to see and endorse your squad-mates.") : <FinderTeammates opts={opts} />}</TabsContent>
    </Tabs>
  );
}
