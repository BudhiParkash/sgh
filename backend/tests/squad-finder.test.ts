/* eslint-disable @typescript-eslint/no-explicit-any -- JSON API bodies */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLogModel } from "../src/modules/audit/audit.model.js";
import sharp from "sharp";
import { EndorsementModel, GamerProfileModel, LfgPostModel, SquadMessageModel, TierVerificationModel } from "../src/modules/play/finder.models.js";
import { PlayerNotificationModel } from "../src/modules/play/notifications.js";
import { completeRoom } from "../src/modules/play/room.service.js";
import { getSettings } from "../src/modules/settings/settings.model.js";
import { setGoogleVerifierForTests } from "../src/modules/play/player-auth.js";
import { CoinTxModel, PlayerModel, RoomEntryModel, RoomModel, SquadModel } from "../src/modules/play/play.models.js";
import { createAdmin, freshIp, makeApp, signInWith2fa } from "./helpers.js";

const app = makeApp();
const P = "/api/v1/player";
const A = "/api/v1/admin";

beforeAll(() =>
  setGoogleVerifierForTests(async (c) => {
    const [sub, email] = c.split("|");
    if (!sub || !email) throw new Error("bad token");
    return { sub, email, emailVerified: true, name: `Name ${sub}`, picture: "" };
  }),
);
afterAll(() => setGoogleVerifierForTests(null));

interface PA {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
  ip: string;
  id: string;
}
let seq = 0;
const call = (a: PA, method: "get" | "post" | "put" | "patch" | "delete", path: string) => a.agent[method](P + path).set("X-Forwarded-For", a.ip).set("X-CSRF-Token", a.csrf);

