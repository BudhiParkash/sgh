import { Types } from "mongoose";
import { decrypt } from "../../lib/crypto.js";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { credit } from "./coins.service.js";
import { finderRoomBonus } from "./finder.service.js";
import { publicPlayerName } from "./player-auth.js";
import { HELD_PRIZE_DAYS, HeldPrizeModel, PlayerModel, RoomEntryMemberModel, RoomEntryModel, RoomModel, ROOM_MODES, RoomRosterIdModel, SquadModel, type RoomMode } from "./play.models.js";

type Room = InstanceType<typeof RoomModel>;
type Entry = InstanceType<typeof RoomEntryModel>;

export function registrationState(room: Pick<Room, "registrationOpensAt" | "registrationClosesAt" | "status">, now = Date.now()): "not_open" | "open" | "closed" {
  if (room.status !== "upcoming") return "closed";
  if (now < room.registrationOpensAt.getTime()) return "not_open";
  if (now > room.registrationClosesAt.getTime()) return "closed";
  return "open";
}

// ── Slots ───────────────────────────────────────────────────────────────────
/** Atomically takes the lowest freed slot, else the next new one. Returns null when the room is full. */
export async function allocateSlot(roomId: Types.ObjectId): Promise<number | null> {
  const reused = await RoomModel.findOneAndUpdate({ _id: roomId, "freeSlots.0": { $exists: true } }, { $pop: { freeSlots: -1 } }, { new: false }).select("freeSlots");
  if (reused?.freeSlots?.length) return reused.freeSlots[0]!;
  const next = await RoomModel.findOneAndUpdate({ _id: roomId, $expr: { $lt: ["$nextSlot", "$slotsTotal"] } }, { $inc: { nextSlot: 1 } }, { new: true }).select("nextSlot");
  return next ? next.nextSlot : null;
}

async function releaseSlot(roomId: Types.ObjectId, slot: number): Promise<void> {
  await RoomModel.updateOne({ _id: roomId }, { $push: { freeSlots: { $each: [slot], $sort: 1 } } });
}

// ── Registration ────────────────────────────────────────────────────────────
export const CHARACTER_ID_RE = /^\d{6,15}$/;
export interface RosterPlayerInput {
  ign: string;
  characterId: string;
}
export interface RegisterInput {
  /** New simple form: the captain types the team. Teammates don't need an account. */
  teamName?: string;
  teamTag?: string;
  teammates?: RosterPlayerInput[];
  substitutePlayer?: RosterPlayerInput;
  /** Team-up: register with empty spots and list the team under "Teams looking for players". */
  findPlayers?: boolean;
  autoAccept?: boolean;
  /** Older form: register one of the captain's squads (every member has an account). */
  squadId?: string;
  playerIds?: string[];
  substituteId?: string;
}
type RosterRow = { ign: string; characterId: string; player?: Types.ObjectId; substitute: boolean };

/** Builds the roster from a squad (legacy path): every member is an account. */
async function rosterFromSquad(room: Room, captainId: Types.ObjectId, input: RegisterInput, size: number) {
  if (!input.squadId || !Types.ObjectId.isValid(input.squadId)) throw badRequest("Choose one of your squads.");
  const squad = await SquadModel.findOne({ _id: input.squadId, disbandedAt: null });
  if (!squad) throw notFound("Squad not found.");
  if (!squad.captain.equals(captainId)) throw forbidden("Only the squad captain can register the squad.");
  const memberIds = new Set(squad.members.map((m) => String(m.player)));
  const picked = [...new Set(input.playerIds ?? [])];
  if (picked.length !== size) throw badRequest(`Pick exactly ${size} players for ${room.mode}.`);
  if (!picked.includes(String(captainId))) throw badRequest("The captain must be one of the players.");
  if (!picked.every((id) => memberIds.has(id))) throw badRequest("Every player must be a member of the squad.");
  let sub: string | undefined;
  if (input.substituteId) {
    if (room.mode !== "squad") throw badRequest("Substitutes are only for squad rooms.");
    if (!memberIds.has(input.substituteId) || picked.includes(input.substituteId)) throw badRequest("The substitute must be another member of the squad.");
    sub = input.substituteId;
  }
  const ids = [...picked, ...(sub ? [sub] : [])];
  const players = await PlayerModel.find({ _id: { $in: ids } }).select("status ign displayName characterId");
  if (players.length !== ids.length || players.some((p) => p.status !== "active")) throw badRequest("Every player needs an active account.");
  const missing = players.filter((p) => !p.characterId || !p.ign);
  if (missing.length) throw badRequest(`Add a BGMI name and Character ID to your profile first: ${missing.map((p) => publicPlayerName(p)).join(", ")}.`);
  const rows: RosterRow[] = ids.map((id) => {
    const p = players.find((x) => String(x._id) === id)!;
    return { ign: p.ign, characterId: p.characterId!, player: p._id, substitute: id === sub };
  });
  return { rows, teamName: squad.name, teamTag: squad.tag, squad: squad._id };
}

