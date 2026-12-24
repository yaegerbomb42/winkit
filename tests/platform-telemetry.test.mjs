// Platform lane: typed telemetry events, append-only capped/redacted journal,
// user toggle, deterministic replay reconstruction, share links, retention.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import {
  TELEMETRY_EVENT_TYPES,
  appendCapped,
  makeTelemetryEvent,
  reconstructReplay,
  redactTelemetryString,
  sanitizeTelemetryEvent,
  summarizeTelemetry,
} from "../shared/telemetry-events.mjs";
import { TelemetryJournal } from "../daemon/platform/telemetry-journal.mjs";
import { PlatformShareStore } from "../daemon/platform/shares.mjs";

// Concatenated so secret scanners do not flag this fake fixture.
const SECRET = "sk-ant-" + "testtelemetry".repeat(3) + "1234";

function ev(over = {}, t = 1_700_000_000_000) {
  return {
    id: "evt_" + Math.random().toString(16).slice(2, 10),
    ts: t,
    type: "tool.call",
    actor: "agent",
    title: "Bash",
    detail: "ls -la",
    tokens: 10,
    cost: 0.001,
    files: [],
    route: null,
    status: "ok",
    ...over,
  };
}

test("telemetry schema: exact field set, validation, redaction of secrets, frozen result", () => {
  assert.ok(TELEMETRY_EVENT_TYPES.includes("tool.call"));
  assert.ok(TELEMETRY_EVENT_TYPES.includes("approval.resolved"));

  const e = makeTelemetryEvent(ev({ id: "evt_abc123", ts: 1_700_000_000_000, title: "Run " + SECRET, detail: "token " + SECRET + " at /home/alice/x", files: ["/Users/alice/secret.txt"], route: "github" }));
  assert.deepEqual(Object.keys(e).sort(), ["actor", "cost", "detail", "files", "id", "route", "status", "tokens", "ts", "title", "type"].sort());
  assert.equal(e.id, "evt_abc123");
  assert.equal(e.ts, 1_700_000_000_000);
  assert.equal(e.title.includes("sk-ant-"), false);
  assert.equal(e.detail.includes(SECRET), false);
  assert.ok(e.detail.includes("~"));
  assert.ok(e.files[0].startsWith("~"));
  assert.ok(Object.isFrozen(e));
  assert.ok(Object.isFrozen(e.files));

  assert.equal(sanitizeTelemetryEvent({ ...ev({ id: "evt_1" }), type: "not.a.type" }), null);
  assert.equal(sanitizeTelemetryEvent({ ...ev({ id: "evt_1" }), tokens: -5 }), null);
  assert.equal(sanitizeTelemetryEvent({ ...ev({ id: "evt_1" }), cost: Number.NaN }), null);
  assert.equal(sanitizeTelemetryEvent({ ...ev({ id: "evt_1" }), files: "not-an-array" }), null);
  assert.equal(sanitizeTelemetryEvent({ ...ev({ id: "evt_1" }), status: "made-up" }), null);
  // Unknown extra fields are dropped, never stored.
  const cleaned = sanitizeTelemetryEvent({ ...ev({ id: "evt_2" }), secretPayload: "drop me" });
  assert.equal("secretPayload" in cleaned, false);
  assert.throws(() => makeTelemetryEvent(ev({ type: "nope" })), /type/);
  // Ids and ts are generated/validated when omitted.
  const made = makeTelemetryEvent({ type: "message", actor: "user", title: "hi", detail: "" }, { now: () => 1_700_000_000_500, randomBytes: () => Buffer.alloc(8, 0xab) });
  assert.match(made.id, /^evt_[0-9a-f]{16}$/);
  assert.equal(made.ts, 1_700_000_000_500);
});

