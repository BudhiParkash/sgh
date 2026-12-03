import { Router, type RequestHandler } from "express";
import type { Redis } from "ioredis";
import { Types } from "mongoose";
import { z } from "zod";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { buildMeta, toSkip } from "../../lib/pagination.js";
import { created, noContent, ok } from "../../lib/respond.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { v, validate } from "../../middleware/validate.js";
import { audit } from "../audit/audit.service.js";
import {
  contactInfoProblem,
  ENDORSEMENT_TAGS,
  FINDER_GAMES,
  FINDER_GAME_KEYS,
  FINDER_LIMITS,
  finderOptions,
  GENDERS,
  keysOf,
  LANGUAGES,
  MAX_ENDORSEMENT_TAGS,
  PLAY_TIMES,
  POST_KINDS,
  REGIONS,
  REPORT_REASONS,
} from "./finder.config.js";
import { EndorsementModel, GamerProfileModel, JoinRequestModel, LfgPostModel, PlayerBlockModel, PlayerReportModel, SquadMessageModel, TierVerificationModel } from "./finder.models.js";
import { phase3CleanupForPlayer } from "./finder.phase3.js";
import { areSquadMates, blockedIds, endorsementSummary, ensureProfile, firstMatchBonus, isBlockedEitherWay, squadMates, type EndorsementCount } from "./finder.service.js";
import { eraseNotifications, notify } from "./notifications.js";
import { publicPlayerName, type PlayerSessionStore } from "./player-auth.js";
import { CoinTxModel, PlayerModel, RoomModel, SquadModel, SQUAD_MAX_MEMBERS, SQUADS_PER_PLAYER } from "./play.models.js";
import { registrationState } from "./room.service.js";

/* Squad Finder — docs/architecture/16-squad-finder.md */

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");
const HOUR = 3_600_000;
/** Open reports from this many different players hide someone's posts until an admin reviews them. */
const AUTO_HIDE_REPORTS = 3;

type Profile = InstanceType<typeof GamerProfileModel>;
type Post = InstanceType<typeof LfgPostModel>;
type Player = InstanceType<typeof PlayerModel>;

const cleanText = (field: string) => (s: string | undefined, ctx: z.RefinementCtx) => {
  const problem = s ? contactInfoProblem(s) : null;
  if (problem) ctx.addIssue({ code: "custom", path: [field], message: problem });
};
const subset = (allowed: string[], max = allowed.length, min = 0, minMessage?: string) =>
  z
    .array(z.string().refine((x) => allowed.includes(x), "Unknown option"))
    .min(min, minMessage)
    .max(max)
    .transform((a) => [...new Set(a)]);
const oneOf = (allowed: string[]) => z.union([z.literal(""), z.string().refine((x) => allowed.includes(x), "Unknown option")]);

function profileSchemaFor(game: string) {
  const g = FINDER_GAMES[game]!;
  return z
    .object({
      roles: subset(keysOf(g.roles), 3).default([]),
      playStyle: oneOf(keysOf(g.playStyles)).default(""),
      modes: subset(keysOf(g.modes)).default([]),
      perspectives: subset(keysOf(g.perspectives)).default([]),
      maps: subset(keysOf(g.maps)).default([]),
      tier: oneOf(keysOf(g.tiers)).default(""),
      languages: subset(keysOf(LANGUAGES), 5, 1, "Pick at least one language"),
      region: oneOf(keysOf(REGIONS)).default(""),
      playTimes: subset(keysOf(PLAY_TIMES)).default([]),
      mic: z.boolean().default(false),
      about: z.string().trim().max(160).default(""),
      gender: z.enum(GENDERS).default("undisclosed"),
      showGenderBadge: z.boolean().default(false),
    })
    .superRefine((b, ctx) => cleanText("about")(b.about, ctx));
}

function postSchemaFor(game: string) {
  const g = FINDER_GAMES[game]!;
  return z
    .object({
      game: z.literal(game).default(game),
      kind: z.enum(POST_KINDS),
      squadId: objectId.optional(),
      needCount: z.number().int().min(1).max(4).default(1),
      roles: subset(keysOf(g.roles), 5).default([]),
      modes: subset(keysOf(g.modes), undefined, 1, "Pick at least one mode"),
      perspective: oneOf(keysOf(g.perspectives)).default(""),
      languages: subset(keysOf(LANGUAGES), 5, 1, "Pick at least one language"),
      playTimes: subset(keysOf(PLAY_TIMES)).default([]),
      tier: oneOf(keysOf(g.tiers)).default(""),
      mic: z.boolean().default(false),
      womenOnly: z.boolean().default(false),
      /** Optional custom room (slug) this post is for. */
      roomSlug: z.string().trim().max(140).optional(),
      note: z.string().trim().max(200).default(""),
      hours: z.union(FINDER_LIMITS.postHours.map((h) => z.literal(h)) as unknown as [z.ZodLiteral<6>, z.ZodLiteral<12>, z.ZodLiteral<24>]).default(FINDER_LIMITS.defaultPostHours as 24),
    })
    .superRefine((b, ctx) => {
      cleanText("note")(b.note, ctx);
      if (b.kind === "squad_needs_players" && !b.squadId) ctx.addIssue({ code: "custom", path: ["squadId"], message: "Pick the squad that needs players." });
    });
}

