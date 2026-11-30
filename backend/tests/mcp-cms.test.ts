/* eslint-disable @typescript-eslint/no-explicit-any -- JSON tool results */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { RoleModel } from "../src/modules/admins/role.model.js";
import { ArticleModel } from "../src/modules/articles/article.model.js";
import { CategoryModel } from "../src/modules/categories/category.model.js";
import { GameModel } from "../src/modules/games/game.model.js";
import { seedReferenceData } from "../src/modules/seed.js";
import { TournamentModel } from "../src/modules/tournaments/tournament.model.js";
import { createAdmin, makeApp, signInWith2fa, type Agent } from "./helpers.js";

/**
 * Acceptance tests for ChatGPT/Claude running the CMS through the MCP server: every call goes through the
 * real MCP transport → admin API → database, as the "AI agent (publisher)" role.
 */
const app = makeApp();
let server: Server;
let base: string;
beforeAll(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const admin = (a: Agent, method: "get" | "post" | "patch", path: string) => a.agent[method](`/api/v1/admin${path}`).set("X-Forwarded-For", a.ip).set("X-CSRF-Token", a.csrf);
const textOf = (r: any) => (r.content as { text: string }[]).map((c) => c.text).join("\n");
const body = (r: any) => {
  const b = JSON.parse(textOf(r));
  expect(r.structuredContent, "structuredContent mirrors the text").toEqual(b);
  return b;
};
const dataOf = (r: any) => {
  const b = body(r);
  expect(b.success, textOf(r)).toBe(true);
  expect(b.data).toBeTruthy();
  return b.data;
};
const errOf = (r: any) => {
  const b = body(r);
  expect(b.success).toBe(false);
  expect(r.isError).toBe(true);
  return b.error;
};
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 50}`).join(" ");

async function setup() {
  await seedReferenceData();
  await createAdmin("super_admin", "owner@test.local");
  const owner = await signInWith2fa(app, "owner@test.local");
  const agentId = (await admin(owner, "post", "/ai-agents").send({ name: "ChatGPT" }).expect(201)).body.data.id as string;
  const role = await RoleModel.findOne({ key: "ai_publisher" }).lean();
  await admin(owner, "patch", `/ai-agents/${agentId}`).send({ role: String(role!._id) }).expect(200);
  const pat = (await admin(owner, "post", `/ai-agents/${agentId}/tokens`).send({ name: "ChatGPT", expiresInDays: 30 }).expect(201)).body.data.token as string;
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${pat}` } } }));
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  return { owner, client, call };
}

/** Creates and publishes an article as the human owner (so the agent edits someone else's item). */
async function publishedArticle(owner: Agent, data: Record<string, unknown>) {
  const made = await admin(owner, "post", "/articles").send({ type: "guide", excerpt: "A practical guide for BGMI players in India.", ...data });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const id = made.body.data.id as string;
  for (const action of ["submit", "approve", "publish"]) await admin(owner, "post", `/articles/${id}/workflow`).send({ action }).expect(200);
  return id;
}

