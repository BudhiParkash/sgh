import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { env } from "../../config/env.js";
import { articleCreateSchema } from "../articles/article.routes.js";
import { categoryCreateSchema } from "../categories/category.routes.js";
import { configCreateSchema, deviceCreateSchema, weaponCreateSchema } from "../sensitivity/sensitivity.admin.js";
import { tagCreateSchema } from "../tags/tag.routes.js";
import { tournamentCreateSchema } from "../tournaments/tournament.routes.js";
import { LIMITS } from "@sgh/shared";
import { logger } from "../../config/logger.js";
import { toMediaRef } from "../media/media.service.js";
import type { AdminApiClient, ApiResult } from "./admin-client.js";
import { fetchImage, ImageFetchError } from "./fetch-image.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- API documents are passed through as JSON */

interface ContentType {
  path: string;
  perm: string;
  label: string;
  schema: z.ZodType;
  workflow: boolean;
  /** Public URL of the item (for preview links). */
  publicPath?: (d: any) => string | null;
  notes: string;
}

/** Every content type an AI agent can work with. Inbox data (people's messages) is deliberately absent. */
export const CONTENT_TYPES: Record<string, ContentType> = {
  tournament: {
    path: "/tournaments",
    perm: "tournament",
    label: "Tournament",
    schema: tournamentCreateSchema,
    workflow: true,
    publicPath: (d) => `/tournaments/${d.slug}`,
    notes:
      "officialSourceUrl must be the organiser's/KRAFTON's own announcement (website, official YouTube/Instagram/X post) — never a news site or a Google result. Also add it to `sources` with type \"official\". Leave dates, prize pool and registration link empty if the official source doesn't state them. status: rumour (not officially announced) | confirmed | ongoing | completed | cancelled | postponed. prizePool.verified=true only when the official source states the amount. `game` = id from list_reference_data.",
  },
  sensitivity: {
    path: "/sensitivity",
    perm: "sensitivity",
    label: "Sensitivity setup",
    schema: configCreateSchema,
    workflow: true,
    publicPath: (d) => `/sensitivity/${d.slug}`,
    notes:
      'provenance: "tested" ONLY when the owner gave you real test details (tester, date, device, game version) in this conversation; "community" for setups reported by players; "baseline" for a starting point derived from device class (no device link, needs deviceClass.refreshTier). Never invent test results. values: camera/ads/gyro/ads_gyro rows keyed by scope (tpp, fpp, red_dot, x2, x3, x4, x6, x8, free_look…); explanation needs 40+ words (150+ to be indexed by search engines).',
  },
  device: {
    path: "/devices",
    perm: "device",
    label: "Device",
    schema: deviceCreateSchema,
    workflow: true,
    publicPath: () => null,
    notes: "Use the manufacturer's official spec page as specSourceUrl. supportedFps = the FPS options the game offers on this phone; give fpsSourceUrl and only include values you can source.",
  },
  weapon: {
    path: "/weapons",
    perm: "weapon",
    label: "Gun guide",
    schema: weaponCreateSchema,
    workflow: true,
    publicPath: (d) => `/sensitivity/guns/${d.slug}`,
    notes: "recoilNotes needs 60+ words of original explanation (recoil pattern, range, best scopes). Do not copy text from other sites. No game artwork.",
  },
  article: {
    path: "/articles",
    perm: "article",
    label: "Article (news or guide)",
    schema: articleCreateSchema,
    workflow: true,
    publicPath: (d) => (d.category?.slug ? `/${d.category.kind === "news" ? "news" : "guides"}/${d.category.slug}/${d.slug}` : null),
    notes:
      "content = HTML (h2/h3/p/ul/ol/li/a/strong/em/blockquote/table). type: news | guide. category = id of a category with the matching kind; tags = tag ids (create missing tags with create_content type=tag). News must cite sources (official first). Write original text — no copying, no game assets, no betting/real-money content.",
  },
  category: { path: "/categories", perm: "category", label: "Category", schema: categoryCreateSchema, workflow: false, notes: "Live immediately (no review). Only the admin can create categories." },
  tag: { path: "/tags", perm: "tag", label: "Tag", schema: tagCreateSchema, workflow: false, notes: "Live immediately. Reuse existing tags before creating new ones." },
};
const TYPE_KEYS = Object.keys(CONTENT_TYPES) as [string, ...string[]];

