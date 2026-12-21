import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmp } from "./helpers.mjs";

const auth = await import("../src/lib/server/auth.ts");
const http = await import("../src/lib/server/http.ts");
const settings = await import("../src/lib/settings.ts");
const profiles = await import("../src/lib/server/profiles.ts");
const migrateRoute = await import("../src/app/api/providers/migrate-secrets/route.ts");

const withHome = () => {
  process.env.WINKIT_HOME = tmp("winkit-routes-");
  delete process.env.DATABASE_URL;
  delete process.env.WINKIT_REQUIRE_LOGIN;
  return process.env.WINKIT_HOME;
};

test("clientIp only trusts X-Forwarded-For behind a configured proxy", () => {
  const H = (o) => new Headers(o);
  assert.equal(http.clientIp(H({ "x-forwarded-for": "1.1.1.1" }), ""), "direct");
  assert.equal(http.clientIp(H({ "x-forwarded-for": "1.1.1.1" }), "10.0.0.1"), "1.1.1.1");
  // The right-most untrusted hop wins, so a client cannot rotate the spoofable left entry.
  for (const spoof of ["1.1.1.1", "8.8.8.8", "6.6.6.6"]) {
    assert.equal(http.clientIp(H({ "x-forwarded-for": spoof + ", 1.2.3.4, 10.0.0.1" }), "10.0.0.1"), "1.2.3.4", spoof);
  }
  assert.equal(http.clientIp(H({ "x-real-ip": "1.2.3.4" }), "10.0.0.1"), "1.2.3.4");
  // X-Real-IP is a separate single-value header, not the tail of the XFF chain:
  // proxies that append XFF but pass a client-sent X-Real-IP through must not
  // let the client rotate it for a fresh rate-limit bucket.
  for (const spoof of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) {
    assert.equal(
      http.clientIp(H({ "x-forwarded-for": "9.9.9.9, 10.0.0.1", "x-real-ip": spoof }), "10.0.0.1"),
      "9.9.9.9",
      spoof,
    );
  }
});

test("login limiter buckets are bounded, hashed, and fail closed under key flooding", async () => {
  const tag = "hunt32-" + Date.now() + "|";
  // Long keys differing only past any truncation point stay distinct buckets.
  const longA = tag + "a".repeat(5000) + "@example.com";
  const longB = tag + "a".repeat(5000) + "b@example.com";
  for (let i = 0; i < 11; i++) http.loginLimited(longA);
  assert.equal(http.loginLimited(longA), true, "long key A limited");
  assert.equal(http.loginLimited(longB), false, "long key B is its own bucket");

  const victim = tag + "victim@example.com";
  for (let i = 0; i < 11; i++) http.loginLimited(victim);
  assert.equal(http.loginLimited(victim), true, "victim limited before flood");

  // Unauthenticated key flooding (rotating emails) must not grow the map
  // without bound, and must not evict/reset an existing limited bucket.
  const cap = http.LOGIN_ATTEMPT_MAX_BUCKETS;
  assert.ok(Number.isInteger(cap) && cap > 0, "bucket cap exported");
  for (let i = 0; i < cap + 100; i++) http.loginLimited(tag + "flood" + i + "@example.com", 10, 600);
  assert.ok(http.loginAttemptBucketCount() <= cap + 1, "bucket count bounded, got " + http.loginAttemptBucketCount());
  assert.equal(http.loginLimited(victim), true, "flood does not reset the victim bucket");
  // New keys past the cap share one overflow bucket instead of minting fresh ones.
  let overflowLimited = false;
  for (let i = 0; i < 15; i++) overflowLimited = http.loginLimited(tag + "new" + i + "@example.com") || overflowLimited;
  assert.equal(overflowLimited, true, "overflow keys are collectively limited");

  // Expired flood buckets are swept, so normal keys work again afterwards.
  await new Promise((r) => setTimeout(r, 850));
  assert.equal(http.loginLimited(tag + "after@example.com"), false, "post-sweep key admitted");
  assert.ok(http.loginAttemptBucketCount() < cap, "expired buckets swept, got " + http.loginAttemptBucketCount());
  assert.equal(http.loginLimited(victim), true, "victim bucket survives the sweep");
});

