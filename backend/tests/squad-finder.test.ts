/* eslint-disable @typescript-eslint/no-explicit-any -- JSON API bodies */
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLogModel } from "../src/modules/audit/audit.model.js";
import { GamerProfileModel, LfgPostModel } from "../src/modules/play/finder.models.js";
import { setGoogleVerifierForTests } from "../src/modules/play/player-auth.js";
import { PlayerModel, SquadModel } from "../src/modules/play/play.models.js";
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
    const noCard = await player("nocard", null);
    expect((await call(noCard, "post", "/finder/posts").send(squadPost(await squadOf(noCard, "Solo")))).status).toBe(400);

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
