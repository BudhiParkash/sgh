import { Schema, model, Types } from "mongoose";
import { FINDER_GAME_KEYS, GENDERS, POST_KINDS, REPORT_REASONS } from "./finder.config.js";

/** Squad Finder (docs/architecture/16-squad-finder.md). New collections only — existing Play data is untouched. */

// ── Player card: one per player per game ───────────────────────────────────
const gamerProfileSchema = new Schema(
  {
    player: { type: Types.ObjectId, ref: "Player", required: true },
    game: { type: String, enum: FINDER_GAME_KEYS, required: true },
    roles: { type: [String], default: [] },
    playStyle: { type: String, default: "" },
    modes: { type: [String], default: [] },
    perspectives: { type: [String], default: [] },
    maps: { type: [String], default: [] },
    tier: { type: String, default: "" },
    languages: { type: [String], default: [] },
    region: { type: String, default: "" },
    playTimes: { type: [String], default: [] },
    mic: { type: Boolean, default: false },
    about: { type: String, default: "", maxlength: 160 },
    /** Private. Only used to allow women-only posts; never returned to other players unless showGenderBadge. */
    gender: { type: String, enum: GENDERS, default: "undisclosed" },
    showGenderBadge: { type: Boolean, default: false },
    /** Phase 3: tier confirmed by an admin from a screenshot. The badge shows only while `tier` still equals it. */
    verifiedTier: { type: String, default: "" },
    tierVerifiedAt: { type: Date },
  },
  { timestamps: true },
);
gamerProfileSchema.index({ player: 1, game: 1 }, { unique: true });
export const GamerProfileModel = model("GamerProfile", gamerProfileSchema);

// ── Board posts ────────────────────────────────────────────────────────────
const lfgPostSchema = new Schema(
  {
    game: { type: String, enum: FINDER_GAME_KEYS, required: true },
    kind: { type: String, enum: POST_KINDS, required: true },
    author: { type: Types.ObjectId, ref: "Player", required: true },
    /** squad_needs_players only: the squad new players join. */
    squad: { type: Types.ObjectId, ref: "Squad" },
    /** How many players are wanted (always 1 for player_needs_squad). */
    needCount: { type: Number, required: true, min: 1, max: 4 },
    filled: { type: Number, default: 0 },
    /** squad post: roles wanted · player post: roles the player plays. */
    roles: { type: [String], default: [] },
    modes: { type: [String], default: [] },
    perspective: { type: String, default: "" },
    languages: { type: [String], default: [] },
    playTimes: { type: [String], default: [] },
    /** squad post: minimum tier wanted · player post: the player's tier. */
    tier: { type: String, default: "" },
    /** squad post: mic required · player post: the player uses a mic. */
    mic: { type: Boolean, default: false },
    womenOnly: { type: Boolean, default: false },
    /** Optional: the custom room this post is for (expires when the room's registration closes). */
    room: { type: Types.ObjectId, ref: "CustomRoom" },
    note: { type: String, default: "", maxlength: 200 },
    status: { type: String, enum: ["open", "closed", "removed"], default: "open" },
    closedReason: { type: String, default: "" },
    expiresAt: { type: Date, required: true },
    removedBy: { type: Types.ObjectId, ref: "Admin" },
  },
  { timestamps: true },
);
lfgPostSchema.index({ game: 1, status: 1, expiresAt: 1, createdAt: -1 });
lfgPostSchema.index({ author: 1, status: 1 });
lfgPostSchema.index({ room: 1, status: 1 }, { partialFilterExpression: { room: { $exists: true } } });
export const LfgPostModel = model("LfgPost", lfgPostSchema);

// ── Join requests ──────────────────────────────────────────────────────────
/**
 * One shape for both directions:
 * - squad post: a player asks to join `squad` (the post's squad); the post author (captain) answers.
 * - player post: a captain offers their `squad`; the post author (the player) answers and joins it.
 */
const joinRequestSchema = new Schema(
  {
    post: { type: Types.ObjectId, ref: "LfgPost", required: true },
    from: { type: Types.ObjectId, ref: "Player", required: true },
    to: { type: Types.ObjectId, ref: "Player", required: true },
    squad: { type: Types.ObjectId, ref: "Squad", required: true },
    /** The player who joins the squad when accepted. */
    joiner: { type: Types.ObjectId, ref: "Player", required: true },
    message: { type: String, default: "", maxlength: 150 },
    status: { type: String, enum: ["pending", "accepted", "declined", "cancelled", "expired"], default: "pending" },
    answeredAt: { type: Date },
  },
  { timestamps: true },
);
joinRequestSchema.index({ post: 1, from: 1 }, { unique: true, partialFilterExpression: { status: "pending" } });
joinRequestSchema.index({ to: 1, status: 1, createdAt: -1 });
joinRequestSchema.index({ from: 1, status: 1, createdAt: -1 });
joinRequestSchema.index({ squad: 1, status: 1 });
export const JoinRequestModel = model("JoinRequest", joinRequestSchema);