test("telemetry redaction: common credential shapes and home paths", () => {
  assert.ok(!redactTelemetryString("Authorization: Bearer abcdefghijklmnop1234").includes("abcdefghijklmnop"));
  assert.ok(!redactTelemetryString("ghp_" + "a".repeat(30)).includes("ghp_aaaa"));
  // Built by concatenation so the secret scanner does not flag this fixture.
  const slackToken = "xoxb-" + "1111111111-2222222222-abcdefghij";
  assert.ok(!redactTelemetryString(slackToken).includes("xoxb-1111"));
  assert.ok(!redactTelemetryString("https://user:pass@example.com/repo.git").includes("user:pass"));
  assert.equal(redactTelemetryString("/Users/yaeger/project/file.ts"), "~/project/file.ts");
});

test("appendCapped keeps newest events within count and byte caps", () => {
  const base = Array.from({ length: 5 }, (_, i) => makeTelemetryEvent(ev({ id: "evt_" + i, ts: 1_700_000_000_000 + i })));
  const added = appendCapped(base, makeTelemetryEvent(ev({ id: "evt_5", ts: 1_700_000_000_000 + 5 })), { maxEvents: 3 });
  assert.deepEqual(added.map((e) => e.id), ["evt_3", "evt_4", "evt_5"]);
  const big = makeTelemetryEvent(ev({ id: "evt_big", detail: "x".repeat(600) }));
  const capped = appendCapped([makeTelemetryEvent(ev({ id: "evt_small" })), big], makeTelemetryEvent(ev({ id: "evt_newest" })), { maxEvents: 10, maxBytes: 900 });
  assert.equal(capped.at(-1).id, "evt_newest");
  assert.ok(capped.length <= 2);
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= 900);
  // Original array untouched (immutability).
  assert.equal(base.length, 5);
});

test("replay reconstruction: deterministic, order-insensitive, deduped, totals correct", () => {
  const events = [
    makeTelemetryEvent(ev({ id: "evt_2", ts: 1_000, type: "tool.result", actor: "agent", title: "result", tokens: 5, cost: 0.002, files: ["~/a.ts"], status: "ok" })),
    makeTelemetryEvent(ev({ id: "evt_1", ts: 0, type: "run.started", actor: "user", title: "Start", tokens: 3, cost: null, files: [], status: "running" })),
    makeTelemetryEvent(ev({ id: "evt_3", ts: 2_500, type: "run.finished", actor: "system", title: "Done", tokens: 0, cost: 0.003, files: ["~/a.ts", "~/b.ts"], status: "ok" })),
    // Duplicate id: must be counted and kept once.
    makeTelemetryEvent(ev({ id: "evt_2", ts: 1_000, type: "tool.result", actor: "agent", title: "result duplicate", tokens: 5, cost: 0.002 })),
  ];
  const a = reconstructReplay(events);
  const b = reconstructReplay([...events].reverse());
  assert.deepEqual(a, b, "same events in any order reconstruct identically");
  assert.deepEqual(a.steps.map((s) => s.id), ["evt_1", "evt_2", "evt_3"]);
  assert.deepEqual(a.steps.map((s) => s.offsetMs), [0, 1000, 2500]);
  assert.equal(a.summary.eventCount, 3);
  assert.equal(a.summary.tokens, 8);
  assert.equal(a.summary.costUsd, 0.005);
  assert.deepEqual(a.summary.files, ["~/a.ts", "~/b.ts"]);
  assert.equal(a.integrity.duplicates, 1);
  assert.equal(a.integrity.outOfOrder, true);
  assert.equal(summarizeTelemetry(events).eventCount, 3);
});

