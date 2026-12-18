// server/yaeger-api/wonderid.mjs — behavioral tests via the exported handler.
// The module imports only node:crypto, so it is imported directly and driven
// with mock req/res objects (no server, no network). A fresh `state` object
// and a unique source IP per request keep tests isolated (rate buckets and
// presence are module-level).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkSyntax,
  invokeWonder,
  nextIp,
  readText,
} from "./lib/harness.mjs";

const mod = await import("../../server/yaeger-api/wonderid.mjs");
const { handleWonderId, WONDER_APPS, WONDER_VERSION } = mod;

const PASSWORD = "correct-horse-1";

function freshState() {
  return {};
}

async function register(state, { email, password = PASSWORD, name } = {}) {
  const res = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/register",
    body: { email, password, name },
    state,
  });
  return res;
}

async function registerOk(state, email, name) {
  const res = await register(state, { email, name });
  assert.equal(res.status, 201, `register ${email} failed: ${res.text}`);
  assert.equal(res.json.ok, true);
  return { token: res.json.token, user: res.json.user };
}

test("node --check passes for server/yaeger-api/wonderid.mjs", () => {
  const r = checkSyntax("server/yaeger-api/wonderid.mjs");
  assert.ok(r.ok, `node --check failed:\n${r.stderr}`);
});

test("module exports exactly handleWonderId, WONDER_APPS, WONDER_VERSION", () => {
  assert.deepEqual(Object.keys(mod).sort(), ["WONDER_APPS", "WONDER_VERSION", "handleWonderId"]);
  assert.equal(typeof handleWonderId, "function");
  assert.equal(WONDER_VERSION, 1);
  assert.ok(Array.isArray(WONDER_APPS) && WONDER_APPS.length > 0);
});

test("route table strings exist in the server source (static contract)", () => {
  const source = readText("server/yaeger-api/wonderid.mjs");
  const routes = [
    "/api/wonder/health",
    "/api/wonder/apps",
    "/api/wonder/auth/register",
    "/api/wonder/auth/login",
    "/api/wonder/me",
    "/api/wonder/me/password",
    "/api/wonder/me/export",
    "/api/wonder/me/delete",
    "/api/wonder/achievements",
    "/api/wonder/friends",
    "/api/wonder/presence",
    "/api/wonder/search",
    "/api/wonder/activity",
    "/api/wonder/users",
  ];
  for (const route of routes) {
    assert.ok(source.includes(route), `server source must contain route ${route}`);
  }
  // The settings route is a regex literal with an :appId capture group.
  assert.ok(
    source.includes("\\/api\\/wonder\\/settings\\/([a-z0-9-]{1,32})"),
    "server source must contain the /api/wonder/settings/:appId regex route"
  );
});

test("non-wonder paths are not handled (returns false, response untouched)", async () => {
  const res = await invokeWonder(mod, { method: "GET", path: "/api/other/things", state: freshState() });
  assert.equal(res.handled, false);
  assert.equal(res.status, null, "handler must not write a response for foreign paths");
});

test("GET /health is public and reports service + version + user count", async () => {
  const state = freshState();
  const res = await invokeWonder(mod, { path: "/api/wonder/health", state });
  assert.equal(res.handled, true);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, service: "wonderid", version: 1, users: 0 });
});

test("health endpoint is rate limited at 60/min per IP (61st request -> 429)", async () => {
  const state = freshState();
  const ip = nextIp();
  let last;
  for (let i = 0; i < 61; i++) {
    last = await invokeWonder(mod, { path: "/api/wonder/health", state, ip });
  }
  assert.equal(last.status, 429, `61st health request must be rate limited, got ${last.status}`);
  assert.equal(last.json.error, "Too many requests");
});

test("GET /apps is public and returns WONDER_APPS", async () => {
  const res = await invokeWonder(mod, { path: "/api/wonder/apps", state: freshState() });
  assert.equal(res.status, 200);
  assert.equal(res.json.version, 1);
  assert.deepEqual(
    res.json.apps.map((a) => a.slug),
    WONDER_APPS.map((a) => a.slug)
  );
});

