// Integration tests for the user-scoped, economy, KV and Aria guards.
// Spawns the real server as a child process on an ephemeral port (same
// harness pattern as admin-auth.test.mjs; no dependencies beyond node:test,
// node:net and the global fetch).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 15000;
const REQUEST_TIMEOUT_MS = 5000;
const ADMIN_TOKEN = "test admin token";
const ARIA_SECRET = "aria-test-secret-do-not-leak";
const ALICE = "alice@example.com";
const BOB = "bob@example.com";

// Bind to port 0, read the assigned port, then release it for the child.
function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

async function waitForHealth(baseUrl, child, getLog) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`server exited before becoming healthy (code=${child.exitCode})\n--- server log ---\n${getLog()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      await res.body?.cancel();
      if (res.ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become healthy within ${STARTUP_TIMEOUT_MS}ms\n--- server log ---\n${getLog()}`);
}

async function startServer({ adminToken, extraEnv = {} } = {}) {
  const port = await getFreePort();
  const env = {
    ...process.env,
    PORT: String(port),
    // Unroutable LiteLLM so /api/health fails fast instead of hanging on DNS.
    LITELLM_URL: "http://127.0.0.1:1",
    ...extraEnv,
  };
  if (adminToken === undefined) delete env.YAEGER_ADMIN_TOKEN;
  else env.YAEGER_ADMIN_TOKEN = adminToken;

  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: SERVER_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const append = (chunk) => {
    log += chunk.toString();
    if (log.length > 20000) log = log.slice(-20000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const getLog = () => log;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealth(baseUrl, child, getLog);
  } catch (err) {
    await stopServer(child);
    throw err;
  }
  return { child, baseUrl, port, getLog };
}

async function request(baseUrl, pathname, { method = "GET", headers = {}, body } = {}) {
  const res = await fetch(baseUrl + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Keep raw text.
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });
const jsonHeaders = { "content-type": "application/json" };

async function login(baseUrl, email, username) {
  const res = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    headers: jsonHeaders,
    body: { email, username },
  });
  assert.equal(res.status, 200);
  assert.ok(res.body.token, "login must mint a token");
  assert.ok(res.body.user?.uid, "login must return the puck uid");
  return { token: res.body.token, uid: res.body.user.uid };
}