export const EDITORIAL_GUIDELINES = `# Shivanshi Gaming Hub — editorial rules for AI assistants

You are helping the team of Shivanshi Gaming Hub (${env.SITE_URL}), an independent, English-language information site about BGMI and PUBG Mobile for players in India. It is not affiliated with KRAFTON, Tencent or any game publisher.

## Truth first
1. Never invent facts: no made-up dates, prize pools, teams, results, patch notes, device specs or sensitivity "test results". If you can't find it in a reliable source, leave the field empty and say so.
2. Tournaments need the organiser's own announcement as \`officialSourceUrl\` (KRAFTON / BGMI official site, official YouTube, Instagram or X account of the organiser). A Google search result, a news article or a Reddit post is NOT an official source — add those as additional sources with the right type, and mark the tournament \`rumour\` until it is officially announced.
3. Sensitivity setups marked "tested" must contain real test details supplied by the owner (tester name, date, device used, game version). Otherwise use "community" or "baseline".
4. Write in your own words. Never copy articles, and never upload or link game artwork, logos, screenshots or music.
5. Images (\`upload_media\`): only upload (a) images you generated or made yourself — licence \`original\`, and say how it was made in \`licenceNotes\` — or (b) official press-kit / clearly licensed images — licence \`press_kit\` or \`licensed\`, with the source URL and terms in \`licenceNotes\` and the owner in \`credit\`. Never upload game screenshots, KRAFTON/BGMI/PUBG logos or characters, player or creator photos from social media, or anything found via image search. Every image needs real alt text. Reuse existing images (\`list_media\`) before uploading.
6. No betting, gambling, entry-fee, wallet or real-money gaming content, and no hacks, mods or cheats.
7. Dates are in India Standard Time (IST, UTC+05:30). Send ISO 8601 with offset, e.g. 2026-12-20T18:00:00+05:30.

## How work flows
- Everything you create is a **draft**. Use \`content_action\` with \`submit\` to send it for review. By default a human admin reviews, verifies and publishes. If \`get_overview\` shows this agent has a \`<type>:publish\` permission (role "AI agent (publisher)"), you may also \`approve\`, \`publish\`, \`schedule\`, \`unpublish\`, \`archive\` and \`restore\` — but only when the owner asks you to, only after \`get_publish_checks\` has no blockers, and report exactly what you changed. You can never delete, or change settings, legal pages or users. Tournament verification (\`verify_tournament\`) is admin-only unless the owner delegated it; check \`get_tournament_verification\` before setting a tournament to confirmed/ongoing/completed. Attach an uploaded image by setting the item's image field (e.g. \`featuredImage\`) to the media id with \`update_content\`.
- Before submitting, run \`get_publish_checks\` and fix every blocking problem.
- Look things up before creating: \`search_content\` to avoid duplicates, \`list_reference_data\` for game, category, tag and device ids, \`get_schema\` for the exact fields.
- Updates send only the fields you change. Include \`version\` from \`get_content\` to avoid overwriting someone else's edit.
- Quality bar: helpful, specific, original. No thin pages — the site's publish checks enforce minimum word counts.
`;

// ── Standard responses ────────────────────────────────────────────
// Every tool answers with the same envelope, both as JSON text (for clients that read text) and as
// `structuredContent` (ChatGPT and other clients that read structured results). Never an empty object.
type Success = { success: true; message: string; data: unknown; version?: number };
type Failure = { success: false; error: { code: string; message: string; httpStatus?: number; details: Record<string, unknown>; hint?: string } };

function reply(body: Success | Failure): CallToolResult {
  return { ...(!body.success && { isError: true }), content: [{ type: "text", text: JSON.stringify(body, null, 2) }], structuredContent: body as unknown as Record<string, unknown> };
}
const success = (message: string, data: unknown, version?: number) => reply({ success: true, message, data: data ?? null, ...(typeof version === "number" && { version }) });
const failure = (code: string, message: string, details: Record<string, unknown> = {}, hint?: string, httpStatus?: number) =>
  reply({ success: false, error: { code, message, ...(httpStatus && { httpStatus }), details, ...(hint && { hint }) } });
const text = (message: string) => success(message, null);

/** Maps an admin-API error to a stable error code the model can act on. */
function apiFailure(r: ApiResult, what = "Item"): CallToolResult {
  const fields = r.error?.details?.length ? { fields: r.error.details } : {};
  const msg = r.error?.message ?? "Request failed";
  switch (r.status) {
    case 400:
      return failure(r.error?.code ?? "VALIDATION_ERROR", msg, fields, "Fix the listed fields and try again. get_schema shows the allowed fields.", 400);
    case 401:
      return failure("UNAUTHENTICATED", msg, {}, "The connector's sign-in expired. Reconnect the SGH connector.", 401);
    case 403:
      return failure("PERMISSION_DENIED", msg, {}, 'This AI agent\'s role does not allow that. A human admin must do it, or a Super Admin can switch this agent to the "AI agent (publisher)" role in Admin → AI agents. get_overview lists what this agent may do.', 403);
    case 404:
      return failure("CONTENT_NOT_FOUND", `${what} does not exist (or was deleted).`, {}, "Use search_content to find the right id or slug.", 404);
    case 409:
      return /someone else saved/i.test(msg)
        ? failure("VERSION_CONFLICT", msg, {}, "The item changed since you read it: call get_content again, reapply your change and send the new version.", 409)
        : failure("CONFLICT", msg, fields, undefined, 409);
    case 429:
      return failure("RATE_LIMITED", msg, {}, "Too many requests — wait a minute and retry.", 429);
    default:
      return failure(r.error?.code ?? "SERVER_ERROR", msg, {}, "The server had a problem. Try again; if it keeps failing, tell the owner.", r.status);
  }
}

