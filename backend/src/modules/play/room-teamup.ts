import { Router, type Request, type RequestHandler } from "express";
import type { Redis } from "ioredis";
import { Types } from "mongoose";
import { z } from "zod";
import { logger } from "../../config/logger.js";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { created, noContent, ok } from "../../lib/respond.js";
import { revalidateTags } from "../../lib/revalidate.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { v, validate } from "../../middleware/validate.js";
import { keysOf, LANGUAGES } from "./finder.config.js";
import { GamerProfileModel } from "./finder.models.js";
import { isBlockedEitherWay } from "./finder.service.js";
import { notify } from "./notifications.js";
import { publicPlayerName } from "./player-auth.js";
import { PlayerModel, RoomEntryMemberModel, RoomEntryModel, RoomJoinRequestModel, RoomModel, ROOM_MODES, RoomRosterIdModel, RoomSoloModel, type RoomMode } from "./play.models.js";
import { register, registrationState } from "./room.service.js";

/*
 * Team-up for custom rooms (docs/architecture/15-play.md):
 *  - captains register with empty spots ("Teams looking for players"); solo players ask to join, captain accepts
 *    (or auto-accept);
 *  - solo players can also wait in the room's pool; 1 hour before registration closes, auto-fill puts them into
 *    teams with empty spots, then groups the rest into new full teams ("Mix Squad N").
 */

export const AUTO_FILL_BEFORE_CLOSE_MS = 60 * 60_000;
type Room = InstanceType<typeof RoomModel>;
type Entry = InstanceType<typeof RoomEntryModel>;
type Player = InstanceType<typeof PlayerModel>;
const roomTags = (slug: string) => ["rooms", `room:${slug}`];
const sizeOf = (room: Pick<Room, "mode">) => ROOM_MODES[room.mode as RoomMode];
const mainCount = (e: Entry) => (e.roster ?? []).filter((r) => !r.substitute).length;
const spotsLeft = (room: Room, e: Entry) => Math.max(0, sizeOf(room) - mainCount(e));
const roomUrl = (room: Room) => `/custom-rooms/${room.slug}`;

/** Can this player still join a team in this room? Throws a friendly error if not. */
async function assertFree(room: Room, p: Player) {
  if (!p.ign || !p.characterId) throw badRequest("Add your BGMI name and Character ID first.");
  if (await RoomEntryMemberModel.exists({ room: room._id, player: p._id })) throw conflict("You're already in a team in this room.");
  if (await RoomRosterIdModel.exists({ room: room._id, characterId: p.characterId })) throw conflict("Your Character ID is already on a team in this room. Ask that captain to confirm you.");
}

/** The player is now in a team: leave the solo pool and drop other pending requests in this room. */
async function settled(room: Room, player: Types.ObjectId, entry: Types.ObjectId) {
  await RoomSoloModel.updateOne({ room: room._id, player, status: "waiting" }, { $set: { status: "placed", entry } });
  await RoomJoinRequestModel.updateMany({ room: room._id, player, status: "pending", entry: { $ne: entry } }, { $set: { status: "cancelled", answeredAt: new Date() } });
}
/** Called after a player registers their own team. */
export async function teamupSettled(room: Room, player: Types.ObjectId, entry: Types.ObjectId) {
  await settled(room, player, entry);
}

/**
 * Adds an account to a team's empty spot. The roster-length condition makes concurrent adds safe: if two players
 * are accepted at once, only one gets the last spot.
 */