test("telemetry journal: append-only capped per user, toggle, replay, isolation, erase, retention", () => {
  const dir = tmp("winkit-telemetry-");
  let clock = 1_700_000_000_000;
  const journal = new TelemetryJournal({ dir, now: () => clock, maxEvents: 4, maxBytes: 64 * 1024, retentionMs: 10_000 });
  const e1 = journal.append("alice", ev({ ts: clock, title: "one" }));
  assert.equal(e1.appended, true);
  clock += 1000;
  journal.append("alice", ev({ ts: clock, title: "two", detail: SECRET }));
  journal.append("alice", ev({ ts: clock + 1, title: "three" }));
  journal.append("alice", ev({ ts: clock + 2, title: "four" }));
  journal.append("alice", ev({ ts: clock + 3, title: "five" }));
  const list = journal.list("alice");
  assert.deepEqual(list.map((e) => e.title), ["two", "three", "four", "five"], "capped to newest 4, append-only order");
  assert.ok(!JSON.stringify(list).includes(SECRET), "journal redacts on write");

  // Per-user isolation: bob's journal is separate.
  assert.deepEqual(journal.list("bob"), []);
  journal.append("bob", ev({ ts: clock, title: "bob's" }));
  assert.equal(journal.list("bob").length, 1);
  assert.equal(journal.list("alice").some((e) => e.title === "bob's"), false);

  // Toggle: disabled appends are skipped honestly, existing events remain.
  const off = journal.setEnabled("alice", false);
  assert.equal(off.enabled, false);
  assert.equal(journal.isEnabled("alice"), false);
  const skipped = journal.append("alice", ev({ ts: clock + 10, title: "should skip" }));
  assert.equal(skipped.appended, false);
  assert.equal(skipped.reason, "disabled");
  assert.equal(journal.list("alice").some((e) => e.title === "should skip"), false);
  assert.equal(journal.isEnabled("bob"), true, "toggle is per-user");
  journal.setEnabled("alice", true);

  // Replay reconstruction from the persisted journal.
  const replay = journal.replay("alice");
  assert.equal(replay.steps.length, 4);
  assert.equal(replay.integrity.duplicates, 0);

  // Retention prune drops events older than the window.
  clock += 20_000;
  const pruned = journal.prune();
  assert.ok(pruned.pruned >= 4);
  assert.deepEqual(journal.list("alice"), []);
  assert.deepEqual(journal.list("bob"), []);
  assert.equal(journal.prune().pruned, 0, "prune is idempotent");

  // Erase removes one user's files only.
  journal.append("alice", ev({ ts: clock, title: "again" }));
  journal.append("bob", ev({ ts: clock, title: "keep" }));
  journal.erase("alice");
  assert.deepEqual(journal.list("alice"), []);
  assert.equal(journal.list("bob").length, 1);
});

test("telemetry journal rejects invalid events and never throws on corrupt lines", () => {
  const dir = tmp("winkit-telemetry-bad-");
  const journal = new TelemetryJournal({ dir, now: () => 5_000_000 });
  assert.throws(() => journal.append("alice", { type: "nope" }), /type/);
  const file = journal.fileFor("alice");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"broken json\n' + JSON.stringify(ev({ id: "evt_ok", ts: 5_000_000 })) + "\nnot json at all\n");
  const list = journal.list("alice");
  assert.deepEqual(list.map((e) => e.id), ["evt_ok"]);
});

test("share links: token hashed at rest, scoped to owner, redacted, expiring, revocable", () => {
  const dir = tmp("winkit-shares-");
  let clock = 1_700_000_000_000;
  const shares = new PlatformShareStore({ dir, now: () => clock, ttlMs: 60_000, maxEvents: 50 });
  const events = [makeTelemetryEvent(ev({ id: "evt_1", ts: clock, title: "build", detail: SECRET, files: ["/Users/alice/x"] }))];
  const made = shares.create("alice", { sessionId: "sess-1", events, ttlMs: 10_000 });
  assert.match(made.token, /^wkt_[A-Za-z0-9_-]{32,}$/);
  assert.equal(made.path, "/platform/shared/" + made.token);
  const raw = fs.readFileSync(path.join(dir, "shares.json"), "utf8");
  assert.ok(!raw.includes(made.token), "raw token is never stored");
  assert.ok(raw.includes("tokenHash"));

  const resolved = shares.resolve(made.token);
  assert.equal(resolved.readOnly, true);
  assert.equal(resolved.shared, true);
  assert.equal(resolved.sessionId, "sess-1");
  assert.deepEqual(resolved.replay.steps.map((s) => s.id), ["evt_1"]);
  assert.ok(!JSON.stringify(resolved).includes(SECRET), "shared replay is redacted");
  assert.ok(!JSON.stringify(resolved).includes("/Users/alice"));

  // Another user cannot list or revoke it.
  assert.deepEqual(shares.list("bob"), []);
  assert.equal(shares.revoke("bob", made.id), false);
  assert.equal(shares.resolve(made.token) !== null, true);
  assert.throws(() => shares.create("", { events }), /user/);

  // Expiry (TTL is clamped to the 1h minimum, so advance past that).
  clock += 2 * 60 * 60 * 1000;
  assert.equal(shares.resolve(made.token), null);

  // Revocation by owner.
  const made2 = shares.create("alice", { sessionId: "sess-2", events });
  assert.equal(shares.list("alice").length, 1, "expired share pruned from listing");
  assert.equal(shares.revoke("alice", made2.id), true);
  assert.equal(shares.resolve(made2.token), null);
  assert.equal(shares.resolve("wkt_" + "z".repeat(43)), null, "uniform null for unknown token");
});

