/*
 * WonderID integration tests — run on the VPS or anywhere with Node 18+:
 *
 *   cd server/yaeger-api && node test-wonderid.mjs
 *
 * Exercises the full HTTP-like flow of handleWonderId with mock req/res
 * objects: registration, login, tokens, profiles, settings, achievements,
 * friends, activity, presence, search, export, deletion, authz and IDOR
 * checks. No network, no state file writes (saveState is a counter).
 */
import assert from "node:assert";
import { handleWonderId } from "./wonderid.mjs";

const state = {};
let saves = 0;
const saveState = () => { saves++; };

function fakeReq(method, url, headers = {}, body = null) {
  const data = body == null ? null : JSON.stringify(body);
  const listeners = { data: [], end: [], error: [] };
  const req = {
    method, url, headers,
    socket: { remoteAddress: "10.0.0.9" },
    on(ev, cb) { (listeners[ev] || (listeners[ev] = [])).push(cb); return req; },
  };
  // Deliver body events on a macrotask: the handler may await token verification
  // before attaching readBody listeners, mirroring real socket timing.
  req._go = () => {
    setTimeout(() => {
      if (data != null) for (const cb of listeners.data) cb(data);
      for (const cb of listeners.end) cb();
    }, 0);
  };
  return req;
}

function fakeRes() {
  const res = {
    headers: {}, status: null, body: null, writableEnded: false,
    setHeader(k, v) { res.headers[k.toLowerCase()] = v; },
    writeHead(status, hdrs) { res.status = status; Object.assign(res.headers, hdrs || {}); return res; },
    end(b) { res.writableEnded = true; res.body = b == null ? "" : String(b); },
  };
  return res;
}

async function call(method, path, token, body) {
  const req = fakeReq(method, path, token ? { authorization: "Bearer " + token } : {}, body);
  const res = fakeRes();
  const p = handleWonderId({ req, res, path, state, saveState });
  req._go();
  await p;
  let json = null;
  try { json = JSON.parse(res.body); } catch {}
  return { status: res.status, json };
}

let passed = 0;
const failures = [];
async function t(name, fn) {
  try {
    await fn();
    passed++;
  } catch (e) {
    failures.push({ name, error: e.message });
  }
}

// ---- auth ----
let aliceTok, alice, bobTok, bob;
await t("register returns 201 + token + handle", async () => {
  const r = await call("POST", "/api/wonder/auth/register", null, { email: "alice@example.com", password: "correct-horse-1", name: "Alice" });
  assert.equal(r.status, 201);
  assert.ok(r.json.token && r.json.user.handle);
  aliceTok = r.json.token; alice = r.json.user;
});
await t("duplicate register 409", async () => {
  const r = await call("POST", "/api/wonder/auth/register", null, { email: "alice@example.com", password: "correct-horse-1" });
  assert.equal(r.status, 409);
});
await t("weak password 400", async () => {
  const r = await call("POST", "/api/wonder/auth/register", null, { email: "x@example.com", password: "short" });
  assert.equal(r.status, 400);
});
await t("wrong password 401 with generic message", async () => {
  const r = await call("POST", "/api/wonder/auth/login", null, { email: "alice@example.com", password: "wrong-password" });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "Invalid email or password");
});
await t("login is case-insensitive on email", async () => {
  const r = await call("POST", "/api/wonder/auth/login", null, { email: "ALICE@example.com", password: "correct-horse-1" });
  assert.equal(r.status, 200);
});
await t("no plaintext password persisted", async () => {
  assert.ok(!JSON.stringify(state).includes("correct-horse-1"));
  assert.ok(JSON.stringify(state).includes("pbkdf2-sha256"));
});
await t("me returns own profile", async () => {
  const r = await call("GET", "/api/wonder/me", aliceTok);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.handle, alice.handle);
  assert.equal(r.json.user.email, "alice@example.com");
});
await t("tampered token rejected", async () => {
  const r = await call("GET", "/api/wonder/me", aliceTok.slice(0, -4) + "AAAA");
  assert.equal(r.status, 401);
});
await t("profile update", async () => {
  const r = await call("PATCH", "/api/wonder/me", aliceTok, { name: "Alice A", avatar: { emoji: "🦊", color: "#ff8800" }, handle: "alice_a" });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.name, "Alice A");
  assert.equal(r.json.user.avatar.emoji, "🦊");
  assert.equal(r.json.user.handle, "alice_a");
});
await t("invalid handle 400", async () => {
  const r = await call("PATCH", "/api/wonder/me", aliceTok, { handle: "BAD HANDLE!" });
  assert.equal(r.status, 400);
});