export async function addPlayerToEntry(room: Room, entryId: Types.ObjectId, p: Player): Promise<Entry> {
  const characterId = p.characterId ?? "";
  const e = await RoomEntryModel.findOne({ _id: entryId, room: room._id, status: { $in: ["confirmed", "waitlist"] } });
  if (!e) throw notFound("That team is no longer in this room.");
  if (spotsLeft(room, e) < 1) throw conflict("That team is already full.");
  await assertFree(room, p);
  try {
    await RoomRosterIdModel.create({ room: room._id, characterId, entry: e._id });
  } catch (x) {
    if ((x as { code?: number }).code === 11000) throw conflict("Your Character ID is already on a team in this room.");
    throw x;
  }
  try {
    await RoomEntryMemberModel.create({ room: room._id, player: p._id, entry: e._id });
  } catch (x) {
    await RoomRosterIdModel.deleteOne({ room: room._id, characterId, entry: e._id });
    if ((x as { code?: number }).code === 11000) throw conflict("You're already in a team in this room.");
    throw x;
  }
  const len = e.roster.length;
  const updated = await RoomEntryModel.findOneAndUpdate(
    { _id: e._id, roster: { $size: len } },
    { $push: { roster: { ign: p.ign, characterId, player: p._id, substitute: false } }, $addToSet: { players: p._id } },
    { new: true },
  );
  if (!updated || mainCount(updated) > sizeOf(room)) {
    // Someone else changed the team at the same moment: undo ours.
    if (updated) await RoomEntryModel.updateOne({ _id: e._id }, { $pull: { roster: { characterId }, players: p._id } });
    await Promise.all([RoomRosterIdModel.deleteOne({ room: room._id, characterId, entry: e._id }), RoomEntryMemberModel.deleteOne({ room: room._id, player: p._id, entry: e._id })]);
    throw conflict("That team just changed. Please try again.");
  }
  if (spotsLeft(room, updated) === 0) {
    await RoomEntryModel.updateOne({ _id: updated._id }, { $set: { lookingForPlayers: false } });
    await RoomJoinRequestModel.updateMany({ entry: updated._id, status: "pending" }, { $set: { status: "expired", answeredAt: new Date() } });
  }
  await settled(room, p._id, updated._id);
  return updated;
}

/** Captain's card info for a join request (no private data). */
async function playerCards(ids: Types.ObjectId[]) {
  const [players, profiles] = await Promise.all([
    PlayerModel.find({ _id: { $in: ids } }).select("ign displayName avatarUrl status"),
    GamerProfileModel.find({ player: { $in: ids }, game: "bgmi" }).select("player tier verifiedTier languages mic roles"),
  ]);
  return (id: Types.ObjectId) => {
    const p = players.find((x) => x._id.equals(id));
    const prof = profiles.find((x) => x.player.equals(id));
    return {
      id: String(id),
      name: publicPlayerName(p),
      avatarUrl: p?.avatarUrl ?? "",
      tier: prof?.tier ?? "",
      tierVerified: Boolean(prof?.verifiedTier && prof.verifiedTier === prof.tier),
      languages: prof?.languages ?? [],
      roles: prof?.roles ?? [],
      mic: prof?.mic ?? false,
    };
  };
}

// ── Auto-fill ──────────────────────────────────────────────────────────────
const shares = (a: string[], b: string[]) => a.some((x) => b.includes(x));

/**
 * Runs once per room, from 1 hour before registration closes: solo players fill teams with empty spots (shared
 * language first), then the rest are grouped into new full teams. Players who can't be placed are told.
 */