test("login is required by default once accounts exist (with the explicit local-dev escape)", async () => {
  withHome();
  const anon = () => new Request("http://localhost/api/providers/profiles");
  let r = await http.resolveOwner(anon());
  assert.equal(r.owner, "local", "bootstrap without accounts stays local");
  const admin = await auth.registerUser("Admin@Example.com", "password123", { role: "admin", bypassSignupGate: true });

  r = await http.resolveOwner(anon());
  assert.ok(r.response, "accounts exist -> 401 by default");
  assert.equal(r.response.status, 401);

  process.env.WINKIT_REQUIRE_LOGIN = "0";
  r = await http.resolveOwner(anon());
  assert.equal(r.owner, "local", "explicit escape hatch");
  delete process.env.WINKIT_REQUIRE_LOGIN;

  const { cookieValue } = await auth.createSession(admin.id);
  r = await http.resolveOwner(new Request("http://localhost/api/providers/profiles", { headers: { cookie: "winkit_auth=" + cookieValue } }));
  assert.equal(r.owner, admin.id);
  assert.equal(r.user.email, "admin@example.com");
});

test("local single-user loopback resolves local owner despite accounts; public/hosted still 401", async () => {
  withHome();
  await auth.registerUser("owner@example.com", "password123", { role: "admin", bypassSignupGate: true });
  const saved = { ...process.env };
  try {
    process.env.NODE_ENV = "production";
    process.env.WINKIT_LOCAL_AUTOPAIR = "1";
    delete process.env.WINKIT_HOSTED; delete process.env.VERCEL; delete process.env.WINKIT_REQUIRE_LOGIN;
    const local = new Request("http://127.0.0.1:3000/api/providers/probe", {
      method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" },
    });
    assert.equal(http.localSingleUserRequest(local), true);
    assert.equal((await http.resolveOwner(local)).owner, "local", "provider persist works locally without sign-in");
    for (const [label, req] of [
      ["public host", new Request("https://winkit.live/api/providers/probe", { method: "POST", headers: { host: "winkit.live", origin: "https://winkit.live" } })],
      ["remote forwarded", new Request("http://127.0.0.1:3000/api/providers/probe", { method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "x-forwarded-for": "203.0.113.9" } })],
      ["cross-site", new Request("http://127.0.0.1:3000/api/providers/probe", { method: "POST", headers: { host: "127.0.0.1:3000", origin: "https://evil.example" } })],
    ]) {
      const r = await http.resolveOwner(req);
      assert.ok(r.response && [401, 403].includes(r.response.status), label);
    }
    process.env.WINKIT_HOSTED = "1";
    assert.equal(http.localSingleUserRequest(local), false, "hosted never bypasses");
    delete process.env.WINKIT_HOSTED;
    process.env.WINKIT_REQUIRE_LOGIN = "1";
    assert.equal(http.localSingleUserRequest(local), false, "explicit login requirement wins");
  } finally {
    for (const k of ["NODE_ENV", "WINKIT_LOCAL_AUTOPAIR", "WINKIT_HOSTED", "VERCEL", "WINKIT_REQUIRE_LOGIN"]) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

test("updateSettings never writes migrated provider keys back to localStorage", () => {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    settings.updateSettings({ apiKey: "sk-live-secret", savedKeys: { anthropic: "sk-live-secret" }, model: "kept-model" });
    const raw = store.get("winkit.settings.v1");
    assert.ok(!raw.includes("sk-live-secret"));
    const parsed = JSON.parse(raw);
    assert.equal(parsed.apiKey, "");
    assert.deepEqual(parsed.savedKeys, {});
    assert.equal(parsed.model, "kept-model");
    assert.equal(settings.stripLegacySecrets({ apiKey: "x", savedKeys: { a: "b" }, model: "m" }).apiKey, "");
  } finally {
    delete globalThis.window;
  }
});

test("migrate-secrets updates the existing profile by providerId instead of duplicating", async () => {
  withHome();
  const post = (key) =>
    migrateRoute.POST(
      new Request("http://localhost/api/providers/migrate-secrets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keys: { anthropic: key }, configs: { anthropic: { model: "claude-x" } } }),
      }),
    );
  const first = await (await post("sk-ant-one")).json();
  assert.equal(first.migrated.length, 1);
  assert.equal(first.stripLocalKeys, true);
  const id = first.migrated[0].profileId;
  assert.equal(profiles.listProfiles("local").length, 1);

  const second = await (await post("sk-ant-two")).json();
  assert.equal(second.migrated[0].profileId, id, "same profile is updated");
  assert.equal(profiles.listProfiles("local").length, 1);
  const stored = profiles.getProfile("local", id);
  assert.ok(stored);
  assert.equal(profiles.getProfileSecret(stored), "sk-ant-two");
});

