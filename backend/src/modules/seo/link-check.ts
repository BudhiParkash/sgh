import { publicFilter } from "../../lib/content/fields.js";
import { AdminModel } from "../admins/admin.model.js";
import { ArticleModel } from "../articles/article.model.js";
import { CategoryModel } from "../categories/category.model.js";
import { LegalPageModel } from "../legal/legal.model.js";
import { RoomModel } from "../play/play.models.js";
import { RedirectModel } from "../redirects/redirect.model.js";
import { SensitivityConfigModel } from "../sensitivity/config.model.js";
import { DeviceModel } from "../sensitivity/device.model.js";
import { WeaponModel } from "../sensitivity/weapon.model.js";
import { TagModel } from "../tags/tag.model.js";
import { TournamentModel } from "../tournaments/tournament.model.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- lean documents */

/** Pages that exist without a database record (mirrors frontend/src/app/(site)). */
const STATIC_PATHS = [
  "/", "/about", "/account", "/contact", "/custom-rooms", "/guides", "/news", "/privacy-request", "/report", "/rewards", "/saved", "/search", "/squad-finder",
  "/sensitivity", "/sensitivity/codes", "/sensitivity/compare", "/sensitivity/devices", "/sensitivity/guns",
  "/tournaments", "/tournaments/calendar", "/tournaments/cancelled", "/tournaments/completed", "/tournaments/ongoing", "/tournaments/rumours", "/tournaments/upcoming",
];

export type LinkReason = "malformed_url" | "missing_page" | "unpublished_target" | "wrong_section" | "redirect" | "scanner_error";

export interface LinkResult {
  ok: boolean;
  /** Normalised path that was checked. */
  path: string;
  reason?: LinkReason;
  message?: string;
  suggestedFix?: string;
}

/**
 * Snapshot of every live public route, built once per audit from the database (not the sitemap — noindex
 * pages, rumour tournaments and short tag pages are still real pages and must not be reported as broken).
 */
export class SiteRoutes {
  private live = new Set<string>(STATIC_PATHS);
  /** Unpublished (draft/review/archived…) paths → reason. */
  private hidden = new Map<string, string>();
  /** Last path segment → live paths ending in it (to suggest fixes for wrong-section links). */
  private bySlug = new Map<string, string[]>();
  private redirects = new Map<string, string>();

  static async load(): Promise<SiteRoutes> {
    const s = new SiteRoutes();
    const [cats, articles, hiddenArticles, tournaments, hiddenTournaments, configs, weapons, devices, tags, legal, rooms, authors, redirects] = await Promise.all([
      CategoryModel.find({ deleted: false }).select("slug kind").lean(),
      ArticleModel.find(publicFilter()).populate("category", "slug kind").select("slug category").lean(),
      ArticleModel.find({ deleted: false, "workflow.status": { $ne: "published" } }).populate("category", "slug kind").select("slug category workflow.status").lean(),
      TournamentModel.find(publicFilter()).select("slug").lean(),
      TournamentModel.find({ deleted: false, "workflow.status": { $ne: "published" } }).select("slug workflow.status").lean(),
      SensitivityConfigModel.find(publicFilter()).select("slug").lean(),
      WeaponModel.find(publicFilter()).select("slug").lean(),
      DeviceModel.find(publicFilter()).select("slug brandSlug").lean(),
      TagModel.find({ deleted: false }).select("slug").lean(),
      LegalPageModel.find(publicFilter()).select("slug").lean(),
      RoomModel.find({ published: true }).select("slug").lean(),
      AdminModel.find({ "profile.isPublic": true, status: "active" }).select("profile.slug").lean(),
      RedirectModel.find().select("from to").lean(),
    ]);
    const section = (c: any) => (c?.kind === "news" ? "news" : "guides");
    for (const c of cats as any[]) s.add(`/${section(c)}/${c.slug}`);
    for (const a of articles as any[]) if (a.category?.slug) s.add(`/${section(a.category)}/${a.category.slug}/${a.slug}`);
    for (const a of hiddenArticles as any[]) if (a.category?.slug) s.hidden.set(`/${section(a.category)}/${a.category.slug}/${a.slug}`, a.workflow?.status ?? "draft");
    for (const t of tournaments as any[]) s.add(`/tournaments/${t.slug}`);
    for (const t of hiddenTournaments as any[]) s.hidden.set(`/tournaments/${t.slug}`, t.workflow?.status ?? "draft");
    for (const c of configs as any[]) s.add(`/sensitivity/${c.slug}`);
    for (const w of weapons as any[]) s.add(`/sensitivity/guns/${w.slug}`);
    for (const d of devices as any[]) {
      s.add(`/sensitivity/devices/${d.brandSlug}`);
      s.add(`/sensitivity/devices/${d.brandSlug}/${d.slug}`);
    }
    for (const t of tags as any[]) s.add(`/tags/${t.slug}`);
    for (const l of legal as any[]) s.add(`/legal/${l.slug}`);
    for (const r of rooms as any[]) s.add(`/custom-rooms/${r.slug}`);
    for (const a of authors as any[]) if (a.profile?.slug) s.add(`/authors/${a.profile.slug}`);
    for (const r of redirects as any[]) if (r.from) s.redirects.set(r.from, r.to ?? "");
    return s;
  }

  private add(path: string) {
    this.live.add(path);
    const last = path.split("/").pop()!;
    this.bySlug.set(last, [...(this.bySlug.get(last) ?? []), path]);
  }

  has(path: string): boolean {
    return this.live.has(path);
  }

  /** Validates one href taken from article HTML. Only site-internal links are checked. */
  check(href: string): LinkResult {
    let path: string;
    try {
      const u = new URL(href, "https://shivanshigaming.com");
      if (!/^(www\.)?shivanshigaming\.com$/.test(u.hostname)) return { ok: true, path: href };
      path = decodeURIComponent(u.pathname).replace(/\/+$/, "") || "/";
    } catch {
      return { ok: false, path: href, reason: "malformed_url", message: "The link is not a valid URL." };
    }
    if (/\s|\/\//.test(path) || path !== path.toLowerCase()) {
      const fixed = path.toLowerCase().replace(/\s+/g, "-").replace(/\/{2,}/g, "/");
      return { ok: false, path, reason: "malformed_url", message: "Site URLs are lower-case with no spaces or double slashes.", ...(this.live.has(fixed) && { suggestedFix: fixed }) };
    }
    if (path.startsWith("/go/") || this.live.has(path)) return { ok: true, path };
    const redirect = this.redirects.get(path);
    if (redirect !== undefined) {
      return redirect && this.live.has(redirect.split(/[?#]/)[0]!)
        ? { ok: true, path, reason: "redirect", message: `Works, but redirects to ${redirect}. Link to the final URL.`, suggestedFix: redirect }
        : { ok: false, path, reason: "missing_page", message: redirect ? `Redirects to ${redirect}, which is not a live page.` : "Redirect has no target (410 Gone)." };
    }
    const status = this.hidden.get(path);
    if (status) return { ok: false, path, reason: "unpublished_target", message: `The target exists but is "${status}", so visitors get a 404 until it is published.` };
    const candidates = this.bySlug.get(path.split("/").pop()!) ?? [];
    if (candidates.length) {
      return { ok: false, path, reason: "wrong_section", message: "A live page with this slug exists at a different URL (wrong category or section).", suggestedFix: candidates[0] };
    }
    return { ok: false, path, reason: "missing_page", message: "No live page at this URL." };
  }
}