export async function autoFillRoom(roomId: Types.ObjectId): Promise<{ placed: number; newTeams: number; unplaced: number } | null> {
  const room = await RoomModel.findById(roomId);
  if (!room || !room.published || room.mode === "solo" || registrationState(room) !== "open") return null;
  if (Date.now() < room.registrationClosesAt.getTime() - AUTO_FILL_BEFORE_CLOSE_MS) return null;
  const claimed = await RoomModel.updateOne({ _id: room._id, autoFilledAt: null }, { $set: { autoFilledAt: new Date() } });
  if (!claimed.modifiedCount) return null;

  const size = sizeOf(room);
  let pool = await RoomSoloModel.find({ room: room._id, status: "waiting" }).sort({ createdAt: 1 });
  const players = await PlayerModel.find({ _id: { $in: pool.map((x) => x.player) }, status: "active" });
  const pl = (id: Types.ObjectId) => players.find((p) => p._id.equals(id));
  pool = pool.filter((x) => pl(x.player)?.characterId);
  let placed = 0;

  // 1. Teams that still have empty spots (confirmed teams first).
  const teams = (await RoomEntryModel.find({ room: room._id, lookingForPlayers: true, status: { $in: ["confirmed", "waitlist"] } }).sort({ status: 1, createdAt: 1 })).filter((e) => spotsLeft(room, e) > 0);
  const captainLangs = new Map((await GamerProfileModel.find({ player: { $in: teams.map((t) => t.captain) }, game: "bgmi" }).select("player languages")).map((p) => [String(p.player), p.languages]));
  for (const t of teams) {
    const langs = captainLangs.get(String(t.captain)) ?? [];
    let free = spotsLeft(room, t);
    const order = [...pool.filter((x) => shares(x.languages, langs)), ...pool.filter((x) => !shares(x.languages, langs))];
    for (const s of order) {
      if (free < 1) break;
      if (await isBlockedEitherWay(s.player, t.captain)) continue;
      try {
        await addPlayerToEntry(room, t._id, pl(s.player)!);
      } catch (e) {
        logger.debug({ err: e }, "auto-fill: skipped a player");
        continue;
      }
      pool = pool.filter((x) => x !== s);
      free -= 1;
      placed += 1;
      await notify(s.player, { type: "room_team_placed", title: `You're in ${t.teamName} for ${room.title}`, body: "Open the room to see your team and, before the match, the room ID.", link: roomUrl(room) });
      await notify(t.captain, { type: "room_team_placed", title: `${publicPlayerName(pl(s.player))} joined ${t.teamName}`, body: `Auto-filled for ${room.title}.`, link: roomUrl(room) });
    }
  }

  // 2. Group the rest into new full teams, players who share a language together.
  let newTeams = 0;
  const groups: (typeof pool)[] = [];
  const left = [...pool];
  while (left.length >= size) {
    const lead = left.shift()!;
    const group = [lead];
    for (const s of [...left]) {
      if (group.length >= size) break;
      if (shares(s.languages, lead.languages)) {
        group.push(s);
        left.splice(left.indexOf(s), 1);
      }
    }
    // Not enough with a shared language: complete the team with anyone waiting.
    while (group.length < size && left.length) group.push(left.shift()!);
    if (group.length === size) groups.push(group);
    else left.unshift(...group);
    if (group.length < size) break;
  }
  const existingMix = await RoomEntryModel.countDocuments({ room: room._id, autoTeam: true });
  for (const g of groups) {
    const [captain, ...rest] = g.map((x) => pl(x.player)!);
    try {
      const entry = await register(room, captain!._id, { teamName: `Mix Squad ${existingMix + newTeams + 1}`, teammates: rest.map((p) => ({ ign: p.ign, characterId: p.characterId! })) });
      await RoomEntryModel.updateOne({ _id: entry._id }, { $set: { autoTeam: true } });
      newTeams += 1;
      for (const p of [captain!, ...rest]) {
        await settled(room, p._id, entry._id);
        await notify(p._id, {
          type: "room_team_placed",
          title: `You're in ${entry.teamName} for ${room.title}`,
          body: p._id.equals(captain!._id) ? "You're the captain. Copy your teammates' Character IDs from the room page and add them in BGMI." : "Open the room to see your team and copy their Character IDs.",
          link: roomUrl(room),
        });
      }
    } catch (e) {
      logger.warn({ err: e, room: room.id }, "auto-fill: could not create a mixed team");
    }
  }

  // 3. Everyone still waiting: not enough players this time.
  const stillWaiting = await RoomSoloModel.find({ room: room._id, status: "waiting" });
  for (const s of stillWaiting) {
    await RoomSoloModel.updateOne({ _id: s._id, status: "waiting" }, { $set: { status: "unplaced" } });
    await notify(s.player, { type: "room_team_unplaced", title: `Not enough players to make a team for ${room.title}`, body: "Sorry! Try Quick Match on Squad Finder, or join the next room early.", link: "/squad-finder" });
  }
  if (placed || newTeams) await revalidateTags(roomTags(room.slug));
  logger.info({ room: room.id, placed, newTeams, unplaced: stillWaiting.length }, "room auto-fill done");
  return { placed, newTeams, unplaced: stillWaiting.length };
}

