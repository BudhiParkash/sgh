import { Router, type Request, type RequestHandler } from "express";
import { fileTypeFromBuffer } from "file-type";
import type { Redis } from "ioredis";
import { Types } from "mongoose";
import multer from "multer";
import sharp from "sharp";
import { z } from "zod";
import { randomToken } from "../../lib/crypto.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { buildMeta, toSkip } from "../../lib/pagination.js";
import { created, noContent, ok } from "../../lib/respond.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { v, validate } from "../../middleware/validate.js";
import { audit } from "../audit/audit.service.js";
import { contactInfoProblem, FINDER_GAMES, FINDER_GAME_KEYS, keysOf, LANGUAGES } from "./finder.config.js";
import { GamerProfileModel, PlayerBlockModel, QuickTicketModel, SquadMessageModel, TierVerificationModel } from "./finder.models.js";
import { blockedIds, ensureProfile } from "./finder.service.js";
import { notify } from "./notifications.js";
import { publicPlayerName } from "./player-auth.js";
import { PlayerModel, SquadModel, SQUADS_PER_PLAYER } from "./play.models.js";

/* Squad Finder phase 3: Quick Match, squad chat, tier verification (docs/architecture/16-squad-finder.md). */

const MINUTE = 60_000;
export const QUICK_MATCH_MINUTES = [15, 30, 60] as const;
const TIER_PROOF_MAX_BYTES = 5 * 1024 * 1024;
const TIER_PROOF_PER_30_DAYS = 3;
const CHAT_PAGE = 50;

type Ticket = InstanceType<typeof QuickTicketModel>;
const me = (req: Request) => req.player!._id;

/** Quick Match needs your BGMI name + Character ID; the Player Card is created automatically. */
async function requireReady(req: Request, game: string, hint: Parameters<typeof ensureProfile>[2] = {}) {
  const p = req.player!;
  if (!p.ign || !p.characterId) throw badRequest("Add your BGMI name and Character ID first — your squad needs them to add you in-game.");
  return ensureProfile(p._id, game, hint);
}
// ── Quick Match ────────────────────────────────────────────────────────────
const groupSize = (game: string) => FINDER_GAMES[game]?.squadSize ?? 4;
const isLive = (t: Ticket) => t.status === "waiting" && t.expiresAt > new Date();

async function anyBlocked(a: Types.ObjectId, others: Types.ObjectId[]) {
  if (!others.length) return false;
  return Boolean(await PlayerBlockModel.exists({ $or: [{ blocker: a, blocked: { $in: others } }, { blocker: { $in: others }, blocked: a }] }));
}

/**
 * Tries to complete a squad around `ticket` from compatible waiting tickets: same game, mode and women-only flag,
 * a language everyone shares, the same perspective (or "any"), nobody blocked, nobody already at the squad limit.
 * Tickets are claimed with conditional updates, so two concurrent matchers can never use the same ticket.
 * Returns the new squad id, or null if not enough players are waiting yet.
 */