const listSchema = z.object({
  game: z.enum(FINDER_GAME_KEYS).default("bgmi"),
  kind: z.enum(POST_KINDS).optional(),
  mode: z.string().max(30).optional(),
  role: z.string().max(30).optional(),
  language: z.string().max(10).optional(),
  playTime: z.string().max(20).optional(),
  perspective: z.string().max(10).optional(),
  tier: z.string().max(30).optional(),
  mic: z.enum(["true", "false"]).optional(),
  womenOnly: z.enum(["true", "false"]).optional(),
  /** Custom room slug: only posts for that room. */
  room: z.string().trim().max(140).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// ── Shared helpers ─────────────────────────────────────────────────────────
const openFilter = () => ({ status: "open" as const, expiresAt: { $gt: new Date() } });

function cardOf(p: Player | undefined, prof: Profile | undefined, endorsements: EndorsementCount[] = []) {
  return {
    id: p ? String(p._id) : "",
    name: publicPlayerName(p),
    avatarUrl: p?.avatarUrl ?? "",
    roles: prof?.roles ?? [],
    playStyle: prof?.playStyle ?? "",
    tier: prof?.tier ?? "",
    /** An admin checked a screenshot of this tier. */
    tierVerified: Boolean(prof?.verifiedTier && prof.verifiedTier === prof.tier),
    languages: prof?.languages ?? [],
    region: prof?.region ?? "",
    playTimes: prof?.playTimes ?? [],
    mic: prof?.mic ?? false,
    about: prof?.about ?? "",
    /** Only when the player chose to show it. */
    genderBadge: prof?.showGenderBadge && prof.gender !== "undisclosed" ? prof.gender : undefined,
    /** Top endorsements from teammates. */
    endorsements: endorsements.slice(0, 3),
    endorsementTotal: endorsements.reduce((n, e) => n + e.count, 0),
  };
}

async function postDtos(posts: Post[], viewer?: Types.ObjectId) {
  const authorIds = posts.map((p) => p.author);
  const [players, profiles, squads, myReqs, endorsements, rooms] = await Promise.all([
    PlayerModel.find({ _id: { $in: authorIds } }),
    GamerProfileModel.find({ player: { $in: authorIds } }),
    SquadModel.find({ _id: { $in: posts.map((p) => p.squad).filter(Boolean) } }).select("name tag members disbandedAt"),
    viewer ? JoinRequestModel.find({ from: viewer, post: { $in: posts.map((p) => p._id) } }).sort({ createdAt: -1 }) : [],
    endorsementSummary(authorIds, posts[0]?.game ?? "bgmi"),
    RoomModel.find({ _id: { $in: posts.map((p) => p.room).filter(Boolean) } }).select("slug title mode registrationClosesAt"),
  ]);
  return posts.map((p) => {
    const sq = p.squad ? squads.find((s) => s._id.equals(p.squad!)) : undefined;
    const req = myReqs.find((r) => r.post.equals(p._id));
    const room = p.room ? rooms.find((x) => x._id.equals(p.room!)) : undefined;
    return {
      id: p.id,
      game: p.game,
      kind: p.kind,
      author: cardOf(players.find((x) => x._id.equals(p.author)), profiles.find((x) => x.player.equals(p.author) && x.game === p.game), endorsements.get(String(p.author))),
      room: room ? { slug: room.slug, title: room.title, mode: room.mode, registrationClosesAt: room.registrationClosesAt } : undefined,
      squad: sq ? { id: sq.id, name: sq.name, tag: sq.tag, members: sq.members.length } : undefined,
      needCount: p.needCount,
      filled: p.filled,
      roles: p.roles,
      modes: p.modes,
      perspective: p.perspective,
      languages: p.languages,
      playTimes: p.playTimes,
      tier: p.tier,
      mic: p.mic,
      womenOnly: p.womenOnly,
      note: p.note,
      status: p.status !== "open" ? p.status : p.expiresAt <= new Date() ? "expired" : "open",
      closedReason: p.closedReason || undefined,
      createdAt: (p as unknown as { createdAt: Date }).createdAt,
      expiresAt: p.expiresAt,
      mine: viewer ? p.author.equals(viewer) : false,
      myRequest: req ? { id: req.id, status: req.status } : undefined,
    };
  });
}

/** Adds a player to a squad atomically (same limits as joining with an invite code). */
async function addToSquad(squadId: Types.ObjectId, playerId: Types.ObjectId) {
  if ((await SquadModel.countDocuments({ "members.player": playerId, disbandedAt: null })) >= SQUADS_PER_PLAYER) throw conflict(`That player is already in ${SQUADS_PER_PLAYER} squads (the maximum).`);
  const sq = await SquadModel.findOneAndUpdate(
    { _id: squadId, disbandedAt: null, "members.player": { $ne: playerId }, [`members.${SQUAD_MAX_MEMBERS - 1}`]: { $exists: false } },
    { $push: { members: { player: playerId, joinedAt: new Date() } } },
    { new: true },
  );
  if (!sq) {
    const s = await SquadModel.findOne({ _id: squadId, disbandedAt: null });
    if (!s) throw conflict("That squad no longer exists.");
    if (s.members.some((m) => m.player.equals(playerId))) throw conflict("Already in this squad.");
    throw conflict(`The squad is full (${SQUAD_MAX_MEMBERS} members).`);
  }
  return sq;
}

async function expirePending(postId: Types.ObjectId) {
  await JoinRequestModel.updateMany({ post: postId, status: "pending" }, { $set: { status: "expired", answeredAt: new Date() } });
}

/**
 * Called when a player deletes their account or is banned: their posts leave the board and pending
 * requests to/from them are cancelled. On deletion the card and blocks are erased too.
 */
export async function finderCleanupForPlayer(playerId: Types.ObjectId, opts: { erase: boolean; reason: string }) {
  const posts = await LfgPostModel.find({ author: playerId, status: "open" }).select("_id");
  await LfgPostModel.updateMany({ _id: { $in: posts.map((p) => p._id) } }, { $set: { status: opts.erase ? "closed" : "removed", closedReason: opts.reason } });
  await JoinRequestModel.updateMany({ $or: [{ from: playerId }, { to: playerId }, { joiner: playerId }, { post: { $in: posts.map((p) => p._id) } }], status: "pending" }, { $set: { status: "cancelled", answeredAt: new Date() } });
  if (opts.erase) {
    await GamerProfileModel.deleteMany({ player: playerId });
    await PlayerBlockModel.deleteMany({ $or: [{ blocker: playerId }, { blocked: playerId }] });
    await LfgPostModel.updateMany({ author: playerId }, { $set: { note: "" } });
    await JoinRequestModel.updateMany({ $or: [{ from: playerId }, { to: playerId }] }, { $set: { message: "" } });
    await EndorsementModel.deleteMany({ $or: [{ from: playerId }, { to: playerId }] });
    await eraseNotifications(playerId);
  }
  await phase3CleanupForPlayer(playerId, { erase: opts.erase });
}

// ── Public ─────────────────────────────────────────────────────────────────
export function finderPublicRoutes(): Router {
  const r = Router();
  r.get("/squad-finder/options", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    ok(res, finderOptions());
  });
  return r;
}

// ── Player (mounted under /player/finder; session + CSRF already applied) ─
export function finderPlayerRoutes(redis: Redis, auth: RequestHandler): Router {
  const r = Router();
  const me = (req: Parameters<RequestHandler>[0]) => req.player!._id;

  const loadProfile = (player: Types.ObjectId, game: string) => GamerProfileModel.findOne({ player, game });
  /** Posting and requesting need a complete identity so teammates can add each other in-game. */
  /** Teammates need your BGMI name + Character ID to add you in-game; the Player Card is created automatically. */
  const requireReady = async (p: Player, game: string, hint: Parameters<typeof ensureProfile>[2] = {}) => {
    if (!p.ign || !p.characterId) throw badRequest("Add your BGMI name and Character ID first — your squad needs them to add you in-game.");
    return ensureProfile(p._id, game, hint);
  };

  // Player card
  r.get("/profile", auth, validate({ query: z.object({ game: z.enum(FINDER_GAME_KEYS).default("bgmi") }) }), async (req, res) => {
    const { game } = v<{ game: string }>(req.valid.query);
    const prof = await loadProfile(me(req), game);
    const endorsements = (await endorsementSummary([me(req)], game)).get(String(me(req))) ?? [];
    ok(res, prof ? { game, ...pickProfile(prof), complete: Boolean(req.player!.ign && req.player!.characterId), endorsements } : null);
  });
  r.put("/profile", auth, validate({ query: z.object({ game: z.enum(FINDER_GAME_KEYS).default("bgmi") }) }), async (req, res) => {
    const { game } = v<{ game: string }>(req.valid.query);
    const parsed = profileSchemaFor(game).safeParse(req.body);
    if (!parsed.success) throw badRequest("Please check the highlighted fields.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const body = parsed.data;
    if (body.gender !== "woman") {
      // Women-only posts need a "woman" card; changing it closes them.
      await LfgPostModel.updateMany({ author: me(req), womenOnly: true, status: "open" }, { $set: { status: "closed", closedReason: "profile_changed" } });
    }
    const prof = await GamerProfileModel.findOneAndUpdate({ player: me(req), game }, { $set: body }, { new: true, upsert: true, setDefaultsOnInsert: true });
    const endorsements = (await endorsementSummary([me(req)], game)).get(String(me(req))) ?? [];
    ok(res, { game, ...pickProfile(prof), complete: Boolean(req.player!.ign && req.player!.characterId), endorsements });
  });

  // Board (signed-out visitors can browse; women-only posts are listed only to players whose card says "woman")
  r.get("/posts", validate({ query: listSchema }), async (req, res) => {
    const q = v<z.infer<typeof listSchema>>(req.valid.query);
    const viewerId = req.playerSession?.playerId && Types.ObjectId.isValid(req.playerSession.playerId) ? new Types.ObjectId(req.playerSession.playerId) : undefined;
    const viewerProfile = viewerId ? await loadProfile(viewerId, q.game) : null;
    const filter: Record<string, unknown> = { game: q.game, ...openFilter() };
    if (q.kind) filter.kind = q.kind;
    if (q.mode) filter.modes = q.mode;
    if (q.role) filter.roles = q.role;
    if (q.language) filter.languages = q.language;
    if (q.playTime) filter.playTimes = q.playTime;
    if (q.perspective) filter.perspective = { $in: [q.perspective, ""] };
    if (q.tier) filter.tier = q.tier;
    if (q.mic === "true") filter.mic = true;
    if (q.room) {
      const room = await RoomModel.findOne({ slug: q.room, published: true }).select("_id");
      if (!room) return ok(res, [], buildMeta(q, 0));
      filter.room = room._id;
    }
    const canSeeWomenOnly = viewerProfile?.gender === "woman";
    if (q.womenOnly === "true") {
      if (!canSeeWomenOnly) return ok(res, [], buildMeta(q, 0));
      filter.womenOnly = true;
    } else if (!canSeeWomenOnly) filter.womenOnly = false;
    if (viewerId) {
      const hidden = await blockedIds(viewerId);
      if (hidden.length) filter.author = { $nin: hidden };
    }
    const [posts, total] = await Promise.all([LfgPostModel.find(filter).sort({ createdAt: -1 }).skip(toSkip(q)).limit(q.limit), LfgPostModel.countDocuments(filter)]);
    ok(res, await postDtos(posts, viewerId), buildMeta(q, total));
  });

  r.get("/posts/mine", auth, async (req, res) => {
    const posts = await LfgPostModel.find({ author: me(req), $or: [{ status: "open" }, { updatedAt: { $gte: new Date(Date.now() - 7 * 24 * HOUR) } }] }).sort({ createdAt: -1 }).limit(20);
    ok(res, await postDtos(posts, me(req)));
  });

  r.post("/posts", auth, rateLimit(redis, { name: "finder-post", points: 10, durationSec: 24 * 3600, key: (req) => req.playerSession!.playerId }), async (req, res) => {
    const game = typeof req.body?.game === "string" && FINDER_GAMES[req.body.game] ? req.body.game : "bgmi";
    const parsed = postSchemaFor(game).safeParse(req.body);
    if (!parsed.success) throw badRequest("Please check the highlighted fields.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const b = parsed.data;
    const p = req.player!;
    const prof = await requireReady(p, game, {
      languages: b.languages,
      modes: b.modes,
      ...(b.kind === "player_needs_squad" && { roles: b.roles, playTimes: b.playTimes, tier: b.tier, mic: b.mic }),
      ...(b.perspective && { perspectives: [b.perspective] }),
    });
    if ((await LfgPostModel.countDocuments({ author: p._id, ...openFilter() })) >= FINDER_LIMITS.openPostsPerPlayer) throw conflict(`You can have ${FINDER_LIMITS.openPostsPerPlayer} open posts at a time. Close one first.`);
    if (b.womenOnly && prof.gender !== "woman") throw forbidden("Women-only posts are for players whose Player Card says Woman.");
    let expiresAt = new Date(Date.now() + b.hours * HOUR);
    let roomId: Types.ObjectId | undefined;
    if (b.roomSlug) {
      const room = await RoomModel.findOne({ slug: b.roomSlug, published: true });
      if (!room) throw notFound("That custom room wasn't found.");
      if (room.mode === "solo") throw badRequest("That room is solo — no teammates needed.");
      if (registrationState(room) === "closed") throw conflict("Registration for that room has closed.");
      roomId = room._id;
      // A room post is useless once registration closes.
      if (room.registrationClosesAt < expiresAt) expiresAt = room.registrationClosesAt;
    }
    let squad: Types.ObjectId | undefined;
    let needCount = 1;
    if (b.kind === "squad_needs_players") {
      const sq = await SquadModel.findOne({ _id: b.squadId, disbandedAt: null, captain: p._id });
      if (!sq) throw forbidden("Only the squad's captain can post for it.");
      const space = SQUAD_MAX_MEMBERS - sq.members.length;
      if (space < 1) throw conflict("Your squad is already full.");
      if (b.needCount > space) throw badRequest(`Your squad has room for ${space} more.`, [{ path: "needCount", message: `Up to ${space}` }]);
      if (await LfgPostModel.exists({ squad: sq._id, ...openFilter() })) throw conflict("This squad already has an open post.");
      squad = sq._id;
      needCount = b.needCount;
    }
    const post = await LfgPostModel.create({
      game,
      kind: b.kind,
      author: p._id,
      squad,
      needCount,
      // A player post describes the player, so it starts from their card when left empty.
      roles: b.kind === "player_needs_squad" && !b.roles.length ? prof.roles : b.roles,
      modes: b.modes,
      perspective: b.perspective,
      languages: b.languages,
      playTimes: b.playTimes.length || b.kind === "squad_needs_players" ? b.playTimes : prof.playTimes,
      tier: b.tier || (b.kind === "player_needs_squad" ? prof.tier : ""),
      mic: b.mic,
      womenOnly: b.womenOnly,
      room: roomId,
      note: b.note,
      expiresAt,
    });
    created(res, (await postDtos([post], p._id))[0]);
  });

  r.post("/posts/:id/close", auth, async (req, res) => {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw notFound();
    const post = await LfgPostModel.findOneAndUpdate({ _id: id, author: me(req), status: "open" }, { $set: { status: "closed", closedReason: "closed_by_author" } }, { new: true });
    if (!post) throw notFound("Post not found or already closed.");
    await expirePending(post._id);
    ok(res, (await postDtos([post], me(req)))[0]);
  });

  // Join requests
  const requestSchema = z.object({ message: z.string().trim().max(150).default(""), squadId: objectId.optional() }).superRefine((b, ctx) => cleanText("message")(b.message, ctx));
  r.post(
    "/posts/:id/requests",
    auth,
    rateLimit(redis, { name: "finder-request", points: 10, durationSec: 3600, key: (req) => req.playerSession!.playerId }),
    validate({ body: requestSchema }),
    async (req, res) => {
      const b = v<z.infer<typeof requestSchema>>(req.valid.body);
      const p = req.player!;
      const id = String(req.params.id);
      if (!Types.ObjectId.isValid(id)) throw notFound();
      const post = await LfgPostModel.findOne({ _id: id, ...openFilter() });
      if (!post) throw notFound("This post is closed or has expired.");
      if (post.author.equals(p._id)) throw badRequest("That's your own post.");
      if (await isBlockedEitherWay(p._id, post.author)) throw notFound("This post is closed or has expired.");
      const prof = await requireReady(p, post.game);
      if (post.womenOnly && prof.gender !== "woman") throw forbidden("This squad is women-only.");
      if ((await JoinRequestModel.countDocuments({ from: p._id, status: "pending" })) >= FINDER_LIMITS.pendingOutgoingRequests) throw conflict(`You have ${FINDER_LIMITS.pendingOutgoingRequests} requests waiting for an answer. Cancel one or wait for replies.`);

      let squad: Types.ObjectId;
      let joiner: Types.ObjectId;
      if (post.kind === "squad_needs_players") {
        const sq = await SquadModel.findOne({ _id: post.squad, disbandedAt: null });
        if (!sq) throw notFound("This squad no longer exists.");
        if (sq.members.some((m) => m.player.equals(p._id))) throw conflict("You're already in this squad.");
        if ((await SquadModel.countDocuments({ "members.player": p._id, disbandedAt: null })) >= SQUADS_PER_PLAYER) throw conflict(`You can be in up to ${SQUADS_PER_PLAYER} squads. Leave one first.`);
        squad = sq._id;
        joiner = p._id;
      } else {
        if (!b.squadId) throw badRequest("Pick which of your squads to invite this player to.", [{ path: "squadId", message: "Required" }]);
        const sq = await SquadModel.findOne({ _id: b.squadId, disbandedAt: null, captain: p._id });
        if (!sq) throw forbidden("Only a squad's captain can invite players.");
        if (sq.members.length >= SQUAD_MAX_MEMBERS) throw conflict("Your squad is full.");
        if (sq.members.some((m) => m.player.equals(post.author))) throw conflict("That player is already in your squad.");
        squad = sq._id;
        joiner = post.author;
      }
      try {
        const jr = await JoinRequestModel.create({ post: post._id, from: p._id, to: post.author, squad, joiner, message: b.message });
        const sq = await SquadModel.findById(squad).select("name tag");
        const squadName = sq ? `[${sq.tag}] ${sq.name}` : "a squad";
        await notify(post.author, {
          type: "finder_request",
          title: post.kind === "squad_needs_players" ? `${publicPlayerName(p)} wants to join ${squadName}` : `${publicPlayerName(p)} invited you to ${squadName}`,
          body: b.message,
          link: "/squad-finder?tab=mine",
        });
        created(res, { id: jr.id, status: jr.status });
      } catch (e) {
        if ((e as { code?: number }).code === 11000) throw conflict("You already sent a request for this post.");
        throw e;
      }
    },
  );

  r.get("/requests", auth, async (req, res) => {
    const since = new Date(Date.now() - 7 * 24 * HOUR);
    const [incoming, outgoing] = await Promise.all([
      JoinRequestModel.find({ to: me(req), $or: [{ status: "pending" }, { updatedAt: { $gte: since } }] }).sort({ createdAt: -1 }).limit(50),
      JoinRequestModel.find({ from: me(req), $or: [{ status: "pending" }, { updatedAt: { $gte: since } }] }).sort({ createdAt: -1 }).limit(50),
    ]);
    const all = [...incoming, ...outgoing];
    const ids = [...new Set(all.flatMap((x) => [String(x.from), String(x.to)]))];
    const [players, posts, squads] = await Promise.all([
      PlayerModel.find({ _id: { $in: ids } }),
      LfgPostModel.find({ _id: { $in: all.map((x) => x.post) } }),
      SquadModel.find({ _id: { $in: all.map((x) => x.squad) } }).select("name tag members"),
    ]);
    const [profiles, endorsements] = await Promise.all([GamerProfileModel.find({ player: { $in: ids } }), endorsementSummary(ids.map((x) => new Types.ObjectId(x)))]);
    const dto = (x: (typeof all)[number], other: Types.ObjectId) => {
      const post = posts.find((pp) => pp._id.equals(x.post));
      const sq = squads.find((s) => s._id.equals(x.squad));
      const live = x.status === "pending" && post && post.status === "open" && post.expiresAt > new Date();
      return {
        id: x.id,
        status: x.status === "pending" && !live ? "expired" : x.status,
        message: x.message,
        createdAt: (x as unknown as { createdAt: Date }).createdAt,
        postId: String(x.post),
        postKind: post?.kind,
        /** "join": the requester wants to join your squad · "invite": a captain invites you to their squad. */
        type: post?.kind === "squad_needs_players" ? "join" : "invite",
        squad: sq ? { id: sq.id, name: sq.name, tag: sq.tag, members: sq.members.length } : undefined,
        player: cardOf(players.find((pl) => pl._id.equals(other)), profiles.find((pr) => pr.player.equals(other) && pr.game === (post?.game ?? "bgmi")), endorsements.get(String(other))),
      };
    };
    ok(res, { incoming: incoming.map((x) => dto(x, x.from)), outgoing: outgoing.map((x) => dto(x, x.to)) });
  });

  const loadRequest = async (id: string, field: "to" | "from", meId: Types.ObjectId) => {
    if (!Types.ObjectId.isValid(id)) throw notFound();
    const jr = await JoinRequestModel.findOne({ _id: id, [field]: meId });
    if (!jr) throw notFound("Request not found.");
    if (jr.status !== "pending") throw conflict(`This request is already ${jr.status}.`);
    return jr;
  };

  r.post("/requests/:id/accept", auth, async (req, res) => {
    const jr = await loadRequest(String(req.params.id), "to", me(req));
    const post = await LfgPostModel.findOne({ _id: jr.post, ...openFilter() });
    if (!post) {
      await JoinRequestModel.updateOne({ _id: jr._id, status: "pending" }, { $set: { status: "expired", answeredAt: new Date() } });
      throw conflict("This post has closed or expired.");
    }
    if (await isBlockedEitherWay(jr.from, jr.to)) throw conflict("You can't accept this request.");
    if (post.kind === "squad_needs_players") {
      const sq = await SquadModel.findOne({ _id: jr.squad, disbandedAt: null });
      if (!sq?.captain.equals(me(req))) throw forbidden("Only the squad's captain can accept players.");
    }
    // Claim the request first so a double click can't add the player twice.
    const claimed = await JoinRequestModel.findOneAndUpdate({ _id: jr._id, status: "pending" }, { $set: { status: "accepted", answeredAt: new Date() } }, { new: true });
    if (!claimed) throw conflict("This request was already answered.");
    let sq;
    try {
      sq = await addToSquad(jr.squad, jr.joiner);
    } catch (e) {
      await JoinRequestModel.updateOne({ _id: jr._id }, { $set: { status: "expired" } });
      throw e;
    }
    const updated = await LfgPostModel.findOneAndUpdate({ _id: post._id }, { $inc: { filled: 1 } }, { new: true });
    if (updated && (updated.filled >= updated.needCount || sq.members.length >= SQUAD_MAX_MEMBERS)) {
      await LfgPostModel.updateOne({ _id: post._id }, { $set: { status: "closed", closedReason: "filled" } });
      await expirePending(post._id);
    }
    const squadName = `[${sq.tag}] ${sq.name}`;
    await notify(jr.from, {
      type: "finder_accepted",
      title: post.kind === "squad_needs_players" ? `You're in! ${squadName} accepted your request` : `${publicPlayerName(req.player)} joined ${squadName}`,
      body: "Open your account to see your squad's BGMI names and Character IDs.",
      link: "/account",
    });
    await firstMatchBonus([jr.from, jr.to]);
    ok(res, { id: claimed.id, status: claimed.status, squad: { id: sq.id, name: sq.name, tag: sq.tag, members: sq.members.length } });
  });

  r.post("/requests/:id/decline", auth, async (req, res) => {
    const jr = await loadRequest(String(req.params.id), "to", me(req));
    const done = await JoinRequestModel.updateOne({ _id: jr._id, status: "pending" }, { $set: { status: "declined", answeredAt: new Date() } });
    if (done.modifiedCount) await notify(jr.from, { type: "finder_declined", title: "A request wasn't accepted this time", body: "Keep looking — new posts go up all the time.", link: "/squad-finder" });
    ok(res, { id: jr.id, status: "declined" });
  });
  r.post("/requests/:id/cancel", auth, async (req, res) => {
    const jr = await loadRequest(String(req.params.id), "from", me(req));
    await JoinRequestModel.updateOne({ _id: jr._id, status: "pending" }, { $set: { status: "cancelled", answeredAt: new Date() } });
    ok(res, { id: jr.id, status: "cancelled" });
  });

  // Teammates & endorsements
  r.get("/teammates", auth, validate({ query: z.object({ game: z.enum(FINDER_GAME_KEYS).default("bgmi") }) }), async (req, res) => {
    const { game } = v<{ game: string }>(req.valid.query);
    const mates = await squadMates(me(req));
    const ids = mates.map((m) => m.player);
    const [players, profiles, mine, counts] = await Promise.all([
      PlayerModel.find({ _id: { $in: ids }, status: "active" }),
      GamerProfileModel.find({ player: { $in: ids }, game }),
      EndorsementModel.find({ from: me(req), to: { $in: ids }, game }),
      endorsementSummary(ids, game),
    ]);
    ok(
      res,
      mates
        .filter((m) => players.some((p) => p._id.equals(m.player)))
        .map((m) => ({
          player: cardOf(players.find((p) => p._id.equals(m.player)), profiles.find((x) => x.player.equals(m.player)), counts.get(String(m.player))),
          squads: m.squads,
          myTags: mine.find((e) => e.to.equals(m.player))?.tags ?? [],
        })),
    );
  });

  const endorseSchema = z.object({
    game: z.enum(FINDER_GAME_KEYS).default("bgmi"),
    tags: subset(keysOf(ENDORSEMENT_TAGS), MAX_ENDORSEMENT_TAGS),
  });
  r.put(
    "/endorsements/:playerId",
    auth,
    rateLimit(redis, { name: "finder-endorse", points: 30, durationSec: 24 * 3600, key: (req) => req.playerSession!.playerId }),
    validate({ body: endorseSchema }),
    async (req, res) => {
      const { game, tags } = v<z.infer<typeof endorseSchema>>(req.valid.body);
      const id = String(req.params.playerId);
      if (!Types.ObjectId.isValid(id)) throw notFound();
      const target = new Types.ObjectId(id);
      if (target.equals(me(req))) throw badRequest("You can't endorse yourself.");
      if (!(await PlayerModel.exists({ _id: target, status: "active" }))) throw notFound("Player not found.");
      if (!(await areSquadMates(me(req), target))) throw forbidden("You can only endorse players in your squads.");
      if (await isBlockedEitherWay(me(req), target)) throw forbidden("You can't endorse this player.");
      if (!tags.length) {
        await EndorsementModel.deleteOne({ from: me(req), to: target, game });
        return ok(res, { tags: [] });
      }
      const before = await EndorsementModel.findOneAndUpdate({ from: me(req), to: target, game }, { $set: { tags } }, { upsert: true, new: false });
      if (!before) {
        const labels = tags.map((t) => ENDORSEMENT_TAGS.find((x) => x.key === t)?.label ?? t).join(", ");
        await notify(target, { type: "finder_endorsed", title: `${publicPlayerName(req.player)} endorsed you`, body: labels, link: "/squad-finder?tab=card" });
      }
      ok(res, { tags });
    },
  );

  // Block & report
  r.get("/blocks", auth, async (req, res) => {
    const rows = await PlayerBlockModel.find({ blocker: me(req) }).sort({ createdAt: -1 });
    const players = await PlayerModel.find({ _id: { $in: rows.map((b) => b.blocked) } }).select("ign displayName status");
    ok(res, rows.map((b) => ({ playerId: String(b.blocked), name: publicPlayerName(players.find((p) => p._id.equals(b.blocked))) })));
  });
  r.post("/blocks", auth, validate({ body: z.object({ playerId: objectId }) }), async (req, res) => {
    const target = new Types.ObjectId(v<{ playerId: string }>(req.valid.body).playerId);
    if (target.equals(me(req))) throw badRequest("You can't block yourself.");
    if (!(await PlayerModel.exists({ _id: target }))) throw notFound("Player not found.");
    await PlayerBlockModel.updateOne({ blocker: me(req), blocked: target }, { $setOnInsert: { blocker: me(req), blocked: target } }, { upsert: true });
    await JoinRequestModel.updateMany(
      { status: "pending", $or: [{ from: me(req), to: target }, { from: target, to: me(req) }] },
      { $set: { status: "cancelled", answeredAt: new Date() } },
    );
    noContent(res);
  });
  r.delete("/blocks/:playerId", auth, async (req, res) => {
    const id = String(req.params.playerId);
    if (!Types.ObjectId.isValid(id)) throw notFound();
    await PlayerBlockModel.deleteOne({ blocker: me(req), blocked: id });
    noContent(res);
  });

  const reportSchema = z.object({ playerId: objectId, postId: objectId.optional(), messageId: objectId.optional(), reason: z.enum(REPORT_REASONS), details: z.string().trim().max(500).default(""), block: z.boolean().default(false) });
  r.post("/reports", auth, rateLimit(redis, { name: "finder-report", points: 10, durationSec: 24 * 3600, key: (req) => req.playerSession!.playerId }), validate({ body: reportSchema }), async (req, res) => {
    const b = v<z.infer<typeof reportSchema>>(req.valid.body);
    const target = new Types.ObjectId(b.playerId);
    if (target.equals(me(req))) throw badRequest("You can't report yourself.");
    if (!(await PlayerModel.exists({ _id: target }))) throw notFound("Player not found.");
    if (await PlayerReportModel.exists({ reporter: me(req), target, status: "open" })) throw conflict("You've already reported this player. Our team will review it.");
    let messageText = "";
    if (b.messageId) {
      // Only a message the target wrote in a squad the reporter is in.
      const m = await SquadMessageModel.findOne({ _id: b.messageId, author: target });
      if (!m || !(await SquadModel.exists({ _id: m.squad, "members.player": me(req) }))) throw notFound("Message not found.");
      messageText = m.text;
    }
    await PlayerReportModel.create({ reporter: me(req), target, post: b.postId, message: b.messageId, messageText, reason: b.reason, details: b.details });
    if (b.block) await PlayerBlockModel.updateOne({ blocker: me(req), blocked: target }, { $setOnInsert: { blocker: me(req), blocked: target } }, { upsert: true });
    // Several different players reporting someone hides their posts until an admin looks.
    const reporters = await PlayerReportModel.distinct("reporter", { target, status: "open" });
    if (reporters.length >= AUTO_HIDE_REPORTS) {
      await LfgPostModel.updateMany({ author: target, status: "open" }, { $set: { status: "removed", closedReason: "hidden_pending_review" } });
    }
    created(res, { status: "received" });
  });

  return r;
}

function pickProfile(p: Profile) {
  return {
    roles: p.roles,
    playStyle: p.playStyle,
    modes: p.modes,
    perspectives: p.perspectives,
    maps: p.maps,
    tier: p.tier,
    languages: p.languages,
    region: p.region,
    playTimes: p.playTimes,
    mic: p.mic,
    about: p.about,
    gender: p.gender,
    showGenderBadge: p.showGenderBadge,
    verifiedTier: p.verifiedTier ?? "",
    tierVerified: Boolean(p.verifiedTier && p.verifiedTier === p.tier),
  };
}

// ── Admin (moderation) ─────────────────────────────────────────────────────
export function finderAdminRoutes(store: PlayerSessionStore): Router {
  const r = Router();
  const pageQuery = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(30) });
  const brief = (p: Player | undefined) => (p ? { id: p.id, name: publicPlayerName(p), email: p.email, ign: p.ign, characterId: p.characterId ?? "", status: p.status } : undefined);

  r.get("/reports", requireAuth(), requirePermission("player:read"), validate({ query: pageQuery.extend({ status: z.enum(["open", "actioned", "dismissed"]).default("open") }) }), async (req, res) => {
    const q = v<{ page: number; limit: number; status: "open" | "actioned" | "dismissed" }>(req.valid.query);
    const filter = { status: q.status };
    const [rows, total] = await Promise.all([PlayerReportModel.find(filter).sort({ createdAt: q.status === "open" ? 1 : -1 }).skip(toSkip(q)).limit(q.limit), PlayerReportModel.countDocuments(filter)]);
    const ids = [...new Set(rows.flatMap((x) => [String(x.reporter), String(x.target)]))];
    const [players, posts, counts] = await Promise.all([
      PlayerModel.find({ _id: { $in: ids } }),
      LfgPostModel.find({ _id: { $in: rows.map((x) => x.post).filter(Boolean) } }),
      PlayerReportModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { target: { $in: rows.map((x) => x.target) } } }, { $group: { _id: "$target", n: { $sum: 1 } } }]),
    ]);
    ok(
      res,
      rows.map((x) => {
        const post = x.post ? posts.find((p) => p._id.equals(x.post!)) : undefined;
        return {
          id: x.id,
          reason: x.reason,
          details: x.details,
          status: x.status,
          action: x.action || undefined,
          adminNote: x.adminNote || undefined,
          createdAt: (x as unknown as { createdAt: Date }).createdAt,
          reporter: brief(players.find((p) => p._id.equals(x.reporter))),
          target: brief(players.find((p) => p._id.equals(x.target))),
          targetReportCount: counts.find((c) => c._id.equals(x.target))?.n ?? 0,
          post: post && { id: post.id, kind: post.kind, note: post.note, womenOnly: post.womenOnly, status: post.status },
          message: x.message ? { id: String(x.message), text: x.messageText } : undefined,
        };
      }),
      buildMeta(q, total),
    );
  });

  const resolveSchema = z.object({ action: z.enum(["dismiss", "remove_posts", "reset_gender", "ban"]), note: z.string().trim().max(300).default("") });
  r.post("/reports/:id/resolve", requireAuth(), requirePermission("player:update"), validate({ body: resolveSchema }), async (req, res) => {
    const b = v<z.infer<typeof resolveSchema>>(req.valid.body);
    const rep = Types.ObjectId.isValid(String(req.params.id)) ? await PlayerReportModel.findById(req.params.id) : null;
    if (!rep) throw notFound();
    if (rep.status !== "open") throw conflict("This report was already handled.");
    const target = rep.target;
    if (b.action === "dismiss") {
      // Posts hidden automatically come back if nothing else is open against the player.
      const othersOpen = await PlayerReportModel.exists({ target, status: "open", _id: { $ne: rep._id } });
      if (!othersOpen) await LfgPostModel.updateMany({ author: target, status: "removed", closedReason: "hidden_pending_review", expiresAt: { $gt: new Date() } }, { $set: { status: "open", closedReason: "" } });
    }
    if (b.action === "remove_posts") await finderCleanupForPlayer(target, { erase: false, reason: "removed_by_admin" });
    if (b.action === "reset_gender") {
      await GamerProfileModel.updateMany({ player: target }, { $set: { gender: "undisclosed", showGenderBadge: false } });
      await LfgPostModel.updateMany({ author: target, womenOnly: true, status: "open" }, { $set: { status: "removed", closedReason: "removed_by_admin" } });
    }
    if (b.action === "ban") {
      const reason = b.note || `Squad Finder report: ${rep.reason}`;
      const p = await PlayerModel.findOneAndUpdate({ _id: target, status: "active" }, { $set: { status: "banned", banReason: reason.slice(0, 300) } }, { new: true });
      if (p) await store.destroyAll(p.id);
      await finderCleanupForPlayer(target, { erase: false, reason: "player_banned" });
    }
    // Any action other than dismiss takes a reported chat message down.
    if (b.action !== "dismiss" && rep.message) await SquadMessageModel.updateOne({ _id: rep.message }, { $set: { removedAt: new Date(), removedBy: req.session!.adminId } });
    const status = b.action === "dismiss" ? "dismissed" : "actioned";
    // A ban or post removal settles every open report against the player.
    const scope = b.action === "ban" || b.action === "remove_posts" ? { target, status: "open" as const } : { _id: rep._id };
    await PlayerReportModel.updateMany(scope, { $set: { status, action: b.action, adminNote: b.note, handledBy: req.session!.adminId, handledAt: new Date() } });
    await audit(req, { action: `squad_finder.report_${b.action}`, entityType: "player", entityId: String(target), summary: `${rep.reason}${b.note ? `: ${b.note}` : ""}` });
    ok(res, { id: rep.id, status, action: b.action });
  });

  r.get("/posts", requireAuth(), requirePermission("player:read"), validate({ query: pageQuery.extend({ status: z.enum(["open", "closed", "removed"]).default("open") }) }), async (req, res) => {
    const q = v<{ page: number; limit: number; status: "open" | "closed" | "removed" }>(req.valid.query);
    const filter = q.status === "open" ? openFilter() : { status: q.status };
    const [rows, total] = await Promise.all([LfgPostModel.find(filter).sort({ createdAt: -1 }).skip(toSkip(q)).limit(q.limit), LfgPostModel.countDocuments(filter)]);
    const players = await PlayerModel.find({ _id: { $in: rows.map((x) => x.author) } });
    const squads = await SquadModel.find({ _id: { $in: rows.map((x) => x.squad).filter(Boolean) } }).select("name tag members");
    ok(
      res,
      rows.map((x) => {
        const sq = x.squad ? squads.find((s) => s._id.equals(x.squad!)) : undefined;
        return {
          id: x.id,
          kind: x.kind,
          game: x.game,
          author: brief(players.find((p) => p._id.equals(x.author))),
          squad: sq && { name: sq.name, tag: sq.tag, members: sq.members.length },
          needCount: x.needCount,
          filled: x.filled,
          womenOnly: x.womenOnly,
          note: x.note,
          status: x.status,
          closedReason: x.closedReason || undefined,
          createdAt: (x as unknown as { createdAt: Date }).createdAt,
          expiresAt: x.expiresAt,
        };
      }),
      buildMeta(q, total),
    );
  });

  r.post("/posts/:id/remove", requireAuth(), requirePermission("player:update"), validate({ body: z.object({ reason: z.string().trim().min(3).max(300) }) }), async (req, res) => {
    const post = Types.ObjectId.isValid(String(req.params.id)) ? await LfgPostModel.findOneAndUpdate({ _id: req.params.id, status: { $ne: "removed" } }, { $set: { status: "removed", closedReason: "removed_by_admin", removedBy: req.session!.adminId } }, { new: true }) : null;
    if (!post) throw notFound();
    await expirePending(post._id);
    await audit(req, { action: "squad_finder.post_remove", entityType: "lfg_post", entityId: post.id, summary: (req.valid.body as { reason: string }).reason });
    ok(res, { id: post.id, status: post.status });
  });

  r.get("/stats", requireAuth(), requirePermission("player:read"), async (_req, res) => {
    const since = new Date(Date.now() - 7 * 24 * HOUR);
    const [openPosts, cards, accepted7d, openReports, endorsements7d, bonus, pendingVerifications] = await Promise.all([
      LfgPostModel.countDocuments(openFilter()),
      GamerProfileModel.countDocuments(),
      JoinRequestModel.countDocuments({ status: "accepted", answeredAt: { $gte: since } }),
      PlayerReportModel.countDocuments({ status: "open" }),
      EndorsementModel.countDocuments({ createdAt: { $gte: since } }),
      CoinTxModel.aggregate<{ total: number }>([{ $match: { reason: "finder_bonus", createdAt: { $gte: since } } }, { $group: { _id: null, total: { $sum: "$amount" } } }]),
      TierVerificationModel.countDocuments({ status: "pending" }),
    ]);
    ok(res, { openPosts, playerCards: cards, playersMatched7d: accepted7d, openReports, endorsements7d, bonusCoins7d: bonus[0]?.total ?? 0, pendingVerifications });
  });
  return r;
}
