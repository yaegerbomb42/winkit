import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { adminSessionStillValid, adminStatus, adminUserById, authenticateAdmin, seedAdminFromEnv, setupAdmin } from "../daemon/admin-auth.mjs";

// A corrupt/truncated auth.json must never read as "no admin exists":
// that reopens first-run setup and lets the next upsert/seed overwrite
// the file, wiping every user and session. Absent (ENOENT) is the only
// empty store; anything unreadable or misshapen fails closed.
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const ENV = { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_SETUP_TOKEN: "setup-token-123456" };

function corruptHome(contents) {
  const home = tmp("winkit-auth-corrupt-");
  fs.writeFileSync(path.join(home, "auth.json"), contents, { mode: 0o600 });
  return home;
}

test("corrupt auth.json: setup stays closed, writes refuse, file untouched", () => {
  const contents = '{"v":1,"users":[{"id":"usr_admin_x","email":"admin@example.com","role":"admin"';
  const home = corruptHome(contents);
  const status = adminStatus({ home, env: ENV });
  assert.equal(status.storeError, true);
  assert.equal(status.setupRequired, false);
  assert.equal(status.setupAvailable, false);
  assert.throws(
    () => setupAdmin({ home, env: ENV, email: "admin@example.com", password: "correct horse battery", setupToken: "setup-token-123456" }),
    /corrupt/,
  );
  assert.throws(
    () => seedAdminFromEnv({ home, env: { WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "seeded password 1" } }),
    /corrupt/,
  );
  assert.throws(() => authenticateAdmin({ home, email: "admin@example.com", password: "whatever password" }), /corrupt/);
  assert.equal(adminSessionStillValid({ home, id: "usr_admin_x", epoch: 0 }), false, "session check denies, never throws");
  assert.equal(adminUserById({ home, id: "usr_admin_x" }), null);
  assert.equal(fs.readFileSync(path.join(home, "auth.json"), "utf8"), contents, "corrupt store is never overwritten");
});

test("misshapen auth.json fails closed; absent auth.json is first-run empty", () => {
  for (const contents of ['{"users":{}}', '{"users":[],"sessions":"x"}', "[]", '"nope"', ""]) {
    const home = corruptHome(contents);
    assert.equal(adminStatus({ home, env: ENV }).storeError, true, contents);
    assert.throws(() => authenticateAdmin({ home, email: "admin@example.com", password: "whatever password" }), /corrupt/, contents);
  }
  const home = tmp("winkit-auth-absent-");
  const status = adminStatus({ home, env: ENV });
  assert.equal(status.storeError, undefined);
  assert.equal(status.setupRequired, true);
  assert.equal(status.setupAvailable, true);
});

test("seed-admin script refuses a corrupt auth.json instead of wiping it", () => {
  const contents = '{"v":1,"users":[{"id":"usr_1","email":"admin@example.com","role":"admin"';
  const home = corruptHome(contents);
  const script = fileURLToPath(new URL("../scripts/seed-admin.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script], {
    cwd: home,
    env: { ...process.env, WINKIT_HOME: home, DATABASE_URL: "", WINKIT_ADMIN_EMAIL: "admin@example.com", WINKIT_ADMIN_PASSWORD: "seeded password 1" },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /corrupt/);
  assert.equal(fs.readFileSync(path.join(home, "auth.json"), "utf8"), contents);
});