export async function tryQuickMatch(ticket: Ticket): Promise<Types.ObjectId | null> {
  const size = groupSize(ticket.game);
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = await QuickTicketModel.findById(ticket._id);
    if (!fresh || !isLive(fresh)) return fresh?.squad ?? null;
    const candidates = await QuickTicketModel.find({
      _id: { $ne: fresh._id },
      game: fresh.game,
      mode: fresh.mode,
      womenOnly: fresh.womenOnly,
      status: "waiting",
      expiresAt: { $gt: new Date() },
      languages: { $in: fresh.languages },
      ...(fresh.perspective && { perspective: { $in: [fresh.perspective, ""] } }),
    })
      .sort({ createdAt: 1 })
      .limit(60);
    const hidden = new Set((await blockedIds(fresh.player)).map(String));
    const group: Ticket[] = [fresh];
    let langs = new Set(fresh.languages);
    let persp = fresh.perspective;
    for (const c of candidates) {
      if (group.length >= size) break;
      if (hidden.has(String(c.player)) || group.some((g) => g.player.equals(c.player))) continue;
      const shared = new Set(c.languages.filter((l) => langs.has(l)));
      if (!shared.size) continue;
      if (persp && c.perspective && c.perspective !== persp) continue;
      if (await anyBlocked(c.player, group.map((g) => g.player))) continue;
      if ((await SquadModel.countDocuments({ "members.player": c.player, disbandedAt: null })) >= SQUADS_PER_PLAYER) continue;
      group.push(c);
      langs = shared;
      persp = persp || c.perspective;
    }
    if (group.length < size) return null;

    // Claim every ticket; if any was taken meanwhile, release ours and retry.
    const matchKey = new Types.ObjectId();
    const claimed: Types.ObjectId[] = [];
    for (const t of group) {
      const r = await QuickTicketModel.updateOne({ _id: t._id, status: "waiting", expiresAt: { $gt: new Date() } }, { $set: { status: "matched", matchKey } });
      if (r.modifiedCount === 1) claimed.push(t._id);
      else break;
    }
    if (claimed.length < group.length) {
      await QuickTicketModel.updateMany({ _id: { $in: claimed }, matchKey }, { $set: { status: "waiting" }, $unset: { matchKey: 1 } });
      continue;
    }

    // The longest-waiting player captains the new squad.
    const ordered = [...group].sort((a, b) => (a as unknown as { createdAt: Date }).createdAt.getTime() - (b as unknown as { createdAt: Date }).createdAt.getTime());
    const code = () => randomToken(6).replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toUpperCase().padEnd(8, "X");
    const squad = await SquadModel.create({
      name: `Quick Squad ${code().slice(0, 4)}`,
      tag: "QM",
      captain: ordered[0]!.player,
      members: ordered.map((t) => ({ player: t.player, joinedAt: new Date() })),
      inviteCode: code(),
    });
    await QuickTicketModel.updateMany({ matchKey }, { $set: { squad: squad._id, matchedAt: new Date() } });
    const modeLabel = FINDER_GAMES[fresh.game]?.modes.find((m) => m.key === fresh.mode)?.label ?? fresh.mode;
    for (const t of ordered) {
      await notify(t.player, {
        type: "quick_match_found",
        title: `Squad found! You're in ${squad.name} (${modeLabel})`,
        body: "Open your squad to see everyone's BGMI name and Character ID, then say hi in squad chat.",
        link: "/squad-finder?tab=teammates",
      });
    }
    return squad._id;
  }
  return null;
}

async function ticketDto(t: Ticket | null) {
  if (!t) return null;
  const status = t.status === "waiting" && t.expiresAt <= new Date() ? "expired" : t.status;
  const squad = t.squad ? await SquadModel.findById(t.squad).select("name tag members disbandedAt") : null;
  const waiting =
    status === "waiting"
      ? await QuickTicketModel.countDocuments({ game: t.game, mode: t.mode, womenOnly: t.womenOnly, status: "waiting", expiresAt: { $gt: new Date() } })
      : 0;
  return {
    id: t.id,
    game: t.game,
    mode: t.mode,
    perspective: t.perspective,
    languages: t.languages,
    womenOnly: t.womenOnly,
    status,
    expiresAt: t.expiresAt,
    createdAt: (t as unknown as { createdAt: Date }).createdAt,
    /** Players searching right now with the same mode (including you). */
    waiting,
    needed: groupSize(t.game),
    squad: squad && !squad.disbandedAt ? { id: squad.id, name: squad.name, tag: squad.tag, members: squad.members.length } : undefined,
  };
}

// ── Chat helpers ───────────────────────────────────────────────────────────
async function memberSquad(squadId: string, player: Types.ObjectId) {
  if (!Types.ObjectId.isValid(squadId)) throw notFound();
  const sq = await SquadModel.findOne({ _id: squadId, disbandedAt: null, "members.player": player }).select("name tag members captain");
  if (!sq) throw notFound("Squad not found.");
  return sq;
}

// ── Tier proof ─────────────────────────────────────────────────────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: TIER_PROOF_MAX_BYTES, files: 1, fields: 5 } });
const uploadOne: RequestHandler = (req, res, next) =>
  upload.single("screenshot")(req, res, (err: unknown) => {
    if (!err) return next();
    if ((err as { code?: string }).code === "LIMIT_FILE_SIZE") return next(new AppError(413, "PAYLOAD_TOO_LARGE", "The screenshot must be 5 MB or smaller."));
    next(badRequest("Upload one screenshot image."));
  });

/** Checks the real file type, then re-encodes (strips EXIF/location data and anything hidden in the file). */
async function cleanScreenshot(buf: Buffer): Promise<Buffer> {
  const type = await fileTypeFromBuffer(buf);
  if (!type || !["image/jpeg", "image/png", "image/webp"].includes(type.mime)) throw new AppError(415, "UNSUPPORTED_MEDIA", "Upload a JPEG, PNG or WebP screenshot.");
  try {
    const out = await sharp(buf, { failOn: "error", limitInputPixels: 40_000_000 }).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer({ resolveWithObject: true });
    if (out.info.width < 200 || out.info.height < 200) throw badRequest("That image is too small to read. Upload a full screenshot.");
    return out.data;
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(415, "UNSUPPORTED_MEDIA", "This image file appears to be damaged.");
  }
}