test("register validation: bad email, short and over-long passwords -> 400", async () => {
  const state = freshState();
  const badEmail = await register(state, { email: "notanemail", password: PASSWORD, name: "X" });
  assert.equal(badEmail.status, 400);
  assert.match(badEmail.json.error, /valid email/);

  const short = await register(state, { email: "a@example.com", password: "short", name: "X" });
  assert.equal(short.status, 400);
  assert.match(short.json.error, /8-128/);

  const long = await register(state, { email: "a@example.com", password: "x".repeat(129), name: "X" });
  assert.equal(long.status, 400);
  assert.match(long.json.error, /8-128/);
});

test("register success: 201, wid1 token shape, PBKDF2 creds stored (never plaintext), duplicate -> 409", async () => {
  const state = freshState();
  const res = await register(state, { email: "Alice@Example.com", password: PASSWORD, name: "Alice" });
  assert.equal(res.status, 201, res.text);
  const { token, user } = res.json;
  assert.match(token, /^wid1\.[A-Za-z0-9_=-]+\.[A-Za-z0-9_=-]+$/, "token must be wid1.<payload>.<sig>");
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(payload.v, 1);
  assert.equal(payload.exp - payload.iat, 30 * 24 * 60 * 60 * 1000, "token TTL must be 30 days");
  assert.equal(payload.uid, user.id);
  assert.equal(user.email, "alice@example.com", "email must be stored lowercased");
  assert.equal(user.role, "member");
  assert.ok(!("password" in user) && !("hash" in user) && !("salt" in user), "response user must not leak credentials");

  const w = state.wonder;
  assert.ok(w, "handler must initialize state.wonder");
  const cred = w.creds[user.id];
  assert.equal(cred.algo, "pbkdf2-sha256");
  assert.equal(cred.iters, 210000);
  assert.ok(cred.salt.length >= 20 && cred.hash.length >= 20, "salt/hash must be encoded strings of real length");
  assert.notEqual(cred.hash, PASSWORD);
  assert.ok(!JSON.stringify(w).includes(PASSWORD), "plaintext password must never be stored in state");

  const dup = await register(state, { email: "alice@example.com", password: PASSWORD, name: "Alice2" });
  assert.equal(dup.status, 409);
  assert.match(dup.json.error, /already exists/);
});

test("login: wrong password and unknown email share one generic 401; correct login works", async () => {
  const state = freshState();
  const { user } = await registerOk(state, "bob@example.com", "Bob");

  const wrongPw = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/login",
    body: { email: "bob@example.com", password: "wrong-password" },
    state,
  });
  assert.equal(wrongPw.status, 401);
  const unknown = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/login",
    body: { email: "nobody@example.com", password: PASSWORD },
    state,
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error, wrongPw.json.error, "unknown email and wrong password must be indistinguishable");

  const ok = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/login",
    body: { email: "bob@example.com", password: PASSWORD },
    state,
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.user.id, user.id);
  assert.match(ok.json.token, /^wid1\./);
});

test("GET /me requires auth; tampered-signature and tampered-payload tokens are rejected", async () => {
  const state = freshState();
  const { token, user } = await registerOk(state, "carol@example.com", "Carol");

  const anon = await invokeWonder(mod, { path: "/api/wonder/me", state });
  assert.equal(anon.status, 401);

  const me = await invokeWonder(mod, { path: "/api/wonder/me", token, state });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.id, user.id);
  assert.equal(me.json.user.email, "carol@example.com", "/me is the owner-private view (email included)");
  assert.deepEqual(me.json.counts, { friends: 0, achievements: 0, apps: 0 });

  const parts = token.split(".");
  const flipped = parts[2].endsWith("A") ? parts[2].slice(0, -1) + "B" : parts[2].slice(0, -1) + "A";
  const tamperedSig = await invokeWonder(mod, {
    path: "/api/wonder/me",
    token: `${parts[0]}.${parts[1]}.${flipped}`,
    state,
  });
  assert.equal(tamperedSig.status, 401, "flipped signature must be rejected");

  const forgedPayload = Buffer.from(
    JSON.stringify({ uid: user.id, iat: 0, exp: Date.now() + 100000, v: 1 })
  ).toString("base64url");
  const tamperedPayload = await invokeWonder(mod, {
    path: "/api/wonder/me",
    token: `${parts[0]}.${forgedPayload}.${parts[2]}`,
    state,
  });
  assert.equal(tamperedPayload.status, 401, "forged payload with copied signature must be rejected");

  // A garbage token must not break public routes.
  const pub = await invokeWonder(mod, { path: "/api/wonder/apps", token: "garbage", state });
  assert.equal(pub.status, 200);
});

