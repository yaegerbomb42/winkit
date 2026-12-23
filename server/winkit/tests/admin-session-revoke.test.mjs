import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import {
  adminSessionStillValid,
  authenticateAdmin,
  hashAdminPassword,
  seedAdminFromEnv,
} from "../daemon/admin-auth.mjs";

// Admin sessions are 30d host-operator authority. Rotating the admin
// password or demoting the role must revoke them immediately, while a
// no-op re-seed (same credential, e.g. every boot) must not.

const readAuth = (home) => JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
const writeAuth = (home, data) => fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify(data, null, 2), { mode: 0o600 });

test("unit: rotation bumps session epoch, no-op re-seed does not, demotion/deletion invalidate", () => {
  const home = tmp("winkit-admin-revoke-unit-");
  const env = (pw) => ({ WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: pw });

  seedAdminFromEnv({ home, env: env("first password 1") });
  const u1 = authenticateAdmin({ home, email: "admin@example.com", password: "first password 1" });
  assert.ok(u1);
  assert.equal(adminSessionStillValid({ home, id: u1.id, epoch: u1.sessionEpoch }), true);
  // Pre-epoch sessions (minted before this feature) read as epoch 0.
  assert.equal(adminSessionStillValid({ home, id: u1.id, epoch: undefined }), true);

  // Boot-time re-seed with the same credential: no revocation churn.
  seedAdminFromEnv({ home, env: env("first password 1") });
  const hash = readAuth(home).users[0].passwordHash;
  seedAdminFromEnv({ home, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD_HASH: hash } });
  assert.equal(adminSessionStillValid({ home, id: u1.id, epoch: u1.sessionEpoch }), true, "same-credential re-seed keeps sessions");

  // Rotation: old epoch dead, fresh login carries the new epoch.
  seedAdminFromEnv({ home, env: env("second password 2") });
  assert.equal(adminSessionStillValid({ home, id: u1.id, epoch: u1.sessionEpoch }), false, "old session revoked on rotation");
  assert.equal(adminSessionStillValid({ home, id: u1.id, epoch: undefined }), false, "pre-epoch session revoked on rotation");
  assert.equal(authenticateAdmin({ home, email: "admin@example.com", password: "first password 1" }), null);
  const u2 = authenticateAdmin({ home, email: "admin@example.com", password: "second password 2" });
  assert.ok(u2.sessionEpoch > u1.sessionEpoch);
  assert.equal(adminSessionStillValid({ home, id: u2.id, epoch: u2.sessionEpoch }), true);

  // Rotation via a different env hash also revokes.
  seedAdminFromEnv({ home, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD_HASH: hashAdminPassword("third password 3") } });
  assert.equal(adminSessionStillValid({ home, id: u2.id, epoch: u2.sessionEpoch }), false);
  const u3 = authenticateAdmin({ home, email: "admin@example.com", password: "third password 3" });
  assert.equal(adminSessionStillValid({ home, id: u3.id, epoch: u3.sessionEpoch }), true);

  // Demotion kills the session even at the current epoch; so does deletion.
  const demoted = readAuth(home);
  demoted.users[0].role = "user";
  writeAuth(home, demoted);
  assert.equal(adminSessionStillValid({ home, id: u3.id, epoch: u3.sessionEpoch }), false, "demoted admin session invalid");
  assert.equal(authenticateAdmin({ home, email: "admin@example.com", password: "third password 3" }), null);
  writeAuth(home, { v: 1, users: [], sessions: [] });
  assert.equal(adminSessionStillValid({ home, id: u3.id, epoch: u3.sessionEpoch }), false, "deleted admin session invalid");
});

test("unit: seed-admin script is idempotent for same password, revokes on change", () => {
  const home = tmp("winkit-admin-revoke-script-");
  const script = path.join(process.cwd(), "scripts", "seed-admin.mjs");
  const run = (pw) => spawnSync(process.execPath, [script], {
    cwd: home,
    env: { ...process.env, WINKIT_HOME: home, WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: pw, DATABASE_URL: "" },
    encoding: "utf8",
  });
  assert.equal(run("script password 1").status, 0);
  const epoch1 = readAuth(home).users[0].sessionEpoch ?? 0;
  assert.equal(run("script password 1").status, 0);
  assert.equal(readAuth(home).users[0].sessionEpoch ?? 0, epoch1, "same-password re-seed does not revoke");
  assert.equal(run("script password 2").status, 0);
  assert.ok((readAuth(home).users[0].sessionEpoch ?? 0) > epoch1, "password change bumps epoch");
});