// ── Safety ─────────────────────────────────────────────────────────────────
const blockSchema = new Schema({ blocker: { type: Types.ObjectId, ref: "Player", required: true }, blocked: { type: Types.ObjectId, ref: "Player", required: true } }, { timestamps: { createdAt: true, updatedAt: false } });
blockSchema.index({ blocker: 1, blocked: 1 }, { unique: true });
blockSchema.index({ blocked: 1 });
export const PlayerBlockModel = model("PlayerBlock", blockSchema);

const playerReportSchema = new Schema(
  {
    reporter: { type: Types.ObjectId, ref: "Player", required: true },
    target: { type: Types.ObjectId, ref: "Player", required: true },
    post: { type: Types.ObjectId, ref: "LfgPost" },
    /** Phase 3: a reported squad chat message (text kept as a snapshot because messages expire). */
    message: { type: Types.ObjectId, ref: "SquadMessage" },
    messageText: { type: String, default: "", maxlength: 300 },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    details: { type: String, default: "", maxlength: 500 },
    status: { type: String, enum: ["open", "actioned", "dismissed"], default: "open" },
    action: { type: String, default: "" },
    adminNote: { type: String, default: "", maxlength: 300 },
    handledBy: { type: Types.ObjectId, ref: "Admin" },
    handledAt: { type: Date },
  },
  { timestamps: true },
);
playerReportSchema.index({ status: 1, createdAt: 1 });
playerReportSchema.index({ target: 1 });
playerReportSchema.index({ reporter: 1, target: 1, createdAt: -1 });
export const PlayerReportModel = model("PlayerReport", playerReportSchema);

// ── Endorsements (phase 2) ─────────────────────────────────────────────────
/** One row per giver → teammate per game; the tags can be changed later. Only squad-mates can endorse. */
const endorsementSchema = new Schema(
  {
    from: { type: Types.ObjectId, ref: "Player", required: true },
    to: { type: Types.ObjectId, ref: "Player", required: true },
    game: { type: String, enum: FINDER_GAME_KEYS, required: true },
    tags: { type: [String], default: [] },
  },
  { timestamps: true },
);
endorsementSchema.index({ from: 1, to: 1, game: 1 }, { unique: true });
endorsementSchema.index({ to: 1, game: 1 });
export const EndorsementModel = model("Endorsement", endorsementSchema);

// ── Quick Match queue (phase 3) ────────────────────────────────────────────
/** A player waiting to be grouped automatically. One waiting ticket per player. */
const quickTicketSchema = new Schema(
  {
    player: { type: Types.ObjectId, ref: "Player", required: true },
    game: { type: String, enum: FINDER_GAME_KEYS, required: true },
    mode: { type: String, required: true },
    /** "" = any. */
    perspective: { type: String, default: "" },
    languages: { type: [String], default: [] },
    womenOnly: { type: Boolean, default: false },
    status: { type: String, enum: ["waiting", "matched", "cancelled", "expired"], default: "waiting" },
    expiresAt: { type: Date, required: true },
    /** Set while a group is being claimed, then kept as the match id. */
    matchKey: { type: Types.ObjectId },
    squad: { type: Types.ObjectId, ref: "Squad" },
    matchedAt: { type: Date },
  },
  { timestamps: true },
);
quickTicketSchema.index({ player: 1 }, { unique: true, partialFilterExpression: { status: "waiting" } });
quickTicketSchema.index({ game: 1, mode: 1, status: 1, expiresAt: 1, createdAt: 1 });
quickTicketSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
export const QuickTicketModel = model("QuickMatchTicket", quickTicketSchema);

// ── Squad chat (phase 3) ───────────────────────────────────────────────────
const squadMessageSchema = new Schema(
  {
    squad: { type: Types.ObjectId, ref: "Squad", required: true },
    author: { type: Types.ObjectId, ref: "Player", required: true },
    text: { type: String, required: true, maxlength: 300 },
    removedAt: { type: Date },
    removedBy: { type: Types.ObjectId, ref: "Admin" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
squadMessageSchema.index({ squad: 1, createdAt: -1 });
squadMessageSchema.index({ author: 1 });
/** Chat is short-lived: messages are deleted after 30 days. */
squadMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
export const SquadMessageModel = model("SquadMessage", squadMessageSchema);

// ── Tier verification (phase 3) ────────────────────────────────────────────
/** The screenshot is private (never public storage) and is erased as soon as an admin decides. */
const tierVerificationSchema = new Schema(
  {
    player: { type: Types.ObjectId, ref: "Player", required: true },
    game: { type: String, enum: FINDER_GAME_KEYS, required: true },
    tier: { type: String, required: true },
    status: { type: String, enum: ["pending", "approved", "rejected", "cancelled"], default: "pending" },
    image: { type: Buffer, select: false },
    imageType: { type: String, default: "" },
    adminNote: { type: String, default: "", maxlength: 300 },
    handledBy: { type: Types.ObjectId, ref: "Admin" },
    handledAt: { type: Date },
  },
  { timestamps: true },
);
tierVerificationSchema.index({ status: 1, createdAt: 1 });
tierVerificationSchema.index({ player: 1, createdAt: -1 });
export const TierVerificationModel = model("TierVerification", tierVerificationSchema);
