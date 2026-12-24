// Fail-closed store loads: a corrupt extensions/relay/shares file must never
// silently reset to empty — the next write would erase the evidence (relay
// auth records, share revocations, extension scope grants). ENOENT is the
// only "fresh store"; anything else refuses with store_corrupt and the file
// is left byte-for-byte untouched for manual restore/archive.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RelayStore, createRelayRoutes } from "../daemon/platform/relay.mjs";
import { PlatformShareStore } from "../daemon/platform/shares.mjs";
import { ExtensionStore } from "../daemon/platform/extensions.mjs";

const isCorrupt = (e) => e?.code === "store_corrupt";

test("relay: corrupt file refuses read/register/verify and is never overwritten", async () => {
  const dir = tmp("winkit-relay-corrupt-");
  const store = new RelayStore({ dir });
  const alice = store.registerUser("alice@example.com");
  const file = path.join(dir, "relay.json");
  const corrupt = "{not json";
  fs.writeFileSync(file, corrupt);
  assert.throws(() => store.read(), isCorrupt);
  assert.throws(() => store.verify(alice.token), isCorrupt);
  assert.throws(() => store.registerUser("bob@example.com"), isCorrupt);
  assert.throws(() => store.listSessions(alice.userId), isCorrupt);
  assert.equal(fs.readFileSync(file, "utf8"), corrupt, "evidence untouched");
  // Bad shape (valid JSON, wrong types) is corrupt too, not an empty store.
  fs.writeFileSync(file, JSON.stringify({ v: 1, users: "nope", sessions: [] }));
  assert.throws(() => store.read(), isCorrupt);
  fs.writeFileSync(file, JSON.stringify({ v: 1, users: [42], sessions: [] }));
  assert.throws(() => store.read(), isCorrupt);
  // Routes surface 503, never a fake 401/empty success.
  fs.writeFileSync(file, corrupt);
  const routes = createRelayRoutes({ store });
  const res = await routes.handle({ method: "GET", pathname: "/platform/relay/sessions", headers: { authorization: "Bearer " + alice.token } });
  assert.equal(res.status, 503);
  assert.equal(res.body.code, "store_corrupt");
});

test("relay: missing file is a fresh store; symlink is refused", () => {
  const dir = tmp("winkit-relay-fresh-");
  const store = new RelayStore({ dir });
  assert.deepEqual(store.read(), { v: 1, users: [], sessions: [] });
  const target = path.join(dir, "elsewhere.json");
  fs.writeFileSync(target, JSON.stringify({ v: 1, users: [], sessions: [] }));
  fs.symlinkSync(target, path.join(dir, "relay.json"));
  assert.throws(() => store.read(), isCorrupt);
});

test("shares: corrupt file refuses create/list/revoke/resolve, evidence untouched", () => {
  const dir = tmp("winkit-shares-corrupt-");
  const store = new PlatformShareStore({ dir });
  const grant = store.create("u1", { events: [{ type: "x" }] });
  const file = path.join(dir, "shares.json");
  const corrupt = "][";
  fs.writeFileSync(file, corrupt);
  assert.throws(() => store.read(), isCorrupt);
  assert.throws(() => store.create("u1", { events: [] }), isCorrupt);
  assert.throws(() => store.list("u1"), isCorrupt);
  assert.throws(() => store.revoke("u1", grant.id), isCorrupt);
  assert.throws(() => store.resolve(grant.token), isCorrupt);
  assert.equal(fs.readFileSync(file, "utf8"), corrupt);
  fs.writeFileSync(file, JSON.stringify({ v: 1, shares: {} }));
  assert.throws(() => store.read(), isCorrupt);
});

test("extensions: corrupt per-user file refuses read/write paths, evidence untouched", () => {
  const dir = tmp("winkit-ext-corrupt-");
  const store = new ExtensionStore({ dir });
  assert.deepEqual(store.read("u1").entries, {}, "missing file is fresh");
  const file = store.fileFor("u1");
  fs.mkdirSync(dir, { recursive: true });
  const corrupt = "{broken";
  fs.writeFileSync(file, corrupt);
  assert.throws(() => store.read("u1"), isCorrupt);
  assert.throws(() => store.list("u1"), isCorrupt);
  assert.equal(fs.readFileSync(file, "utf8"), corrupt);
  fs.writeFileSync(file, JSON.stringify({ v: 1, entries: [], journal: [] }));
  assert.throws(() => store.read("u1"), isCorrupt);
  fs.writeFileSync(file, JSON.stringify({ v: 1, entries: { x: 42 }, journal: [] }));
  assert.throws(() => store.read("u1"), isCorrupt);
});