test("PATCH /me: handle rules, taken handle -> 409, empty name kept, bad avatar color reset", async () => {
  const state = freshState();
  const a = await registerOk(state, "dave@example.com", "Dave");
  const b = await registerOk(state, "erin@example.com", "Erin");

  const tooShort = await invokeWonder(mod, {
    method: "PATCH",
    path: "/api/wonder/me",
    token: a.token,
    body: { handle: "ab" },
    state,
  });
  assert.equal(tooShort.status, 400);
  assert.match(tooShort.json.error, /Handle must be/);

  const taken = await invokeWonder(mod, {
    method: "PATCH",
    path: "/api/wonder/me",
    token: a.token,
    body: { handle: b.user.handle },
    state,
  });
  assert.equal(taken.status, 409);

  const ok = await invokeWonder(mod, {
    method: "PATCH",
    path: "/api/wonder/me",
    token: a.token,
    body: { handle: "dave2", name: "", avatar: { emoji: "🚀", color: "red" } },
    state,
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.user.handle, "dave2");
  assert.equal(ok.json.user.name, "Dave", "empty name must not blank the existing name");
  assert.equal(ok.json.user.avatar.color, "#7dd3fc", "invalid avatar color must fall back to default");
  assert.equal(ok.json.user.avatar.emoji, "🚀");
});

test("settings: PUT/GET roundtrip, per-user isolation, object-only, 8KB cap -> 413", async () => {
  const state = freshState();
  const a = await registerOk(state, "fred@example.com", "Fred");
  const b = await registerOk(state, "gina@example.com", "Gina");

  const put = await invokeWonder(mod, {
    method: "PUT",
    path: "/api/wonder/settings/drive",
    token: a.token,
    body: { settings: { theme: "dark", level: 3 } },
    state,
  });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual(put.json.settings, { theme: "dark", level: 3 });

  const get = await invokeWonder(mod, { path: "/api/wonder/settings/drive", token: a.token, state });
  assert.deepEqual(get.json.settings, { theme: "dark", level: 3 });
  assert.equal(get.json.appId, "drive");

  const otherUser = await invokeWonder(mod, { path: "/api/wonder/settings/drive", token: b.token, state });
  assert.deepEqual(otherUser.json.settings, {}, "settings must be scoped to the authenticated user");

  const unknownApp = await invokeWonder(mod, { path: "/api/wonder/settings/puckoff", token: a.token, state });
  assert.deepEqual(unknownApp.json.settings, {});

  const arraySettings = await invokeWonder(mod, {
    method: "PUT",
    path: "/api/wonder/settings/drive",
    token: a.token,
    body: { settings: [1, 2, 3] },
    state,
  });
  assert.equal(arraySettings.status, 400);
  assert.match(arraySettings.json.error, /must be a JSON object/);

  const oversize = await invokeWonder(mod, {
    method: "PUT",
    path: "/api/wonder/settings/drive",
    token: a.token,
    body: { settings: { blob: "x".repeat(8300) } },
    state,
  });
  assert.equal(oversize.status, 413, `settings over 8KB must be 413, got ${oversize.status}: ${oversize.text.slice(0, 120)}`);
  assert.match(oversize.json.error, /8KB/);
});

test("achievements: grant is idempotent (201 first, 200 repeat), validation, list", async () => {
  const state = freshState();
  const a = await registerOk(state, "hank@example.com", "Hank");

  const first = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/achievements",
    token: a.token,
    body: { id: "first-win", title: "First Win", appId: "drive" },
    state,
  });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json.first, true);
  assert.equal(first.json.achievement.id, "first-win");

  const again = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/achievements",
    token: a.token,
    body: { id: "first-win", title: "First Win", appId: "drive" },
    state,
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.first, false, "re-grant must report first:false");

  const badId = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/achievements",
    token: a.token,
    body: { id: "Bad Id!", title: "Nope", appId: "drive" },
    state,
  });
  assert.equal(badId.status, 400);

  const noApp = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/achievements",
    token: a.token,
    body: { id: "orphan", title: "No app" },
    state,
  });
  assert.equal(noApp.status, 400);
  assert.match(noApp.json.error, /appId is required/);

  const list = await invokeWonder(mod, { path: "/api/wonder/achievements", token: a.token, state });
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.json.achievements.map((x) => x.id),
    ["first-win"]
  );
});