/** Worker job (every minute): rooms whose auto-fill time has come. */
export async function runDueAutoFills(): Promise<number> {
  const now = Date.now();
  const due = await RoomModel.find({
    published: true,
    status: "upcoming",
    mode: { $ne: "solo" },
    autoFilledAt: null,
    registrationOpensAt: { $lte: new Date(now) },
    registrationClosesAt: { $gt: new Date(now), $lte: new Date(now + AUTO_FILL_BEFORE_CLOSE_MS) },
  }).select("_id");
  for (const r of due) await autoFillRoom(r._id);
  return due.length;
}

// ── Routes (mounted on the player router; session + CSRF applied) ─────────
export function teamupRoutes(redis: Redis, auth: RequestHandler): Router {
  const r = Router();
  const me = (req: Request) => req.player!;
  const loadRoom = async (slug: string) => {
    const room = await RoomModel.findOne({ slug, published: true });
    if (!room) throw notFound();
    if (room.mode === "solo") throw badRequest("Solo rooms don't have teams.");
    return room;
  };
  const myEntry = async (room: Room, req: Request) => {
    const e = await RoomEntryModel.findOne({ room: room._id, captain: me(req)._id, status: { $in: ["confirmed", "waitlist"] } });
    if (!e) throw notFound("You don't captain a team in this room.");
    return e;
  };
  const openReg = (room: Room) => {
    if (registrationState(room) !== "open") throw conflict("Registration for this room is closed.");
  };

  /** Public: teams with empty spots + how many solo players are waiting. Signed-in players also get their own status. */
  r.get("/rooms/:slug/teamup", async (req, res) => {
    const room = await RoomModel.findOne({ slug: String(req.params.slug), published: true });
    if (!room) throw notFound();
    if (room.mode !== "solo" && !room.autoFilledAt && Date.now() >= room.registrationClosesAt.getTime() - AUTO_FILL_BEFORE_CLOSE_MS) await autoFillRoom(room._id);
    const teams = (await RoomEntryModel.find({ room: room._id, lookingForPlayers: true, status: { $in: ["confirmed", "waitlist"] } }).sort({ createdAt: 1 }).limit(50)).filter((e) => spotsLeft(room, e) > 0);
    const card = await playerCards(teams.map((t) => t.captain));
    const viewerId = req.playerSession?.playerId && Types.ObjectId.isValid(req.playerSession.playerId) ? new Types.ObjectId(req.playerSession.playerId) : null;
    const [waiting, myReq, mySolo, inTeam] = await Promise.all([
      RoomSoloModel.countDocuments({ room: room._id, status: "waiting" }),
      viewerId ? RoomJoinRequestModel.findOne({ room: room._id, player: viewerId }).sort({ createdAt: -1 }) : null,
      viewerId ? RoomSoloModel.findOne({ room: room._id, player: viewerId }) : null,
      viewerId ? RoomEntryMemberModel.exists({ room: room._id, player: viewerId }) : null,
    ]);
    ok(res, {
      size: sizeOf(room),
      registration: registrationState(room),
      autoFillAt: new Date(room.registrationClosesAt.getTime() - AUTO_FILL_BEFORE_CLOSE_MS),
      autoFilled: Boolean(room.autoFilledAt),
      soloWaiting: waiting,
      teams: teams.map((t) => {
        const c = card(t.captain);
        return {
          entryId: t.id,
          teamName: t.teamName,
          teamTag: t.teamTag,
          status: t.status,
          players: mainCount(t),
          spotsLeft: spotsLeft(room, t),
          autoAccept: t.autoAccept,
          captain: { name: c.name, avatarUrl: c.avatarUrl, tier: c.tier, tierVerified: c.tierVerified, languages: c.languages, mic: c.mic },
        };
      }),
      me: viewerId
        ? {
            inTeam: Boolean(inTeam),
            request: myReq ? { id: myReq.id, entryId: String(myReq.entry), status: myReq.status } : null,
            solo: mySolo ? { status: mySolo.status, entryId: mySolo.entry ? String(mySolo.entry) : null } : null,
          }
        : null,
    });
  });

  // Solo player: ask to join a team (auto-accepted if the captain chose that).
  r.post(
    "/rooms/:slug/teams/:entryId/join",
    auth,
    rateLimit(redis, { name: "room-join", points: 20, durationSec: 3600, key: (req) => req.playerSession!.playerId }),
    async (req, res) => {
      const room = await loadRoom(String(req.params.slug));
      openReg(room);
      const entryId = String(req.params.entryId);
      if (!Types.ObjectId.isValid(entryId)) throw notFound();
      const e = await RoomEntryModel.findOne({ _id: entryId, room: room._id, lookingForPlayers: true, status: { $in: ["confirmed", "waitlist"] } });
      if (!e || spotsLeft(room, e) < 1) throw notFound("That team isn't looking for players any more.");
      const p = me(req);
      await assertFree(room, p);
      if (await isBlockedEitherWay(p._id, e.captain)) throw notFound("That team isn't looking for players any more.");
      if (e.autoAccept) {
        const updated = await addPlayerToEntry(room, e._id, p);
        await notify(e.captain, { type: "room_join_accepted", title: `${publicPlayerName(p)} joined ${e.teamName}`, body: `Auto-accepted for ${room.title}.`, link: roomUrl(room) });
        await revalidateTags(roomTags(room.slug));
        return created(res, { status: "accepted", teamName: updated.teamName });
      }
      try {
        const jr = await RoomJoinRequestModel.create({ room: room._id, entry: e._id, player: p._id });
        await notify(e.captain, { type: "room_join_request", title: `${publicPlayerName(p)} wants to join ${e.teamName}`, body: `For ${room.title}. Accept or decline on the room page.`, link: roomUrl(room) });
        created(res, { status: "pending", id: jr.id });
      } catch (x) {
        if ((x as { code?: number }).code === 11000) throw conflict("You already asked a team in this room. Cancel that request first.");
        throw x;
      }
    },
  );
  r.delete("/rooms/:slug/join-request", auth, async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    await RoomJoinRequestModel.updateMany({ room: room._id, player: me(req)._id, status: "pending" }, { $set: { status: "cancelled", answeredAt: new Date() } });
    noContent(res);
  });

  // Solo player: wait for auto-fill.
  const soloSchema = z.object({ languages: z.array(z.string().refine((x) => keysOf(LANGUAGES).includes(x), "Unknown language")).min(1, "Pick at least one language").max(5) });
  r.post("/rooms/:slug/solo", auth, validate({ body: soloSchema }), async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    openReg(room);
    if (room.autoFilledAt) throw conflict("Teams have already been made for this room. Ask a team with open spots instead.");
    const p = me(req);
    await assertFree(room, p);
    const { languages } = v<z.infer<typeof soloSchema>>(req.valid.body);
    await RoomSoloModel.findOneAndUpdate({ room: room._id, player: p._id }, { $set: { status: "waiting", languages: [...new Set(languages)] }, $unset: { entry: 1 } }, { upsert: true });
    created(res, { status: "waiting", soloWaiting: await RoomSoloModel.countDocuments({ room: room._id, status: "waiting" }) });
  });
  r.delete("/rooms/:slug/solo", auth, async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    await RoomSoloModel.updateOne({ room: room._id, player: me(req)._id, status: "waiting" }, { $set: { status: "left" } });
    noContent(res);
  });

  // Captain: requests, settings, remove a player.
  r.get("/rooms/:slug/entry/requests", auth, async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    const e = await myEntry(room, req);
    const rows = await RoomJoinRequestModel.find({ entry: e._id, status: "pending" }).sort({ createdAt: 1 });
    const card = await playerCards(rows.map((x) => x.player));
    ok(res, { lookingForPlayers: e.lookingForPlayers, autoAccept: e.autoAccept, spotsLeft: spotsLeft(room, e), requests: rows.map((x) => ({ id: x.id, createdAt: (x as unknown as { createdAt: Date }).createdAt, player: card(x.player) })) });
  });
  const answer = async (req: Request, accept: boolean) => {
    const room = await loadRoom(String(req.params.slug));
    openReg(room);
    const e = await myEntry(room, req);
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) throw notFound();
    const jr = await RoomJoinRequestModel.findOneAndUpdate({ _id: id, entry: e._id, status: "pending" }, { $set: { status: accept ? "accepted" : "declined", answeredAt: new Date() } }, { new: true });
    if (!jr) throw notFound("Request not found or already answered.");
    if (!accept) {
      await notify(jr.player, { type: "room_join_declined", title: `${e.teamName} didn't accept your request`, body: "Try another team, or tap “Put me in any team” on the room page.", link: roomUrl(room) });
      return { status: "declined" };
    }
    const p = await PlayerModel.findOne({ _id: jr.player, status: "active" });
    try {
      if (!p) throw notFound("That player's account is no longer active.");
      await addPlayerToEntry(room, e._id, p);
    } catch (x) {
      await RoomJoinRequestModel.updateOne({ _id: jr._id }, { $set: { status: "expired" } });
      throw x;
    }
    await notify(p._id, { type: "room_join_accepted", title: `You're in ${e.teamName} for ${room.title}`, body: "Open the room to see your team and, before the match, the room ID.", link: roomUrl(room) });
    await revalidateTags(roomTags(room.slug));
    return { status: "accepted" };
  };
  r.post("/rooms/:slug/entry/requests/:id/accept", auth, async (req, res) => ok(res, await answer(req, true)));
  r.post("/rooms/:slug/entry/requests/:id/decline", auth, async (req, res) => ok(res, await answer(req, false)));

  r.patch("/rooms/:slug/entry", auth, validate({ body: z.object({ lookingForPlayers: z.boolean().optional(), autoAccept: z.boolean().optional() }) }), async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    openReg(room);
    const e = await myEntry(room, req);
    const b = v<{ lookingForPlayers?: boolean; autoAccept?: boolean }>(req.valid.body);
    if (b.lookingForPlayers && spotsLeft(room, e) < 1) throw conflict("Your team is already full.");
    await RoomEntryModel.updateOne({ _id: e._id }, { $set: b });
    if (b.lookingForPlayers === false) await RoomJoinRequestModel.updateMany({ entry: e._id, status: "pending" }, { $set: { status: "expired", answeredAt: new Date() } });
    ok(res, { lookingForPlayers: b.lookingForPlayers ?? e.lookingForPlayers, autoAccept: b.autoAccept ?? e.autoAccept });
  });

  r.post("/rooms/:slug/entry/remove", auth, validate({ body: z.object({ characterId: z.string().regex(/^\d{6,15}$/) }) }), async (req, res) => {
    const room = await loadRoom(String(req.params.slug));
    openReg(room);
    const e = await myEntry(room, req);
    const { characterId } = v<{ characterId: string }>(req.valid.body);
    const row = e.roster.find((x) => x.characterId === characterId);
    if (!row) throw notFound("That player isn't in your team.");
    if (row.player?.equals(e.captain)) throw forbidden("The captain can't be removed. Withdraw the team instead.");
    await RoomEntryModel.updateOne({ _id: e._id }, { $pull: { roster: { characterId }, ...(row.player && { players: row.player }) }, ...(row.player && e.substitute?.equals(row.player) && { $unset: { substitute: 1 } }) });
    await RoomRosterIdModel.deleteOne({ room: room._id, characterId, entry: e._id });
    if (row.player) {
      await RoomEntryMemberModel.deleteOne({ room: room._id, player: row.player, entry: e._id });
      await notify(row.player, { type: "room_join_declined", title: `You were removed from ${e.teamName}`, body: `For ${room.title}. You can join another team.`, link: roomUrl(room) });
    }
    noContent(res);
  });

  return r;
}
