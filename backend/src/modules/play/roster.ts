import { Router, type Request, type RequestHandler } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { conflict, notFound } from "../../lib/errors.js";
import { noContent, ok } from "../../lib/respond.js";
import { v, validate } from "../../middleware/validate.js";
import { credit } from "./coins.service.js";
import { notify } from "./notifications.js";
import { publicPlayerName } from "./player-auth.js";
import { HeldPrizeModel, PlayerModel, RoomEntryMemberModel, RoomEntryModel, RoomModel, SAVED_TEAMS_PER_PLAYER, SavedTeamModel } from "./play.models.js";

/*
 * Simple team registration (docs/architecture/15-play.md): captains type their teammates' BGMI name + Character ID.
 * A teammate who later signs up and enters the same Character ID "claims" their row; the captain confirms it.
 */

const CLAIM_WINDOW_DAYS = 30;
const me = (req: Request) => req.player!._id;

/** Called after a player sets or changes their Character ID: open claims on roster rows with that ID. */
export async function openRosterClaims(player: InstanceType<typeof PlayerModel>): Promise<number> {
  if (!player.characterId) return 0;
  const since = new Date(Date.now() - CLAIM_WINDOW_DAYS * 86_400_000);
  const entries = await RoomEntryModel.find({
    createdAt: { $gte: since },
    status: { $in: ["confirmed", "waitlist"] },
    captain: { $ne: player._id },
    roster: { $elemMatch: { characterId: player.characterId, player: { $exists: false } } },
  });
  let opened = 0;
  for (const e of entries) {
    const r = await RoomEntryModel.updateOne(
      { _id: e._id, roster: { $elemMatch: { characterId: player.characterId, player: { $exists: false }, "claim.player": { $exists: false } } } },
      { $set: { "roster.$.claim": { player: player._id, at: new Date() } } },
    );
    if (!r.modifiedCount) continue;
    opened += 1;
    const row = e.roster.find((x) => x.characterId === player.characterId)!;
    await notify(e.captain, {
      type: "roster_claim",
      title: `${publicPlayerName(player)} says they're ${row.ign} in ${e.teamName}`,
      body: "Confirm so they see room IDs and get their share of prizes.",
      link: "/account#claims",
    });
  }
  return opened;
}

/** Captain confirmed: link the account, give it room access, and pay out any prize held for that Character ID. */
async function confirmClaim(entry: InstanceType<typeof RoomEntryModel>, characterId: string) {
  const row = entry.roster.find((x) => x.characterId === characterId);
  if (!row?.claim?.player || row.player) throw notFound("No pending claim for that player.");
  const claimant = await PlayerModel.findOne({ _id: row.claim.player, status: "active", characterId });
  if (!claimant) {
    await RoomEntryModel.updateOne({ _id: entry._id, "roster.characterId": characterId }, { $unset: { "roster.$.claim": 1 } });
    throw conflict("That player changed their Character ID or left. The claim was removed.");
  }
  try {
    await RoomEntryMemberModel.create({ room: entry.room, player: claimant._id, entry: entry._id });
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    const other = await RoomEntryMemberModel.findOne({ room: entry.room, player: claimant._id });
    if (!other?.entry.equals(entry._id)) {
      await RoomEntryModel.updateOne({ _id: entry._id, "roster.characterId": characterId }, { $unset: { "roster.$.claim": 1 } });
      throw conflict("That player is already in another team in this room.");
    }
  }
  await RoomEntryModel.updateOne(
    { _id: entry._id, "roster.characterId": characterId },
    { $set: { "roster.$.player": claimant._id }, $unset: { "roster.$.claim": 1 }, ...(row.substitute ? {} : { $addToSet: { players: claimant._id } }) },
  );
  if (row.substitute) await RoomEntryModel.updateOne({ _id: entry._id, substitute: null }, { $set: { substitute: claimant._id } });
  // Held prizes (room already completed) go to the confirmed player.
  const held = await HeldPrizeModel.find({ entry: entry._id, characterId, status: "held", expiresAt: { $gt: new Date() } });
  let coins = 0;
  for (const h of held) {
    const took = await HeldPrizeModel.updateOne({ _id: h._id, status: "held" }, { $set: { status: "claimed", claimedBy: claimant._id, claimedAt: new Date() } });
    if (!took.modifiedCount) continue;
    const room = await RoomModel.findById(h.room).select("title");
    if ((await credit(claimant._id, h.coins, "room_prize", `held:${h._id}`, `${room?.title ?? "Custom room"} — rank ${h.rank}`)) !== null) coins += h.coins;
  }
  await notify(claimant._id, {
    type: "roster_confirmed",
    title: `You're confirmed in ${entry.teamName}`,
    body: coins ? `+${coins} SGC prize added to your account.` : "You'll see the room ID and password before each match.",
    link: coins ? "/rewards" : "/account",
  });
  return { coins };
}

