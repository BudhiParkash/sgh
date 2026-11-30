/**
 * Squad Finder options per game (docs/architecture/16-squad-finder.md). Adding a game = adding an entry here;
 * the database stores plain keys with a `game` field, so no migration is needed. The site reads these lists
 * from GET /api/v1/squad-finder/options, so the frontend never hard-codes them.
 */
export interface Option {
  key: string;
  label: string;
}
export interface GameFinderConfig {
  label: string;
  roles: Option[];
  playStyles: Option[];
  modes: Option[];
  perspectives: Option[];
  maps: Option[];
  /** Ordered lowest → highest (used for "minimum tier" filters). */
  tiers: Option[];
  /** Largest squad in this game (members including the captain). */
  squadSize: number;
}

const o = (key: string, label: string): Option => ({ key, label });

export const FINDER_GAMES: Record<string, GameFinderConfig> = {
  bgmi: {
    label: "BGMI",
    roles: [o("igl", "IGL (shot-caller)"), o("assaulter", "Assaulter / Fragger"), o("support", "Support"), o("sniper", "Sniper"), o("scout", "Scout")],
    playStyles: [o("rush", "Rush"), o("balanced", "Balanced"), o("passive", "Passive")],
    modes: [o("classic", "Classic (Battle Royale)"), o("tdm", "TDM"), o("arena", "Arena"), o("custom", "Custom rooms")],
    perspectives: [o("tpp", "TPP"), o("fpp", "FPP")],
    maps: [o("erangel", "Erangel"), o("miramar", "Miramar"), o("sanhok", "Sanhok"), o("vikendi", "Vikendi"), o("livik", "Livik"), o("rondo", "Rondo"), o("karakin", "Karakin"), o("nusa", "Nusa")],
    tiers: [o("bronze", "Bronze"), o("silver", "Silver"), o("gold", "Gold"), o("platinum", "Platinum"), o("diamond", "Diamond"), o("crown", "Crown"), o("ace", "Ace"), o("ace_master", "Ace Master"), o("ace_dominator", "Ace Dominator"), o("conqueror", "Conqueror")],
    squadSize: 4,
  },
};
export const FINDER_GAME_KEYS = Object.keys(FINDER_GAMES) as [string, ...string[]];

/** Shared across games. */
export const LANGUAGES: Option[] = [
  o("hi", "Hindi"), o("en", "English"), o("bn", "Bengali"), o("ta", "Tamil"), o("te", "Telugu"), o("mr", "Marathi"),
  o("gu", "Gujarati"), o("kn", "Kannada"), o("ml", "Malayalam"), o("pa", "Punjabi"), o("or", "Odia"), o("as", "Assamese"), o("ur", "Urdu"),
];
export const PLAY_TIMES: Option[] = [o("morning", "Morning (6–12)"), o("afternoon", "Afternoon (12–5)"), o("evening", "Evening (5–9)"), o("night", "Night (9–12)"), o("late_night", "Late night (after 12)")];
export const REGIONS: Option[] = [o("north", "North India"), o("south", "South India"), o("east", "East India"), o("west", "West India"), o("central", "Central India"), o("northeast", "North-East India")];
/** Gender is optional and private by default; it only unlocks women-only posts. */
export const GENDERS = ["undisclosed", "woman", "man", "nonbinary"] as const;
export type Gender = (typeof GENDERS)[number];

export const POST_KINDS = ["squad_needs_players", "player_needs_squad"] as const;
export type PostKind = (typeof POST_KINDS)[number];
export const REPORT_REASONS = ["harassment", "fake_profile", "spam", "cheating", "underage", "other"] as const;

/** Endorsements teammates give each other (phase 2). Max 3 per teammate. */
export const ENDORSEMENT_TAGS: Option[] = [o("good_comms", "Good comms"), o("clutch", "Clutch player"), o("friendly", "Friendly"), o("reliable", "Shows up on time"), o("smart_calls", "Smart calls")];
export const MAX_ENDORSEMENT_TAGS = 3;

export const FINDER_LIMITS = {
  openPostsPerPlayer: 2,
  pendingOutgoingRequests: 5,
  postHours: [6, 12, 24] as const,
  defaultPostHours: 24,
};

export const keysOf = (opts: Option[]) => opts.map((x) => x.key);

/** Public options payload (labels included so the site can render filters for any game). */
export function finderOptions() {
  return {
    games: Object.entries(FINDER_GAMES).map(([key, g]) => ({ key, ...g })),
    languages: LANGUAGES,
    playTimes: PLAY_TIMES,
    regions: REGIONS,
    genders: [o("undisclosed", "Prefer not to say"), o("woman", "Woman"), o("man", "Man"), o("nonbinary", "Non-binary")],
    reportReasons: [o("harassment", "Harassment or abuse"), o("fake_profile", "Fake profile"), o("spam", "Spam or selling"), o("cheating", "Hacks or cheating"), o("underage", "Under 18"), o("other", "Something else")],
    endorsements: ENDORSEMENT_TAGS,
    maxEndorsementTags: MAX_ENDORSEMENT_TAGS,
    quickMatchMinutes: [15, 30, 60],
    postHours: FINDER_LIMITS.postHours,
    limits: { openPostsPerPlayer: FINDER_LIMITS.openPostsPerPlayer, pendingOutgoingRequests: FINDER_LIMITS.pendingOutgoingRequests },
  };
}

/**
 * Players must not move strangers off-site: phone numbers, social handles, links and invite links are refused.
 * Returns a message when the text contains contact details, otherwise null.
 */
export function contactInfoProblem(text: string): string | null {
  const t = text.toLowerCase();
  // Separators are ignored so "98 76 54 32 10" is caught too. Character IDs count as contact details here:
  // they're revealed automatically once players are in the same squad.
  if (/\d{8,}/.test(t.replace(/[\s\-().+/]/g, ""))) return "Don't share phone numbers or IDs in posts. Character IDs are shown automatically once you're in the same squad.";
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|in|gg|me|io|net|org|ly)\b)/.test(t)) return "Links aren't allowed in posts.";
  if (/(^|\s)@[a-z0-9_.]{3,}/.test(t)) return "Don't share social media handles. Players meet in the squad first.";
  if (/\b(insta|instagram|whatsapp|whats app|wa\.me|telegram|snapchat|snap id|discord|paytm|upi|gpay|phonepe)\b/.test(t)) return "Contact apps and payments can't be mentioned. Everything here is free and stays on the site until you squad up.";
  return null;
}