// ---- settings ----
await t("settings put", async () => {
  const r = await call("PUT", "/api/wonder/settings/world", aliceTok, { settings: { difficulty: "hard", volume: 0.4 } });
  assert.equal(r.status, 200);
});
await t("settings get roundtrip", async () => {
  const r = await call("GET", "/api/wonder/settings/world", aliceTok);
  assert.equal(r.json.settings.volume, 0.4);
});
await t("per-app settings isolation", async () => {
  await call("PUT", "/api/wonder/settings/loop", aliceTok, { settings: { a: 1 } });
  const r = await call("GET", "/api/wonder/settings/loop", aliceTok);
  assert.equal(r.json.settings.a, 1);
  const r2 = await call("GET", "/api/wonder/settings/otherapp", aliceTok);
  assert.deepEqual(r2.json.settings, {});
});

// ---- achievements ----
await t("achievement unlock + idempotent replay", async () => {
  const r1 = await call("POST", "/api/wonder/achievements", aliceTok, { id: "First Win", appId: "stickshot-orig", title: "First Win" });
  assert.equal(r1.status, 201);
  assert.equal(r1.json.first, true);
  const r2 = await call("POST", "/api/wonder/achievements", aliceTok, { id: "first-win", appId: "stickshot-orig", title: "First Win" });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.first, false);
});
await t("achievement requires valid appId", async () => {
  const r = await call("POST", "/api/wonder/achievements", aliceTok, { id: "no-app" });
  assert.equal(r.status, 400);
});

// ---- friends ----
await t("friend request + accept flow", async () => {
  const rb = await call("POST", "/api/wonder/auth/register", null, { email: "bob@example.com", password: "bob-password-9", name: "Bobby" });
  bobTok = rb.json.token; bob = rb.json.user;
  const r1 = await call("POST", "/api/wonder/friends", aliceTok, { handle: bob.handle });
  assert.ok(r1.status === 201 || r1.status === 200);
  assert.equal(r1.json.status, "pending");
  const rin = await call("GET", "/api/wonder/friends", bobTok);
  assert.ok(rin.json.friends.some(f => f.status === "in" && f.user.handle === "alice_a"));
  const r2 = await call("POST", "/api/wonder/friends/" + alice.id + "/accept", bobTok);
  assert.equal(r2.json.status, "accepted");
  const r3 = await call("GET", "/api/wonder/friends", aliceTok);
  assert.ok(r3.json.friends.some(f => f.status === "accepted" && f.user.handle === "bobby"));
});
await t("friend request to unknown handle 404", async () => {
  const r = await call("POST", "/api/wonder/friends", aliceTok, { handle: "nobody_here" });
  assert.equal(r.status, 404);
});
await t("cannot befriend yourself", async () => {
  const r = await call("POST", "/api/wonder/friends", aliceTok, { handle: "alice_a" });
  assert.equal(r.status, 400);
});