describe("MCP CMS operator (AI agent publisher)", () => {
  it("articles: full read by id/slug, partial SEO update, link edits keep images, structured errors, publishing", async () => {
    const { owner, call, client } = await setup();
    const guides = (await CategoryModel.findOne({ slug: "sensitivity-guides" }).lean())!;
    const tips = (await CategoryModel.findOne({ slug: "gaming-tips" }).lean())!;

    // An image the owner uploaded through the library.
    const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: 120, g: 80, b: 240 } } }).png().toBuffer();
    const media = dataOf(await call("upload_media", { base64: png.toString("base64"), filename: "recoil.png", alt: "Violet recoil guide banner", licence: "original", licenceNotes: "Made in Figma for this guide", category: "article" }));

    const target = await publishedArticle(owner, { title: "Best sensitivity for 120 FPS", category: String(tips._id), content: `<h2>Setup</h2><p>${words(320)}</p>` });
    const html = `<h2>Recoil basics</h2><p>${words(330)}</p><p><a href="/guides/gaming-tips/best-sensitivity-for-120-fps">120 FPS guide</a></p>`;
    const id = await publishedArticle(owner, {
      title: "BGMI Recoil Control Guide",
      category: String(guides._id),
      content: html,
      featuredImage: media.id,
      seo: { title: "BGMI Recoil Control Guide (2026)", description: "How to control recoil in BGMI." },
    });

    // ── get_content by id: complete record, never {} ──
    const full = body(await call("get_content", { type: "article", id }));
    expect(full).toMatchObject({ success: true, version: expect.any(Number) });
    const a = full.data;
    expect(a).toMatchObject({ id, title: "BGMI Recoil Control Guide", slug: "bgmi-recoil-control-guide", excerpt: expect.any(String), type: "guide", workflow: { status: "published" } });
    expect(a.content.html).toContain("Recoil basics");
    expect(a.content.html).toContain(words(330));
    expect(a.content.json).toBeUndefined();
    expect(a.category).toMatchObject({ slug: "sensitivity-guides", kind: "guide" });
    expect(a.featuredImage).toMatchObject({ id: media.id, alt: "Violet recoil guide banner", url: expect.stringMatching(/\.webp$/) });
    expect(a.author).toMatchObject({ name: expect.any(String) });
    expect(a.seo).toMatchObject({ title: "BGMI Recoil Control Guide (2026)", description: "How to control recoil in BGMI." });
    expect(a.publicUrl).toBe("http://localhost:3000/guides/sensitivity-guides/bgmi-recoil-control-guide");
    expect(a).toHaveProperty("createdAt");
    expect(a).toHaveProperty("updatedAt");

    // ── by slug (or full URL), and every published article reads back ──
    expect(dataOf(await call("get_content", { type: "article", slug: "bgmi-recoil-control-guide" })).id).toBe(id);
    expect(dataOf(await call("get_content", { type: "article", slug: "https://shivanshigaming.com/guides/sensitivity-guides/bgmi-recoil-control-guide" })).id).toBe(id);
    const published = dataOf(await call("search_content", { type: "article", status: "published" })).items;
    expect(published).toHaveLength(2);
    for (const p of published) expect(dataOf(await call("get_content", { type: "article", id: p.id })).content.html.length).toBeGreaterThan(100);

    // ── search by keyword + category ──
    const byCat = dataOf(await call("search_content", { type: "article", q: "recoil", category: String(guides._id) })).items;
    expect(byCat.map((x: any) => x.id)).toEqual([id]);
    expect(byCat[0]).toMatchObject({ category: "sensitivity-guides", url: expect.stringContaining("/guides/sensitivity-guides/") });

    // ── errors are structured, never {} ──
    expect(errOf(await call("get_content", { type: "article", id: "0123456789abcdef01234567" }))).toMatchObject({ code: "CONTENT_NOT_FOUND", httpStatus: 404 });
    expect(errOf(await call("get_content", { type: "article", slug: "no-such-article" })).code).toBe("CONTENT_NOT_FOUND");
    expect(errOf(await call("get_content", { type: "article" })).code).toBe("INVALID_ARGUMENTS");
    const invalid = errOf(await call("update_content", { type: "article", id, data: { excerpt: "short" } }));
    expect(invalid).toMatchObject({ code: "VALIDATION_ERROR", details: { fields: [expect.objectContaining({ path: "excerpt" })] } });

    // ── update only the SEO description: body, SEO title and image untouched ──
    const upd = body(await call("update_content", { type: "article", id, version: full.version, data: { seo: { description: "Step-by-step BGMI recoil control: sensitivity, attachments and spray practice drills." } } }));
    expect(upd.success).toBe(true);
    expect(upd.version).toBe(full.version + 1);
    expect(upd.data.seo).toMatchObject({ title: "BGMI Recoil Control Guide (2026)", description: expect.stringMatching(/^Step-by-step/) });
    expect(upd.data.content.html).toBe(a.content.html);
    expect(upd.data.featuredImage.id).toBe(media.id);
    // Stale version → VERSION_CONFLICT.
    expect(errOf(await call("update_content", { type: "article", id, version: full.version, data: { excerpt: "Another valid excerpt for this article." } })).code).toBe("VERSION_CONFLICT");

    // ── update internal links: image and other content preserved ──
    const newHtml = a.content.html.replace("/guides/gaming-tips/best-sensitivity-for-120-fps", "/sensitivity/guns").replace("</p><p><a", '</p><p><a href="/custom-rooms">Custom rooms</a></p><p><a');
    const linked = dataOf(await call("update_content", { type: "article", id, version: upd.version, data: { content: newHtml } }));
    expect(linked.content.internalLinks).toEqual(expect.arrayContaining(["/sensitivity/guns", "/custom-rooms"]));
    expect(linked.content.html).toContain(words(330));
    expect(linked.featuredImage.id).toBe(media.id);
    expect(linked.seo.title).toBe("BGMI Recoil Control Guide (2026)");
    expect((await ArticleModel.findById(id).lean())!.workflow!.status).toBe("published");
    void target;

    // ── capabilities, checks, unpublish/publish with status + URL ──
    const caps = dataOf(await call("get_overview")).capabilities;
    expect(caps.article).toMatchObject({ read: true, create: true, update: true, submit: true, approve: true, publish: true, unpublish: true, archive: true, editOthersArticles: true, delete: false });
    expect(dataOf(await call("get_overview")).media).toEqual({ read: true, upload: true });
    expect(caps.tournament).toMatchObject({ publish: true, verify: false });
    expect(dataOf(await call("get_publish_checks", { type: "article", id }))).toMatchObject({ canPublish: true, blocking: [] });
    expect(dataOf(await call("content_action", { type: "article", id, action: "unpublish" })).workflow.status).toBe("draft");
    for (const action of ["submit", "approve"]) dataOf(await call("content_action", { type: "article", id, action }));
    const live = body(await call("content_action", { type: "article", id, action: "publish" }));
    expect(live.data).toMatchObject({ status: "published", publicUrl: "http://localhost:3000/guides/sensitivity-guides/bgmi-recoil-control-guide" });
    expect(live.version).toEqual(expect.any(Number));
    await client.close();
  });

  it("SEO audit: real pages are not reported; broken links come with source, target, reason and fix", async () => {
    const { owner, call, client } = await setup();
    const tips = (await CategoryModel.findOne({ slug: "gaming-tips" }).lean())!;
    const bgmi = (await GameModel.findOne({ key: "bgmi" }))!;
    await publishedArticle(owner, { title: "Gyro sensitivity explained", category: String(tips._id), content: `<p>${words(320)}</p>`, seo: { description: "Gyro guide." } });
    // A published rumour tournament is a real page even though it is not in the sitemap.
    const t = await admin(owner, "post", "/tournaments").send({ name: "Rumoured Winter Cup", game: String(bgmi._id), organiser: "Example", officialSourceUrl: "https://example.com/cup", description: `<p>${words(30)}</p>` });
    for (const action of ["submit", "approve", "publish"]) await admin(owner, "post", `/tournaments/${t.body.data.id}/workflow`).send({ action }).expect(200);
    await admin(owner, "post", "/articles").send({ type: "guide", title: "Unpublished draft guide", excerpt: "A draft that is not live yet at all.", category: String(tips._id), content: "<p>Draft</p>" }).expect(201);

    const links = [
      "/guides/gaming-tips/gyro-sensitivity-explained", // live
      "/tournaments/rumoured-winter-cup", // live rumour (not in sitemap)
      "/custom-rooms", // static page
      "https://shivanshigaming.com/rewards/", // absolute + trailing slash
      "/guides/sensitivity-guides/gyro-sensitivity-explained", // wrong category
      "/guides/gaming-tips/unpublished-draft-guide", // draft
      "/guides/gaming-tips/does-not-exist", // missing
    ];
    const html = `<p>${words(320)}</p>` + links.map((l, i) => `<p><a href="${l}">link ${i}</a></p>`).join("");
    const src = await publishedArticle(owner, { title: "Linking hub article", category: String(tips._id), content: html, seo: { description: "Hub." } });

    const audit = dataOf(await call("get_seo_overview", { issueType: "broken-link" }));
    expect(audit.checkedAt).toEqual(expect.any(String));
    expect(audit.summary.brokenLinks).toBe(3);
    const byTarget = Object.fromEntries(audit.issues.map((i: any) => [i.targetUrl, i]));
    expect(Object.keys(byTarget).sort()).toEqual(["/guides/gaming-tips/does-not-exist", "/guides/gaming-tips/unpublished-draft-guide", "/guides/sensitivity-guides/gyro-sensitivity-explained"]);
    expect(byTarget["/guides/sensitivity-guides/gyro-sensitivity-explained"]).toMatchObject({ sourceArticleId: src, sourceSlug: "linking-hub-article", reason: "wrong_section", suggestedFix: "/guides/gaming-tips/gyro-sensitivity-explained" });
    expect(byTarget["/guides/gaming-tips/unpublished-draft-guide"].reason).toBe("unpublished_target");
    expect(byTarget["/guides/gaming-tips/does-not-exist"].reason).toBe("missing_page");

    // check_links on the item (or a list of URLs) gives the same answers before publishing.
    const checked = dataOf(await call("check_links", { type: "article", id: src }));
    expect(checked.broken).toBe(3);
    expect(dataOf(await call("check_links", { urls: ["/sensitivity/guns", "/Guides/Bad Link"] })).results).toEqual([
      expect.objectContaining({ ok: true }),
      expect.objectContaining({ ok: false, reason: "malformed_url" }),
    ]);

    // Fix the links → fresh audit is clean.
    const cur = dataOf(await call("get_content", { type: "article", id: src }));
    const fixed = cur.content.html.replace("/guides/sensitivity-guides/gyro", "/guides/gaming-tips/gyro").replace(/<p><a href="\/guides\/gaming-tips\/(unpublished-draft-guide|does-not-exist)">link \d<\/a><\/p>/g, "");
    dataOf(await call("update_content", { type: "article", id: src, version: cur.version, data: { content: fixed } }));
    expect(dataOf(await call("get_seo_overview", { issueType: "broken-link" })).summary.brokenLinks).toBe(0);
    const missing = dataOf(await call("get_seo_overview", { issueType: "missing-featured-image" }));
    expect(missing.issues.length).toBeGreaterThan(0);
    await client.close();
  });

  it("tournaments: create, update, submit, publish; status needs an authorised verification against an official source", async () => {
    const { owner, call, client } = await setup();
    const bgmi = (await GameModel.findOne({ key: "bgmi" }))!;
    const official = "https://www.battlegroundsmobileindia.com/news/winter-series";
    const made = body(
      await call("create_content", {
        type: "tournament",
        data: { name: "BGMI Winter Series 2026", game: String(bgmi._id), organiser: "KRAFTON India", officialSourceUrl: official, sources: [{ url: official, type: "official", title: "Official announcement" }, { url: "https://news.example.com/winter", type: "news", title: "News report" }] },
      }),
    );
    expect(made.data.workflow.status).toBe("draft");
    const id = made.data.id as string;

    const upd = dataOf(await call("update_content", { type: "tournament", id, version: made.version, data: { description: `<p>${words(40)}</p>`, prizePool: { display: "₹1 crore" } } }));
    expect(upd.description.html).toContain("word1");
    expect(upd.organiser).toBe("KRAFTON India");
    // prizePool is merged, not replaced.
    const upd2 = dataOf(await call("update_content", { type: "tournament", id, data: { prizePool: { amount: 10_000_000 } } }));
    expect(upd2.prizePool).toMatchObject({ amount: 10_000_000, display: "₹1 crore", verified: false });

    expect(dataOf(await call("search_content", { type: "tournament", tournamentStatus: "rumour" })).items.map((x: any) => x.id)).toContain(id);
    expect(dataOf(await call("get_publish_checks", { type: "tournament", id })).canPublish).toBe(true);
    for (const action of ["submit", "approve", "publish"]) expect(body(await call("content_action", { type: "tournament", id, action })).success).toBe(true);
    expect((await TournamentModel.findById(id).lean())!.workflow!.status).toBe("published");

    // Not verified → can't be ongoing; the agent can read why and can't verify it itself.
    const ver = dataOf(await call("get_tournament_verification", { id }));
    expect(ver).toMatchObject({ verification: { verified: false }, canVerify: false, allowedStatuses: ["rumour", "cancelled", "postponed"] });
    expect(ver.sources.official).toHaveLength(1);
    expect(ver.sources.secondary).toHaveLength(1);
    expect(errOf(await call("update_content", { type: "tournament", id, data: { status: "ongoing" } }))).toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/verification/i) });
    expect(errOf(await call("verify_tournament", { id, sourceUrl: official, notes: "Checked the announcement", confidence: "high" })).code).toBe("PERMISSION_DENIED");

    // An admin verifies — only against one of the tournament's own official sources.
    await admin(owner, "post", `/tournaments/${id}/verify`).send({ notes: "Checked the news report", confidence: "high", sourceUrl: "https://news.example.com/winter" }).expect(400);
    await admin(owner, "post", `/tournaments/${id}/verify`).send({ notes: "Matches KRAFTON's announcement", confidence: "high", sourceUrl: official }).expect(200);
    const ver2 = dataOf(await call("get_tournament_verification", { id }));
    expect(ver2.verification).toMatchObject({ verified: true, verificationSource: official, verificationNote: "Matches KRAFTON's announcement", confidence: "high", verifiedBy: expect.any(String) });
    expect(ver2.allowedStatuses).toContain("ongoing");

    const now = dataOf(await call("update_content", { type: "tournament", id, data: { status: "ongoing" } }));
    expect(now.status).toBe("ongoing");
    expect(dataOf(await call("get_content", { type: "tournament", slug: "bgmi-winter-series-2026" })).verification.sourceUrl).toBe(official);
    await client.close();
  });
});
