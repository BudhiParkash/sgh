# 16 — Squad Finder (find teammates)

Players without a squad find teammates, and squads fill open spots. A match ends in the **existing** squad system (`SquadModel`), so custom rooms work unchanged. Phase 1 is built; phases 2–3 are planned.

Page: `/squad-finder` (public board, sign-in to act). Admin: `/admin/squad-finder`.

## Concepts

| Thing | What it is | Collection |
|---|---|---|
| Player Card | Roles (max 3), play style, tier (self-reported), languages, modes, perspective, maps, region, play times, mic, "about" (160 chars). Optional private gender. One per player **per game**. | `gamerprofiles` |
| Post | `squad_needs_players` (captain, squad with free spots, 1–4 needed) or `player_needs_squad`. Expires after 6/12/24 h. Max 2 open per player, 1 per squad. | `lfgposts` |
| Join request | One shape for both directions: player → squad post ("join"), or captain → player post ("invite"). `joiner` is who enters `squad` on accept. | `joinrequests` |
| Block | Hides posts both ways, refuses requests, cancels pending ones. | `playerblocks` |
| Report | Harassment, fake profile, spam, cheating, under 18, other. | `playerreports` |

## Flow

1. Player signs in (18+), adds BGMI name + Character ID in `/account`, creates a Player Card.
2. Posts or browses (filters: kind, role, mode, language, play time, perspective, tier, mic, women-only).
3. Sends a request (optional 150-char message). The receiver sees the sender's Player Card.
4. Accept → the joiner is pushed into the squad atomically (same limits as invite codes: 5 members, 3 squads per player). The post closes when filled; other pending requests expire.
5. Squad members see each other's BGMI name and Character ID in `/account` and add each other in BGMI.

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

## Next phases

- **Phase 2:** endorsements after playing together ("Good comms", "Clutch", "Friendly", "Reliable") shown as badges; SGC coin rewards (first squad formed, full squad plays a room; amounts in Settings → Play); "Find teammates for this room" on room pages pre-filling a post; on-site notifications for new requests.
- **Phase 3:** Quick Match queue (answer 4 questions → auto-grouped into a squad of 4); squad chat with the same contact filter; tier verification by screenshot.
