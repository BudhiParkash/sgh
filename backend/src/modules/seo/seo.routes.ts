import { Router } from "express";
import { z } from "zod";
import { MIN_INDEXABLE_WORDS } from "@sgh/shared";
import { env, isTest } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import type { Cache } from "../../lib/cache.js";
import { publicFilter } from "../../lib/content/fields.js";
import { notFound } from "../../lib/errors.js";
import { ok } from "../../lib/respond.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { v, validate } from "../../middleware/validate.js";
import { SiteRoutes } from "./link-check.js";
import { ArticleModel } from "../articles/article.model.js";
import { CategoryModel } from "../categories/category.model.js";
import { LegalPageModel } from "../legal/legal.model.js";
import { SensitivityConfigModel } from "../sensitivity/config.model.js";
import { DeviceModel } from "../sensitivity/device.model.js";
import { WeaponModel } from "../sensitivity/weapon.model.js";
import { TagModel } from "../tags/tag.model.js";
import { TournamentModel } from "../tournaments/tournament.model.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- lean docs */
export interface SitemapEntry {
  path: string;
  updatedAt: string;
  images?: string[];
}
const indexable = (extra: Record<string, unknown> = {}) => publicFilter({ "seo.robots.index": { $ne: false }, ...extra });
const iso = (d: any) => new Date(d ?? Date.now()).toISOString();
const MIN_TAG_ARTICLES = 3;

/**
 * Only URLs that deserve indexing (docs/architecture/08): published, not noindex, not thin.
 * Mirrors the frontend's robots rules so sitemaps never list noindex pages.
 */
export async function sitemapEntries(type: string): Promise<SitemapEntry[]> {
  switch (type) {
    case "articles": {
      const docs = await ArticleModel.find(indexable()).populate("category", "slug kind").select("slug updatedAt category").lean();
      return docs.map((a: any) => ({ path: `/${a.category?.kind === "news" ? "news" : "guides"}/${a.category?.slug}/${a.slug}`, updatedAt: iso(a.updatedAt) }));
    }
    case "tournaments": {
      const docs = await TournamentModel.find(indexable({ status: { $ne: "rumour" } })).select("slug updatedAt").lean();
      return docs.map((t: any) => ({ path: `/tournaments/${t.slug}`, updatedAt: iso(t.updatedAt) }));
    }
    case "sensitivity": {
      const configs = await SensitivityConfigModel.find(indexable({ explanationWords: { $gte: MIN_INDEXABLE_WORDS } })).select("slug updatedAt").lean();
      const weapons = await WeaponModel.find(indexable()).select("slug updatedAt").lean();
      return [...configs.map((c: any) => ({ path: `/sensitivity/${c.slug}`, updatedAt: iso(c.updatedAt) })), ...weapons.map((w: any) => ({ path: `/sensitivity/guns/${w.slug}`, updatedAt: iso(w.updatedAt) }))];
    }
    case "devices": {
      const withConfigs = await SensitivityConfigModel.distinct("device", publicFilter({ device: { $ne: null } }));
      const devices = await DeviceModel.find(indexable({ _id: { $in: withConfigs } })).select("slug brandSlug updatedAt").lean();
      const brands = new Map<string, string>();
      for (const d of devices as any[]) if (!brands.has(d.brandSlug) || brands.get(d.brandSlug)! < iso(d.updatedAt)) brands.set(d.brandSlug, iso(d.updatedAt));
      return [...[...brands].map(([b, u]) => ({ path: `/sensitivity/devices/${b}`, updatedAt: u })), ...devices.map((d: any) => ({ path: `/sensitivity/devices/${d.brandSlug}/${d.slug}`, updatedAt: iso(d.updatedAt) }))];
    }
    case "pages": {
      const [legal, cats, tagCounts] = await Promise.all([
        LegalPageModel.find(publicFilter()).select("slug updatedAt").lean(),
        ArticleModel.aggregate([{ $match: publicFilter() }, { $group: { _id: "$category", n: { $sum: 1 }, u: { $max: "$updatedAt" } } }]),
        ArticleModel.aggregate([{ $match: publicFilter() }, { $unwind: "$tags" }, { $group: { _id: "$tags", n: { $sum: 1 }, u: { $max: "$updatedAt" } } }, { $match: { n: { $gte: MIN_TAG_ARTICLES } } }]),
      ]);
      const catDocs = await CategoryModel.find({ _id: { $in: cats.map((c) => c._id) }, deleted: false }).select("slug kind").lean();
      const tagDocs = await TagModel.find({ _id: { $in: tagCounts.map((t) => t._id) }, deleted: false }).select("slug").lean();
      const catU = new Map(cats.map((c) => [String(c._id), iso(c.u)]));
      const tagU = new Map(tagCounts.map((t) => [String(t._id), iso(t.u)]));
      return [
        ...legal.map((l: any) => ({ path: `/legal/${l.slug}`, updatedAt: iso(l.updatedAt) })),
        ...catDocs.map((c: any) => ({ path: `/${c.kind === "news" ? "news" : "guides"}/${c.slug}`, updatedAt: catU.get(String(c._id))! })),
        ...tagDocs.map((t: any) => ({ path: `/tags/${t.slug}`, updatedAt: tagU.get(String(t._id))! })),
      ];
    }
    default:
      return [];
  }
}