/** Signed-up player with IGN + Character ID and (optionally) a Player Card. */
async function player(sub: string, card: Record<string, unknown> | null = {}): Promise<PA> {
  const ip = freshIp();
  const agent = request.agent(app);
  const res = await agent.post(`${P}/auth/google`).set("X-Forwarded-For", ip).send({ credential: `${sub}|${sub}@example.com|yes`.padEnd(24, "_"), confirmAge: true, acceptTerms: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const pa = { agent, csrf: res.body.data.player.csrfToken, ip, id: res.body.data.player.id };
  seq += 1;
  expect((await call(pa, "patch", "/me").send({ ign: `IGN_${sub}`, characterId: `51${String(Date.now()).slice(-6)}${seq}` })).status).toBe(200);
  if (card) {
    const c = await call(pa, "put", "/finder/profile").send({ roles: ["assaulter"], languages: ["hi", "en"], tier: "ace", mic: true, playTimes: ["night"], ...card });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
  }
  return pa;
}
async function squadOf(captain: PA, name = "Night Owls") {
  const sq = await call(captain, "post", "/squads").send({ name, tag: "OWL" });
  expect(sq.status).toBe(201);
  return sq.body.data.id as string;
}
const squadPost = (squadId: string, over: Record<string, unknown> = {}) => ({ kind: "squad_needs_players", squadId, needCount: 2, roles: ["igl", "sniper"], modes: ["classic"], perspective: "tpp", languages: ["hi"], playTimes: ["night"], mic: true, note: "Chill squad, evening scrims", ...over });
const board = async (a: PA | null, query: Record<string, string> = {}) => {
  const r = a ? await call(a, "get", "/finder/posts").query(query) : await request(app).get(`${P}/finder/posts`).query(query).set("X-Forwarded-For", freshIp());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as any[];
};

describe("Squad Finder", () => {
  it("options are public; the Player Card validates options and refuses contact details; gender stays private", async () => {
    const opts = await request(app).get("/api/v1/squad-finder/options");
    expect(opts.status).toBe(200);
    expect(opts.body.data.games[0]).toMatchObject({ key: "bgmi", squadSize: 4 });
    expect(opts.body.data.games[0].roles.map((r: any) => r.key)).toContain("igl");

    const a = await player("card1", null);
    expect((await call(a, "get", "/finder/profile")).body.data).toBeNull();
    const bad = await call(a, "put", "/finder/profile").send({ roles: ["wizard"], languages: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.map((d: any) => d.path)).toEqual(expect.arrayContaining(["roles.0", "languages"]));
    expect((await call(a, "put", "/finder/profile").send({ languages: ["hi"], about: "dm me on insta" })).status).toBe(400);
    expect((await call(a, "put", "/finder/profile").send({ languages: ["hi"], about: "call 98765 43210" })).status).toBe(400);
    const ok = await call(a, "put", "/finder/profile").send({ languages: ["hi", "hi", "en"], roles: ["igl"], gender: "woman", about: "IGL, calm comms" });
    expect(ok.body.data).toMatchObject({ languages: ["hi", "en"], gender: "woman", showGenderBadge: false, complete: true });
  });

  it("squad needs players: browse → request → captain accepts → player is in the real squad with Character IDs visible; post closes when filled", async () => {
    const cap = await player("cap1");
    const squadId = await squadOf(cap);
    // No Player Card needed: it's created from the post. No BGMI details → asked for them first.
    const noCard = await player("nocard", null);
    const auto = await call(noCard, "post", "/finder/posts").send(squadPost(await squadOf(noCard, "Solo")));
    expect(auto.status, JSON.stringify(auto.body)).toBe(201);
    expect((await GamerProfileModel.findOne({ player: noCard.id }))!.languages).toEqual(["hi"]);
    await call(noCard, "post", `/finder/posts/${auto.body.data.id}/close`);
    const noIgn = await player("noign", null);
    await PlayerModel.updateOne({ _id: noIgn.id }, { $set: { ign: "" } });
    expect((await call(noIgn, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic"], languages: ["hi"] })).status).toBe(400);

    const created = await call(cap, "post", "/finder/posts").send(squadPost(squadId));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const postId = created.body.data.id;
    expect(created.body.data).toMatchObject({ kind: "squad_needs_players", needCount: 2, filled: 0, mine: true, squad: { name: "Night Owls", members: 1 }, author: { name: "IGN_cap1", tier: "ace" } });
    expect(created.body.data.author.genderBadge).toBeUndefined();
    expect((await call(cap, "post", "/finder/posts").send(squadPost(squadId))).status).toBe(409); // one open post per squad

    // Anyone can browse; filters work.
    expect((await board(null)).map((p) => p.id)).toContain(postId);
    expect((await board(null, { role: "igl", language: "hi", mode: "classic" })).map((p) => p.id)).toContain(postId);
    expect((await board(null, { language: "ta" })).map((p) => p.id)).not.toContain(postId);

    const b = await player("joinB");
    const c = await player("joinC");
    const d = await player("joinD");
    expect((await call(b, "post", `/finder/posts/${postId}/requests`).send({ message: "IGL here, whatsapp me" })).status).toBe(400);
    const rb = await call(b, "post", `/finder/posts/${postId}/requests`).send({ message: "IGL main, mic on" });
    expect(rb.status, JSON.stringify(rb.body)).toBe(201);
    expect((await call(b, "post", `/finder/posts/${postId}/requests`).send({})).status).toBe(409);
    expect((await board(b)).find((p) => p.id === postId).myRequest).toMatchObject({ status: "pending" });

    const inbox = (await call(cap, "get", "/finder/requests")).body.data;
    expect(inbox.incoming[0]).toMatchObject({ type: "join", status: "pending", message: "IGL main, mic on", player: { name: "IGN_joinB", roles: ["assaulter"], mic: true } });
    expect((await call(b, "post", `/finder/requests/${rb.body.data.id}/accept`)).status).toBe(404); // only the receiver answers
    const acc = await call(cap, "post", `/finder/requests/${rb.body.data.id}/accept`);
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    expect(acc.body.data.squad).toMatchObject({ id: squadId, members: 2 });
    expect((await call(cap, "post", `/finder/requests/${rb.body.data.id}/accept`)).status).toBe(409);

    const mySquads = (await call(b, "get", "/squads")).body.data;
    const capView = mySquads.find((s: any) => s.id === squadId);
    expect(capView.members.find((m: any) => m.name === "IGN_cap1").characterId).toMatch(/^\d+$/);

    const rc = await call(c, "post", `/finder/posts/${postId}/requests`).send({});
    const rd = await call(d, "post", `/finder/posts/${postId}/requests`).send({});
    expect((await call(cap, "post", `/finder/requests/${rc.body.data.id}/accept`)).status).toBe(200);
    expect((await LfgPostModel.findById(postId))!.status).toBe("closed");
    expect((await call(d, "get", "/finder/requests")).body.data.outgoing[0]).toMatchObject({ id: rd.body.data.id, status: "expired" });
    expect((await board(null)).map((p) => p.id)).not.toContain(postId);
    expect((await SquadModel.findById(squadId))!.members).toHaveLength(3);
  });

  it("player needs squad: a captain invites, the player accepts and joins that squad; limits apply", async () => {
    const p = await player("lone1", { roles: ["sniper"] });
    const post = await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic", "tdm"], languages: ["en"], note: "Sniper, Conqueror last season" });
    expect(post.status, JSON.stringify(post.body)).toBe(201);
    expect(post.body.data).toMatchObject({ needCount: 1, roles: ["sniper"], tier: "ace", playTimes: ["night"] }); // filled from the card
    expect((await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["tdm"], languages: ["en"] })).status).toBe(201);
    expect((await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["arena"], languages: ["en"] })).status).toBe(409); // 2 open max

    const cap = await player("cap2");
    const sq = await squadOf(cap, "Snipe Gang");
    expect((await call(cap, "post", `/finder/posts/${post.body.data.id}/requests`).send({})).status).toBe(400); // must pick a squad
    const outsider = await player("notcap");
    expect((await call(outsider, "post", `/finder/posts/${post.body.data.id}/requests`).send({ squadId: sq })).status).toBe(403);
    const inv = await call(cap, "post", `/finder/posts/${post.body.data.id}/requests`).send({ squadId: sq, message: "Need a sniper tonight" });
    expect(inv.status).toBe(201);
    const inbox = (await call(p, "get", "/finder/requests")).body.data.incoming;
    expect(inbox[0]).toMatchObject({ type: "invite", squad: { name: "Snipe Gang" }, player: { name: "IGN_cap2" } });
    expect((await call(p, "post", `/finder/requests/${inv.body.data.id}/accept`)).status).toBe(200);
    expect((await SquadModel.findById(sq))!.members.map((m) => String(m.player))).toContain(p.id);
    expect((await LfgPostModel.findById(post.body.data.id))!.status).toBe("closed");
  });

  it("women-only posts: only players whose card says Woman can create, see or request them", async () => {
    const man = await player("man1", { gender: "man" });
    expect((await call(man, "post", "/finder/posts").send(squadPost(await squadOf(man), { womenOnly: true }))).status).toBe(403);

    const w = await player("woman1", { gender: "woman", showGenderBadge: true });
    const wp = await call(w, "post", "/finder/posts").send(squadPost(await squadOf(w, "Queens"), { womenOnly: true }));
    expect(wp.status).toBe(201);
    expect(wp.body.data.author.genderBadge).toBe("woman");
    const id = wp.body.data.id;

    expect((await board(null)).map((p) => p.id)).not.toContain(id);
    expect((await board(man)).map((p) => p.id)).not.toContain(id);
    expect(await board(man, { womenOnly: "true" })).toEqual([]);
    expect((await call(man, "post", `/finder/posts/${id}/requests`).send({})).status).toBe(403);

    const w2 = await player("woman2", { gender: "woman" });
    expect((await board(w2, { womenOnly: "true" })).map((p) => p.id)).toEqual([id]);
    expect((await call(w2, "post", `/finder/posts/${id}/requests`).send({})).status).toBe(201);

    // Changing the card away from "woman" closes women-only posts.
    expect((await call(w, "put", "/finder/profile").send({ languages: ["hi"], gender: "undisclosed" })).status).toBe(200);
    expect((await LfgPostModel.findById(id))!.status).toBe("closed");
  });

  it("block hides posts both ways and cancels requests; reports auto-hide after 3 players; admin can ban from the queue", async () => {
    const bad = await player("troll1");
    const postId = (await call(bad, "post", "/finder/posts").send(squadPost(await squadOf(bad, "Trolls")))).body.data.id;
    const v1 = await player("victim1");
    const req = await call(v1, "post", `/finder/posts/${postId}/requests`).send({});
    expect(req.status).toBe(201);
    expect((await call(v1, "post", "/finder/blocks").send({ playerId: bad.id })).status).toBe(204);
    expect((await board(v1)).map((p) => p.id)).not.toContain(postId);
    expect((await call(bad, "get", "/finder/requests")).body.data.incoming[0].status).toBe("cancelled");
    expect((await call(v1, "post", `/finder/posts/${postId}/requests`).send({})).status).toBe(404);
    expect((await call(v1, "get", "/finder/blocks")).body.data).toEqual([{ playerId: bad.id, name: "IGN_troll1" }]);

    for (const [i, who] of [v1, await player("victim2"), await player("victim3")].entries()) {
      const r = await call(who, "post", "/finder/reports").send({ playerId: bad.id, postId, reason: "harassment", details: `report ${i}` });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    expect((await call(v1, "post", "/finder/reports").send({ playerId: bad.id, reason: "spam" })).status).toBe(409);
    expect((await LfgPostModel.findById(postId))!).toMatchObject({ status: "removed", closedReason: "hidden_pending_review" });
    expect((await board(null)).map((p) => p.id)).not.toContain(postId);

    await createAdmin("super_admin", "finder-owner@test.local");
    const admin = await signInWith2fa(app, "finder-owner@test.local");
    const acall = (m: "get" | "post", path: string) => admin.agent[m](A + path).set("X-Forwarded-For", admin.ip).set("X-CSRF-Token", admin.csrf);
    const queue = await acall("get", "/squad-finder/reports");
    expect(queue.status).toBe(200);
    expect(queue.body.data).toHaveLength(3);
    expect(queue.body.data[0]).toMatchObject({ reason: "harassment", target: { name: "IGN_troll1" }, targetReportCount: 3, post: { id: postId } });
    expect((await acall("get", "/squad-finder/stats")).body.data).toMatchObject({ openReports: 3 });

    const ban = await acall("post", `/squad-finder/reports/${queue.body.data[0].id}/resolve`).send({ action: "ban", note: "Abusive requests" });
    expect(ban.status, JSON.stringify(ban.body)).toBe(200);
    expect((await PlayerModel.findById(bad.id))!.status).toBe("banned");
    expect((await acall("get", "/squad-finder/reports")).body.data).toHaveLength(0); // all reports on the player settled
    expect(await AuditLogModel.countDocuments({ action: "squad_finder.report_ban" })).toBe(1);
    expect((await call(bad, "get", "/finder/requests")).status).toBe(401); // banned → signed out everywhere
  });

  it("admin removes a post; deleting an account erases the Player Card and closes posts", async () => {
    const p = await player("leaver");
    const postId = (await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic"], languages: ["hi"] })).body.data.id;

    await createAdmin("super_admin", "finder-mod@test.local");
    const admin = await signInWith2fa(app, "finder-mod@test.local");
    const rm = await admin.agent.post(`${A}/squad-finder/posts/${postId}/remove`).set("X-Forwarded-For", admin.ip).set("X-CSRF-Token", admin.csrf).send({ reason: "Selling accounts" });
    expect(rm.status).toBe(200);
    expect((await board(null)).map((x) => x.id)).not.toContain(postId);

    const post2 = (await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["tdm"], languages: ["hi"], note: "TDM grinder" })).body.data.id;
    expect((await call(p, "delete", "/me").send({ confirm: "DELETE" })).status).toBe(204);
    expect(await GamerProfileModel.countDocuments({ player: p.id })).toBe(0);
    expect((await LfgPostModel.findById(post2))!).toMatchObject({ status: "closed", note: "" });
  });
});

describe("Squad Finder phase 2", () => {
  /** Captain + a player who joined through the board (accepted request). */
  async function matched(capSub: string, joinSub: string) {
    const cap = await player(capSub);
    const squadId = await squadOf(cap, `Sq ${capSub}`);
    const post = await call(cap, "post", "/finder/posts").send(squadPost(squadId, { needCount: 1 }));
    expect(post.status, JSON.stringify(post.body)).toBe(201);
    const j = await player(joinSub);
    const rq = await call(j, "post", `/finder/posts/${post.body.data.id}/requests`).send({ message: "hi" });
    expect(rq.status).toBe(201);
    return { cap, j, squadId, requestId: rq.body.data.id as string };
  }
  const notes = async (a: PA) => {
    const r = await call(a, "get", "/notifications");
    expect(r.status).toBe(200);
    return r.body.data as { items: any[]; unread: number };
  };

  it("notifications: request received, accepted, declined; mark as read", async () => {
    const { cap, j, requestId } = await matched("n_cap", "n_join");
    const capN = await notes(cap);
    expect(capN.unread).toBe(1);
    expect(capN.items[0]).toMatchObject({ type: "finder_request", title: expect.stringContaining("IGN_n_join wants to join"), body: "hi", link: "/squad-finder?tab=mine", read: false });
    expect((await call(cap, "get", "/notifications/count")).body.data).toEqual({ unread: 1 });

    expect((await call(cap, "post", `/finder/requests/${requestId}/accept`)).status).toBe(200);
    const jN = await notes(j);
    expect(jN.items.map((n) => n.type)).toEqual(expect.arrayContaining(["finder_accepted", "coins_bonus"]));
    expect(jN.items.find((n) => n.type === "finder_accepted").title).toContain("accepted your request");

    const read = await call(j, "post", "/notifications/read").send({ ids: [jN.items[0].id] });
    expect(read.body.data.unread).toBe(jN.unread - 1);
    expect((await call(j, "post", "/notifications/read").send({})).body.data.unread).toBe(0);

    // Decline → the requester hears about it.
    const cap2 = await player("n_cap2");
    const p2 = await call(cap2, "post", "/finder/posts").send(squadPost(await squadOf(cap2, "Decliners")));
    const r2 = await call(j, "post", `/finder/posts/${p2.body.data.id}/requests`).send({});
    expect((await call(cap2, "post", `/finder/requests/${r2.body.data.id}/decline`)).status).toBe(200);
    expect((await notes(j)).items[0]).toMatchObject({ type: "finder_declined", read: false });

    // Other players can't read or clear your notifications; signed out → 401.
    expect((await request(app).get(`${P}/notifications`).set("X-Forwarded-For", freshIp())).status).toBe(401);
  });

  it("first-match bonus is paid once per player (both sides) and follows Settings → Play", async () => {
    const { cap, j, requestId } = await matched("b_cap", "b_join");
    expect((await call(cap, "post", `/finder/requests/${requestId}/accept`)).status).toBe(200);
    const capP = await PlayerModel.findById(cap.id);
    const jP = await PlayerModel.findById(j.id);
    expect(capP!.coins).toBe(25);
    expect(jP!.coins).toBe(25);
    expect(await CoinTxModel.countDocuments({ player: j.id, reason: "finder_bonus" })).toBe(1);

    // A second match for the same captain pays nothing more.
    const p2 = await call(cap, "post", "/finder/posts").send(squadPost(await squadOf(cap, "Second"), { needCount: 1 }));
    const k = await player("b_k");
    const rk = await call(k, "post", `/finder/posts/${p2.body.data.id}/requests`).send({});
    expect((await call(cap, "post", `/finder/requests/${rk.body.data.id}/accept`)).status).toBe(200);
    expect((await PlayerModel.findById(cap.id))!.coins).toBe(25);
    expect((await PlayerModel.findById(k.id))!.coins).toBe(25);

    // 0 turns it off.
    const s = await getSettings();
    s.set("play.finderFirstMatchCoins", 0);
    await s.save();
    try {
      const m = await matched("b_cap3", "b_join3");
      expect((await call(m.cap, "post", `/finder/requests/${m.requestId}/accept`)).status).toBe(200);
      expect((await PlayerModel.findById(m.j.id))!.coins).toBe(0);
    } finally {
      s.set("play.finderFirstMatchCoins", 25);
      await s.save();
    }
  });

  it("endorsements: only squad-mates, max 3 tags, editable, shown on the Player Card; blocked players can't", async () => {
    const { cap, j, requestId } = await matched("e_cap", "e_join");
    const stranger = await player("e_str");
    expect((await call(stranger, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["clutch"] })).status).toBe(403); // not a squad-mate yet
    expect((await call(cap, "post", `/finder/requests/${requestId}/accept`)).status).toBe(200);

    const mates = (await call(j, "get", "/finder/teammates")).body.data;
    expect(mates).toHaveLength(1);
    expect(mates[0]).toMatchObject({ player: { id: cap.id, name: "IGN_e_cap" }, myTags: [] });

    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["clutch", "good_comms", "friendly", "reliable"] })).status).toBe(400); // max 3
    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["wizard"] })).status).toBe(400);
    expect((await call(j, "put", `/finder/endorsements/${j.id}`).send({ tags: ["clutch"] })).status).toBe(400); // self
    const e1 = await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["clutch", "good_comms"] });
    expect(e1.status, JSON.stringify(e1.body)).toBe(200);
    expect((await notes(cap)).items[0]).toMatchObject({ type: "finder_endorsed", body: "Clutch player, Good comms" });
    // Editing doesn't notify again.
    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["clutch"] })).status).toBe(200);
    expect((await notes(cap)).items.filter((n) => n.type === "finder_endorsed")).toHaveLength(1);
    expect((await call(cap, "put", `/finder/endorsements/${j.id}`).send({ tags: ["clutch", "smart_calls"] })).status).toBe(200);

    // Shown on the card (own profile, board posts, teammates list).
    expect((await call(cap, "get", "/finder/profile")).body.data.endorsements).toEqual([{ tag: "clutch", count: 1 }]);
    const p = await call(j, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic"], languages: ["hi"] });
    expect(p.body.data.author).toMatchObject({ endorsements: [{ tag: "clutch", count: 1 }, { tag: "smart_calls", count: 1 }], endorsementTotal: 2 });
    expect((await call(j, "get", "/finder/teammates")).body.data[0].myTags).toEqual(["clutch"]);

    // Endorsements from banned players stop counting; empty tags remove yours.
    await PlayerModel.updateOne({ _id: j.id }, { $set: { status: "banned" } });
    expect((await call(cap, "get", "/finder/profile")).body.data.endorsements).toEqual([]);
    await PlayerModel.updateOne({ _id: j.id }, { $set: { status: "active" } });
    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: [] })).status).toBe(200);
    expect((await call(cap, "get", "/finder/profile")).body.data.endorsements).toEqual([]);

    // Block → can't endorse.
    expect((await call(cap, "post", "/finder/blocks").send({ playerId: j.id })).status).toBe(204);
    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["clutch"] })).status).toBe(403);
  });

  it("room posts: linked to an open squad room, filterable by room, expire when registration closes; solo/closed rooms refused", async () => {
    const now = Date.now();
    const base = { mode: "squad", slotsTotal: 20, registrationOpensAt: new Date(now - 3_600_000), published: true, matches: [{ no: 1, map: "erangel", scheduledAt: new Date(now + 10 * 3_600_000) }] };
    const room = await RoomModel.create({ ...base, title: "Sunday Squad Scrims", slug: `sunday-scrims-${now}`, registrationClosesAt: new Date(now + 2 * 3_600_000) });
    const solo = await RoomModel.create({ ...base, mode: "solo", title: "Solo cup", slug: `solo-cup-${now}`, registrationClosesAt: new Date(now + 2 * 3_600_000) });
    const closed = await RoomModel.create({ ...base, title: "Closed cup", slug: `closed-cup-${now}`, registrationClosesAt: new Date(now - 60_000) });

    const cap = await player("r_cap");
    const sq = await squadOf(cap, "Room Rats");
    expect((await call(cap, "post", "/finder/posts").send(squadPost(sq, { roomSlug: solo.slug }))).status).toBe(400);
    expect((await call(cap, "post", "/finder/posts").send(squadPost(sq, { roomSlug: closed.slug }))).status).toBe(409);
    expect((await call(cap, "post", "/finder/posts").send(squadPost(sq, { roomSlug: "nope" }))).status).toBe(404);
    const post = await call(cap, "post", "/finder/posts").send(squadPost(sq, { roomSlug: room.slug, hours: 24 }));
    expect(post.status, JSON.stringify(post.body)).toBe(201);
    expect(post.body.data.room).toMatchObject({ slug: room.slug, title: "Sunday Squad Scrims", mode: "squad" });
    expect(Date.parse(post.body.data.expiresAt)).toBe(room.registrationClosesAt.getTime());

    const other = await player("r_other");
    await call(other, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic"], languages: ["hi"] });
    const forRoom = await board(null, { room: room.slug });
    expect(forRoom.map((p) => p.id)).toEqual([post.body.data.id]);
    expect(await board(null, { room: "missing-room" })).toEqual([]);
  });

  it("room bonus: squads with a Squad Finder teammate that played a completed room get coins once", async () => {
    const { cap, j, squadId, requestId } = await matched("rb_cap", "rb_join");
    expect((await call(cap, "post", `/finder/requests/${requestId}/accept`)).status).toBe(200);
    const plain = await player("rb_plain");
    const plainSquad = await squadOf(plain, "No Finder");
    const now = Date.now();
    const room = await RoomModel.create({
      title: "Finder Cup",
      slug: `finder-cup-${now}`,
      mode: "duo",
      slotsTotal: 10,
      registrationOpensAt: new Date(now - 7_200_000),
      registrationClosesAt: new Date(now - 3_600_000),
      published: true,
      matches: [{ no: 1, map: "erangel", scheduledAt: new Date(now - 1_800_000), status: "completed" }],
    });
    const e1 = await RoomEntryModel.create({ room: room._id, captain: cap.id, squad: squadId, teamName: "A", players: [cap.id, j.id], status: "confirmed", slot: 1 });
    const e2 = await RoomEntryModel.create({ room: room._id, captain: plain.id, squad: plainSquad, teamName: "B", players: [plain.id], status: "confirmed", slot: 2 });
    room.matches[0]!.results = [{ entry: e1._id, placement: 1, kills: 2 }, { entry: e2._id, placement: 2, kills: 0 }] as never;
    await room.save();

    const before = (await PlayerModel.findById(cap.id))!.coins;
    await completeRoom((await RoomModel.findById(room._id))!);
    expect((await PlayerModel.findById(cap.id))!.coins).toBe(before + 20);
    expect((await PlayerModel.findById(j.id))!.coins).toBe(before + 20);
    expect((await PlayerModel.findById(plain.id))!.coins).toBe(0);
    // Completing again doesn't pay twice.
    await completeRoom((await RoomModel.findById(room._id))!);
    expect((await PlayerModel.findById(cap.id))!.coins).toBe(before + 20);
    expect((await notes(j)).items[0]).toMatchObject({ type: "coins_bonus", title: expect.stringContaining("Finder Cup") });
  });

  it("admin stats include endorsements and bonus coins; account deletion erases endorsements and notifications", async () => {
    const { cap, j, requestId } = await matched("d_cap", "d_join");
    expect((await call(cap, "post", `/finder/requests/${requestId}/accept`)).status).toBe(200);
    expect((await call(j, "put", `/finder/endorsements/${cap.id}`).send({ tags: ["friendly"] })).status).toBe(200);
    expect((await call(j, "delete", "/me").send({ confirm: "DELETE" })).status).toBe(204);
    expect(await EndorsementModel.countDocuments({ from: j.id })).toBe(0);
    expect(await PlayerNotificationModel.countDocuments({ player: j.id })).toBe(0);

    await createAdmin("super_admin", "finder-stats@test.local");
    const s = await signInWith2fa(app, "finder-stats@test.local");
    const stats = await s.agent.get(`${A}/squad-finder/stats`).set("X-Forwarded-For", s.ip);
    expect(stats.status).toBe(200);
    expect(stats.body.data).toMatchObject({ endorsements7d: expect.any(Number), bonusCoins7d: expect.any(Number) });
    expect(stats.body.data.bonusCoins7d).toBeGreaterThanOrEqual(50);
  });
});