/** Builds the roster from what the captain typed; rows whose Character ID belongs to an account are linked to it. */
async function rosterFromForm(room: Room, captain: InstanceType<typeof PlayerModel>, input: RegisterInput, size: number) {
  if (!captain.ign || !captain.characterId) throw badRequest("Add your BGMI name and Character ID first.");
  const teammates = (input.teammates ?? []).map((t) => ({ ign: t.ign.trim(), characterId: t.characterId.trim() }));
  if (size === 1 && teammates.length) throw badRequest("Solo rooms are just you.");
  if (input.findPlayers ? teammates.length > size - 1 : teammates.length !== size - 1) {
    throw badRequest(`Add ${size - 1} teammates for ${room.mode}, or tick "Find players for the empty spots".`);
  }
  if (input.substitutePlayer && room.mode !== "squad") throw badRequest("Substitutes are only for squad rooms.");
  if (input.substitutePlayer && teammates.length < size - 1) throw badRequest("Fill the main spots before adding a substitute.");
  const typed = [...teammates.map((t) => ({ ...t, substitute: false })), ...(input.substitutePlayer ? [{ ign: input.substitutePlayer.ign.trim(), characterId: input.substitutePlayer.characterId.trim(), substitute: true }] : [])];
  typed.forEach((t, i) => {
    const label = t.substitute ? "Substitute" : `Player ${i + 2}`;
    if (t.ign.length < 2 || t.ign.length > 30) throw badRequest(`${label}: enter their BGMI name.`, [{ path: t.substitute ? "substitutePlayer.ign" : `teammates.${i}.ign`, message: "2–30 characters" }]);
    if (!CHARACTER_ID_RE.test(t.characterId)) throw badRequest(`${label}: the Character ID is 6–15 digits.`, [{ path: t.substitute ? "substitutePlayer.characterId" : `teammates.${i}.characterId`, message: "6–15 digits" }]);
  });
  const allIds = [captain.characterId, ...typed.map((t) => t.characterId)];
  if (new Set(allIds).size !== allIds.length) throw badRequest("Each player needs a different Character ID.");
  const accounts = await PlayerModel.find({ characterId: { $in: typed.map((t) => t.characterId) } }).select("status characterId ign displayName");
  const blocked = accounts.filter((a) => a.status !== "active");
  if (blocked.length) throw badRequest(`This Character ID can't be registered: ${blocked.map((a) => a.characterId).join(", ")}.`);
  const rows: RosterRow[] = [
    { ign: captain.ign, characterId: captain.characterId, player: captain._id, substitute: false },
    // A teammate with an account is linked, and their own saved BGMI name is used.
    ...typed.map((t) => {
      const acc = accounts.find((a) => a.characterId === t.characterId);
      return { ...t, ign: acc?.ign || t.ign, player: acc?._id };
    }),
  ];
  const teamName = (input.teamName ?? "").trim() || (size === 1 ? captain.ign : "");
  if (teamName.length < 2) throw badRequest("Enter a team name.", [{ path: "teamName", message: "Required" }]);
  return { rows, teamName: teamName.slice(0, 60), teamTag: (input.teamTag ?? "").trim().toUpperCase().slice(0, 5), squad: undefined };
}