export const SITEMAP_TYPES = ["articles", "tournaments", "sensitivity", "devices", "pages"] as const;

export function seoPublicRoutes(cache: Cache): Router {
  const r = Router();
  r.get("/sitemap-data/:type", async (req, res) => {
    const type = String(req.params.type);
    if (!(SITEMAP_TYPES as readonly string[]).includes(type)) throw notFound();
    ok(res, await cache.cached(`sitemap:${type}`, ["sitemap", "articles", "tournaments", "sensitivity", "devices", "legal"], 600, () => sitemapEntries(type)));
  });
  /** Latest-updated timestamps per sitemap (for the sitemap index). */
  r.get("/sitemap-data", async (_req, res) => {
    ok(res, await cache.cached("sitemap:index", ["sitemap", "articles", "tournaments", "sensitivity", "devices", "legal"], 600, async () => {
      const out: { type: string; updatedAt: string | null; count: number }[] = [];
      for (const t of SITEMAP_TYPES) {
        const e = await sitemapEntries(t);
        out.push({ type: t, count: e.length, updatedAt: e.reduce<string | null>((m, x) => (!m || x.updatedAt > m ? x.updatedAt : m), null) });
      }
      return out;
    }));
  });
  return r;
}

/** Admin SEO audit: real issues found in published content. Always computed fresh (never cached). */
export function seoAdminRoutes(): Router {
  const r = Router();
  type Issue = {
    severity: "error" | "warning" | "info";
    type: string;
    entity: string;
    id: string;
    slug?: string;
    title: string;
    adminPath: string;
    message: string;
    targetUrl?: string;
    reason?: string;
    suggestedFix?: string;
  };

  r.get("/overview", requireAuth(), requirePermission("seo:read"), async (_req, res) => {
    const sets: [string, any, (d: any) => string, string][] = [
      ["article", ArticleModel, (d) => d.title, "articles"],
      ["tournament", TournamentModel, (d) => d.name, "tournaments"],
      ["sensitivity", SensitivityConfigModel, (d) => d.title, "sensitivity"],
      ["device", DeviceModel, (d) => `${d.brand} ${d.model}`, "devices"],
      ["weapon", WeaponModel, (d) => d.name, "weapons"],
    ];
    const routes = await SiteRoutes.load();
    const issues: Issue[] = [];
    const titles = new Map<string, { entity: string; id: string; slug?: string; adminPath: string }[]>();
    for (const [entity, model, titleOf, adminKey] of sets) {
      const hasImage = entity === "article" || entity === "tournament";
      const query = model.find(publicFilter()).select(`slug title name brand model seo explanationWords content.wordCount content.internalLinks${hasImage ? " featuredImage" : ""}`);
      if (hasImage) query.populate("featuredImage", "alt");
      const docs = await query.lean();
      for (const d of docs as any[]) {
        const t = (d.seo?.title || titleOf(d)).trim().toLowerCase();
        const base = { entity, id: String(d._id), slug: d.slug, title: titleOf(d), adminPath: `/admin/${adminKey}/${d._id}` };
        titles.set(t, [...(titles.get(t) ?? []), base]);
        if (!d.seo?.description) issues.push({ ...base, severity: "warning", type: "missing-description", message: "No meta description — search engines will pick text themselves." });
        else if (d.seo.description.length < 70) issues.push({ ...base, severity: "info", type: "short-description", message: `Meta description is only ${d.seo.description.length} characters (aim for 120–160).` });
        if (d.seo?.title && d.seo.title.length > 60) issues.push({ ...base, severity: "info", type: "long-title", message: `SEO title is ${d.seo.title.length}/60 characters and may be cut off.` });
        if (d.seo?.robots?.index === false) issues.push({ ...base, severity: "info", type: "noindex", message: "Published but set to noindex." });
        if (d.seo?.canonicalUrl) {
          const c = routes.check(d.seo.canonicalUrl);
          const own = /^https:\/\/(www\.)?shivanshigaming\.com/.test(d.seo.canonicalUrl);
          if (!own) issues.push({ ...base, severity: "warning", type: "external-canonical", targetUrl: d.seo.canonicalUrl, message: "Canonical URL points to another site, so this page won't rank. Clear it unless that is intended." });
          else if (!c.ok) issues.push({ ...base, severity: "error", type: "broken-canonical", targetUrl: d.seo.canonicalUrl, reason: c.reason, suggestedFix: c.suggestedFix, message: `Canonical URL is not a live page: ${c.message}` });
        }
        if (hasImage) {
          if (!d.featuredImage) issues.push({ ...base, severity: "warning", type: "missing-featured-image", message: "No featured image (social shares and listings use a default graphic)." });
          else if (!d.featuredImage.alt?.trim()) issues.push({ ...base, severity: "warning", type: "missing-alt-text", message: "Featured image has no alt text." });
        }
        if (entity === "sensitivity" && (d.explanationWords ?? 0) < MIN_INDEXABLE_WORDS) issues.push({ ...base, severity: "warning", type: "thin", message: `Explanation has ${d.explanationWords ?? 0} words (< ${MIN_INDEXABLE_WORDS}) — page is noindex.` });
        if (entity === "article" && !(d.content?.internalLinks?.length)) issues.push({ ...base, severity: "info", type: "no-internal-links", message: "No internal links to related pages." });
        if (entity === "article") {
          for (const href of d.content?.internalLinks ?? []) {
            const c = routes.check(href);
            if (c.ok && !c.reason) continue;
            issues.push({
              ...base,
              severity: c.ok ? "info" : "error",
              type: c.ok ? "redirected-link" : "broken-link",
              targetUrl: href,
              reason: c.reason,
              ...(c.suggestedFix && { suggestedFix: c.suggestedFix }),
              message: `Links to ${c.path}: ${c.message}`,
            });
          }
        }
      }
    }
    for (const [t, refs] of titles) if (refs.length > 1) for (const ref of refs) issues.push({ ...ref, severity: "error", type: "duplicate-title", title: t, message: `Title is used by ${refs.length} pages.` });

    const order = { error: 0, warning: 1, info: 2 } as const;
    issues.sort((x, y) => order[x.severity] - order[y.severity]);
    const count = (type: string) => issues.filter((i) => i.type === type).length;
    ok(res, {
      checkedAt: new Date().toISOString(),
      counts: { error: issues.filter((i) => i.severity === "error").length, warning: issues.filter((i) => i.severity === "warning").length, info: issues.filter((i) => i.severity === "info").length },
      summary: {
        brokenLinks: count("broken-link"),
        redirectedLinks: count("redirected-link"),
        missingMetaDescriptions: count("missing-description"),
        brokenCanonicalUrls: count("broken-canonical") + count("external-canonical"),
        duplicateTitles: count("duplicate-title"),
        missingFeaturedImages: count("missing-featured-image"),
        missingAltText: count("missing-alt-text"),
        noindexPages: count("noindex"),
      },
      issues: issues.slice(0, 500),
      sitemaps: await Promise.all(SITEMAP_TYPES.map(async (t) => ({ type: t, count: (await sitemapEntries(t)).length }))),
    });
  });

  /** Checks links (e.g. from a draft) against the live site's routes before saving. */
  const linksSchema = z.object({ urls: z.array(z.string().trim().min(1).max(500)).min(1).max(200) });
  r.post("/check-links", requireAuth(), requirePermission("seo:read"), validate({ body: linksSchema }), async (req, res) => {
    const { urls } = v<z.infer<typeof linksSchema>>(req.valid.body);
    const routes = await SiteRoutes.load();
    const results = urls.map((u) => ({ url: u, ...routes.check(u) }));
    ok(res, { results, broken: results.filter((x) => !x.ok).length });
  });
  return r;
}

/** IndexNow ping (Bing, Yandex…) for changed URLs. No-op without INDEXNOW_KEY. */
export async function pingIndexNow(paths: string[]): Promise<void> {
  if (!env.INDEXNOW_KEY || isTest || env.SITE_ENV !== "production" || paths.length === 0) return;
  const host = new URL(env.SITE_URL).host;
  try {
    await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key: env.INDEXNOW_KEY, keyLocation: `${env.SITE_URL}/${env.INDEXNOW_KEY}.txt`, urlList: paths.slice(0, 100).map((p) => `${env.SITE_URL}${p}`) }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    logger.warn({ err }, "IndexNow ping failed");
  }
}

export const indexNowKeyRoute = Router().get("/indexnow-key", (_req, res) => ok(res, { key: env.INDEXNOW_KEY ?? null }));
