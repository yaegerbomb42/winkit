import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { seedAdminFromEnv, setupAdmin } from "../daemon/admin-auth.mjs";

// auth.json has three writers in three processes (daemon admin-auth,
// Next FileAuthBackend, seed-admin script) sharing one file. Unlocked
// read-modify-write loses updates: a session insert landing between a
// seed's load and save is silently wiped (or vice versa). Every writer
// must hold auth.json.lock (O_EXCL) across load->mutate->save, wait a
// bounded time, steal only a provably stale lock, and fail closed on
// timeout — never fall back to an unlocked write.
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const readAuth = (home) => JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
const lockFile = (home) => path.join(home, "auth.json.lock");
const SEED_ENV = { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "seeded password 1" };

function plantLock(home, owner, ageMs = 0) {
  const raw = typeof owner === "string" ? owner : JSON.stringify(owner);
  fs.writeFileSync(lockFile(home), raw, { mode: 0o600 });
  if (ageMs) {
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(lockFile(home), t, t);
  }
  return raw;
}

function withLockEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("fresh lock held by a live process: bounded wait, fail closed, store untouched", () => {
  const home = tmp("winkit-auth-lock-held-");
  seedAdminFromEnv({ home, env: SEED_ENV });
  const before = fs.readFileSync(path.join(home, "auth.json"), "utf8");
  const raw = plantLock(home, { pid: process.pid, hostname: os.hostname(), token: "holder-token", createdAt: new Date().toISOString() });
  const started = Date.now();
  withLockEnv({ WINKIT_AUTH_LOCK_TIMEOUT_MS: 300, WINKIT_AUTH_LOCK_STALE_MS: 60000 }, () => {
    assert.throws(
      () => seedAdminFromEnv({ home, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "rotated password 2" } }),
      /lock/i,
      "contended write must refuse, not write unlocked",
    );
  });
  assert.ok(Date.now() - started >= 250, "waited for the holder instead of failing instantly");
  assert.ok(Date.now() - started < 10000, "wait is bounded");
  assert.equal(fs.readFileSync(path.join(home, "auth.json"), "utf8"), before, "no unlocked overwrite");
  assert.equal(fs.readFileSync(lockFile(home), "utf8"), raw, "live holder's lock is never stolen or removed");
});

test("stale lock from a dead process is stolen; write proceeds and lock is released", () => {
  const home = tmp("winkit-auth-lock-stale-");
  const dead = spawnSync(process.execPath, ["-e", ""]);
  plantLock(home, { pid: dead.pid, hostname: os.hostname(), token: "crashed-holder", createdAt: new Date(Date.now() - 60000).toISOString() }, 60000);
  withLockEnv({ WINKIT_AUTH_LOCK_TIMEOUT_MS: 5000, WINKIT_AUTH_LOCK_STALE_MS: 30000 }, () => {
    const r = seedAdminFromEnv({ home, env: SEED_ENV });
    assert.equal(r.seeded, true);
  });
  assert.equal(readAuth(home).users[0].role, "admin");
  assert.equal(fs.existsSync(lockFile(home)), false, "lock released after write");
});

test("fresh unparseable lock is not stolen (holder may be mid-create)", () => {
  const home = tmp("winkit-auth-lock-garbage-");
  plantLock(home, "");
  withLockEnv({ WINKIT_AUTH_LOCK_TIMEOUT_MS: 300, WINKIT_AUTH_LOCK_STALE_MS: 60000 }, () => {
    assert.throws(() => seedAdminFromEnv({ home, env: SEED_ENV }), /lock/i);
  });
  assert.equal(fs.existsSync(path.join(home, "auth.json")), false, "fail closed: nothing written");
});