test("friends: request -> pending -> accept -> accepted -> remove; self/unknown rejected; no email leak", async () => {
  const state = freshState();
  const a = await registerOk(state, "ivy@example.com", "Ivy");
  const b = await registerOk(state, "jack@example.com", "Jack");

  const self = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: a.user.handle },
    state,
  });
  assert.equal(self.status, 400);
  assert.match(self.json.error, /yourself/);

  const unknown = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: "ghost_user" },
    state,
  });
  assert.equal(unknown.status, 404);

  const reqRes = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: b.user.handle },
    state,
  });
  assert.equal(reqRes.status, 201, reqRes.text);
  assert.equal(reqRes.json.status, "pending");
  assert.equal(reqRes.json.user.handle, b.user.handle);
  assert.ok(!("email" in reqRes.json.user), "public user shape must never include email");

  const dupReq = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: b.user.handle },
    state,
  });
  assert.equal(dupReq.status, 200, "re-request while pending must be idempotent 200");
  assert.equal(dupReq.json.status, "pending");

  const bList = await invokeWonder(mod, { path: "/api/wonder/friends", token: b.token, state });
  assert.equal(bList.json.friends.length, 1);
  assert.equal(bList.json.friends[0].status, "in");
  assert.equal(bList.json.friends[0].direction, "incoming");

  const accept = await invokeWonder(mod, {
    method: "POST",
    path: `/api/wonder/friends/${a.user.id}/accept`,
    token: b.token,
    body: {},
    state,
  });
  assert.equal(accept.status, 200, accept.text);
  assert.equal(accept.json.status, "accepted");

  const acceptAgain = await invokeWonder(mod, {
    method: "POST",
    path: `/api/wonder/friends/${a.user.id}/accept`,
    token: b.token,
    body: {},
    state,
  });
  assert.equal(acceptAgain.status, 404, "accepting a non-pending edge must 404");

  const aList = await invokeWonder(mod, { path: "/api/wonder/friends", token: a.token, state });
  assert.equal(aList.json.friends[0].status, "accepted");
  assert.equal(aList.json.friends[0].direction, "friend");

  const me = await invokeWonder(mod, { path: "/api/wonder/me", token: a.token, state });
  assert.equal(me.json.counts.friends, 1);

  const del = await invokeWonder(mod, {
    method: "DELETE",
    path: `/api/wonder/friends/${b.user.id}`,
    token: a.token,
    state,
  });
  assert.equal(del.status, 200);
  const after = await invokeWonder(mod, { path: "/api/wonder/friends", token: a.token, state });
  assert.deepEqual(after.json.friends, []);
});