// ---- activity + presence ----
await t("activity feed scoping", async () => {
  const r0 = await call("GET", "/api/wonder/activity?scope=me", aliceTok);
  assert.ok(r0.json.items.some(i => i.type === "achievement"));
  const rp = await call("POST", "/api/wonder/activity", aliceTok, { type: "score", appId: "stickshot-orig", text: "Scored 4200", public: true });
  assert.equal(rp.status, 201);
  const r1 = await call("GET", "/api/wonder/activity?scope=friends", bobTok);
  assert.ok(r1.json.items.some(i => i.text === "Scored 4200"));
});
await t("presence heartbeat + listing", async () => {
  await call("POST", "/api/wonder/presence", aliceTok, { status: "playing", appId: "world" });
  const r = await call("GET", "/api/wonder/presence", bobTok);
  assert.ok(r.json.online.some(o => o.handle === "alice_a" && o.appId === "world"));
});

// ---- search + registry ----
await t("search finds apps with hub deep links", async () => {
  const r = await call("GET", "/api/wonder/search?q=sti", aliceTok);
  assert.ok(r.json.apps.some(a => a.slug === "stickshot-orig" && a.href === "/?app=stickshot-orig"));
});
await t("search finds own achievements", async () => {
  const r = await call("GET", "/api/wonder/search?q=first", aliceTok);
  assert.ok(r.json.achievements.some(a => a.title === "First Win"));
});
await t("app registry served", async () => {
  const r = await call("GET", "/api/wonder/apps", null);
  assert.equal(r.json.apps.length, 7);
});

// ---- privacy / authz ----
await t("user search never leaks emails", async () => {
  const r = await call("GET", "/api/wonder/users?q=ali", bobTok);
  assert.ok(r.json.users.some(u => u.handle === "alice_a"));
  assert.ok(!JSON.stringify(r.json).includes("alice@example.com"));
});
await t("unauthenticated routes are 401", async () => {
  for (const p of ["/api/wonder/me", "/api/wonder/settings/world", "/api/wonder/friends", "/api/wonder/achievements", "/api/wonder/me/export"]) {
    const r = await call("GET", p, null);
    assert.equal(r.status, 401, p);
  }
});
await t("no IDOR: other users' settings unreachable", async () => {
  const r = await call("GET", "/api/wonder/settings/world", bobTok);
  assert.deepEqual(r.json.settings, {});
});

// ---- data ownership ----
await t("export contains own data", async () => {
  const r = await call("GET", "/api/wonder/me/export", aliceTok);
  assert.ok(r.json.settings.world && r.json.achievements["first-win"]);
});
await t("delete requires password, then wipes data", async () => {
  const r1 = await call("POST", "/api/wonder/me/delete", bobTok, { password: "wrong-wrong" });
  assert.equal(r1.status, 401);
  const r2 = await call("POST", "/api/wonder/me/delete", bobTok, { password: "bob-password-9" });
  assert.equal(r2.json.deleted, true);
  const r3 = await call("GET", "/api/wonder/me", bobTok);
  assert.equal(r3.status, 401);
  const r4 = await call("GET", "/api/wonder/friends", aliceTok);
  assert.ok(!r4.json.friends.some(f => f.user.handle === "bobby"));
});
await t("password change flow", async () => {
  const r1 = await call("POST", "/api/wonder/me/password", aliceTok, { currentPassword: "nope" });
  assert.equal(r1.status, 401);
  const r2 = await call("POST", "/api/wonder/me/password", aliceTok, { currentPassword: "correct-horse-1", newPassword: "new-password-77" });
  assert.equal(r2.status, 200);
  const r3 = await call("POST", "/api/wonder/auth/login", null, { email: "alice@example.com", password: "new-password-77" });
  assert.equal(r3.status, 200);
});
await t("unknown wonder route 404", async () => {
  const r = await call("GET", "/api/wonder/whatever", aliceTok);
  assert.equal(r.status, 404);
});

console.log(`\nWonderID: ${passed} passed, ${failures.length} failed (state saves: ${saves})`);
if (failures.length) {
  for (const f of failures) console.error("  FAIL:", f.name, "-", f.error);
  process.exit(1);
}