test("Next auth.ts mirror: rotation/demotion revoke sessions, daemon rotation kills Next session", async () => {
  const home = tmp("winkit-admin-revoke-next-");
  process.env.WINKIT_HOME = home;
  delete process.env.DATABASE_URL;
  const auth = await import("../src/lib/server/auth.ts");
  const user = await auth.registerUser("admin@example.com", "first password 1", { role: "admin", bypassSignupGate: true });
  const cookieOf = async () => "winkit_auth=" + (await auth.createSession(user.id)).cookieValue;

  const c1 = await cookieOf();
  assert.equal((await auth.userFromCookieHeader(c1))?.id, user.id);

  // Rotation through updateUser revokes the outstanding session.
  await auth.updateUser(user.id, { passwordHash: auth.hashPassword("second password 2") });
  assert.equal(await auth.userFromCookieHeader(c1), null, "rotated-out Next session revoked");
  const c2 = await cookieOf();
  assert.equal((await auth.userFromCookieHeader(c2))?.id, user.id, "fresh Next session works");

  // Rotation through the daemon seed path (shared auth.json) also revokes it.
  seedAdminFromEnv({ home, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "third password 3" } });
  assert.equal(await auth.userFromCookieHeader(c2), null, "daemon rotation revokes Next session via epoch");
  const c3 = await cookieOf();
  assert.equal((await auth.userFromCookieHeader(c3))?.role, "admin");

  // Demotion revokes too; the account then reads back as a plain user.
  await auth.updateUser(user.id, { role: "user" });
  assert.equal(await auth.userFromCookieHeader(c3), null, "demoted Next session revoked");
  const c4 = await cookieOf();
  assert.equal((await auth.userFromCookieHeader(c4))?.role, "user");
  assert.equal(auth.toPublicUser(await auth.findUserByEmail("admin@example.com")).sessionEpoch, undefined);
});

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-admin-revoke-http-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: {
      ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RUNNER: "1",
      WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "first password 1",
      OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

const post = (p, body, headers = {}) => fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
async function login(pw) {
  const res = await post("/admin/login", { email: "admin@example.com", password: pw });
  assert.equal(res.status, 200, await res.clone().text());
  return { cookie: res.headers.get("set-cookie").split(";")[0] };
}

test("HTTP: old admin cookie rejected after rotation and after demotion, fresh login works", async () => {
  const old = await login("first password 1");
  assert.equal((await fetch(BASE + "/admin/me", { headers: old })).status, 200);
  assert.equal((await fetch(BASE + "/admin/providers", { headers: old })).status, 200);

  // Rotate the credential in the shared store (env re-seed / seed script path).
  seedAdminFromEnv({ home: HOME, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "second password 2" } });

  assert.equal((await fetch(BASE + "/admin/me", { headers: old })).status, 401, "rotated-out cookie rejected");
  assert.equal((await fetch(BASE + "/admin/providers", { headers: old })).status, 401, "host-operator surface rejected too");
  const status = await (await fetch(BASE + "/admin/status", { headers: old })).json();
  assert.equal(status.authenticated, false);
  assert.equal((await post("/admin/login", { email: "admin@example.com", password: "first password 1" })).status, 401);

  const fresh = await login("second password 2");
  assert.equal((await fetch(BASE + "/admin/me", { headers: fresh })).status, 200, "fresh login works after rotation");

  // Demotion: the live session dies immediately, not at 30d expiry.
  const data = readAuth(HOME);
  data.users[0].role = "user";
  writeAuth(HOME, data);
  assert.equal((await fetch(BASE + "/admin/me", { headers: fresh })).status, 401, "demoted session rejected");
  assert.equal((await fetch(BASE + "/admin/providers", { headers: fresh })).status, 401);
  assert.equal((await post("/admin/login", { email: "admin@example.com", password: "second password 2" })).status, 401, "demoted account cannot log in as admin");
});
