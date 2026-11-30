"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Venus } from "lucide-react";
import { PageHeader, Pager, formatAdminDate } from "@/components/admin/ui";
import { PromptDialog } from "@/components/admin/play-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { adminFetch } from "@/lib/admin/api";
import { useAdmin } from "@/lib/admin/context";
import { useToast } from "@/lib/admin/toast";

interface PlayerBrief { id: string; name: string; email: string; ign: string; characterId: string; status: string }
interface Report {
  id: string;
  reason: string;
  details: string;
  status: "open" | "actioned" | "dismissed";
  action?: string;
  adminNote?: string;
  createdAt: string;
  reporter?: PlayerBrief;
  target?: PlayerBrief;
  targetReportCount: number;
  post?: { id: string; kind: string; note: string; womenOnly: boolean; status: string };
  message?: { id: string; text: string };
}
interface Post {
  id: string;
  kind: "squad_needs_players" | "player_needs_squad";
  author?: PlayerBrief;
  squad?: { name: string; tag: string; members: number };
  needCount: number;
  filled: number;
  womenOnly: boolean;
  note: string;
  status: string;
  closedReason?: string;
  createdAt: string;
  expiresAt: string;
}
type Action = "dismiss" | "remove_posts" | "reset_gender" | "ban";
const REASON: Record<string, string> = { harassment: "Harassment", fake_profile: "Fake profile", spam: "Spam / selling", cheating: "Cheating", underage: "Under 18", other: "Other" };
const ACTION: Record<Action, { label: string; help: string; danger?: boolean }> = {
  dismiss: { label: "Dismiss", help: "No action. Posts hidden automatically come back if no other reports are open." },
  remove_posts: { label: "Remove posts", help: "Takes all of the player's posts off the board and cancels their pending requests. Settles every open report on this player." },
  reset_gender: { label: "Reset gender", help: "For fake women-only profiles: sets the card's gender to “Prefer not to say” and removes their women-only posts." },
  ban: { label: "Ban player", help: "Bans the account everywhere (rooms, rewards, Squad Finder) and signs them out. Settles every open report on this player.", danger: true },
};

const who = (p?: PlayerBrief) => (p ? <Link href={`/admin/players?id=${p.id}`} className="text-secondary underline">{p.ign || p.name || p.email}</Link> : <span className="text-muted">deleted</span>);

