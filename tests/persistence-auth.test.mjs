import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const auth = await import("../src/lib/server/auth.ts");
const compute = await import("../src/lib/server/compute.ts");

test("ring buffer reports when history fell out", () => {
  const rb = new daemon.RingBuffer(3);
  for (let i = 1; i <= 5; i++) rb.push({ seq: i });
  assert.deepEqual(rb.since(3).map((x) => x.seq), [4, 5]);
  assert.equal(rb.since(1), null);
  assert.deepEqual(rb.since(5), []);
});

test("run journal persists NDJSON and replays from ring or disk without gaps", () => {
  const dir = tmp("winkit-runs-");
  const j = new daemon.RunJournal("run-1", { dir, capacity: 4 });
  for (let i = 0; i < 10; i++) j.append({ type: "winkit", event: "n", i });
  const lines = fs.readFileSync(path.join(dir, "run-1.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // after=2 is outside the 4-frame ring, so replay comes from disk, then live frames follow.
  const got = [];
  let ended = false;
  const unsub = j.replay(2, (f) => got.push(f.seq), () => { ended = true; });
  assert.deepEqual(got, [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(ended, false);
  j.append({ type: "winkit", event: "live" });
  assert.equal(got.at(-1), 11);
  // recent replay from ring
  const recent = [];
  j.replay(9, (f) => recent.push(f.seq), () => {});
  assert.deepEqual(recent, [10, 11]);
  j.finish("completed");
  assert.equal(ended, true);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-1.meta.json"), "utf8"));
  assert.equal(meta.status, "completed");
  assert.equal(meta.lastSeq, 12); // 11 appends + run:finished frame
  unsub();

  // journal from a "previous process": disk-only replay ends immediately
  const disk = [];
  let diskEnded = false;
  const old = Object.create(daemon.RunJournal.prototype);
  Object.assign(old, { runId: "run-1", dir, ring: new daemon.RingBuffer(), seq: 12, listeners: new Set(), meta });
  old.replay(8, (f) => disk.push(f.seq), () => { diskEnded = true; });
  assert.deepEqual(disk, [9, 10, 11, 12]);
  assert.equal(diskEnded, true);
});

test("retention prunes finished journals and finalizes stale running ones by age/PID", () => {
  const dir = tmp("winkit-prune-");
  const oldDone = new daemon.RunJournal("old-done", { dir });
  oldDone.append({ a: 1 });
  oldDone.finish("completed");
  const oldRunning = new daemon.RunJournal("old-running", { dir });
  oldRunning.append({ a: 1 });
  const liveRunning = new daemon.RunJournal("live-running", { dir });
  liveRunning.append({ a: 1 });
  const fresh = new daemon.RunJournal("fresh", { dir });
  fresh.finish("error");
  const past = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
  for (const id of ["old-done", "old-running", "live-running"]) {
    const f = path.join(dir, id + ".meta.json");
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    m.endedAt = past;
    m.startedAt = past;
    fs.writeFileSync(f, JSON.stringify(m));
  }
  // A running journal whose PID is alive is kept even when old.
  const liveFile = path.join(dir, "live-running.meta.json");
  fs.writeFileSync(liveFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(liveFile, "utf8")), pid: process.pid }));
  daemon.runJournals.set("old-running", oldRunning);
  assert.equal(daemon.pruneRunJournals({ dir }), 2, "old finished + stale running are removed");
  assert.equal(fs.existsSync(path.join(dir, "old-done.ndjson")), false);
  assert.equal(fs.existsSync(path.join(dir, "old-running.meta.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "live-running.meta.json")), true);
  assert.equal(JSON.parse(fs.readFileSync(liveFile, "utf8")).status, "running");
  assert.equal(fs.existsSync(path.join(dir, "fresh.meta.json")), true);
  assert.equal(daemon.runJournals.has("old-running"), false, "stale running journal released from memory");
});

test("finished journals are deleted from memory but stay replayable from disk", () => {
  const dir = tmp("winkit-release-");
  const j = new daemon.RunJournal("release-me", { dir });
  j.append({ type: "winkit", event: "hello" });
  daemon.runJournals.set("release-me", j);
  assert.equal(daemon.releaseFinishedJournals(), 0, "running journals are kept");
  j.finish("completed");
  assert.equal(daemon.releaseFinishedJournals(), 1);
  assert.equal(daemon.runJournals.has("release-me"), false);
  const got = [];
  j.replay(0, (f) => got.push(f.seq), () => {});
  assert.deepEqual(got, [1, 2], "the finished object can still drain its listeners/disk history");
});

test("ring buffer strips oversized images while the NDJSON journal keeps them", () => {
  const dir = tmp("winkit-ring-");
  const j = new daemon.RunJournal("img-run", { dir });
  const data = "A".repeat(daemon.RING_IMAGE_MAX_CHARS + 100);
  j.append({
    type: "user",
    message: {
      content: [
        { type: "tool_result", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] },
        { type: "image_url", image_url: { url: "data:image/png;base64," + data } },
      ],
    },
  });
  const ringed = JSON.stringify(j.ring.items[0]);
  assert.ok(!ringed.includes(data), "ring no longer holds the full payload");
  assert.match(ringed, /"type":"blob"/);
  assert.match(ringed, /"sha256":"[0-9a-f]{16}"/);
  const disk = j.readDisk(0);
  assert.equal(disk[0].message.content[0].content[0].source.data, data, "disk journal is lossless");
});

test("IndexedDB connection is reused and reopened after a versionchange", async () => {
  const storage = await import("../src/lib/storage.ts");
  let opens = 0;
  const db = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const t = { objectStore: () => ({ put: () => ({}) }), oncomplete: null, onerror: null, onabort: null };
      queueMicrotask(() => t.oncomplete && t.oncomplete());
      return t;
    },
    close() {
      if (this.onclose) this.onclose();
    },
    onversionchange: null,
    onclose: null,
  };
  globalThis.indexedDB = {
    open() {
      opens++;
      const req = {};
      Object.defineProperty(req, "result", { get: () => db });
      queueMicrotask(() => req.onsuccess && req.onsuccess());
      return req;
    },
  };
  try {
    const s = (id) => ({ id, title: id, workspaceId: "default", claudeSessionId: null, providerProfileId: null, createdAt: "", updatedAt: "", archivedAt: null });
    await storage.localStore.putSession(s("a"));
    await storage.localStore.putSession(s("b"));
    assert.equal(opens, 1, "one shared connection");
    db.onversionchange();
    await storage.localStore.putSession(s("c"));
    assert.equal(opens, 2, "reopened after another tab upgraded the schema");
    await storage.closeLocalDb();
    await storage.localStore.putSession(s("d"));
    assert.equal(opens, 3, "explicit close drops the cached connection");
  } finally {
    delete globalThis.indexedDB;
  }
});

test("scrypt hashing verifies and rejects", () => {
  const h = auth.hashPassword("correct horse battery");
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(auth.verifyPassword("correct horse battery", h), true);
  assert.equal(auth.verifyPassword("wrong", h), false);
  assert.equal(auth.verifyPassword("x", "garbage"), false);
});

test("session cookies are signed and tamper-proof", async () => {
  process.env.WINKIT_HOME = tmp("winkit-auth-");
  delete process.env.DATABASE_URL;
  const signed = auth.signSessionToken("abc123");
  assert.equal(auth.unsignSessionToken(signed), "abc123");
  assert.equal(auth.unsignSessionToken("abc124" + signed.slice(6)), null);
  assert.equal(auth.unsignSessionToken("abc123.AAAA"), null);
  const header = auth.sessionCookieHeader(signed, { secure: false });
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);

  process.env.ALLOW_SIGNUP = "";
  await assert.rejects(() => auth.registerUser("u@example.com", "password123"), /disabled/);
  const admin = await auth.registerUser("Admin@Example.com", "password123", { role: "admin", tier: "paid", bypassSignupGate: true });
  assert.equal(admin.email, "admin@example.com");
  assert.equal((await auth.authenticateUser("admin@example.com", "password123")).id, admin.id);
  assert.equal(await auth.authenticateUser("admin@example.com", "nope"), null);
  const { cookieValue } = await auth.createSession(admin.id);
  const user = await auth.userFromCookieHeader("winkit_auth=" + cookieValue);
  assert.equal(user.id, admin.id);
  assert.equal(await auth.userFromCookieHeader("winkit_auth=" + cookieValue + "x"), null);
  await auth.destroySession("winkit_auth=" + cookieValue);
  assert.equal(await auth.userFromCookieHeader("winkit_auth=" + cookieValue), null);
  assert.equal(fs.statSync(path.join(process.env.WINKIT_HOME, "auth.json")).mode & 0o777, 0o600);

  process.env.ALLOW_SIGNUP = "true";
  const free = await auth.registerUser("free@example.com", "password123");
  assert.equal(free.tier, "free");
  assert.equal(auth.canUseVps(free), false);
  assert.equal(auth.canUseVps(admin), true);
  assert.equal(auth.canUseVps({ role: "user", tier: "paid" }), false, "paid tier no longer grants hosted compute");
  assert.equal(auth.canUseVps(null), false);

  // paid/VPS routing decisions
  delete process.env.WINKIT_VPS_TOKEN;
  assert.equal(compute.decideComputeMode(admin, "vps").mode, "local");
  process.env.WINKIT_VPS_TOKEN = "test-token";
  process.env.WINKIT_VPS_URL = "https://vps.example.com";
  assert.equal(compute.decideComputeMode(admin, "vps").mode, "vps");
  assert.equal(compute.decideComputeMode(free, "vps").allowed, false);
  assert.match(compute.decideComputeMode(free, "vps").reason, /admin-only/);
  assert.equal(compute.decideComputeMode({ ...free, tier: "paid", computeMode: "vps" }).mode, "local", "paid non-admin defaults to local BYO compute");
  assert.equal(compute.decideComputeMode({ ...free, computeMode: "vps" }).allowed, false, "stale vps preference is not honored for non-admin");
  assert.equal(compute.decideComputeMode(null, "vps").mode, "local");
  delete process.env.WINKIT_VPS_URL;
  assert.equal(compute.vpsConfig().url, "");
  assert.equal(compute.vpsConfig().configured, false, "hosted VPS is unconfigured without WINKIT_VPS_URL");
  assert.equal(compute.decideComputeMode(admin, "vps").mode, "local");
  process.env.WINKIT_VPS_URL = "https://vps.example.com/";
  assert.equal(compute.vpsConfig().url, "https://vps.example.com");
  assert.equal(compute.vpsConfig().configured, true);
  process.env.WINKIT_VPS_MAX_SLOTS_PER_USER = "1";
  assert.equal(compute.acquireVpsSlot(admin.id, "default").ok, true);
  assert.equal(compute.acquireVpsSlot(admin.id, "default").ok, true);
  assert.equal(compute.acquireVpsSlot(admin.id, "second").ok, false);
  assert.equal(compute.releaseVpsSlot(admin.id), 1);

  // /api/compute/mode: adminOnly flag + non-admin pinned to local.
  const modeRoute = await import("../src/app/api/compute/mode/route.ts");
  const freeSession = await auth.createSession(free.id);
  const freeReq = new Request("http://localhost/api/compute/mode", { headers: { cookie: "winkit_auth=" + freeSession.cookieValue } });
  const freeMode = await (await modeRoute.GET(freeReq)).json();
  assert.equal(freeMode.adminOnly, true);
  assert.equal(freeMode.mode, "local");
  assert.equal(freeMode.preferred, "local", "non-admin preferred mode is local");
  assert.equal(freeMode.vpsAllowed, false);
  assert.equal(freeMode.hostedSlots, undefined, "hosted status is not exposed to non-admin");
  const freePost = await modeRoute.POST(new Request("http://localhost/api/compute/mode", {
    method: "POST",
    headers: { cookie: "winkit_auth=" + freeSession.cookieValue, "content-type": "application/json" },
    body: JSON.stringify({ mode: "vps" }),
  }));
  assert.equal(freePost.status, 403);
  assert.equal((await freePost.json()).code, "hosted_admin_only");
  const anonMode = await (await modeRoute.GET(new Request("http://localhost/api/compute/mode"))).json();
  assert.equal(anonMode.adminOnly, true);
  assert.equal(anonMode.mode, "local");
});