test("presence: heartbeat makes the user visible in GET /presence with appId", async () => {
  const state = freshState();
  const a = await registerOk(state, "kate@example.com", "Kate");
  const b = await registerOk(state, "liam@example.com", "Liam");

  const beat = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/presence",
    token: b.token,
    body: { status: "in-game", appId: "drive" },
    state,
  });
  assert.equal(beat.status, 200);

  const list = await invokeWonder(mod, { path: "/api/wonder/presence", token: a.token, state });
  assert.equal(list.status, 200);
  const entry = list.json.online.find((o) => o.handle === b.user.handle);
  assert.ok(entry, `expected ${b.user.handle} online, got ${JSON.stringify(list.json.online)}`);
  assert.equal(entry.status, "in-game");
  assert.equal(entry.appId, "drive");
  assert.ok(!("email" in entry), "presence entries must not leak email");
});

test("search: apps (hub href + direct), users by handle, own achievements; empty q -> empty", async () => {
  const state = freshState();
  const a = await registerOk(state, "mia@example.com", "Mia");
  const b = await registerOk(state, "noah@example.com", "Noah");
  await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/achievements",
    token: a.token,
    body: { id: "summit", title: "Mountain Hero", appId: "drive" },
    state,
  });

  const appSearch = await invokeWonder(mod, {
    path: "/api/wonder/search",
    url: "/api/wonder/search?q=stickshot",
    token: a.token,
    state,
  });
  assert.equal(appSearch.status, 200);
  const driveHit = appSearch.json.apps.find((x) => x.slug === "stickshot-orig");
  assert.ok(driveHit, "search q=stickshot must find the stickshot app");
  assert.equal(driveHit.href, "/?app=stickshot-orig");
  assert.equal(driveHit.direct, "/apps/stickshot-orig/index.html");

  const userSearch = await invokeWonder(mod, {
    path: "/api/wonder/search",
    url: "/api/wonder/search?q=noah",
    token: a.token,
    state,
  });
  assert.deepEqual(
    userSearch.json.users.map((u) => u.handle),
    [b.user.handle]
  );
  assert.ok(!("email" in userSearch.json.users[0]));

  const achSearch = await invokeWonder(mod, {
    path: "/api/wonder/search",
    url: "/api/wonder/search?q=mountain",
    token: a.token,
    state,
  });
  assert.deepEqual(
    achSearch.json.achievements.map((x) => x.id),
    ["summit"]
  );
  assert.equal(achSearch.json.achievements[0].href, "/?app=drive");

  const empty = await invokeWonder(mod, {
    path: "/api/wonder/search",
    url: "/api/wonder/search?q=",
    token: a.token,
    state,
  });
  assert.deepEqual(empty.json.apps, []);
  assert.deepEqual(empty.json.users, []);
  assert.deepEqual(empty.json.achievements, []);

  // /users endpoint: substring match, excludes self, <2 chars -> []
  const users = await invokeWonder(mod, {
    path: "/api/wonder/users",
    url: "/api/wonder/users?q=noa",
    token: a.token,
    state,
  });
  assert.deepEqual(
    users.json.users.map((u) => u.handle),
    [b.user.handle]
  );
  const short = await invokeWonder(mod, {
    path: "/api/wonder/users",
    url: "/api/wonder/users?q=n",
    token: a.token,
    state,
  });
  assert.deepEqual(short.json.users, []);
});

test("activity: POST then GET scope=me lists own entries; scope=public excludes private", async () => {
  const state = freshState();
  const a = await registerOk(state, "olga@example.com", "Olga");

  const post = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/activity",
    token: a.token,
    body: { type: "open", appId: "drive", text: "Opened drive", public: false },
    state,
  });
  assert.equal(post.status, 201);

  const mine = await invokeWonder(mod, {
    path: "/api/wonder/activity",
    url: "/api/wonder/activity?scope=me",
    token: a.token,
    state,
  });
  assert.equal(mine.json.items.length, 1);
  assert.equal(mine.json.items[0].text, "Opened drive");
  assert.equal(mine.json.items[0].actor.handle, a.user.handle);

  const pub = await invokeWonder(mod, {
    path: "/api/wonder/activity",
    url: "/api/wonder/activity?scope=public",
    token: a.token,
    state,
  });
  assert.deepEqual(pub.json.items, [], "private entry must not appear in public scope");
});