export function toJsonSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    override: (ctx) => {
      const def = (ctx.zodSchema as any)._zod?.def;
      if (def?.type === "date") Object.assign(ctx.jsonSchema, { type: "string", format: "date-time" });
    },
  });
}

/** Compact view of a populated media document. */
function mediaView(m: any) {
  const ref = toMediaRef(m);
  return { id: String(m._id ?? m.id), url: ref?.url ?? null, alt: m.alt ?? "", width: m.width, height: m.height, ...(m.credit && { credit: m.credit }), ...(m.licence && { licence: m.licence }) };
}

/**
 * API document → what the model sees: `_id` → `id`, populated images compacted to {id,url,alt}, and the
 * editor's internal JSON dropped (the HTML in `content.html` is the article body).
 */
function clean(v: any, key?: string): any {
  if (Array.isArray(v)) return v.map((x) => clean(x));
  if (!v || typeof v !== "object") return v;
  if ("baseKey" in v && "variants" in v) return mediaView(v);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "__v" || (k === "json" && ["content", "description", "format"].includes(key ?? ""))) continue;
    if (k === "_id") {
      out.id ??= String(x);
      continue;
    }
    out[k] = clean(x, k);
  }
  return out;
}

/** Turns a populated value back into the id the API accepts (for merging nested objects). */
function asInput(v: any): any {
  if (Array.isArray(v)) return v.map(asInput);
  if (v && typeof v === "object") {
    if ("_id" in v || ("id" in v && ("alt" in v || "slug" in v || "key" in v))) return String(v._id ?? v.id);
    return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "_id").map(([k, x]) => [k, asInput(x)]));
  }
  return v;
}

/** Nested objects that update_content merges into the current value instead of replacing. */
const MERGE_KEYS = new Set(["seo", "prizePool", "eligibility"]);

function siteUrl(path: string | null | undefined) {
  return path ? new URL(path, env.SITE_URL).toString() : null;
}

/** Compact view of a list item so long lists fit in the model's context. */
function brief(d: any, t?: ContentType) {
  return {
    id: d.id,
    title: d.title ?? d.name ?? (d.brand ? `${d.brand} ${d.model}` : undefined),
    slug: d.slug,
    status: d.workflow?.status,
    ...(d.status && { tournamentStatus: d.status }),
    ...(d.type && { type: d.type }),
    ...(d.category?.slug && { category: d.category.slug }),
    ...(d.startDate !== undefined && { startDate: d.startDate }),
    ...(t?.publicPath && { url: siteUrl(t.publicPath(d)) }),
    version: d.version,
    updatedAt: d.updatedAt,
  };
}

const typeArg = z.enum(TYPE_KEYS).describe(`Content type: ${TYPE_KEYS.join(", ")}`);
const idArg = z.string().regex(/^[a-f\d]{24}$/i, "24-character id").describe("Item id");
const WORKFLOW_PERMS: Record<string, string> = { read: "read", create: "create", update: "update", submit: "update", approve: "publish", publish: "publish", schedule: "publish", unpublish: "publish", archive: "publish", restore: "publish" };