test("concurrent seed-admin processes lose no users and do not churn the epoch", async () => {
  const home = tmp("winkit-auth-lock-concurrent-");
  // Pre-existing non-admin user + session: every concurrent writer must preserve them.
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({
    v: 1,
    users: [{ id: "usr_keep", email: "keep@example.com", passwordHash: "scrypt$32768$8$1$AAAA$BBBB", role: "user", tier: "free", computeMode: "local", sessionEpoch: 3, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    sessions: [{ id: "ses_keep", userId: "usr_keep", tokenHash: "abc", expiresAt: "2999-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", epoch: 3 }],
  }, null, 2), { mode: 0o600 });
  const script = fileURLToPath(new URL("../scripts/seed-admin.mjs", import.meta.url));
  const run = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [script], {
      cwd: home,
      env: { ...process.env, WINKIT_HOME: home, DATABASE_URL: "", ...SEED_ENV },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, err }));
  });
  const results = await Promise.all(Array.from({ length: 8 }, run));
  for (const r of results) assert.equal(r.code, 0, r.err);
  const data = readAuth(home);
  assert.equal(data.users.length, 2, "no lost update, no duplicate admin");
  assert.ok(data.users.some((u) => u.id === "usr_keep"), "pre-existing user preserved");
  assert.equal(data.sessions.length, 1, "pre-existing session preserved");
  const admin = data.users.find((u) => u.email === "admin@example.com");
  assert.equal(admin.sessionEpoch ?? 0, 0, "same-credential concurrent seeds must not bump the epoch");
  assert.equal(fs.existsSync(lockFile(home)), false, "lock released");
});

test("setup refuses when an admin already exists and leaves no lock behind", () => {
  const home = tmp("winkit-auth-lock-setup-");
  const env = { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_SETUP_TOKEN: "setup-token-123456" };
  const user = setupAdmin({ home, env, email: "admin@example.com", password: "correct horse battery", setupToken: "setup-token-123456" });
  assert.equal(user.role, "admin");
  assert.equal(fs.existsSync(lockFile(home)), false);
  assert.throws(
    () => setupAdmin({ home, env, email: "admin@example.com", password: "another password 9", setupToken: "setup-token-123456" }),
    /already configured/,
  );
  assert.equal(fs.existsSync(lockFile(home)), false, "refused setup releases the lock");
});

test("apps seed-admin mirror: sessionEpoch sync (no churn on re-seed, bump on rotation)", () => {
  const home = tmp("winkit-auth-lock-apps-seed-");
  const script = fileURLToPath(new URL("../../../apps/winkit/scripts/seed-admin.mjs", import.meta.url));
  const run = (password) => spawnSync(process.execPath, [script], {
    cwd: home,
    env: { ...process.env, WINKIT_HOME: home, DATABASE_URL: "", WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: password },
    encoding: "utf8",
    timeout: 30000,
  });
  let r = run("seeded password 1");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const first = readAuth(home).users[0];
  assert.equal(first.sessionEpoch ?? 0, 0);
  r = run("seeded password 1");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const second = readAuth(home).users[0];
  assert.equal(second.passwordHash, first.passwordHash, "same-credential re-seed keeps the hash");
  assert.equal(second.sessionEpoch ?? 0, 0, "same-credential re-seed keeps the epoch");
  r = run("rotated password 2");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const third = readAuth(home).users[0];
  assert.notEqual(third.passwordHash, first.passwordHash);
  assert.equal(third.sessionEpoch, 1, "rotation bumps the epoch, revoking sessions");
  assert.equal(fs.existsSync(lockFile(home)), false, "lock released");
});

test("every auth.json writer implements the same lock protocol", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const writers = [
    "server/winkit/daemon/admin-auth.mjs",
    "server/winkit/scripts/seed-admin.mjs",
    "apps/winkit/scripts/seed-admin.mjs",
    "server/winkit/src/lib/server/auth.ts",
    "apps/winkit/src/lib/server/auth.ts",
  ];
  for (const rel of writers) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.match(src, /auth\.json\.lock/, `${rel} names the shared lock file`);
    assert.match(src, /"wx"/, `${rel} creates the lock O_EXCL`);
    assert.match(src, /WINKIT_AUTH_LOCK_TIMEOUT_MS/, `${rel} honors the bounded-wait knob`);
    assert.match(src, /WINKIT_AUTH_LOCK_STALE_MS/, `${rel} honors the stale-steal knob`);
  }
  const serverAuth = fs.readFileSync(path.join(root, "server/winkit/src/lib/server/auth.ts"), "utf8");
  const appsAuth = fs.readFileSync(path.join(root, "apps/winkit/src/lib/server/auth.ts"), "utf8");
  assert.equal(appsAuth, serverAuth, "Next auth.ts mirrors stay byte-identical");
});