test("password change: wrong current -> 401; correct -> old password dead, new works", async () => {
  const state = freshState();
  const a = await registerOk(state, "pete@example.com", "Pete");

  const wrong = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/me/password",
    token: a.token,
    body: { currentPassword: "nope-nope-nope", newPassword: "brand-new-pass-2" },
    state,
  });
  assert.equal(wrong.status, 401);

  const ok = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/me/password",
    token: a.token,
    body: { currentPassword: PASSWORD, newPassword: "brand-new-pass-2" },
    state,
  });
  assert.equal(ok.status, 200, ok.text);

  const oldLogin = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/login",
    body: { email: "pete@example.com", password: PASSWORD },
    state,
  });
  assert.equal(oldLogin.status, 401, "old password must stop working after change");

  const newLogin = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/login",
    body: { email: "pete@example.com", password: "brand-new-pass-2" },
    state,
  });
  assert.equal(newLogin.status, 200);
});

test("export contains owner data; delete requires password and kills the session", async () => {
  const state = freshState();
  const a = await registerOk(state, "quinn@example.com", "Quinn");
  await invokeWonder(mod, {
    method: "PUT",
    path: "/api/wonder/settings/loop",
    token: a.token,
    body: { settings: { tempo: 120 } },
    state,
  });

  const exp = await invokeWonder(mod, { path: "/api/wonder/me/export", token: a.token, state });
  assert.equal(exp.status, 200);
  assert.equal(exp.json.user.email, "quinn@example.com");
  assert.deepEqual(exp.json.settings.loop, { tempo: 120 });
  assert.ok(Array.isArray(exp.json.friends) && Array.isArray(exp.json.activity));

  const wrongPw = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/me/delete",
    token: a.token,
    body: { password: "not-the-password" },
    state,
  });
  assert.equal(wrongPw.status, 401);

  const del = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/me/delete",
    token: a.token,
    body: { password: PASSWORD },
    state,
  });
  assert.equal(del.status, 200, del.text);
  assert.equal(del.json.deleted, true);

  const meAfter = await invokeWonder(mod, { path: "/api/wonder/me", token: a.token, state });
  assert.equal(meAfter.status, 401, "token of a deleted account must be rejected");
  assert.equal(state.wonder.users[a.user.id], undefined);
  assert.equal(state.wonder.creds[a.user.id], undefined);
});

test("unknown wonder route -> 404 JSON; unauthenticated writes -> 401", async () => {
  const state = freshState();
  const a = await registerOk(state, "ruth@example.com", "Ruth");

  const unknown = await invokeWonder(mod, {
    path: "/api/wonder/nope",
    token: a.token,
    state,
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error, "Unknown wonder route");

  const anonWrite = await invokeWonder(mod, {
    method: "PUT",
    path: "/api/wonder/settings/drive",
    body: { settings: { theme: "dark" } },
    state,
  });
  assert.equal(anonWrite.status, 401);
});

test("settings: POST/PATCH aliases overwrite, DELETE removes the app namespace", async () => {
  const state = freshState();
  const a = await registerOk(state, "sam@example.com", "Sam");

  const post = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/settings/loop",
    token: a.token,
    body: { settings: { tempo: 90 } },
    state,
  });
  assert.equal(post.status, 200, post.text);
  const patch = await invokeWonder(mod, {
    method: "PATCH",
    path: "/api/wonder/settings/loop",
    token: a.token,
    body: { settings: { tempo: 120 } },
    state,
  });
  assert.equal(patch.status, 200, patch.text);
  assert.deepEqual(patch.json.settings, { tempo: 120 }, "PATCH must overwrite the stored settings");

  const del = await invokeWonder(mod, {
    method: "DELETE",
    path: "/api/wonder/settings/loop",
    token: a.token,
    state,
  });
  assert.equal(del.status, 200, del.text);
  const after = await invokeWonder(mod, { path: "/api/wonder/settings/loop", token: a.token, state });
  assert.deepEqual(after.json.settings, {}, "DELETE must remove the app's settings namespace");
});