describe("yaeger-api user/economy/KV/Aria guards", () => {
  let srv;
  let alice;
  let bob;

  before(async () => {
    srv = await startServer({ adminToken: ADMIN_TOKEN, extraEnv: { ARIA_SESSION_TOKEN: ARIA_SECRET } });
    alice = await login(srv.baseUrl, ALICE, "alice");
    bob = await login(srv.baseUrl, BOB, "bob");
  });
  after(async () => {
    await stopServer(srv?.child);
  });

  // --- C2: PII exposure ---

  it("returns the caller's own profile", async () => {
    const res = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(alice.uid)}`, { headers: bearer(alice.token) });
    assert.equal(res.status, 200);
    assert.equal(res.body.profile.uid, alice.uid);
    assert.equal(res.body.profile.email, ALICE);
  });

  it("rejects reading another user's profile with 403", async () => {
    const res = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(bob.uid)}`, { headers: bearer(alice.token) });
    assert.equal(res.status, 403);
    assert.equal(res.body.success, false);
  });

  it("rejects profile reads without a token (401)", async () => {
    const res = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(alice.uid)}`);
    assert.equal(res.status, 401);
  });

  for (const [label, token] of [
    ["garbage", "Bearer garbage"],
    ["wrong prefix", "Bearer sugar-vps-alice"],
    ["non-base64 payload", "Bearer vps-jwt-%%%"],
    ["base64 without a separator", `Bearer vps-jwt-${Buffer.from("nocolon").toString("base64")}`],
    ["empty uid", `Bearer vps-jwt-${Buffer.from(":alice@example.com").toString("base64")}`],
    ["missing email", `Bearer vps-jwt-${Buffer.from("puck_x:").toString("base64")}`],
  ]) {
    it(`rejects a malformed token (${label}) with 401`, async () => {
      const res = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(alice.uid)}`, {
        headers: { authorization: token },
      });
      assert.equal(res.status, 401);
    });
  }

  it("returns the caller's own inventory", async () => {
    const res = await request(srv.baseUrl, `/api/inventory/${encodeURIComponent(ALICE)}`, { headers: bearer(alice.token) });
    assert.equal(res.status, 200);
  });

  it("rejects another user's inventory with 403", async () => {
    const res = await request(srv.baseUrl, `/api/inventory/${encodeURIComponent(BOB)}`, { headers: bearer(alice.token) });
    assert.equal(res.status, 403);
  });

  it("rejects inventory reads without a token (401)", async () => {
    const res = await request(srv.baseUrl, `/api/inventory/${encodeURIComponent(ALICE)}`);
    assert.equal(res.status, 401);
  });

  it("no longer lists all users from the /api/user/* catch-all", async () => {
    const res = await request(srv.baseUrl, "/api/user/anything");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.users, []);
    assert.ok(!res.text.includes(ALICE));
    assert.ok(!res.text.includes(BOB));
  });

  it("strips emails from /api/user/search results", async () => {
    const res = await request(srv.baseUrl, "/api/user/search?q=bob");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.results));
    for (const u of res.body.results) assert.equal(u.email, undefined);
    assert.ok(!res.text.includes(BOB));
  });

  it("strips emails from /api/user/friends", async () => {
    const res = await request(srv.baseUrl, "/api/user/friends", { method: "POST" });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.friends));
    for (const u of res.body.friends) assert.equal(u.email, undefined);
    assert.ok(!res.text.includes(ALICE));
    assert.ok(!res.text.includes(BOB));
  });

  // --- C3: economy takeover ---

  it("allows the caller to save their own inventory", async () => {
    const res = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { uid: alice.uid, updates: { zoins: 4242 } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.zoins, 4242);
  });

  it("rejects saving another user's inventory with 403", async () => {
    const res = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { uid: bob.uid, updates: { zoins: 999999 } },
    });
    assert.equal(res.status, 403);
    const check = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(bob.uid)}`, { headers: bearer(bob.token) });
    assert.notEqual(check.body.profile.zoins, 999999);
  });

  it("rejects another user's email target on pucks/update with 403", async () => {
    const res = await request(srv.baseUrl, "/api/user/pucks/update", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { email: BOB, updates: { zoins: 1 } },
    });
    assert.equal(res.status, 403);
  });

  it("rejects another user's resetInventory with 403, allows the caller's own", async () => {
    const denied = await request(srv.baseUrl, "/api/user/resetInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { uid: bob.uid },
    });
    assert.equal(denied.status, 403);
    const own = await request(srv.baseUrl, "/api/user/resetInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { uid: alice.uid },
    });
    assert.equal(own.status, 200);
    assert.equal(own.body.user.zoins, 0);
  });

  it("rejects inventory writes without a token (401)", async () => {
    const res = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: jsonHeaders,
      body: { uid: alice.uid, updates: { zoins: 1 } },
    });
    assert.equal(res.status, 401);
  });

  it("ignores identity/privilege/proto fields in inventory updates", async () => {
    const payload = JSON.parse('{"uid":"' + alice.uid + '","updates":{"is_admin":1,"email":"evil@example.com","__proto__":{"polluted":true}}}');
    const res = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: payload,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, ALICE);
    assert.notEqual(res.body.user.is_admin, 1);
    assert.equal(res.body.user.polluted, undefined);
  });

  it("rejects a negative pack count with 400", async () => {
    const res = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { count: -5 },
    });
    assert.equal(res.status, 400);
  });

  it("rejects a non-finite pack count with 400", async () => {
    const res = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { count: "not-a-number" },
    });
    assert.equal(res.status, 400);
  });

  it("rejects claiming packs for another user with 403", async () => {
    const res = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { email: BOB, count: 1 },
    });
    assert.equal(res.status, 403);
  });

  it("allows the caller to claim their own packs", async () => {
    const res = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { count: 1 },
    });
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.remainingPacks, "number");
  });

  it("rejects claim-packs without a token (401)", async () => {
    const res = await request(srv.baseUrl, "/api/claim-packs", { method: "POST", headers: jsonHeaders, body: { count: 1 } });
    assert.equal(res.status, 401);
  });

  it("keeps simulate-purchase admin-only", async () => {
    const denied = await request(srv.baseUrl, "/api/admin/simulate-purchase", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(alice.token) },
      body: { email: ALICE },
    });
    assert.equal(denied.status, 403);
    const allowed = await request(srv.baseUrl, "/api/admin/simulate-purchase", {
      method: "POST",
      headers: { ...jsonHeaders, "x-admin-token": ADMIN_TOKEN },
      body: { email: ALICE },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.success, true);
  });

  // --- C4: KV prototype pollution ---

  for (const ns of ["__proto__", "constructor", "prototype"]) {
    it(`rejects the reserved KV namespace ${ns} with 400`, async () => {
      const get = await request(srv.baseUrl, `/api/kv/${ns}`);
      assert.equal(get.status, 400);
      const post = await request(srv.baseUrl, `/api/kv/${ns}`, {
        method: "POST",
        headers: jsonHeaders,
        body: { polluted: true },
      });
      assert.equal(post.status, 400);
    });
  }

  it("rejects malformed KV namespace names with 400", async () => {
    for (const ns of ["bad%20ns", "bad.ns", "bad%24ns", "a".repeat(65)]) {
      const res = await request(srv.baseUrl, `/api/kv/${ns}`);
      assert.equal(res.status, 400, `namespace ${ns} should be rejected`);
    }
  });

  it("rejects reserved or malformed KV keys with 400", async () => {
    for (const key of ["__proto__", "constructor", "prototype", "bad%20key"]) {
      const res = await request(srv.baseUrl, `/api/kv/testns/${key}`, {
        method: "POST",
        headers: jsonHeaders,
        body: { value: 1 },
      });
      assert.equal(res.status, 400, `key ${key} should be rejected`);
    }
    const viaBody = await request(srv.baseUrl, "/api/kv/testns", {
      method: "POST",
      headers: jsonHeaders,
      body: { key: "__proto__", value: 1 },
    });
    assert.equal(viaBody.status, 400);
  });

  it("does not pollute Object.prototype after a __proto__ attempt", async () => {
    await request(srv.baseUrl, "/api/kv/__proto__", { method: "POST", headers: jsonHeaders, body: { polluted: true } });
    // A fresh namespace inherits from Object.prototype if pollution succeeded.
    const res = await request(srv.baseUrl, "/api/kv/freshns/polluted");
    assert.equal(res.status, 200);
    assert.equal(res.body.value, null);
  });

  it("still serves normal KV reads, writes and deletes", async () => {
    const write = await request(srv.baseUrl, "/api/kv/testns/hello", {
      method: "POST",
      headers: jsonHeaders,
      body: { msg: "hi" },
    });
    assert.equal(write.status, 200);
    const read = await request(srv.baseUrl, "/api/kv/testns/hello");
    assert.deepEqual(read.body.value, { msg: "hi" });
    const del = await request(srv.baseUrl, "/api/kv/testns/hello", { method: "DELETE" });
    assert.equal(del.status, 200);
    const gone = await request(srv.baseUrl, "/api/kv/testns/hello");
    assert.equal(gone.body.value, null);
  });

  it("treats Object.prototype member names as plain KV keys", async () => {
    // "hasOwnProperty" passes main's isKvKey shape check but is inherited from
    // Object.prototype; on the null-prototype bag it must become a plain key.
    const write = await request(srv.baseUrl, "/api/kv/testns/hasOwnProperty", {
      method: "POST",
      headers: jsonHeaders,
      body: { v: 1 },
    });
    assert.equal(write.status, 200);
    const read = await request(srv.baseUrl, "/api/kv/testns");
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.items.hasOwnProperty, { v: 1 });
  });

  // --- H2: Aria session token leak ---

  it("does not return ARIA_SESSION_TOKEN from the Aria RPC", async () => {
    const res = await request(srv.baseUrl, "/api/rpc", {
      method: "POST",
      headers: jsonHeaders,
      body: { fn: "loginUser", args: ["hunter2"] },
    });
    assert.equal(res.status, 200);
    assert.match(String(res.body.token), /^aria-/);
    assert.notEqual(res.body.token, ARIA_SECRET);
    assert.ok(!res.text.includes(ARIA_SECRET));
  });

  // --- End-to-end: the real puckoff client flow still works ---

  it("keeps the puckoff client flow working end to end", async () => {
    const uniqueEmail = (tag) => `puckflow-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const email = uniqueEmail("caller");

    // 1. Register a fresh account and capture the demo Bearer token + uid.
    const reg = await request(srv.baseUrl, "/api/auth/register", {
      method: "POST",
      headers: jsonHeaders,
      body: { email, username: "puckflow" },
    });
    // register answers 201 Created (login answers 200); the client only checks res.ok.
    assert.equal(reg.status, 201);
    assert.match(String(reg.body.token), /^vps-jwt-/);
    const token = reg.body.token;
    const uid = reg.body.user.uid;
    assert.ok(uid, "register must return the puck uid");

    // The login path the client also uses answers 200 for the same identity.
    const login = await request(srv.baseUrl, "/api/auth/login", {
      method: "POST",
      headers: jsonHeaders,
      body: { email, username: "puckflow" },
    });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.uid, uid);

    // 2. Same-user writes and reads, as the client does with its stored token.
    const save = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { uid, updates: { zoins: 321 } },
    });
    assert.equal(save.status, 200);
    assert.equal(save.body.user.zoins, 321);

    const puckUpdate = await request(srv.baseUrl, "/api/user/pucks/update", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { uid, puckId: "puck-1", updates: { xp: 11 } },
    });
    assert.equal(puckUpdate.status, 200);
    assert.equal(puckUpdate.body.user.xp, 11);

    const profile = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(uid)}`, { headers: bearer(token) });
    assert.equal(profile.status, 200);
    assert.equal(profile.body.profile.uid, uid);

    // 3. The same token cannot target another uid/email.
    const victimEmail = uniqueEmail("victim");
    const victimReg = await request(srv.baseUrl, "/api/auth/register", {
      method: "POST",
      headers: jsonHeaders,
      body: { email: victimEmail, username: "victim" },
    });
    assert.equal(victimReg.status, 201);
    const victimUid = victimReg.body.user.uid;

    const crossSave = await request(srv.baseUrl, "/api/user/saveInventory", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { uid: victimUid, updates: { zoins: 999999 } },
    });
    assert.equal(crossSave.status, 403);

    const crossPucks = await request(srv.baseUrl, "/api/user/pucks/update", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { email: victimEmail, updates: { zoins: 1 } },
    });
    assert.equal(crossPucks.status, 403);

    const crossProfile = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(victimUid)}`, { headers: bearer(token) });
    assert.equal(crossProfile.status, 403);

    // 4. Packs: a positive count decrements, never below zero; bad counts are 400.
    const start = profile.body.profile.free_packs;
    assert.equal(typeof start, "number");
    const one = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { count: 1 },
    });
    assert.equal(one.status, 200);
    assert.equal(one.body.remainingPacks, Math.max(0, start - 1));

    const drained = await request(srv.baseUrl, "/api/claim-packs", {
      method: "POST",
      headers: { ...jsonHeaders, ...bearer(token) },
      body: { count: 1e6 },
    });
    assert.equal(drained.status, 200);
    assert.equal(drained.body.remainingPacks, 0);

    for (const count of [-2, "not-a-number", "Infinity"]) {
      const bad = await request(srv.baseUrl, "/api/claim-packs", {
        method: "POST",
        headers: { ...jsonHeaders, ...bearer(token) },
        body: { count },
      });
      assert.equal(bad.status, 400, `count ${count} should be rejected`);
    }

    const after = await request(srv.baseUrl, `/api/user/profile/${encodeURIComponent(uid)}`, { headers: bearer(token) });
    assert.equal(after.status, 200);
    assert.equal(after.body.profile.free_packs, 0);
  });
});