/** Builds the MCP server for one AI agent (stateless: one instance per HTTP request). */
export function buildMcpServer(api: AdminApiClient): McpServer {
  const server = new McpServer({ name: "shivanshi-gaming-hub", version: "1.1.0" }, { instructions: EDITORIAL_GUIDELINES, capabilities: { logging: {} } });
  const ro = { readOnlyHint: true, openWorldHint: false } as const;

  // Every tool: unexpected exceptions become a logged INTERNAL_ERROR instead of an empty/failed call.
  const register = server.registerTool.bind(server);
  (server as any).registerTool = (name: string, cfg: any, cb: (...a: any[]) => Promise<CallToolResult>) =>
    register(name, cfg, (async (...a: any[]) => {
      try {
        return await cb(...a);
      } catch (err) {
        logger.error({ err, tool: name, agentId: api.agentId }, "MCP tool failed");
        return failure("INTERNAL_ERROR", "The tool failed unexpectedly.", {}, "Try again once; if it fails again, tell the owner.");
      }
    }) as any);

  /** Reads one item by id or exact slug. */
  async function getItem(type: string, ref: { id?: string; slug?: string }): Promise<{ ok: true; doc: any } | { ok: false; res: CallToolResult }> {
    const t = CONTENT_TYPES[type]!;
    if (!ref.id === !ref.slug) return { ok: false, res: failure("INVALID_ARGUMENTS", "Send exactly one of id or slug.") };
    if (ref.id) {
      const r = await api.call<any>("GET", `${t.path}/${ref.id}`);
      if (!r.ok) return { ok: false, res: apiFailure(r, t.label) };
      if (!r.data || typeof r.data !== "object") return { ok: false, res: failure("EMPTY_RESPONSE", `The API returned no data for ${t.label} ${ref.id}.`) };
      return { ok: true, doc: r.data };
    }
    const slug = ref.slug!.trim().toLowerCase().replace(/^.*\//, "");
    const list = await api.call<any[]>("GET", `${t.path}?${new URLSearchParams({ q: slug, limit: "50" })}`);
    if (!list.ok) return { ok: false, res: apiFailure(list, t.label) };
    const hit = (list.data ?? []).find((d) => d.slug === slug);
    if (!hit) return { ok: false, res: failure("CONTENT_NOT_FOUND", `No ${t.label.toLowerCase()} has the slug "${slug}".`, {}, "Use search_content to find it.", 404) };
    return getItem(type, { id: hit.id });
  }

  function view(type: string, d: any) {
    const t = CONTENT_TYPES[type]!;
    const path = t.publicPath?.(d) ?? null;
    return { ...clean(d), publicUrl: d.workflow?.status === "published" ? siteUrl(path) : null, ...(path && { path }) };
  }

  server.registerResource("editorial-guidelines", "sgh://guidelines", { title: "Editorial guidelines", description: "Rules every AI-created item must follow", mimeType: "text/markdown" }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: "text/markdown", text: EDITORIAL_GUIDELINES }],
  }));

  server.registerTool("get_guidelines", { title: "Editorial guidelines", description: "Read the site's editorial rules. Call this first in every new conversation.", annotations: ro }, async () =>
    success("Editorial guidelines", { guidelines: EDITORIAL_GUIDELINES }),
  );

  server.registerTool(
    "get_overview",
    { title: "Dashboard overview", description: "Counts of content by status, the 'needs attention' list, and exactly what this AI agent is allowed to do (capabilities per content type).", annotations: ro },
    async () => {
      const [dash, perms] = await Promise.all([api.call("GET", "/dashboard"), api.permissions()]);
      if (!dash.ok) return apiFailure(dash);
      const has = (p: string) => perms.includes(p);
      const capabilities = Object.fromEntries(
        Object.entries(CONTENT_TYPES).map(([k, t]) => [
          k,
          {
            ...Object.fromEntries(Object.entries(t.workflow ? WORKFLOW_PERMS : { read: "read", create: "create", update: "update" }).map(([action, p]) => [action, has(`${t.perm}:${p}`)])),
            ...(k === "article" && { editOthersArticles: has("article:update_any") }),
            ...(k === "tournament" && { verify: has("tournament:verify") }),
            delete: false,
          },
        ]),
      );
      return success("Overview", {
        dashboard: dash.data,
        capabilities,
        media: { read: has("media:read"), upload: has("media:create") },
        seo: { audit: has("seo:read"), checkLinks: has("seo:read") },
        myPermissions: perms,
      });
    },
  );

  server.registerTool(
    "get_schema",
    {
      title: "Field schema",
      description: "JSON Schema of the fields for creating/updating a content type, plus type-specific rules. Call before create_content.",
      inputSchema: { type: typeArg },
      annotations: ro,
    },
    async ({ type }) => {
      const t = CONTENT_TYPES[type]!;
      return success(`${t.label} schema`, { type, label: t.label, reviewWorkflow: t.workflow, rules: t.notes, schema: toJsonSchema(t.schema) });
    },
  );

  server.registerTool(
    "list_reference_data",
    {
      title: "Reference data",
      description: "Ids you need for references: games, categories (news/guide), tags, scopes, and devices (optionally filtered by text).",
      inputSchema: { kind: z.enum(["games", "categories", "tags", "scopes", "devices"]), q: z.string().max(100).optional().describe("Filter text (categories, tags, devices)") },
      annotations: ro,
    },
    async ({ kind, q }) => {
      const qs = q ? `&q=${encodeURIComponent(q)}` : "";
      const path = { games: "/games", scopes: "/scopes", categories: `/categories?limit=100${qs}`, tags: `/tags?limit=100${qs}`, devices: `/devices?limit=100${qs}` }[kind];
      const r = await api.call<any[]>("GET", path);
      if (!r.ok) return apiFailure(r);
      const items = (r.data ?? []).map((d) => ({ id: d.id, key: d.key, name: d.name ?? d.label ?? (d.brand ? `${d.brand} ${d.model}` : undefined), slug: d.slug, kind: d.kind, ...(d.workflow && { status: d.workflow.status }) }));
      return success(`${items.length} ${kind}`, items);
    },
  );

  server.registerTool(
    "search_content",
    {
      title: "Search / list content",
      description: "List or search items of one type (newest first) by keyword (title, name, slug, excerpt), review status, and for articles category/type, for tournaments event status. Use before creating to avoid duplicates.",
      inputSchema: {
        type: typeArg,
        q: z.string().max(100).optional().describe("Keyword: matches title/name/slug (and excerpt for articles)"),
        status: z.enum(["draft", "review", "approved", "scheduled", "published", "archived"]).optional().describe("Review/publication status"),
        category: idArg.optional().describe("Articles: category id (from list_reference_data kind=categories)"),
        articleType: z.enum(["news", "guide"]).optional().describe("Articles only"),
        tournamentStatus: z.enum(["rumour", "confirmed", "ongoing", "completed", "cancelled", "postponed"]).optional().describe("Tournaments only: event status"),
        page: z.number().int().min(1).default(1),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: ro,
    },
    async ({ type, q, status, category, articleType, tournamentStatus, page, limit }) => {
      const t = CONTENT_TYPES[type]!;
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (q) params.set("q", q);
      if (status && t.workflow) params.set("status", status);
      if (type === "article" && category) params.set("category", category);
      if (type === "article" && articleType) params.set("type", articleType);
      if (type === "tournament" && tournamentStatus) params.set("tstatus", tournamentStatus);
      const r = await api.call<any[]>("GET", `${t.path}?${params}`);
      if (!r.ok) return apiFailure(r);
      const items = (r.data ?? []).map((d) => brief(d, t));
      return success(items.length ? `Found ${r.meta?.total ?? items.length} ${t.label.toLowerCase()} item(s).` : `No ${t.label.toLowerCase()} matches.`, { items, meta: r.meta });
    },
  );

  server.registerTool(
    "get_content",
    {
      title: "Get one item",
      description: "The complete item by id or slug: every field, the full HTML body (content.html for articles), populated category/tags/game/images, verification (tournaments), `version` (send it back on update_content), and publicUrl when published.",
      inputSchema: { type: typeArg, id: idArg.optional(), slug: z.string().min(1).max(200).optional().describe("Exact slug (or a site URL ending in it)") },
      annotations: ro,
    },
    async ({ type, id, slug }) => {
      const got = await getItem(type, { id, slug });
      if (!got.ok) return got.res;
      const d = view(type, got.doc);
      return success(`${CONTENT_TYPES[type]!.label}: ${d.title ?? d.name ?? d.slug ?? d.id}`, d, got.doc.version);
    },
  );

  server.registerTool(
    "create_content",
    {
      title: "Create a draft",
      description: "Create a new item. Workflow types (tournament, sensitivity, device, weapon, article) are saved as drafts for review. Get the fields with get_schema first. Follow the editorial guidelines strictly — never invent facts.",
      inputSchema: { type: typeArg, data: z.record(z.string(), z.unknown()).describe("Fields matching get_schema(type)") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ type, data }) => {
      const t = CONTENT_TYPES[type]!;
      const r = await api.call<any>("POST", t.path, data);
      if (!r.ok) return apiFailure(r, t.label);
      return success(t.workflow ? `${t.label} saved as a draft. Next: get_publish_checks, fix blockers, then content_action submit.` : `${t.label} created (live now).`, view(type, r.data), r.data?.version);
    },
  );

  server.registerTool(
    "update_content",
    {
      title: "Update an item",
      description:
        "Change some fields of an item; every field you don't send is kept. `seo`, `prizePool` and `eligibility` are merged (e.g. data={seo:{description:\"…\"}} keeps the SEO title and image). Arrays (tags, sources) and the article body (`content`) are replaced when sent. Pass `version` from get_content to avoid overwriting newer edits. Returns the full updated item.",
      inputSchema: { type: typeArg, id: idArg, data: z.record(z.string(), z.unknown()), version: z.number().int().min(0).optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ type, id, data, version }) => {
      const t = CONTENT_TYPES[type]!;
      const cur = await getItem(type, { id });
      if (!cur.ok) return cur.res;
      if (version !== undefined && version !== cur.doc.version) {
        return failure("VERSION_CONFLICT", `The item is at version ${cur.doc.version}, not ${version}: someone changed it after you read it.`, { currentVersion: cur.doc.version }, "Call get_content, reapply your change and send the new version.", 409);
      }
      const body: Record<string, unknown> = { ...data };
      for (const [k, val] of Object.entries(data)) {
        const now = cur.doc[k];
        if (MERGE_KEYS.has(k) && val && typeof val === "object" && !Array.isArray(val) && now && typeof now === "object") body[k] = { ...asInput(now), ...(val as object) };
      }
      const r = await api.call<any>("PATCH", `${t.path}/${id}`, body, { "if-match": String(cur.doc.version) });
      if (!r.ok) return apiFailure(r, t.label);
      return success(`${t.label} updated (${Object.keys(data).join(", ")}).`, view(type, r.data), r.data?.version);
    },
  );

  server.registerTool(
    "get_publish_checks",
    {
      title: "Publish checks",
      description: "What still blocks publishing (must fix) and warnings (should fix) for a workflow item.",
      inputSchema: { type: typeArg, id: idArg },
      annotations: ro,
    },
    async ({ type, id }) => {
      const t = CONTENT_TYPES[type]!;
      if (!t.workflow) return text(`${t.label} has no review workflow — it's live as soon as it's saved.`);
      const r = await api.call<{ blocking: string[]; warnings: string[] }>("GET", `${t.path}/${id}/checks`);
      if (!r.ok) return apiFailure(r, t.label);
      const canPublish = !r.data!.blocking.length;
      return success(canPublish ? "No blocking problems." : `${r.data!.blocking.length} blocking problem(s) to fix first.`, { canPublish, ...r.data });
    },
  );

  server.registerTool(
    "content_action",
    {
      title: "Workflow action",
      description:
        "Move an item through review. `submit` sends draft → review. approve/publish/schedule/unpublish/archive/restore work only if this agent's role has `<type>:publish` (role \"AI agent (publisher)\"; see get_overview capabilities); otherwise PERMISSION_DENIED. Publishing runs the publish checks. Archive duplicates instead of deleting them. Returns the new status, version and live URL.",
      inputSchema: {
        type: typeArg,
        id: idArg,
        action: z.enum(["submit", "reject", "approve", "schedule", "publish", "unpublish", "archive", "restore"]),
        note: z.string().max(500).optional().describe("Note for the reviewer: what you did, what you couldn't verify"),
        publishAt: z.string().datetime({ offset: true }).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ type, id, action, note, publishAt }) => {
      const t = CONTENT_TYPES[type]!;
      if (!t.workflow) return text(`${t.label} has no review workflow.`);
      const r = await api.call<any>("POST", `${t.path}/${id}/workflow`, { action, note, publishAt });
      if (!r.ok) return apiFailure(r, t.label);
      const d = view(type, r.data);
      return success(`${action} done: ${t.label.toLowerCase()} is now "${r.data?.workflow?.status}".`, { ...brief(r.data, t), workflow: d.workflow, publicUrl: d.publicUrl }, r.data?.version);
    },
  );

  server.registerTool(
    "get_preview_link",
    {
      title: "Preview link",
      description: "A 30-minute link to see an unpublished item exactly as it will look on the site. Share it with the owner for review.",
      inputSchema: { type: typeArg, id: idArg },
      annotations: ro,
    },
    async ({ type, id }) => {
      const t = CONTENT_TYPES[type]!;
      const item = await getItem(type, { id });
      if (!item.ok) return item.res;
      const path = t.publicPath?.(item.doc) ?? null;
      if (!t.workflow || !path) return text("This type has no preview page.");
      const tok = await api.call<{ token: string }>("GET", `${t.path}/${id}/preview-token`);
      if (!tok.ok) return apiFailure(tok, t.label);
      const url = new URL("/api/preview", env.SITE_URL);
      url.searchParams.set("token", tok.data!.token);
      url.searchParams.set("path", path);
      return success("Preview link (valid 30 minutes)", { url: url.toString(), expiresInMinutes: 30 });
    },
  );

  // ── Tournaments: verification ───────────────────────────────────
  server.registerTool(
    "get_tournament_verification",
    {
      title: "Tournament verification & sources",
      description:
        "A tournament's verification record (who verified it, when, against which official source, confidence), its official and secondary sources, and which event statuses it may be set to now. confirmed/ongoing/completed need an official source AND a recorded verification — the server refuses them otherwise.",
      inputSchema: { id: idArg },
      annotations: ro,
    },
    async ({ id }) => {
      const got = await getItem("tournament", { id });
      if (!got.ok) return got.res;
      const d = got.doc;
      const sources = (d.sources ?? []).map((s: any) => clean(s));
      const official = sources.filter((s: any) => s.type === "official");
      const v = d.verification ?? {};
      const verified = Boolean(v.lastVerifiedAt);
      const perms = await api.permissions();
      const blockers = [...(official.length ? [] : ["No official source (the organiser's or KRAFTON's own announcement)."]), ...(verified ? [] : ["No verification recorded yet — an admin must verify it against the official source."])];
      return success(verified ? "Tournament is verified." : "Tournament is NOT verified.", {
        id: String(d.id),
        name: d.name,
        tournamentStatus: d.status,
        publicationStatus: d.workflow?.status,
        officialSourceUrl: d.officialSourceUrl,
        verification: { verified, verifiedAt: v.lastVerifiedAt ?? null, verifiedBy: v.verifiedBy ? String(v.verifiedBy._id ?? v.verifiedBy) : null, verificationSource: v.sourceUrl ?? null, verificationNote: v.notes ?? null, confidence: v.confidence ?? null },
        sources: { official, secondary: sources.filter((s: any) => s.type !== "official") },
        allowedStatuses: blockers.length ? ["rumour", "cancelled", "postponed"] : ["rumour", "confirmed", "ongoing", "completed", "cancelled", "postponed"],
        blockersForConfirmedOngoingCompleted: blockers,
        canVerify: perms.includes("tournament:verify"),
        updatedAt: d.updatedAt,
        version: d.version,
      }, d.version);
    },
  );

  server.registerTool(
    "verify_tournament",
    {
      title: "Record a tournament verification",
      description:
        "Records that the tournament was checked against one of ITS OWN official sources (the organiser's/KRAFTON's announcement). Admin-only unless a Super Admin delegated `tournament:verify` to this agent — otherwise PERMISSION_DENIED. Never verify from a news article, Google result, tracker or social repost. Audited.",
      inputSchema: {
        id: idArg,
        sourceUrl: z.string().url().describe("The official source you checked — must already be in the tournament's official sources"),
        notes: z.string().min(5).max(600).describe("What you checked and what it confirms (dates, prize pool, format…)"),
        confidence: z.enum(["low", "medium", "high"]),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ id, sourceUrl, notes, confidence }) => {
      const r = await api.call<any>("POST", `/tournaments/${id}/verify`, { sourceUrl, notes, confidence });
      if (!r.ok) return apiFailure(r, "Tournament");
      return success("Verification recorded.", { id, verification: clean(r.data?.verification) }, r.data?.version);
    },
  );

  // ── Media ───────────────────────────────────────────────────────
  server.registerTool(
    "list_media",
    {
      title: "Media library",
      description: "Find images in the library (to use as featuredImage/image ids) by words in the alt text, file name or caption. Check here before uploading a new image.",
      inputSchema: { q: z.string().max(100).optional(), page: z.number().int().min(1).default(1) },
      annotations: ro,
    },
    async ({ q, page }) => {
      const params = new URLSearchParams({ page: String(page), limit: "30" });
      if (q) params.set("q", q);
      const r = await api.call<any[]>("GET", `/media?${params}`);
      if (!r.ok) return apiFailure(r, "Media");
      const items = (r.data ?? []).map((m) => ({ id: m.id, alt: m.alt, filename: m.originalFilename, credit: m.credit, licence: m.licence, category: m.category, width: m.width, height: m.height, url: m.ref?.url, usedBy: m.usageCount }));
      return success(`${items.length} image(s)`, { items, meta: r.meta });
    },
  );

  server.registerTool(
    "upload_media",
    {
      title: "Upload an image",
      description:
        "Add an image to the media library from a public https URL (preferred) or base64 data, then attach it with update_content (e.g. featuredImage = returned id). " +
        "JPEG, PNG, WebP or AVIF, at least 64×64, at most 8 MB; the site creates resized WebP/AVIF versions and strips metadata. " +
        "For base64, send a compact WebP/JPEG (ideally ≤ 300 KB, ~1280 px wide). Follow the image rules in get_guidelines: no game screenshots, logos, characters or images from image search.",
      inputSchema: {
        url: z.string().url().max(2000).optional().describe("Public https:// URL of the image file"),
        base64: z.string().max(12_000_000).optional().describe("Image bytes as base64 (a data: URL prefix is fine)"),
        filename: z.string().max(120).optional().describe("File name, e.g. bgmi-recoil-guide.webp"),
        alt: z.string().min(3).max(250).describe("What the image shows, for screen readers"),
        caption: z.string().max(300).optional(),
        credit: z.string().max(200).optional().describe("Who owns/made the image (required for press_kit and licensed)"),
        licence: z.enum(["original", "licensed", "press_kit"]).describe("original = you generated/made it; press_kit/licensed = official or licensed source"),
        licenceNotes: z.string().min(10).max(500).describe("How it was made (original) or the source URL + licence terms (press_kit/licensed)"),
        category: z.enum(["general", "tournament", "sensitivity", "article", "device", "weapon", "resource"]).default("general"),
      },
    },
    async ({ url, base64, filename, licence, credit, ...meta }) => {
      if (!url === !base64) return failure("INVALID_ARGUMENTS", "Send exactly one of url or base64.");
      if (licence !== "original" && !credit) return failure("VALIDATION_ERROR", "credit is required for press_kit and licensed images.", { fields: [{ path: "credit", message: "Required" }] });
      let file: { buffer: Buffer; filename: string };
      if (url) {
        try {
          file = await fetchImage(url, LIMITS.uploadBytesMax);
        } catch (e) {
          return failure("IMAGE_FETCH_FAILED", e instanceof ImageFetchError ? e.message : "Could not download the image.");
        }
      } else {
        const data = base64!.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return failure("VALIDATION_ERROR", "base64 is not valid base64 data.");
        const buffer = Buffer.from(data, "base64");
        if (buffer.length > LIMITS.uploadBytesMax) return failure("FILE_TOO_LARGE", "The image is larger than 8 MB.");
        file = { buffer, filename: filename ?? "image" };
      }
      const r = await api.upload<any>("/media", { ...meta, licence, credit }, { buffer: file.buffer, filename: (filename ?? file.filename).slice(0, 120) });
      if (!r.ok) return apiFailure(r, "Media");
      const m = r.data;
      return success("Image uploaded. Attach it with update_content, e.g. { featuredImage: id }.", { id: m.id, url: m.ref?.url, width: m.width, height: m.height, alt: m.alt });
    },
  );

  // ── SEO ─────────────────────────────────────────────────────────
  server.registerTool(
    "get_seo_overview",
    {
      title: "SEO audit",
      description:
        "Fresh site-wide SEO audit of published content (computed now, not cached): broken/redirected internal links with source article id+slug, target URL, reason (missing_page, unpublished_target, wrong_section, redirect, malformed_url) and suggestedFix; missing/short meta descriptions; broken canonicals; duplicate titles; missing featured images/alt text; noindex pages; sitemap counts.",
      inputSchema: {
        issueType: z.string().max(40).optional().describe("Only this issue type, e.g. broken-link, missing-description, duplicate-title, missing-featured-image"),
        entity: z.enum(["article", "tournament", "sensitivity", "device", "weapon"]).optional(),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: ro,
    },
    async ({ issueType, entity, limit }) => {
      const r = await api.call<any>("GET", "/seo/overview");
      if (!r.ok) return apiFailure(r);
      const issues = (r.data.issues as any[]).filter((i) => (!issueType || i.type === issueType) && (!entity || i.entity === entity));
      const shaped = issues.slice(0, limit).map((i) => ({
        type: i.type,
        severity: i.severity,
        entity: i.entity,
        ...(i.entity === "article" ? { sourceArticleId: i.id, sourceSlug: i.slug } : { id: i.id, slug: i.slug }),
        title: i.title,
        ...(i.targetUrl && { targetUrl: i.targetUrl }),
        ...(i.reason && { reason: i.reason }),
        ...(i.suggestedFix && { suggestedFix: i.suggestedFix }),
        message: i.message,
      }));
      return success(`${issues.length} issue(s)${issues.length > limit ? `, showing ${limit}` : ""}.`, { checkedAt: r.data.checkedAt, summary: r.data.summary, counts: r.data.counts, issues: shaped, sitemaps: r.data.sitemaps });
    },
  );

  server.registerTool(
    "check_links",
    {
      title: "Check links",
      description:
        "Check site links against the live website routes before saving or publishing. Pass `urls`, or `type`+`id` to check every link in that item's HTML. Each result: ok, reason (missing_page, unpublished_target, wrong_section, redirect, malformed_url) and suggestedFix. External links are not checked.",
      inputSchema: { urls: z.array(z.string().min(1).max(500)).max(200).optional(), type: typeArg.optional(), id: idArg.optional() },
      annotations: ro,
    },
    async ({ urls, type, id }) => {
      let list = urls ?? [];
      if (type && id) {
        const got = await getItem(type, { id });
        if (!got.ok) return got.res;
        const html = [got.doc.content?.html, got.doc.description?.html, got.doc.format?.html, got.doc.explanation?.html, got.doc.recoilNotes?.html].filter(Boolean).join(" ");
        list = [...list, ...[...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!)];
      }
      list = [...new Set(list)].filter((u) => u.startsWith("/") || /^https?:\/\/(www\.)?shivanshigaming\.com/i.test(u));
      if (!list.length) return success("No site-internal links to check.", { results: [], broken: 0 });
      const r = await api.call<any>("POST", "/seo/check-links", { urls: list });
      if (!r.ok) return apiFailure(r);
      return success(r.data.broken ? `${r.data.broken} broken link(s).` : "All links point to live pages.", r.data);
    },
  );

  // ── Prompts: ready-made tasks for the owner ──────────────────────────
  server.registerPrompt(
    "add_tournament",
    {
      title: "Add a tournament from an official announcement",
      description: "Research a BGMI/PUBG Mobile tournament and save it as a draft",
      argsSchema: { announcement: z.string().describe("Official announcement URL, or the tournament name to look up") },
    },
    ({ announcement }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Add this tournament to Shivanshi Gaming Hub as a draft: ${announcement}\n\n1. Read get_guidelines.\n2. Find the organiser's OFFICIAL announcement (KRAFTON/BGMI or the organiser's own site/social account). If you can't find one, stop and tell me.\n3. search_content type=tournament to make sure it isn't already there.\n4. get_schema type=tournament and list_reference_data kind=games.\n5. create_content with only facts stated by the official source (leave unknown fields empty) and the official link in sources.\n6. get_publish_checks, fix what you can, then content_action submit with a note listing anything you couldn't verify.\n7. Give me the get_preview_link URL.`,
          },
        },
      ],
    }),
  );
  server.registerPrompt(
    "write_guide",
    { title: "Write a gaming guide", description: "Draft an original, well-structured guide article", argsSchema: { topic: z.string().describe("Guide topic, e.g. 'best sensitivity for 120 FPS phones'") } },
    ({ topic }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Write an original guide for Shivanshi Gaming Hub about: ${topic}\n\nRead get_guidelines first. Check search_content type=article for overlap. Use list_reference_data for a guide category and tags. Aim for 900–1500 words of genuinely useful, specific advice with h2/h3 sections, a short FAQ (3–5 questions) and sources for any facts. Save with create_content type=article (type "guide"), run get_publish_checks, submit for review, and give me the preview link.`,
          },
        },
      ],
    }),
  );
  server.registerPrompt(
    "add_sensitivity_setup",
    {
      title: "Add a sensitivity setup",
      description: "Save a sensitivity setup with honest provenance",
      argsSchema: { details: z.string().describe("Device, FPS, gyro mode and the values — and whether you actually tested them") },
    },
    ({ details }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Add this sensitivity setup to Shivanshi Gaming Hub as a draft:\n${details}\n\nRead get_guidelines. Use provenance "tested" only if my message includes real test details (who, when, device, game version); otherwise ask me or use "community"/"baseline". Find the device with list_reference_data kind=devices (create it as a draft if missing, with official spec sources). get_schema type=sensitivity, then create_content, write a 150+ word explanation of why these values work and how to fine-tune them, run get_publish_checks, submit, and give me the preview link.`,
          },
        },
      ],
    }),
  );

  return server;
}