test("friends: decline clears both edges; mutual requests auto-accept", async () => {
  const state = freshState();
  const a = await registerOk(state, "tara@example.com", "Tara");
  const b = await registerOk(state, "umar@example.com", "Umar");
  const c = await registerOk(state, "vera@example.com", "Vera");

  await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: b.user.handle },
    state,
  });
  const decline = await invokeWonder(mod, {
    method: "POST",
    path: `/api/wonder/friends/${a.user.id}/decline`,
    token: b.token,
    body: {},
    state,
  });
  assert.equal(decline.status, 200, decline.text);
  assert.equal(decline.json.status, "declined");
  const bAfter = await invokeWonder(mod, { path: "/api/wonder/friends", token: b.token, state });
  assert.deepEqual(bAfter.json.friends, [], "decline must remove the pending edge from both sides");
  const aAfter = await invokeWonder(mod, { path: "/api/wonder/friends", token: a.token, state });
  assert.deepEqual(aAfter.json.friends, [], "decline must remove the outgoing edge from the requester");

  // a -> c then c -> a: the second request auto-accepts.
  await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: c.user.handle },
    state,
  });
  const mutual = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: c.token,
    body: { handle: a.user.handle },
    state,
  });
  assert.equal(mutual.status, 200, mutual.text);
  assert.equal(mutual.json.status, "accepted", "mutual pending requests must auto-accept");

  // Respond route only accepts POST.
  const wrongMethod = await invokeWonder(mod, {
    method: "GET",
    path: `/api/wonder/friends/${a.user.id}/accept`,
    token: c.token,
    state,
  });
  assert.equal(wrongMethod.status, 405);
});

test("activity scope=friends: friend public entries visible, private and stranger entries hidden", async () => {
  const state = freshState();
  const a = await registerOk(state, "wendy@example.com", "Wendy");
  const b = await registerOk(state, "xavier@example.com", "Xavier");
  const c = await registerOk(state, "yara@example.com", "Yara");

  await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/friends",
    token: a.token,
    body: { handle: b.user.handle },
    state,
  });
  const bList = await invokeWonder(mod, { path: "/api/wonder/friends", token: b.token, state });
  assert.equal(bList.json.friends[0].status, "in");
  await invokeWonder(mod, {
    method: "POST",
    path: `/api/wonder/friends/${a.user.id}/accept`,
    token: b.token,
    body: {},
    state,
  });

  const post = (token, text, isPublic) =>
    invokeWonder(mod, {
      method: "POST",
      path: "/api/wonder/activity",
      token,
      body: { type: "event", text, public: isPublic },
      state,
    });
  await post(b.token, "friend public", true);
  await post(b.token, "friend private", false);
  await post(c.token, "stranger public", true);

  const feed = await invokeWonder(mod, {
    path: "/api/wonder/activity",
    url: "/api/wonder/activity?scope=friends",
    token: a.token,
    state,
  });
  const texts = feed.json.items.map((i) => i.text);
  assert.ok(texts.includes("friend public"), `friend public entry must be visible, got ${JSON.stringify(texts)}`);
  assert.ok(!texts.includes("friend private"), "friend private entry must stay hidden");
  assert.ok(!texts.includes("stranger public"), "non-friend entries must stay hidden");
});

test("auth endpoints are rate limited at 10 attempts/min per IP", async () => {
  const state = freshState();
  const ip = nextIp();
  let last;
  for (let i = 0; i < 11; i++) {
    last = await invokeWonder(mod, {
      method: "POST",
      path: "/api/wonder/auth/login",
      body: { email: "nobody@example.com", password: PASSWORD },
      state,
      ip,
    });
  }
  assert.equal(last.status, 429, `11th auth attempt must be rate limited, got ${last.status}`);
  assert.match(last.json.error, /Too many/);
});

test("malformed JSON request bodies are rejected with 400", async () => {
  const state = freshState();
  const res = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/register",
    body: "{not valid json",
    state,
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, "Invalid JSON body");
});