test("telemetry journal: duplicate id refused, corrupt toggle fails closed, bloated file rewritten", () => {
  const dir = tmp("winkit-telemetry-exactlyonce-");
  const j = new TelemetryJournal({ dir, now: () => 1_700_000_000_000 });
  const event = { id: "evt_dup1", ts: 1_700_000_000_000, type: "message", actor: "agent", title: "hi" };
  assert.equal(j.append("alice", event).appended, true);
  const again = j.append("alice", event);
  assert.equal(again.appended, false);
  assert.equal(again.reason, "duplicate");
  assert.equal(j.list("alice").length, 1, "retried append does not duplicate history");

  j.setEnabled("alice", false);
  fs.writeFileSync(j.stateFileFor("alice"), "{corrupt");
  assert.equal(j.isEnabled("alice"), false, "corrupt toggle state fails closed, never silently resumes");

  const dir2 = tmp("winkit-telemetry-bloat-");
  const j2 = new TelemetryJournal({ dir: dir2, now: () => 1_700_000_000_000, maxBytes: 256 * 1024 });
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(j2.fileFor("alice"), "x".repeat(2_000_000) + "\n");
  j2.append("alice", event);
  assert.ok(fs.statSync(j2.fileFor("alice")).size < 256 * 1024, "append rewrites bloated/corrupt file under cap");
  assert.equal(j2.list("alice").length, 1);
});

test("redaction: bare token/auth keys and windows/root homes", () => {
  assert.ok(!redactTelemetryString("token: abcdefghijklmnop").includes("abcdefghijklmnop"));
  assert.ok(!redactTelemetryString("auth=abcdefghijklmnop").includes("abcdefghijklmnop"));
  assert.ok(!redactTelemetryString("C:\\Users\\alice\\proj").includes("alice"));
  assert.ok(!redactTelemetryString("/root/.winkit/vault.enc").includes("/root"));
  assert.equal(redactTelemetryString("tokens used: 5"), "tokens used: 5", "usage counts are not secrets");
});

test("platform share links bounded per user: oldest evicted, other users untouched", () => {
  const dir = tmp("winkit-platform-sharecap-");
  let clock = 1_700_000_000_000;
  const shares = new PlatformShareStore({ dir, now: () => clock, maxSharesPerUser: 3 });
  const events = [makeTelemetryEvent(ev({ id: "evt_cap1", ts: clock }))];
  const grants = [];
  for (let i = 0; i < 5; i++) { clock += 1000; grants.push(shares.create("alice", { events })); }
  const bob = shares.create("bob", { events });
  assert.equal(shares.list("alice").length, 3, "per-user live share cap holds");
  assert.equal(shares.resolve(grants[0].token), null, "oldest share evicted");
  assert.equal(shares.resolve(grants[1].token), null, "second-oldest share evicted");
  assert.ok(shares.resolve(grants[4].token), "newest share live");
  assert.ok(shares.resolve(bob.token), "other user untouched by cap");
  const fallback = new PlatformShareStore({ dir: tmp("winkit-platform-sharecap2-"), now: () => clock, maxSharesPerUser: Number.NaN });
  for (let i = 0; i < 60; i++) fallback.create("alice", { events });
  assert.ok(fallback.list("alice").length <= 50, "NaN cap falls back to default bound");
});