function Reports() {
  const { can } = useAdmin();
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<Report["status"]>("open");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<null | { report: Report; action: Action }>(null);
  const q = useQuery({ queryKey: ["finder-reports", status, page], queryFn: () => adminFetch<Report[]>("/squad-finder/reports", { query: { status, page } }) });
  return (
    <section aria-labelledby="rep-h" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rep-h" className="text-xl font-bold">Player reports</h2>
        <div className="flex gap-2" role="tablist" aria-label="Report status">
          {(["open", "actioned", "dismissed"] as const).map((s) => (
            <Button key={s} role="tab" aria-selected={status === s} size="sm" variant={status === s ? "primary" : "secondary"} onClick={() => { setStatus(s); setPage(1); }}>{s[0]!.toUpperCase() + s.slice(1)}</Button>
          ))}
        </div>
      </div>
      {q.isLoading ? <Skeleton className="h-32" /> : !q.data?.data.length ? <Card className="p-6 text-sm text-muted">Nothing here.</Card> : (
        <ul className="flex flex-col gap-3">
          {q.data.data.map((r) => (
            <li key={r.id}>
              <Card className="flex flex-col gap-2 p-4">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <Badge tone={r.reason === "harassment" || r.reason === "underage" ? "danger" : "warning"}>{REASON[r.reason] ?? r.reason}</Badge>
                  {who(r.target)}
                  {r.target?.status === "banned" && <Badge tone="danger">banned</Badge>}
                  {r.targetReportCount > 1 && <span className="flex items-center gap-1 text-sm font-normal text-warning"><AlertTriangle className="size-4" aria-hidden="true" />{r.targetReportCount} reports in total</span>}
                </p>
                <p className="text-sm text-muted">Reported by {who(r.reporter)} · {formatAdminDate(r.createdAt)}</p>
                {r.details && <p className="text-sm">“{r.details}”</p>}
                {r.message && <p className="rounded-md bg-surface-2 p-2 text-sm">Squad chat message: “{r.message.text}” <span className="text-muted">· any action other than Dismiss removes it</span></p>}
                {r.post && <p className="rounded-md bg-surface-2 p-2 text-sm">Post{r.post.womenOnly && <> <Venus className="inline size-3.5" aria-label="women-only" /></>}: {r.post.note || <span className="text-muted">(no note)</span>} <span className="text-muted">· {r.post.status}</span></p>}
                {r.status === "open" && can("player:update") ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {(Object.keys(ACTION) as Action[]).map((a) => (
                      <Button key={a} size="sm" variant={ACTION[a].danger ? "danger" : a === "dismiss" ? "ghost" : "secondary"} onClick={() => setDialog({ report: r, action: a })}>{ACTION[a].label}</Button>
                    ))}
                  </div>
                ) : r.action && <p className="text-sm text-muted">Action: {ACTION[r.action as Action]?.label ?? r.action}{r.adminNote && ` — ${r.adminNote}`}</p>}
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} totalPages={q.data?.meta?.totalPages ?? 1} onPage={setPage} />
      <PromptDialog
        open={Boolean(dialog)}
        onOpenChange={(o) => !o && setDialog(null)}
        title={dialog ? `${ACTION[dialog.action].label}: ${dialog.report.target?.ign || "player"}` : ""}
        description={dialog ? ACTION[dialog.action].help : ""}
        label="Note (kept in the audit log)"
        multiline
        minLength={0}
        danger={dialog ? ACTION[dialog.action].danger : false}
        confirmLabel={dialog ? ACTION[dialog.action].label : "Confirm"}
        onSubmit={async (note) => {
          await adminFetch(`/squad-finder/reports/${dialog!.report.id}/resolve`, { method: "POST", body: { action: dialog!.action, note } });
          toast({ tone: "success", title: "Report handled" });
          void qc.invalidateQueries({ queryKey: ["finder-reports"] });
          void qc.invalidateQueries({ queryKey: ["finder-posts"] });
          void qc.invalidateQueries({ queryKey: ["finder-stats"] });
        }}
      />
    </section>
  );
}

interface Verification {
  id: string;
  tier: string;
  status: "pending" | "approved" | "rejected";
  adminNote: string;
  createdAt: string;
  handledAt?: string;
  cardTier: string;
  player?: PlayerBrief;
}
const TIERS: [string, string][] = [["bronze", "Bronze"], ["silver", "Silver"], ["gold", "Gold"], ["platinum", "Platinum"], ["diamond", "Diamond"], ["crown", "Crown"], ["ace", "Ace"], ["ace_master", "Ace Master"], ["ace_dominator", "Ace Dominator"], ["conqueror", "Conqueror"]];
const tierLabel = (k: string) => TIERS.find(([key]) => key === k)?.[1] ?? k;

function VerificationRow({ x, canDecide, onDone }: { x: Verification; canDecide: boolean; onDone: () => void }) {
  const toast = useToast();
  const [img, setImg] = useState<string | null>(null);
  const [tier, setTier] = useState(x.tier);
  const [rejecting, setRejecting] = useState(false);
  const decide = async (decision: "approve" | "reject", note = "") => {
    await adminFetch(`/squad-finder/verifications/${x.id}/decide`, { method: "POST", body: { decision, tier, note } });
    toast({ tone: "success", title: decision === "approve" ? "Tier verified" : "Screenshot rejected" });
    onDone();
  };
  return (
    <Card className="flex flex-col gap-3 p-4">
      <p className="flex flex-wrap items-center gap-2 font-semibold">
        {who(x.player)}
        <Badge tone="info">Claims {tierLabel(x.tier)}</Badge>
        {x.cardTier && x.cardTier !== x.tier && <span className="text-sm font-normal text-muted">(card says {tierLabel(x.cardTier)})</span>}
        <span className="text-sm font-normal text-muted">· {formatAdminDate(x.createdAt)}</span>
      </p>
      {x.status === "pending" ? (
        <>
          {img ? (
            // eslint-disable-next-line @next/next/no-img-element -- private data URL, not a public image
            <img src={img} alt={`Rank screenshot sent by ${x.player?.ign || "player"}`} className="max-h-[70dvh] w-auto self-start rounded-md border border-border" />
          ) : (
            <Button size="sm" variant="secondary" className="self-start" onClick={async () => setImg((await adminFetch<{ dataUrl: string }>(`/squad-finder/verifications/${x.id}/image`)).data.dataUrl)}>Show screenshot</Button>
          )}
          {canDecide && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted">Tier to approve</span>
                <select value={tier} onChange={(e) => setTier(e.target.value)} className="h-9 rounded-md border border-border-strong bg-surface-2 px-2">
                  {TIERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              <Button size="sm" disabled={!img} title={img ? undefined : "Look at the screenshot first"} onClick={() => void decide("approve")}>Approve</Button>
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setRejecting(true)}>Reject</Button>
            </div>
          )}
          <PromptDialog
            open={rejecting}
            onOpenChange={setRejecting}
            title="Reject this screenshot?"
            description="The player sees your note. The screenshot is deleted either way."
            label="Reason for the player"
            confirmLabel="Reject"
            danger
            onSubmit={async (note) => decide("reject", note)}
          />
        </>
      ) : (
        <p className="text-sm text-muted">{x.status === "approved" ? `Approved as ${tierLabel(x.tier)}` : `Rejected${x.adminNote ? ` — ${x.adminNote}` : ""}`} · screenshot deleted</p>
      )}
    </Card>
  );
}

function Verifications() {
  const { can } = useAdmin();
  const qc = useQueryClient();
  const [status, setStatus] = useState<Verification["status"]>("pending");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["finder-verifications", status, page], queryFn: () => adminFetch<Verification[]>("/squad-finder/verifications", { query: { status, page } }) });
  return (
    <section aria-labelledby="ver-h" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ver-h" className="text-xl font-bold">Tier screenshots</h2>
        <div className="flex gap-2" role="tablist" aria-label="Screenshot status">
          {(["pending", "approved", "rejected"] as const).map((s) => (
            <Button key={s} role="tab" aria-selected={status === s} size="sm" variant={status === s ? "primary" : "secondary"} onClick={() => { setStatus(s); setPage(1); }}>{s[0]!.toUpperCase() + s.slice(1)}</Button>
          ))}
        </div>
      </div>
      <p className="text-sm text-muted">Check that the screenshot is a real BGMI rank screen and the name matches the player&apos;s BGMI name. Screenshots are private and deleted after your decision.</p>
      {q.isLoading ? <Skeleton className="h-32" /> : !q.data?.data.length ? <Card className="p-6 text-sm text-muted">Nothing here.</Card> : (
        <ul className="flex flex-col gap-3">
          {q.data.data.map((x) => (
            <li key={x.id}>
              <VerificationRow x={x} canDecide={can("player:update")} onDone={() => { void qc.invalidateQueries({ queryKey: ["finder-verifications"] }); void qc.invalidateQueries({ queryKey: ["finder-stats"] }); }} />
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} totalPages={q.data?.meta?.totalPages ?? 1} onPage={setPage} />
    </section>
  );
}

function Posts() {
  const { can } = useAdmin();
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<"open" | "closed" | "removed">("open");
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<Post | null>(null);
  const q = useQuery({ queryKey: ["finder-posts", status, page], queryFn: () => adminFetch<Post[]>("/squad-finder/posts", { query: { status, page } }) });
  return (
    <section aria-labelledby="posts-h" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="posts-h" className="text-xl font-bold">Board posts</h2>
        <div className="flex gap-2" role="tablist" aria-label="Post status">
          {(["open", "closed", "removed"] as const).map((s) => (
            <Button key={s} role="tab" aria-selected={status === s} size="sm" variant={status === s ? "primary" : "secondary"} onClick={() => { setStatus(s); setPage(1); }}>{s[0]!.toUpperCase() + s.slice(1)}</Button>
          ))}
        </div>
      </div>
      {q.isLoading ? <Skeleton className="h-32" /> : !q.data?.data.length ? <Card className="p-6 text-sm text-muted">Nothing here.</Card> : (
        <ul className="flex flex-col gap-2">
          {q.data.data.map((p) => (
            <li key={p.id}>
              <Card className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={p.kind === "squad_needs_players" ? "primary" : "info"}>{p.kind === "squad_needs_players" ? `Squad needs ${p.needCount - p.filled}` : "Needs squad"}</Badge>
                    {p.womenOnly && <Badge tone="accent">Women-only</Badge>}
                    {who(p.author)}
                    {p.squad && <span className="text-muted">[{p.squad.tag}] {p.squad.name}</span>}
                  </p>
                  {p.note && <p className="mt-1 break-words">{p.note}</p>}
                  <p className="mt-1 text-xs text-muted">{formatAdminDate(p.createdAt)}{p.closedReason && ` · ${p.closedReason.replaceAll("_", " ")}`}</p>
                </div>
                {p.status === "open" && can("player:update") && <Button size="sm" variant="ghost" className="shrink-0 text-danger" onClick={() => setRemoving(p)}>Remove</Button>}
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} totalPages={q.data?.meta?.totalPages ?? 1} onPage={setPage} />
      <PromptDialog
        open={Boolean(removing)}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this post?"
        description="It leaves the board and pending requests on it are closed."
        label="Reason (audit log)"
        danger
        confirmLabel="Remove post"
        onSubmit={async (reason) => {
          await adminFetch(`/squad-finder/posts/${removing!.id}/remove`, { method: "POST", body: { reason } });
          toast({ tone: "success", title: "Post removed" });
          void qc.invalidateQueries({ queryKey: ["finder-posts"] });
        }}
      />
    </section>
  );
}

export default function SquadFinderAdminPage() {
  const stats = useQuery({ queryKey: ["finder-stats"], queryFn: async () => (await adminFetch<{ openPosts: number; playerCards: number; playersMatched7d: number; openReports: number; endorsements7d: number; bonusCoins7d: number; pendingVerifications: number }>("/squad-finder/stats")).data });
  return (
    <div className="flex flex-col gap-10">
      <PageHeader title="Squad Finder" description="Moderate the public teammate board: handle player reports first, then check posts. Players reported by 3 different people have their posts hidden until you review." />
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        {[
          ["Open reports", stats.data?.openReports],
          ["Tier screenshots to review", stats.data?.pendingVerifications],
          ["Open posts", stats.data?.openPosts],
          ["Player Cards", stats.data?.playerCards],
          ["Players matched (7 days)", stats.data?.playersMatched7d],
          ["Endorsements (7 days)", stats.data?.endorsements7d],
          ["Bonus SGC paid (7 days)", stats.data?.bonusCoins7d],
        ].map(([l, n]) => (
          <li key={String(l)}><Card className="p-4"><p className="text-sm text-muted">{l}</p><p className="mt-1 font-mono text-2xl font-bold">{n ?? "—"}</p></Card></li>
        ))}
      </ul>
      <Reports />
      <Verifications />
      <Posts />
    </div>
  );
}