const verificationDto = (x: InstanceType<typeof TierVerificationModel>) => ({
  id: x.id,
  game: x.game,
  tier: x.tier,
  status: x.status,
  adminNote: x.adminNote,
  createdAt: (x as unknown as { createdAt: Date }).createdAt,
  handledAt: x.handledAt,
});

// ── Player routes (mounted under /player/finder; session + CSRF already applied) ─
export function finderPhase3PlayerRoutes(redis: Redis, auth: RequestHandler): Router {
  const r = Router();

  // Quick Match
  r.get("/quick", auth, async (req, res) => {
    const t = await QuickTicketModel.findOne({ player: me(req) }).sort({ createdAt: -1 });
    // Polling also retries matching, so a group completes even if two players joined at the same moment.
    if (t && isLive(t)) await tryQuickMatch(t);
    ok(res, await ticketDto(t ? await QuickTicketModel.findById(t._id) : null));
  });

  const quickSchema = z.object({
    game: z.enum(FINDER_GAME_KEYS).default("bgmi"),
    mode: z.string().max(30),
    perspective: z.string().max(10).default(""),
    languages: z
      .array(z.string().refine((x) => keysOf(LANGUAGES).includes(x), "Unknown language"))
      .min(1, "Pick at least one language")
      .max(5)
      .transform((a) => [...new Set(a)]),
    womenOnly: z.boolean().default(false),
    minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).default(30),
  });
  r.post(
    "/quick",
    auth,
    rateLimit(redis, { name: "finder-quick", points: 20, durationSec: 3600, key: (req) => req.playerSession!.playerId }),
    validate({ body: quickSchema }),
    async (req, res) => {
      const b = v<z.infer<typeof quickSchema>>(req.valid.body);
      const g = FINDER_GAMES[b.game]!;
      if (!keysOf(g.modes).includes(b.mode)) throw badRequest("Pick a mode.", [{ path: "mode", message: "Unknown mode" }]);
      if (b.perspective && !keysOf(g.perspectives).includes(b.perspective)) throw badRequest("Unknown perspective.", [{ path: "perspective", message: "Unknown option" }]);
      const prof = await requireReady(req, b.game, { languages: b.languages, modes: [b.mode], ...(b.perspective && { perspectives: [b.perspective] }) });
      if (b.womenOnly && prof.gender !== "woman") throw forbidden("Women-only Quick Match is for players whose Player Card says Woman.");
      if ((await SquadModel.countDocuments({ "members.player": me(req), disbandedAt: null })) >= SQUADS_PER_PLAYER) throw conflict(`You're already in ${SQUADS_PER_PLAYER} squads. Leave one to use Quick Match.`);
      await QuickTicketModel.updateMany({ player: me(req), status: "waiting", expiresAt: { $lte: new Date() } }, { $set: { status: "expired" } });
      let t: Ticket;
      try {
        t = await QuickTicketModel.create({ player: me(req), game: b.game, mode: b.mode, perspective: b.perspective, languages: b.languages, womenOnly: b.womenOnly, expiresAt: new Date(Date.now() + b.minutes * MINUTE) });
      } catch (e) {
        if ((e as { code?: number }).code === 11000) throw conflict("You're already searching. Cancel that search first.");
        throw e;
      }
      await tryQuickMatch(t);
      created(res, await ticketDto(await QuickTicketModel.findById(t._id)));
    },
  );

  r.delete("/quick", auth, async (req, res) => {
    await QuickTicketModel.updateMany({ player: me(req), status: "waiting" }, { $set: { status: "cancelled" } });
    noContent(res);
  });

  // Squad chat
  r.get("/squads/:id/messages", auth, validate({ query: z.object({ after: z.string().datetime().optional() }) }), async (req, res) => {
    const sq = await memberSquad(String(req.params.id), me(req));
    const { after } = v<{ after?: string }>(req.valid.query);
    const hidden = await blockedIds(me(req));
    const filter = { squad: sq._id, removedAt: null, ...(hidden.length && { author: { $nin: hidden } }), ...(after && { createdAt: { $gt: new Date(after) } }) };
    const rows = (await SquadMessageModel.find(filter).sort({ createdAt: -1 }).limit(CHAT_PAGE)).reverse();
    const authors = await PlayerModel.find({ _id: { $in: [...new Set(rows.map((m) => String(m.author)))] } }).select("ign displayName status avatarUrl");
    ok(res, {
      squad: { id: sq.id, name: sq.name, tag: sq.tag, members: sq.members.length },
      messages: rows.map((m) => {
        const a = authors.find((p) => p._id.equals(m.author));
        return {
          id: m.id,
          text: m.text,
          createdAt: (m as unknown as { createdAt: Date }).createdAt,
          mine: m.author.equals(me(req)),
          author: { id: String(m.author), name: publicPlayerName(a), avatarUrl: a?.status === "deleted" ? "" : (a?.avatarUrl ?? "") },
        };
      }),
    });
  });

  const messageSchema = z.object({ text: z.string().trim().min(1, "Type a message").max(300) }).superRefine((b, ctx) => {
    const problem = contactInfoProblem(b.text);
    if (problem) ctx.addIssue({ code: "custom", path: ["text"], message: problem });
  });
  r.post(
    "/squads/:id/messages",
    auth,
    rateLimit(redis, { name: "squad-chat", points: 20, durationSec: 60, key: (req) => req.playerSession!.playerId }),
    validate({ body: messageSchema }),
    async (req, res) => {
      const sq = await memberSquad(String(req.params.id), me(req));
      const { text } = v<z.infer<typeof messageSchema>>(req.valid.body);
      const m = await SquadMessageModel.create({ squad: sq._id, author: me(req), text });
      created(res, { id: m.id, text: m.text, createdAt: (m as unknown as { createdAt: Date }).createdAt, mine: true, author: { id: String(me(req)), name: publicPlayerName(req.player), avatarUrl: req.player!.avatarUrl ?? "" } });
    },
  );

  // Tier verification
  r.get("/tier-verification", auth, async (req, res) => {
    const x = await TierVerificationModel.findOne({ player: me(req) }).sort({ createdAt: -1 });
    ok(res, x ? verificationDto(x) : null);
  });

  r.post(
    "/tier-verification",
    auth,
    rateLimit(redis, { name: "tier-proof", points: 10, durationSec: 24 * 3600, key: (req) => req.playerSession!.playerId }),
    uploadOne,
    async (req, res) => {
      const game = typeof req.body?.game === "string" && FINDER_GAMES[req.body.game] ? (req.body.game as string) : "bgmi";
      const tier = String(req.body?.tier ?? "");
      if (!keysOf(FINDER_GAMES[game]!.tiers).includes(tier)) throw badRequest("Pick the tier shown in your screenshot.", [{ path: "tier", message: "Required" }]);
      if (!req.file) throw badRequest("Attach a screenshot of your rank.", [{ path: "screenshot", message: "Required" }]);
      await requireReady(req, game, { tier });
      if (await TierVerificationModel.exists({ player: me(req), status: "pending" })) throw conflict("You already have a screenshot waiting for review.");
      if ((await TierVerificationModel.countDocuments({ player: me(req), createdAt: { $gte: new Date(Date.now() - 30 * 24 * 3600_000) } })) >= TIER_PROOF_PER_30_DAYS)
        throw conflict(`You can send up to ${TIER_PROOF_PER_30_DAYS} screenshots in 30 days.`);
      const image = await cleanScreenshot(req.file.buffer);
      const x = await TierVerificationModel.create({ player: me(req), game, tier, image, imageType: "image/webp" });
      created(res, verificationDto(x));
    },
  );

  r.delete("/tier-verification", auth, async (req, res) => {
    await TierVerificationModel.updateMany({ player: me(req), status: "pending" }, { $set: { status: "cancelled" }, $unset: { image: 1 } });
    noContent(res);
  });

  return r;
}