export async function register(room: Room, captainId: Types.ObjectId, input: RegisterInput): Promise<Entry> {
  if (!room.published) throw notFound();
  if (registrationState(room) !== "open") throw conflict("Registration for this room is not open.");
  const mode = room.mode as RoomMode;
  const size = ROOM_MODES[mode];
  const captain = await PlayerModel.findById(captainId);
  if (!captain || captain.status !== "active") throw forbidden("Account not active.");

  const team = input.squadId ? await rosterFromSquad(room, captainId, input, size) : await rosterFromForm(room, captain, input, size);
  const linked = team.rows.filter((r) => r.player);
  const entry = await RoomEntryModel.create({
    room: room._id,
    captain: captainId,
    squad: team.squad,
    teamName: team.teamName,
    teamTag: team.teamTag,
    players: linked.filter((r) => !r.substitute).map((r) => r.player!),
    substitute: linked.find((r) => r.substitute)?.player,
    roster: team.rows,
    status: "waitlist",
    lookingForPlayers: Boolean(!input.squadId && input.findPlayers && team.rows.filter((r) => !r.substitute).length < size),
    autoAccept: Boolean(input.autoAccept),
  });
  const undo = () => Promise.all([RoomEntryMemberModel.deleteMany({ entry: entry._id }), RoomRosterIdModel.deleteMany({ entry: entry._id }), RoomEntryModel.deleteOne({ _id: entry._id })]);
  try {
    await RoomRosterIdModel.insertMany(team.rows.map((r) => ({ room: room._id, characterId: r.characterId, entry: entry._id })), { ordered: true });
    await RoomEntryMemberModel.insertMany(linked.map((r) => ({ room: room._id, player: r.player!, entry: entry._id })), { ordered: true });
  } catch (e) {
    await undo();
    if ((e as { code?: number }).code === 11000) {
      const takenIds = await RoomRosterIdModel.find({ room: room._id, characterId: { $in: team.rows.map((r) => r.characterId) } }).select("characterId");
      const takenPlayers = await RoomEntryMemberModel.find({ room: room._id, player: { $in: linked.map((r) => r.player!) } }).select("player");
      const names = team.rows.filter((r) => takenIds.some((t) => t.characterId === r.characterId) || (r.player && takenPlayers.some((t) => t.player.equals(r.player!)))).map((r) => r.ign);
      throw conflict(`Already registered in this room: ${names.join(", ") || "one of your players"}.`);
    }
    throw e;
  }
  const slot = await allocateSlot(room._id);
  if (slot !== null) {
    entry.status = "confirmed";
    entry.slot = slot;
    await entry.save();
  }
  return entry;
}

/** Withdraw before registration closes. A confirmed slot goes to the earliest waitlisted entry, or back to the pool. */
export async function withdraw(room: Room, entry: Entry): Promise<void> {
  if (registrationState(room) !== "open") throw conflict("Registration has closed — contact the organisers to withdraw.");
  if (!["confirmed", "waitlist"].includes(entry.status)) throw conflict("This entry is not active.");
  const slot = entry.status === "confirmed" ? entry.slot : undefined;
  await RoomEntryModel.updateOne({ _id: entry._id }, { $set: { status: "withdrawn" }, $unset: { slot: 1 } });
  await Promise.all([RoomEntryMemberModel.deleteMany({ entry: entry._id }), RoomRosterIdModel.deleteMany({ entry: entry._id })]);
  if (slot === undefined || slot === null) return;
  const promoted = await RoomEntryModel.findOneAndUpdate({ room: room._id, status: "waitlist" }, { $set: { status: "confirmed", slot } }, { sort: { createdAt: 1 }, new: true });
  if (!promoted) await releaseSlot(room._id, slot);
}

// ── Standings ───────────────────────────────────────────────────────────────
export interface StandingRow {
  rank: number;
  entryId: string;
  slot: number | null;
  teamName: string;
  teamTag: string;
  matchesPlayed: number;
  placementPoints: number;
  kills: number;
  killPoints: number;
  total: number;
  lastPlacement: number | null;
}

