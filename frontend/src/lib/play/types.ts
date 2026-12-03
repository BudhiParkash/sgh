export interface Me {
  id: string;
  email: string;
  name: string;
  avatarUrl: string;
  displayName: string;
  ign: string;
  characterId: string;
  characterIdLocked: boolean;
  coins: number;
  streak: number;
  createdAt: string;
  csrfToken?: string;
}

export interface Squad {
  id: string;
  name: string;
  tag: string;
  isCaptain: boolean;
  inviteCode?: string;
  /** Squad members see each other's BGMI name and Character ID (to add each other in-game). */
  members: { id: string; name: string; avatarUrl: string; captain: boolean; ready: boolean; ign?: string; characterId?: string }[];
}

export type RoomMode = "solo" | "duo" | "squad";
export const ROOM_MODE_SIZE: Record<RoomMode, number> = { solo: 1, duo: 2, squad: 4 };
export const MAP_LABEL: Record<string, string> = {
  erangel: "Erangel",
  miramar: "Miramar",
  sanhok: "Sanhok",
  vikendi: "Vikendi",
  livik: "Livik",
  rondo: "Rondo",
  karakin: "Karakin",
  nusa: "Nusa",
};
export const MODE_LABEL: Record<RoomMode, string> = { solo: "Solo", duo: "Duo", squad: "Squad" };

export interface RoomCard {
  slug: string;
  title: string;
  summary: string;
  mode: RoomMode;
  perspective: "tpp" | "fpp";
  slotsTotal: number;
  slotsFilled: number;
  registrationOpensAt: string;
  registrationClosesAt: string;
  registration: "not_open" | "open" | "closed";
  status: "upcoming" | "completed" | "cancelled";
  live: boolean;
  firstMatchAt: string | null;
  maps: string[];
  prizes: { rank: number; coinsPerPlayer: number; label: string }[];
}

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
}

export interface RoomDetail extends RoomCard {
  revealMinutes: number;
  points: { placement: number[]; perKill: number };
  rulesHtml: string;
  completedAt: string | null;
  matches: { no: number; map: string; scheduledAt: string; status: "scheduled" | "live" | "completed" | "cancelled"; streamUrl: string; hasResults: boolean }[];
  entries: { slot: number; teamName: string; teamTag: string }[];
  waitlistCount: number;
  standings: StandingRow[];
}

export interface MyRoomStatus {
  registration: RoomCard["registration"];
  entry: {
    id: string;
    status: "confirmed" | "waitlist" | "withdrawn" | "disqualified";
    slot: number | null;
    teamName: string;
    isCaptain: boolean;
    dqReason?: string;
    roster?: { ign: string; characterId: string; substitute: boolean; hasAccount: boolean; claimPending: boolean }[];
  } | null;
  credentials: { no: number; map: string; scheduledAt: string; roomId: string; roomPassword: string }[];
  revealMinutes: number;
}

export interface Reward {
  id: string;
  title: string;
  description: string;
  kind: "uc_voucher" | "royal_pass_voucher" | "other_voucher";
  costCoins: number;
  inStock: boolean;
  image: { url: string; alt: string; width: number; height: number } | null;
}

export interface DailyStatus {
  canSpin: boolean;
  streak: number;
  nextCycleDay: number;
  nextResetAt: string;
  outcomes: number[];
  streakBonuses: { day: number; coins: number }[];
  coins: number;
}

/** YouTube watch/live/short links → privacy-enhanced embed URL (or null). */
export function youtubeEmbed(url: string): string | null {
  const m = /(?:youtube\.com\/(?:watch\?v=|live\/|embed\/)|youtu\.be\/)([\w-]{6,})/.exec(url);
  return m ? `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=0&rel=0` : null;
}

