# 16 — Squad Finder (find teammates)

Players without a squad find teammates, and squads fill open spots. A match ends in the **existing** squad system (`SquadModel`), so custom rooms work unchanged. Phases 1–3 are built.

Page: `/squad-finder` (public board, sign-in to act). Admin: `/admin/squad-finder`.

## Concepts

| Thing | What it is | Collection |
|---|---|---|
| Player Card | Roles (max 3), play style, tier (self-reported), languages, modes, perspective, maps, region, play times, mic, "about" (160 chars). Optional private gender. One per player **per game**. | `gamerprofiles` |
| Post | `squad_needs_players` (captain, squad with free spots, 1–4 needed) or `player_needs_squad`. Expires after 6/12/24 h. Max 2 open per player, 1 per squad. | `lfgposts` |
| Join request | One shape for both directions: player → squad post ("join"), or captain → player post ("invite"). `joiner` is who enters `squad` on accept. | `joinrequests` |
| Block | Hides posts both ways, refuses requests, cancels pending ones. | `playerblocks` |
| Report | Harassment, fake profile, spam, cheating, under 18, other. | `playerreports` |
| Endorsement | Phase 2. One row per giver → teammate per game, up to 3 tags (`ENDORSEMENT_TAGS`). Only current squad-mates; editable; empty tags delete it. Counts only givers whose account is active. | `endorsements` |
| Notification | Phase 2. On-site bell for players (request received / accepted / declined, endorsed, bonus coins). Auto-deleted after 60 days. Generic (`notify()` in `notifications.ts`). | `playernotifications` |

## Flow

1. Player signs in (18+), adds BGMI name + Character ID in `/account`, creates a Player Card.
2. Posts or browses (filters: kind, role, mode, language, play time, perspective, tier, mic, women-only).
3. Sends a request (optional 150-char message). The receiver sees the sender's Player Card.
4. Accept → the joiner is pushed into the squad atomically (same limits as invite codes: 5 members, 3 squads per player). The post closes when filled; other pending requests expire.
5. Squad members see each other's BGMI name and Character ID in `/account` and add each other in BGMI.

## Phase 2

- **Room posts:** a post can link a custom room (`roomSlug`): squad/duo rooms only, registration not closed; the post expires when registration closes. The room page has "Find teammates for this room" → `/squad-finder?room=<slug>` (board filtered to the room + "Post for this room").
- **Bonus SGC** (Rewards admin → rules; `play.finderFirstMatchCoins` default 25, `play.finderRoomCoins` default 20; 0 = off; coin reason `finder_bonus`, idempotent ref keys):
  - first Squad Finder match: once per player, both sides of the accepted request (`finder:first:<player>`);
  - room played: when a room completes, every player of a confirmed squad entry that played ≥1 match and contains a player who joined that squad via an accepted request in the last 60 days (`finder:room:<room>:<player>`).
- **Endorsements & teammates tab:** `GET /teammates`, `PUT /endorsements/:playerId {tags}` (30/day). Top 3 tags show on Player Cards (`endorsements`, `endorsementTotal`).
- **Notifications:** `GET /api/v1/player/notifications`, `GET /notifications/count` (polled every 60 s while visible), `POST /notifications/read {ids?}`. Links: `/squad-finder?tab=mine|card|teammates`.
- Account deletion erases endorsements (given and received) and notifications.

## Safety rules (enforced in the API)

- **Women-only:** only players whose card says `woman` can create, list or request women-only posts; everyone else never sees them (not even signed-out visitors). Changing the card away from `woman` closes such posts. Admin "Reset gender" handles fake profiles.
- **Gender is private:** never returned to other players unless `showGenderBadge` is on.
- **No contact details:** notes, messages and "about" refuse 8+ digit numbers (phones, IDs), links, @handles and contact/payment app names (`contactInfoProblem` in `finder.config.ts`).
- **No private chat** in phase 1; Character IDs are revealed only inside a squad.
- **Limits:** 10 posts/day, 10 requests/hour, 5 pending outgoing requests, 10 reports/day.
- **Auto-hide:** open reports from 3 different players hide the target's posts until an admin reviews. Dismissing the last open report restores them.
- **Ban / account deletion:** posts close, pending requests are cancelled; deletion also erases the card, blocks and free text.
- Admin moderation uses existing permissions `player:read` / `player:update`; AI agents can't reach it (agent ceiling strips `player`).

## API

Public: `GET /api/v1/squad-finder/options` (all option lists with labels; frontend never hard-codes them).

Player (`/api/v1/player/finder`, session + CSRF): `GET|PUT /profile?game=bgmi`, `GET /posts` (no sign-in needed), `GET /posts/mine`, `POST /posts`, `POST /posts/:id/close`, `POST /posts/:id/requests`, `GET /requests`, `POST /requests/:id/accept|decline|cancel`, `GET|POST /blocks`, `DELETE /blocks/:playerId`, `POST /reports`.

Admin (`/api/v1/admin/squad-finder`): `GET /reports?status`, `POST /reports/:id/resolve {action: dismiss|remove_posts|reset_gender|ban, note}`, `GET /posts?status`, `POST /posts/:id/remove`, `GET /stats`.

## Adding a game

Add an entry to `FINDER_GAMES` in `backend/src/modules/play/finder.config.ts` (roles, modes, maps, tiers, squad size). No migration and no frontend change; the site reads `/squad-finder/options`. (Squads themselves are game-agnostic today.)

## Phase 3

Code: `backend/src/modules/play/finder.phase3.ts` (player routes under `/api/v1/player/finder`, admin routes under `/api/v1/admin/squad-finder`).

- **Quick Match** (`quickmatchtickets`): `GET|POST|DELETE /quick`. One waiting ticket per player (15/30/60 min). A squad of `squadSize` (4) forms from tickets with the same game, mode and women-only flag, at least one language shared by everyone, the same perspective (or "any"), no blocks between any two players, and nobody already in 3 squads. Tickets are claimed with conditional updates (no double use under concurrency); polling `GET /quick` retries matching. The longest-waiting player captains the new squad ("Quick Squad XXXX", tag QM). Notification `quick_match_found`.
- **Squad chat** (`squadmessages`): `GET /squads/:id/messages?after=`, `POST /squads/:id/messages` (members only, 300 chars, 20/min, contact filter). Blocked authors are hidden both ways. Messages are deleted after 30 days (TTL). Players report a message via `POST /reports {messageId}`; the text is snapshotted on the report, and any admin action other than Dismiss removes the message.
- **Tier verification** (`tierverifications`): `GET|POST|DELETE /tier-verification` (multipart `screenshot` + `tier`; JPEG/PNG/WebP ≤ 5 MB; re-encoded to WebP, which strips EXIF; max 3 per 30 days). The image is stored **inside the request document** (`select: false`), never in public media storage, and is erased on approve, reject or cancel. Admin: `GET /verifications?status`, `GET /verifications/:id/image` (data URL, pending only), `POST /verifications/:id/decide {decision, tier?, note}` (audited; reject needs a note). Approval sets `verifiedTier` and `tier` on the card; the "Verified" badge shows while `tier === verifiedTier`.
- Ban: leaves the queue and cancels pending screenshots. Account deletion: also erases chat messages, screenshots and tickets.

## Ideas for later

- Chat unread counts / notifications, voice-channel links via an allow-list, more games in `FINDER_GAMES`.