export function computeStandings(room: Pick<Room, "matches" | "points">, entries: Pick<Entry, "_id" | "slot" | "teamName" | "teamTag" | "status">[]): StandingRow[] {
  const placementTable = room.points?.placement ?? [];
  const perKill = room.points?.perKill ?? 1;
  const rows = new Map<string, StandingRow>();
  for (const e of entries) {
    if (e.status !== "confirmed") continue;
    rows.set(String(e._id), { rank: 0, entryId: String(e._id), slot: e.slot ?? null, teamName: e.teamName, teamTag: e.teamTag ?? "", matchesPlayed: 0, placementPoints: 0, kills: 0, killPoints: 0, total: 0, lastPlacement: null });
  }
  const played = [...room.matches].filter((m) => m.status === "completed" && m.results?.length).sort((a, b) => a.no - b.no);
  for (const m of played) {
    for (const r of m.results) {
      const row = rows.get(String(r.entry));
      if (!row) continue; // disqualified/withdrawn entries don't score
      row.matchesPlayed += 1;
      row.placementPoints += placementTable[r.placement - 1] ?? 0;
      row.kills += r.kills;
      row.killPoints += r.kills * perKill;
      row.lastPlacement = r.placement;
    }
  }
  const list = [...rows.values()].map((r) => ({ ...r, total: r.placementPoints + r.killPoints }));
  list.sort((a, b) => b.total - a.total || b.placementPoints - a.placementPoints || b.kills - a.kills || (a.lastPlacement ?? 999) - (b.lastPlacement ?? 999) || (a.slot ?? 999) - (b.slot ?? 999));
  list.forEach((r, i) => (r.rank = i + 1));
  return list;
}

// ── Room credentials ────────────────────────────────────────────────────────
/** Room ID/password for matches about to start — only for players in a confirmed entry. */
export function revealedCredentials(room: Room, now = Date.now()) {
  return room.matches
    .filter((m) => (m.status === "scheduled" || m.status === "live") && now >= m.scheduledAt.getTime() - room.revealMinutes * 60_000 && m.roomIdEnc)
    .map((m) => ({ no: m.no, map: m.map, scheduledAt: m.scheduledAt, roomId: decrypt(m.roomIdEnc!), roomPassword: m.roomPasswordEnc ? decrypt(m.roomPasswordEnc) : "" }));
}

// ── Completion ──────────────────────────────────────────────────────────────
/** Freezes final standings and credits SGC prizes to every member of the winning entries (idempotent). */
export async function completeRoom(room: Room): Promise<{ standings: StandingRow[]; credited: number }> {
  if (room.status === "cancelled") throw conflict("This room was cancelled.");
  if (room.matches.some((m) => m.status === "live" || m.status === "scheduled")) throw conflict("Finish or cancel every match first.");
  const entries = await RoomEntryModel.find({ room: room._id });
  const standings = computeStandings(room, entries);
  let credited = 0;
  for (const prize of room.prizes ?? []) {
    const row = standings[prize.rank - 1];
    if (!row || !prize.coinsPerPlayer) continue;
    const entry = entries.find((e) => String(e._id) === row.entryId)!;
    for (const p of [...entry.players, ...(entry.substitute ? [entry.substitute] : [])]) {
      const done = await credit(p, prize.coinsPerPlayer, "room_prize", `room:${room._id}:rank:${prize.rank}:${p}`, `${room.title} — rank ${prize.rank}`);
      if (done !== null) credited += 1;
    }
    // Teammates without an account: their share is kept for 30 days so they can claim it by signing up.
    for (const g of (entry.roster ?? []).filter((x) => !x.player)) {
      try {
        await HeldPrizeModel.create({ room: room._id, entry: entry._id, rank: prize.rank, characterId: g.characterId, ign: g.ign, coins: prize.coinsPerPlayer, expiresAt: new Date(Date.now() + HELD_PRIZE_DAYS * 86_400_000) });
      } catch (e) {
        if ((e as { code?: number }).code !== 11000) throw e; // already held (completion retried)
      }
    }
  }
  room.status = "completed";
  room.completedAt = room.completedAt ?? new Date();
  room.finalStandings = standings;
  await room.save();
  // Squad Finder: squads that include a teammate found on the board get a bonus (idempotent per room/player).
  await finderRoomBonus(room, entries, new Set(standings.filter((s) => s.matchesPlayed > 0).map((s) => s.entryId)));
  return { standings, credited };
}