describe("Squad Finder phase 3", () => {
  const quick = (a: PA, body: Record<string, unknown>) => call(a, "post", "/finder/quick").send({ mode: "classic", languages: ["hi"], ...body });
  const myTicket = async (a: PA) => (await call(a, "get", "/finder/quick")).body.data;
  async function duo(capSub: string, mateSub: string) {
    const cap = await player(capSub);
    const mate = await player(mateSub);
    const sq = await call(cap, "post", "/squads").send({ name: `Chat ${capSub}`, tag: "CHT" });
    expect((await call(mate, "post", "/squads/join").send({ code: sq.body.data.inviteCode })).status).toBe(200);
    return { cap, mate, squadId: sq.body.data.id as string };
  }

  it("Quick Match groups 4 compatible players into a new squad (shared language, same mode, compatible perspective)", async () => {
    const a = await player("qm_a");
    const c = await player("qm_c");
    const d = await player("qm_d");
    const e = await player("qm_e");
    const f = await player("qm_f");
    const g = await player("qm_g");
    const noIgn = await player("qm_noign", null);
    await PlayerModel.updateOne({ _id: noIgn.id }, { $set: { ign: "" } });
    expect((await quick(noIgn, {})).status).toBe(400); // BGMI name needed
    expect((await quick(a, { mode: "zombie" })).status).toBe(400);
    expect((await quick(a, { womenOnly: true })).status).toBe(403);

    const ta = await quick(a, { perspective: "tpp" });
    expect(ta.status, JSON.stringify(ta.body)).toBe(201);
    expect(ta.body.data).toMatchObject({ status: "waiting", waiting: 1, needed: 4 });
    expect((await quick(a, {})).status).toBe(409); // already searching
    await quick(c, { languages: ["hi", "ta"] });
    await quick(d, { perspective: "fpp" }); // clashes with a's TPP
    await quick(e, { languages: ["ta"], perspective: "tpp" }); // no shared language with a
    await quick(f, {});
    expect((await myTicket(f)).status).toBe("waiting");

    const tg = await quick(g, { perspective: "tpp", languages: ["hi", "en"] });
    expect(tg.body.data.status, JSON.stringify(tg.body)).toBe("matched");
    expect(tg.body.data.squad).toMatchObject({ tag: "QM", members: 4 });
    const squadId = tg.body.data.squad.id;
    for (const x of [a, c, f]) expect((await myTicket(x)).squad.id).toBe(squadId);
    expect((await myTicket(d)).status).toBe("waiting");
    expect((await myTicket(e)).status).toBe("waiting");
    const sq = await SquadModel.findById(squadId);
    expect(String(sq!.captain)).toBe(a.id); // longest waiting
    expect(sq!.members.map((m) => String(m.player)).sort()).toEqual([a.id, c.id, f.id, g.id].sort());
    expect((await call(a, "get", "/notifications")).body.data.items[0]).toMatchObject({ type: "quick_match_found" });

    // Cancel leaves the queue.
    expect((await call(d, "delete", "/finder/quick")).status).toBe(204);
    expect((await myTicket(d)).status).toBe("cancelled");
  });

  it("Quick Match never groups players who blocked each other", async () => {
    const ps = await Promise.all(["qb1", "qb2", "qb3", "qb4", "qb5"].map((s) => player(s)));
    const [p1, p2, p3, p4, p5] = ps as [PA, PA, PA, PA, PA];
    expect((await call(p1, "post", "/finder/blocks").send({ playerId: p2.id })).status).toBe(204);
    for (const p of [p1, p2, p3, p4]) expect((await quick(p, { mode: "arena" })).status).toBe(201);
    expect((await myTicket(p4)).status).toBe("waiting"); // p1 + p2 can't be together
    const t5 = await quick(p5, { mode: "arena" });
    expect(t5.body.data.status).toBe("matched");
    const members = (await SquadModel.findById(t5.body.data.squad.id))!.members.map((m) => String(m.player));
    expect(members).toHaveLength(4);
    expect(members.includes(p1.id) && members.includes(p2.id)).toBe(false);
  });

  it("squad chat: members only, contact filter, blocked authors hidden, report removes the message", async () => {
    const { cap, mate, squadId } = await duo("ch_cap", "ch_mate");
    const outsider = await player("ch_out");
    expect((await call(outsider, "get", `/finder/squads/${squadId}/messages`)).status).toBe(404);
    expect((await call(outsider, "post", `/finder/squads/${squadId}/messages`).send({ text: "hi" })).status).toBe(404);
    expect((await call(cap, "post", `/finder/squads/${squadId}/messages`).send({ text: "add me on insta" })).status).toBe(400);
    expect((await call(cap, "post", `/finder/squads/${squadId}/messages`).send({ text: "   " })).status).toBe(400);
    const m1 = await call(cap, "post", `/finder/squads/${squadId}/messages`).send({ text: "Classic at 9? I'll IGL" });
    expect(m1.status, JSON.stringify(m1.body)).toBe(201);
    const m2 = await call(mate, "post", `/finder/squads/${squadId}/messages`).send({ text: "you are trash" });
    const read = (await call(cap, "get", `/finder/squads/${squadId}/messages`)).body.data;
    expect(read.squad).toMatchObject({ id: squadId, members: 2 });
    expect(read.messages.map((m: any) => [m.text, m.mine])).toEqual([["Classic at 9? I'll IGL", true], ["you are trash", false]]);
    const after = (await call(cap, "get", `/finder/squads/${squadId}/messages`).query({ after: read.messages[0].createdAt })).body.data.messages;
    expect(after.map((m: any) => m.id)).toEqual([m2.body.data.id]);

    // Reporting a message someone else wrote, or one from a squad you're not in, fails.
    expect((await call(outsider, "post", "/finder/reports").send({ playerId: mate.id, messageId: m2.body.data.id, reason: "harassment" })).status).toBe(404);
    expect((await call(cap, "post", "/finder/reports").send({ playerId: mate.id, messageId: m1.body.data.id, reason: "harassment" })).status).toBe(404); // m1 was written by cap, not mate
    expect((await call(cap, "post", "/finder/reports").send({ playerId: mate.id, messageId: m2.body.data.id, reason: "harassment", block: true })).status).toBe(201);
    // Blocked → the author's messages are hidden for the blocker.
    expect((await call(cap, "get", `/finder/squads/${squadId}/messages`)).body.data.messages.map((m: any) => m.text)).toEqual(["Classic at 9? I'll IGL"]);

    await createAdmin("super_admin", "finder-chat@test.local");
    const admin = await signInWith2fa(app, "finder-chat@test.local");
    const reports = (await admin.agent.get(`${A}/squad-finder/reports`).set("X-Forwarded-For", admin.ip)).body.data;
    const r = reports.find((x: any) => x.message?.id === m2.body.data.id);
    expect(r.message.text).toBe("you are trash");
    const res = await admin.agent.post(`${A}/squad-finder/reports/${r.id}/resolve`).set("X-Forwarded-For", admin.ip).set("X-CSRF-Token", admin.csrf).send({ action: "remove_posts", note: "Abuse in chat" });
    expect(res.status).toBe(200);
    // Removed for everyone, including the author (the block also hides cap's messages from mate, both ways).
    expect((await call(mate, "get", `/finder/squads/${squadId}/messages`)).body.data.messages).toEqual([]);
    expect((await SquadMessageModel.findById(m2.body.data.id))!.removedAt).toBeInstanceOf(Date);
  });

  it("tier verification: private screenshot, admin approves → Verified badge; reject needs a note; image erased after decision", async () => {
    const p = await player("tv_p", { tier: "ace" });
    const png = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#224488" } }).png().toBuffer();
    expect((await call(p, "post", "/finder/tier-verification").field("tier", "ace")).status).toBe(400); // no file
    expect((await call(p, "post", "/finder/tier-verification").field("tier", "legend").attach("screenshot", png, "rank.png")).status).toBe(400);
    expect((await call(p, "post", "/finder/tier-verification").field("tier", "ace").attach("screenshot", Buffer.from("not an image at all, just text"), "rank.png")).status).toBe(415);
    const sent = await call(p, "post", "/finder/tier-verification").field("tier", "conqueror").attach("screenshot", png, "rank.png");
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.data).toMatchObject({ tier: "conqueror", status: "pending" });
    expect((await call(p, "post", "/finder/tier-verification").field("tier", "ace").attach("screenshot", png, "rank.png")).status).toBe(409);
    expect((await call(p, "get", "/finder/tier-verification")).body.data.status).toBe("pending");

    await createAdmin("super_admin", "finder-tier@test.local");
    const admin = await signInWith2fa(app, "finder-tier@test.local");
    const list = (await admin.agent.get(`${A}/squad-finder/verifications`).set("X-Forwarded-For", admin.ip)).body.data;
    const item = list.find((x: any) => x.player.id === p.id);
    expect(item).toMatchObject({ tier: "conqueror", cardTier: "ace" });
    const img = await admin.agent.get(`${A}/squad-finder/verifications/${item.id}/image`).set("X-Forwarded-For", admin.ip);
    expect(img.body.data.dataUrl).toMatch(/^data:image\/webp;base64,/);
    const post = (path: string, body: object) => admin.agent.post(`${A}/squad-finder${path}`).set("X-Forwarded-For", admin.ip).set("X-CSRF-Token", admin.csrf).send(body);
    expect((await post(`/verifications/${item.id}/decide`, { decision: "reject" })).status).toBe(400); // note required
    expect((await post(`/verifications/${item.id}/decide`, { decision: "approve", tier: "ace_master" })).status).toBe(200); // admin corrects the tier
    expect((await TierVerificationModel.findById(item.id).select("+image"))!.image).toBeUndefined();
    expect((await admin.agent.get(`${A}/squad-finder/verifications/${item.id}/image`).set("X-Forwarded-For", admin.ip)).status).toBe(404);

    const prof = (await call(p, "get", "/finder/profile")).body.data;
    expect(prof).toMatchObject({ tier: "ace_master", verifiedTier: "ace_master", tierVerified: true });
    const board1 = await call(p, "post", "/finder/posts").send({ kind: "player_needs_squad", modes: ["classic"], languages: ["hi"] });
    expect(board1.body.data.author).toMatchObject({ tier: "ace_master", tierVerified: true });
    expect((await call(p, "get", "/notifications")).body.data.items[0]).toMatchObject({ type: "tier_verified" });
    // Changing the tier on the card drops the badge.
    await call(p, "put", "/finder/profile").send({ languages: ["hi"], tier: "conqueror" });
    expect((await call(p, "get", "/finder/profile")).body.data.tierVerified).toBe(false);

    // Reject path.
    const s2 = await call(p, "post", "/finder/tier-verification").field("tier", "conqueror").attach("screenshot", png, "rank.png");
    expect((await post(`/verifications/${s2.body.data.id}/decide`, { decision: "reject", note: "Screenshot doesn't show the rank" })).status).toBe(200);
    expect((await call(p, "get", "/finder/tier-verification")).body.data).toMatchObject({ status: "rejected", adminNote: "Screenshot doesn't show the rank" });

    // Deleting the account erases screenshots and requests.
    expect((await call(p, "delete", "/me").send({ confirm: "DELETE" })).status).toBe(204);
    expect(await TierVerificationModel.countDocuments({ player: p.id })).toBe(0);
  });
});
