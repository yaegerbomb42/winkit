import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (queued triage after #772): the server daemon
// mints scope:"admin" sessions (30d, namespace null, epoch-stamped) into
// the shared ~/.winkit/sessions.json and re-validates them against
// auth.json on every request (adminSessionStillValid), so password
// rotation / demotion / deletion revokes them immediately. The apps
// daemon has no admin-auth module, no admin routes, and never mints
// admin sessions — but its authenticate() accepted any scope found in
// sessions.json. A foreign admin record therefore granted unbound
// host-operator authority (isHostOperator: namespace null) on the local
// daemon for its full 30d TTL, immune to rotation/demotion. Fail closed:
// only scope:"workspace" sessions authenticate here, and foreign records
// are rejected WITHOUT revoking them (they belong to the server daemon;
// dropping them on load would erase them from the shared file on save).
const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-foreign-admin-home-"));
process.env.WINKIT_HOME = home;
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const ADMIN_TOKEN = "foreign-admin-token-0123456789abcdef";
const WORKSPACE_TOKEN = "workspace-token-0123456789abcdef";
const UNKNOWN_TOKEN = "unknown-scope-token-0123456789abcd";
const future = Date.now() + 30 * 24 * 60 * 60 * 1000;
fs.writeFileSync(path.join(home, "sessions.json"), JSON.stringify({
  [sha256(ADMIN_TOKEN)]: { scope: "admin", label: "admin", namespace: null, userId: "u1", epoch: 0, createdAt: Date.now(), expiresAt: future },
  [sha256(WORKSPACE_TOKEN)]: { scope: "workspace", label: "local", namespace: null, createdAt: Date.now(), expiresAt: future },
  [sha256(UNKNOWN_TOKEN)]: { scope: "root", label: "planted", namespace: null, createdAt: Date.now(), expiresAt: future },
}), { mode: 0o600 });
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const bearer = (token) => ({ headers: { authorization: "Bearer " + token } });
const cookie = (token) => ({ headers: { cookie: daemon.SESSION_COOKIE + "=" + token } });

test("apps authenticate rejects foreign admin-scope session (bearer and cookie)", () => {
  assert.equal(daemon.authenticate(bearer(ADMIN_TOKEN)), null);
  assert.equal(daemon.authenticate(cookie(ADMIN_TOKEN)), null);
});

test("apps authenticate rejects unknown-scope session records", () => {
  assert.equal(daemon.authenticate(bearer(UNKNOWN_TOKEN)), null);
  assert.equal(daemon.authenticate(cookie(UNKNOWN_TOKEN)), null);
});

test("apps authenticate still accepts workspace sessions and preserves foreign records", () => {
  const auth = daemon.authenticate(bearer(WORKSPACE_TOKEN));
  assert.equal(auth.scope, "workspace");
  assert.equal(daemon.authenticate(cookie(WORKSPACE_TOKEN)).scope, "workspace");
  // Rejection must not revoke/erase the server daemon's admin record
  // from the shared sessions.json.
  const stored = JSON.parse(fs.readFileSync(path.join(home, "sessions.json"), "utf8"));
  assert.equal(stored[sha256(ADMIN_TOKEN)].scope, "admin");
});
