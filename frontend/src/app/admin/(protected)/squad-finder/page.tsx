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
  const stats = useQuery({ queryKey: ["finder-stats"], queryFn: async () => (await adminFetch<{ openPosts: number; playerCards: number; playersMatched7d: number; openReports: number }>("/squad-finder/stats")).data });
  return (
    <div className="flex flex-col gap-10">
      <PageHeader title="Squad Finder" description="Moderate the public teammate board: handle player reports first, then check posts. Players reported by 3 different people have their posts hidden until you review." />
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Open reports", stats.data?.openReports],
          ["Open posts", stats.data?.openPosts],
          ["Player Cards", stats.data?.playerCards],
          ["Players matched (7 days)", stats.data?.playersMatched7d],
        ].map(([l, n]) => (
          <li key={String(l)}><Card className="p-4"><p className="text-sm text-muted">{l}</p><p className="mt-1 font-mono text-2xl font-bold">{n ?? "—"}</p></Card></li>
        ))}
      </ul>
      <Reports />
      <Posts />
    </div>
  );
}