test("retention prunes orphan journals, corrupt-meta pairs, checkpoints and temp leftovers; fresh orphans kept", () => {
  const dir = tmp("winkit-orphan-prune-");
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  const write = (name, body = "x", when = null) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, body);
    if (when) fs.utimesSync(f, when, when);
    return f;
  };
  // Orphan NDJSON: meta never landed (crash/persist failure). Old = past
  // retention, must not accumulate forever; fresh may be an in-flight run
  // whose meta write lags, must be kept.
  write("orphan-old.ndjson", '{"seq":1}\n', old);
  write("orphan-fresh.ndjson", '{"seq":1}\n');
  // Corrupt meta: loadRunMeta returns null, so the pair was previously
  // immortal. Same retention rule by mtime; fresh pair kept.
  write("corrupt-old.meta.json", "{not json", old);
  write("corrupt-old.ndjson", '{"seq":1}\n', old);
  write("corrupt-fresh.meta.json", "{not json");
  write("corrupt-fresh.ndjson", '{"seq":1}\n');
  // Orphan checkpoints and atomic-write temp leftovers (both naming schemes).
  write("orphan-old.checkpoint-1.json", "{}", old);
  write("orphan-fresh.checkpoint-1.json", "{}");
  write(".tmp-1234-deadbeef", "partial", old);
  write("gone-temp.meta.json.1234.tmp", "partial", old);
  write(".tmp-1234-freshcafe", "partial");
  // Normal recent finished run + its old checkpoint: meta exists, all kept.
  const keep = new daemon.RunJournal("keep-me", { dir });
  keep.append({ a: 1 });
  keep.finish("completed");
  write("keep-me.checkpoint-1.json", "{}", old);
  // Normal old finished run: pruned together with its checkpoint.
  const gone = new daemon.RunJournal("gone-me", { dir });
  gone.append({ a: 1 });
  gone.finish("completed");
  const past = old.toISOString();
  const mf = path.join(dir, "gone-me.meta.json");
  const m = JSON.parse(fs.readFileSync(mf, "utf8"));
  m.endedAt = past;
  m.startedAt = past;
  fs.writeFileSync(mf, JSON.stringify(m));
  write("gone-me.checkpoint-1.json", "{}", old);
  // Unknown files are never touched, however old.
  write("README-keep.txt", "hi", old);

  const removed = daemon.pruneRunJournals({ dir });
  const exists = (name) => fs.existsSync(path.join(dir, name));
  assert.equal(exists("orphan-old.ndjson"), false, "old orphan journal pruned");
  assert.equal(exists("orphan-fresh.ndjson"), true, "fresh orphan journal kept (meta may lag)");
  assert.equal(exists("corrupt-old.meta.json"), false, "old corrupt meta pruned");
  assert.equal(exists("corrupt-old.ndjson"), false, "old corrupt-meta journal pruned");
  assert.equal(exists("corrupt-fresh.meta.json"), true, "fresh corrupt meta kept");
  assert.equal(exists("corrupt-fresh.ndjson"), true, "fresh corrupt-meta journal kept");
  assert.equal(exists("orphan-old.checkpoint-1.json"), false, "old orphan checkpoint pruned");
  assert.equal(exists("orphan-fresh.checkpoint-1.json"), true, "fresh orphan checkpoint kept");
  assert.equal(exists(".tmp-1234-deadbeef"), false, "old atomic temp pruned");
  assert.equal(exists("gone-temp.meta.json.1234.tmp"), false, "old monolith temp pruned");
  assert.equal(exists(".tmp-1234-freshcafe"), true, "fresh atomic temp kept (write may be in flight)");
  assert.equal(exists("keep-me.meta.json"), true);
  assert.equal(exists("keep-me.ndjson"), true);
  assert.equal(exists("keep-me.checkpoint-1.json"), true, "checkpoint of a retained run kept");
  assert.equal(exists("gone-me.meta.json"), false);
  assert.equal(exists("gone-me.ndjson"), false);
  assert.equal(exists("gone-me.checkpoint-1.json"), false, "checkpoint pruned with its run");
  assert.equal(exists("README-keep.txt"), true, "unknown files untouched");
  assert.equal(removed, 3, "gone-me + orphan-old + corrupt-old counted as removed runs");
});
