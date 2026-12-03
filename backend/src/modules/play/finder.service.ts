import { Types } from "mongoose";
import { credit, playConfig } from "./coins.service.js";
import { EndorsementModel, GamerProfileModel, JoinRequestModel, PlayerBlockModel } from "./finder.models.js";
import { notify } from "./notifications.js";
import { PlayerModel, RoomEntryModel, RoomModel, SquadModel } from "./play.models.js";

/* Squad Finder phase 2 helpers shared by the finder routes and room completion (docs/architecture/16-squad-finder.md). */

/** Players `me` has blocked or who blocked `me`. */
export async function blockedIds(me: Types.ObjectId): Promise<Types.ObjectId[]> {
  const rows = await PlayerBlockModel.find({ $or: [{ blocker: me }, { blocked: me }] }).select("blocker blocked").lean();
  return rows.map((b) => (b.blocker.equals(me) ? b.blocked : b.blocker));
}
export async function isBlockedEitherWay(a: Types.ObjectId, b: Types.ObjectId): Promise<boolean> {
  return Boolean(await PlayerBlockModel.exists({ $or: [{ blocker: a, blocked: b }, { blocker: b, blocked: a }] }));
}

/** A finder match keeps earning the "played a room together" bonus for this long. */
const ROOM_BONUS_WINDOW_DAYS = 60;

export type EndorsementCount = { tag: string; count: number };

/** Endorsement counts per player (only from givers whose account is still active), most given first. */
export async function endorsementSummary(playerIds: Types.ObjectId[], game = "bgmi"): Promise<Map<string, EndorsementCount[]>> {
  const out = new Map<string, EndorsementCount[]>();
  if (!playerIds.length) return out;
  const rows = await EndorsementModel.find({ to: { $in: playerIds }, game, "tags.0": { $exists: true } }).select("from to tags").lean();
  if (!rows.length) return out;
  const active = new Set((await PlayerModel.find({ _id: { $in: [...new Set(rows.map((r) => String(r.from)))] }, status: "active" }).select("_id").lean()).map((p) => String(p._id)));
  const tally = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!active.has(String(r.from))) continue;
    const m = tally.get(String(r.to)) ?? new Map<string, number>();
    for (const t of r.tags) m.set(t, (m.get(t) ?? 0) + 1);
    tally.set(String(r.to), m);
  }
  for (const [player, m] of tally) out.set(player, [...m.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)));
  return out;
}

/** Players who share at least one active squad with `me` (the only people `me` can endorse). */
export async function squadMates(me: Types.ObjectId): Promise<{ player: Types.ObjectId; squads: { id: string; name: string; tag: string }[] }[]> {
  const squads = await SquadModel.find({ "members.player": me, disbandedAt: null }).select("name tag members");
  const map = new Map<string, { player: Types.ObjectId; squads: { id: string; name: string; tag: string }[] }>();
  for (const sq of squads) {
    for (const m of sq.members) {
      if (m.player.equals(me)) continue;
      const row = map.get(String(m.player)) ?? { player: m.player, squads: [] };
      row.squads.push({ id: sq.id, name: sq.name, tag: sq.tag });
      map.set(String(m.player), row);
    }
  }
  return [...map.values()];
}

export async function areSquadMates(a: Types.ObjectId, b: Types.ObjectId): Promise<boolean> {
  return Boolean(await SquadModel.exists({ disbandedAt: null, "members.player": { $all: [a, b] } }));
}

/** One-time bonus for each player's first Squad Finder match (both sides). Amount from Settings → Play (0 = off). */
export async function firstMatchBonus(players: Types.ObjectId[]): Promise<void> {
  const { finderFirstMatchCoins: coins } = await playConfig();
  if (!coins) return;
  for (const p of players) {
    const done = await credit(p, coins, "finder_bonus", `finder:first:${p}`, "First Squad Finder teammate");
    if (done !== null) await notify(p, { type: "coins_bonus", title: `+${coins} SGC — you found your first teammate!`, body: "Bonus for your first Squad Finder match.", link: "/rewards" });
  }
}

/**
 * When a room completes: every player in a squad entry that includes a Squad Finder teammate (matched in the
 * last 60 days, before the room finished) gets a bonus once per room — only if the entry actually played.
 */
export async function finderRoomBonus(
  room: InstanceType<typeof RoomModel>,
  entries: InstanceType<typeof RoomEntryModel>[],
  played: Set<string>,
): Promise<number> {
  const { finderRoomCoins: coins } = await playConfig();
  if (!coins) return 0;
  const end = room.completedAt ?? new Date();
  const squadEntries = entries.filter((e) => e.status === "confirmed" && e.squad && played.has(String(e._id)));
  if (!squadEntries.length) return 0;
  const matches = await JoinRequestModel.find({
    squad: { $in: squadEntries.map((e) => e.squad!) },
    status: "accepted",
    answeredAt: { $gte: new Date(end.getTime() - ROOM_BONUS_WINDOW_DAYS * 86_400_000), $lte: end },
  }).select("squad joiner");
  let credited = 0;
  for (const e of squadEntries) {
    const members = [...e.players, ...(e.substitute ? [e.substitute] : [])];
    const hasFinderMate = matches.some((m) => m.squad.equals(e.squad!) && members.some((p) => p.equals(m.joiner)));
    if (!hasFinderMate) continue;
    for (const p of members) {
      const done = await credit(p, coins, "finder_bonus", `finder:room:${room._id}:${p}`, `${room.title} — played with Squad Finder teammates`);
      if (done !== null) {
        credited += 1;
        await notify(p, { type: "coins_bonus", title: `+${coins} SGC — squad played ${room.title}`, body: "Bonus for playing a custom room with teammates you found on Squad Finder.", link: "/rewards" });
      }
    }
  }
  return credited;
}

/**
 * The Player Card is created automatically the first time a player uses Squad Finder, from what they just told
 * us (languages, mode, role…). Nobody has to fill a card form before they can play.
 */
export async function ensureProfile(
  player: Types.ObjectId,
  game: string,
  hint: Partial<{ languages: string[]; roles: string[]; modes: string[]; perspectives: string[]; playTimes: string[]; tier: string; mic: boolean }> = {},
) {
  const existing = await GamerProfileModel.findOne({ player, game });
  if (existing) {
    // Fill languages from this action if the auto-made card had none yet.
    if (!existing.languages.length && hint.languages?.length) {
      existing.languages = hint.languages;
      await existing.save();
    }
    return existing;
  }
  try {
    return await GamerProfileModel.create({ player, game, ...hint });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return (await GamerProfileModel.findOne({ player, game }))!;
    throw e;
  }
}