export function rosterRoutes(auth: RequestHandler): Router {
  const r = Router();

  // Claims waiting for me (as captain)
  r.get("/roster-claims", auth, async (req, res) => {
    const entries = await RoomEntryModel.find({ captain: me(req), "roster.claim.player": { $exists: true }, status: { $in: ["confirmed", "waitlist"] } }).limit(50);
    const claimantIds = entries.flatMap((e) => e.roster.filter((x) => x.claim?.player && !x.player).map((x) => x.claim!.player!));
    const [claimants, rooms] = await Promise.all([
      PlayerModel.find({ _id: { $in: claimantIds } }).select("ign displayName avatarUrl status"),
      RoomModel.find({ _id: { $in: entries.map((e) => e.room) } }).select("title slug"),
    ]);
    ok(
      res,
      entries.flatMap((e) =>
        e.roster
          .filter((x) => x.claim?.player && !x.player)
          .map((x) => {
            const c = claimants.find((p) => p._id.equals(x.claim!.player!));
            const room = rooms.find((rm) => rm._id.equals(e.room));
            return {
              entryId: e.id,
              teamName: e.teamName,
              room: room ? { title: room.title, slug: room.slug } : null,
              row: { ign: x.ign, characterId: x.characterId, substitute: x.substitute },
              claimant: { name: publicPlayerName(c), avatarUrl: c?.avatarUrl ?? "" },
              at: x.claim!.at,
            };
          }),
      ),
    );
  });

  const decideSchema = z.object({ entryId: z.string().regex(/^[a-f\d]{24}$/i), characterId: z.string().regex(/^\d{6,15}$/) });
  const myEntry = async (req: Request) => {
    const { entryId } = v<z.infer<typeof decideSchema>>(req.valid.body);
    const e = await RoomEntryModel.findOne({ _id: entryId, captain: me(req) });
    if (!e) throw notFound("Team not found.");
    return e;
  };
  r.post("/roster-claims/confirm", auth, validate({ body: decideSchema }), async (req, res) => {
    const e = await myEntry(req);
    ok(res, await confirmClaim(e, v<z.infer<typeof decideSchema>>(req.valid.body).characterId));
  });
  r.post("/roster-claims/reject", auth, validate({ body: decideSchema }), async (req, res) => {
    const e = await myEntry(req);
    const { characterId } = v<z.infer<typeof decideSchema>>(req.valid.body);
    const row = e.roster.find((x) => x.characterId === characterId && x.claim?.player && !x.player);
    if (!row) throw notFound("No pending claim for that player.");
    await RoomEntryModel.updateOne({ _id: e._id, "roster.characterId": characterId }, { $unset: { "roster.$.claim": 1 } });
    await notify(row.claim!.player!, { type: "roster_rejected", title: `The captain of ${e.teamName} didn't confirm you`, body: "If this is a mistake, ask your captain to check your Character ID.", link: "/account" });
    noContent(res);
  });

  // Saved teams
  r.get("/teams", auth, async (req, res) => {
    const rows = await SavedTeamModel.find({ owner: me(req) }).sort({ updatedAt: -1 });
    ok(res, rows.map((t) => ({ id: t.id, name: t.name, tag: t.tag, players: t.players.map((p) => ({ ign: p.ign, characterId: p.characterId })) })));
  });
  r.delete("/teams/:id", auth, async (req, res) => {
    const id = String(req.params.id);
    if (Types.ObjectId.isValid(id)) await SavedTeamModel.deleteOne({ _id: id, owner: me(req) });
    noContent(res);
  });

  return r;
}

/** Saves (or updates) the captain's team after a registration. Keeps the 5 most recent teams. */
export async function saveTeam(owner: Types.ObjectId, team: { name: string; tag: string; players: { ign: string; characterId: string }[] }) {
  await SavedTeamModel.findOneAndUpdate({ owner, name: team.name }, { $set: { tag: team.tag, players: team.players } }, { upsert: true });
  const extra = await SavedTeamModel.find({ owner }).sort({ updatedAt: -1 }).skip(SAVED_TEAMS_PER_PLAYER).select("_id");
  if (extra.length) await SavedTeamModel.deleteMany({ _id: { $in: extra.map((x) => x._id) } });
}