// ── Squad Finder ────────────────────────────────────────────────────────────
export interface FinderOption {
  key: string;
  label: string;
}
export interface FinderGame {
  key: string;
  label: string;
  roles: FinderOption[];
  playStyles: FinderOption[];
  modes: FinderOption[];
  perspectives: FinderOption[];
  maps: FinderOption[];
  tiers: FinderOption[];
  squadSize: number;
}
export interface FinderOptions {
  games: FinderGame[];
  languages: FinderOption[];
  playTimes: FinderOption[];
  regions: FinderOption[];
  genders: FinderOption[];
  reportReasons: FinderOption[];
  /** Endorsement tags teammates can give each other. */
  endorsements: FinderOption[];
  maxEndorsementTags: number;
  quickMatchMinutes: number[];
  postHours: number[];
  limits: { openPostsPerPlayer: number; pendingOutgoingRequests: number };
}
export type Gender = "undisclosed" | "woman" | "man" | "nonbinary";
export interface GamerProfile {
  game: string;
  roles: string[];
  playStyle: string;
  modes: string[];
  perspectives: string[];
  maps: string[];
  tier: string;
  languages: string[];
  region: string;
  playTimes: string[];
  mic: boolean;
  about: string;
  gender: Gender;
  showGenderBadge: boolean;
  /** BGMI name and Character ID are set in the account. */
  complete: boolean;
  /** Endorsements received from teammates (read-only). */
  endorsements?: EndorsementCount[];
  /** Tier an admin confirmed from a screenshot; the badge shows while `tier` still matches. */
  verifiedTier?: string;
  tierVerified?: boolean;
}
export interface EndorsementCount {
  tag: string;
  count: number;
}
export interface PlayerCardInfo {
  id: string;
  name: string;
  avatarUrl: string;
  roles: string[];
  playStyle: string;
  tier: string;
  languages: string[];
  region: string;
  playTimes: string[];
  mic: boolean;
  about: string;
  genderBadge?: Gender;
  tierVerified?: boolean;
  /** Top endorsements from teammates. */
  endorsements?: EndorsementCount[];
  endorsementTotal?: number;
}
export type PostKind = "squad_needs_players" | "player_needs_squad";
export interface LfgPost {
  id: string;
  game: string;
  kind: PostKind;
  author: PlayerCardInfo;
  squad?: { id: string; name: string; tag: string; members: number };
  needCount: number;
  filled: number;
  roles: string[];
  modes: string[];
  perspective: string;
  languages: string[];
  playTimes: string[];
  tier: string;
  mic: boolean;
  womenOnly: boolean;
  /** The custom room this post is for, if any. */
  room?: { slug: string; title: string; mode: RoomMode; registrationClosesAt: string };
  note: string;
  status: "open" | "closed" | "removed" | "expired";
  closedReason?: string;
  createdAt: string;
  expiresAt: string;
  mine: boolean;
  myRequest?: { id: string; status: RequestStatus };
}
export type RequestStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";
export interface JoinRequest {
  id: string;
  status: RequestStatus;
  message: string;
  createdAt: string;
  postId: string;
  postKind?: PostKind;
  /** join: the player wants to join your squad · invite: a captain invites you to their squad. */
  type: "join" | "invite";
  squad?: { id: string; name: string; tag: string; members: number };
  player: PlayerCardInfo;
}

export interface Teammate {
  player: PlayerCardInfo;
  squads: { id: string; name: string; tag: string }[];
  /** Tags you gave this teammate. */
  myTags: string[];
}

export interface PlayerNotification {
  id: string;
  type: "finder_request" | "finder_accepted" | "finder_declined" | "finder_endorsed" | "coins_bonus" | "quick_match_found" | "tier_verified" | "tier_rejected" | "roster_claim" | "roster_confirmed" | "roster_rejected" | "room_join_request" | "room_join_accepted" | "room_join_declined" | "room_team_placed" | "room_team_unplaced";
  title: string;
  body: string;
  link: string;
  read: boolean;
  createdAt: string;
}

export interface QuickTicket {
  id: string;
  game: string;
  mode: string;
  perspective: string;
  languages: string[];
  womenOnly: boolean;
  status: "waiting" | "matched" | "cancelled" | "expired";
  expiresAt: string;
  createdAt: string;
  /** Players searching right now with the same mode (including you). */
  waiting: number;
  needed: number;
  squad?: { id: string; name: string; tag: string; members: number };
}

export interface ChatMessage {
  id: string;
  text: string;
  createdAt: string;
  mine: boolean;
  author: { id: string; name: string; avatarUrl: string };
}

export interface TierVerification {
  id: string;
  game: string;
  tier: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  adminNote: string;
  createdAt: string;
  handledAt?: string;
}

export interface RosterPlayer {
  ign: string;
  characterId: string;
}
export interface SavedTeam {
  id: string;
  name: string;
  tag: string;
  /** Teammates (not the captain). */
  players: RosterPlayer[];
}
export interface RosterClaim {
  entryId: string;
  teamName: string;
  room: { title: string; slug: string } | null;
  row: { ign: string; characterId: string; substitute: boolean };
  claimant: { name: string; avatarUrl: string };
  at: string;
}

export interface TeamupCaptain {
  name: string;
  avatarUrl: string;
  tier: string;
  tierVerified: boolean;
  languages: string[];
  mic: boolean;
}
export interface RoomTeamup {
  size: number;
  registration: "not_open" | "open" | "closed";
  autoFillAt: string;
  autoFilled: boolean;
  soloWaiting: number;
  teams: { entryId: string; teamName: string; teamTag: string; status: "confirmed" | "waitlist"; players: number; spotsLeft: number; autoAccept: boolean; captain: TeamupCaptain }[];
  me: {
    /** Already in a team in this room. */
    inTeam: boolean;
    request: { id: string; entryId: string; status: "pending" | "accepted" | "declined" | "cancelled" | "expired" } | null;
    solo: { status: "waiting" | "placed" | "left" | "unplaced"; entryId: string | null } | null;
  } | null;
}
export interface TeamJoinRequests {
  lookingForPlayers: boolean;
  autoAccept: boolean;
  spotsLeft: number;
  requests: { id: string; createdAt: string; player: TeamupCaptain & { id: string; roles: string[] } }[];
}