/** Account deletion / ban: leave the queue; deletion also erases chat messages and screenshots. */
export async function phase3CleanupForPlayer(playerId: Types.ObjectId, opts: { erase: boolean }) {
  await QuickTicketModel.updateMany({ player: playerId, status: "waiting" }, { $set: { status: "cancelled" } });
  await TierVerificationModel.updateMany({ player: playerId, status: "pending" }, { $set: { status: "cancelled" }, $unset: { image: 1 } });
  if (opts.erase) {
    await SquadMessageModel.deleteMany({ author: playerId });
    await TierVerificationModel.deleteMany({ player: playerId });
    await QuickTicketModel.deleteMany({ player: playerId });
  }
}

// ── Admin (mounted under /admin/squad-finder) ─────────────────────────────
export function finderPhase3AdminRoutes(): Router {
  const r = Router();
  const brief = (p: InstanceType<typeof PlayerModel> | undefined) =>
    p ? { id: p.id, name: p.displayName || p.name, email: p.email, ign: p.ign, characterId: p.characterId ?? "", status: p.status } : undefined;

  r.get(
    "/verifications",
    requireAuth(),
    requirePermission("player:read"),
    validate({ query: z.object({ status: z.enum(["pending", "approved", "rejected"]).default("pending"), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(50).default(20) }) }),
    async (req, res) => {
      const q = v<{ status: string; page: number; limit: number }>(req.valid.query);
      const filter = { status: q.status as "pending" };
      const [rows, total] = await Promise.all([
        TierVerificationModel.find(filter).sort({ createdAt: q.status === "pending" ? 1 : -1 }).skip(toSkip(q)).limit(q.limit),
        TierVerificationModel.countDocuments(filter),
      ]);
      const players = await PlayerModel.find({ _id: { $in: rows.map((x) => x.player) } });
      const profiles = await GamerProfileModel.find({ player: { $in: rows.map((x) => x.player) } }).select("player game tier verifiedTier");
      ok(
        res,
        rows.map((x) => ({
          ...verificationDto(x),
          player: brief(players.find((p) => p._id.equals(x.player))),
          cardTier: profiles.find((p) => p.player.equals(x.player) && p.game === x.game)?.tier ?? "",
        })),
        buildMeta(q, total),
      );
    },
  );

  /** The screenshot as a data URL — only while the request is pending (it's erased after the decision). */
  r.get("/verifications/:id/image", requireAuth(), requirePermission("player:read"), async (req, res) => {
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw notFound();
    const x = await TierVerificationModel.findOne({ _id: id, status: "pending" }).select("+image imageType");
    if (!x?.image) throw notFound("Screenshot not available.");
    res.setHeader("Cache-Control", "no-store");
    ok(res, { dataUrl: `data:${x.imageType || "image/webp"};base64,${Buffer.from(x.image).toString("base64")}` });
  });

  const decideSchema = z.object({ decision: z.enum(["approve", "reject"]), tier: z.string().max(30).optional(), note: z.string().trim().max(300).default("") });
  r.post("/verifications/:id/decide", requireAuth(), requirePermission("player:update"), validate({ body: decideSchema }), async (req, res) => {
    const b = v<z.infer<typeof decideSchema>>(req.valid.body);
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw notFound();
    const x = await TierVerificationModel.findOne({ _id: id, status: "pending" });
    if (!x) throw notFound("Request not found or already handled.");
    const tier = b.tier || x.tier;
    if (b.decision === "approve" && !keysOf(FINDER_GAMES[x.game]!.tiers).includes(tier)) throw badRequest("Unknown tier.");
    if (b.decision === "reject" && b.note.length < 3) throw badRequest("Tell the player why (they see this note).", [{ path: "note", message: "Required" }]);
    const claimed = await TierVerificationModel.findOneAndUpdate(
      { _id: x._id, status: "pending" },
      { $set: { status: b.decision === "approve" ? "approved" : "rejected", tier, adminNote: b.note, handledBy: req.session!.adminId, handledAt: new Date() }, $unset: { image: 1 } },
      { new: true },
    );
    if (!claimed) throw conflict("Someone else handled this request.");
    const tierLabel = FINDER_GAMES[x.game]!.tiers.find((t) => t.key === tier)?.label ?? tier;
    if (b.decision === "approve") {
      await GamerProfileModel.updateOne({ player: x.player, game: x.game }, { $set: { tier, verifiedTier: tier, tierVerifiedAt: new Date() } });
      await notify(x.player, { type: "tier_verified", title: `Your ${tierLabel} tier is verified`, body: "Your Player Card now shows a Verified badge.", link: "/squad-finder?tab=card" });
    } else {
      await notify(x.player, { type: "tier_rejected", title: "Your tier screenshot wasn't approved", body: b.note, link: "/squad-finder?tab=card" });
    }
    await audit(req, { action: `squad_finder.tier_${b.decision}`, entityType: "player", entityId: String(x.player), summary: `${tierLabel}${b.note ? ` — ${b.note}` : ""}` });
    ok(res, verificationDto(claimed));
  });

  return r;
}