test("import-provider-keys refuses a corrupt vault.key and never overwrites it", () => {
  const home = tmp("winkit-import-");
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ v: 1, users: [{ id: "usr_admin", email: "admin@example.com", role: "admin" }], sessions: [] }));
  const keyFile = path.join(home, "vault.key");
  const corrupt = Buffer.alloc(16, 7);
  fs.writeFileSync(keyFile, corrupt);
  const r = spawnSync(process.execPath, ["scripts/import-provider-keys.mjs", "--owner", "admin@example.com"], {
    env: { ...process.env, WINKIT_HOME: home, ANTHROPIC_API_KEY: "sk-test-secret" },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /corrupt|refusing/i);
  assert.deepEqual(fs.readFileSync(keyFile), corrupt, "existing key bytes are untouched");
  assert.equal(fs.existsSync(path.join(home, "vault.enc")), false);
});

test("import-provider-keys keeps a valid vault.key and stores the key encrypted", () => {
  const home = tmp("winkit-import-ok-");
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ v: 1, users: [{ id: "usr_admin", email: "admin@example.com", role: "admin" }], sessions: [] }));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(home, "vault.key"), key);
  const r = spawnSync(process.execPath, ["scripts/import-provider-keys.mjs", "--owner", "admin@example.com"], {
    env: { ...process.env, WINKIT_HOME: home, ANTHROPIC_API_KEY: "sk-test-secret" },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(path.join(home, "vault.key")), key);
  assert.equal(fs.existsSync(path.join(home, "vault.enc")), true);
  assert.ok(!r.stdout.includes("sk-test-secret"), "never prints key values");
  assert.match(r.stdout, /anthropic -> profile prof_/);
});

test("authBackend is a singleton per storage kind", () => {
  const saved = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    const file = auth.authBackend();
    assert.equal(file.kind, "file");
    assert.equal(file, auth.authBackend());
    process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/db";
    const pg = auth.authBackend();
    assert.equal(pg.kind, "postgres");
    assert.equal(pg, auth.authBackend(), "Postgres DDL state is reused across logins");
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
});

/* ── cookie parsing ── */

test("parseCookieHeader keeps the raw value when percent-decoding fails", () => {
  assert.deepEqual(auth.parseCookieHeader("a=1; x=%"), { a: "1", x: "%" });
  assert.deepEqual(auth.parseCookieHeader("a=1; b=hello%20world"), { a: "1", b: "hello world" });
  assert.deepEqual(auth.parseCookieHeader("no-equals; c="), { c: "" });
  assert.deepEqual(auth.parseCookieHeader(null), {});
  assert.deepEqual(auth.parseCookieHeader(undefined), {});
});

test("a malformed session cookie resolves to no user instead of throwing", async () => {
  assert.equal(await auth.userFromCookieHeader(`${auth.SESSION_COOKIE}=%`), null);
  assert.equal(await auth.userFromCookieHeader(`${auth.SESSION_COOKIE}=%E0%A4%A`), null);
  assert.equal(await auth.userFromCookieHeader(null), null);
});
