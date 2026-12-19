// Adversarial bug hunt 2026-12-18 (lane 1): each test reproduces a bug
// found by reading daemon/gateway/routing/context/persistent/capability
// code against its own documented contract. Written failing-first.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RunJournal } from "../daemon/runs/journal.mjs";
import { PresenceTracker, NotificationHub } from "../daemon/runs/continuity.mjs";
import { parsePersistentOutcome, normalizePersistentCheckpoint } from "../shared/persistent-mode.mjs";
import { planAutoInstall } from "../shared/capability-store.mjs";
import { mergeRouteOutcomes, posteriorFor } from "../shared/route-outcomes.mjs";
import { recordUsage, normalizeUsageLedger } from "../daemon/runs/scheduler.mjs";

const notify = await import("../src/lib/runNotify.ts");

// (a) journal-recovery safeJson: tail-seek must equal the full scan even
// when the tail line parses as JSON but is not a valid frame seq. The
// scan (storage.mjs) requires a positive safe-integer seq, strictly
// increasing; tailLastSeq's safeJson only checked typeof === "number".
test("recoverLastSeq equals full scan on float/negative/zero/infinite/decreasing tail seq", () => {
  const dir = tmp("winkit-bughunt-journal-");
  const cases = [
    ["run-float", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":2.5,"t":2}\n', 1],
    ["run-neg", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":-5,"t":2}\n', 1],
    ["run-zero", '{"type":"x","seq":3,"t":1}\n{"type":"x","seq":0,"t":2}\n', 3],
    ["run-inf", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":1e999,"t":2}\n', 1],
    ["run-dec", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":3,"t":2}\n{"type":"x","seq":2,"t":3}\n', 3],
    ["run-dup-tail", '{"type":"x","seq":1,"t":1}\n{"type":"x","seq":2,"t":2}\n{"type":"x","seq":2,"t":3}\n', 2],
  ];
  for (const [id, content, expected] of cases) {
    fs.writeFileSync(path.join(dir, id + ".ndjson"), content);
    const raw = Object.assign(Object.create(RunJournal.prototype), { runId: id, dir });
    assert.equal(raw.readDiskDetailed(Number.MAX_SAFE_INTEGER).lastSeq, expected, id + " full scan");
    assert.equal(raw.recoverLastSeq(), expected, id + " tail seek equals full scan");
  }
});

// (b) double-notification: leave-and-return UI (runNotify) and the
// continuity client must share one canonical dedupe identity per daemon
// event, so the same run finish / approval cannot pop two browser
// notifications with different tags.
test("canonical notify keys align UI decisions with continuity notes", () => {
  assert.equal(typeof notify.canonicalDaemonNotifyKey, "function");
  assert.equal(notify.canonicalDaemonNotifyKey("r1", "completed"), "run:daemon:r1:completed");
  assert.equal(notify.canonicalDaemonNotifyKey("r1", "done"), "run:daemon:r1:completed");
  assert.equal(notify.canonicalDaemonNotifyKey("r1", "cancelled"), "run:daemon:r1:stopped");
  assert.equal(notify.canonicalDaemonNotifyKey("r1", "error"), "run:daemon:r1:error");
  assert.equal(notify.canonicalApprovalNotifyKey("a1"), "approval:a1");
  // The UI decision key for a departed daemon run is already canonical:
  const { decisions } = notify.diffNotify(
    { runs: [{ id: "daemon:r1", label: "x", phase: "running", startedAt: 0 }], approvals: [] },
    { runs: [{ id: "daemon:r1", label: "x", phase: "completed", startedAt: 0 }], approvals: [] },
    { enabled: true, permission: "granted", visible: false, now: 100_000 },
  );
  assert.equal(decisions[0].key, notify.canonicalDaemonNotifyKey("r1", "completed"));
});

test("browser-notification claim is exactly-once across both systems, persisted + capped", () => {
  assert.equal(typeof notify.claimBrowserNotification, "function");
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  assert.equal(notify.claimBrowserNotification("run:daemon:r1:completed", storage), true, "first system claims");
  assert.equal(notify.claimBrowserNotification("run:daemon:r1:completed", storage), false, "second system deduped");
  assert.equal(notify.claimBrowserNotification("approval:a1", storage), true);
  // Corrupt persisted state must not throw or wedge notifications forever.
  store.set(notify.NOTIFY_CLAIMS_KEY, "{not json");
  assert.equal(notify.claimBrowserNotification("approval:a2", storage), true);
});

// Continuity hub: pause/resume legitimately repeat per run (machine
// sleeps twice). Dedupe must suppress consecutive duplicates, not every
// later cycle; finished/approval stay exactly-once.
test("NotificationHub: second pause/resume cycle notifies, consecutive duplicate does not", () => {
  const hub = new NotificationHub({ now: () => 1000 });
  const pub = (kind) => hub.publish({ kind, workspaceId: "ws1", runId: "r1", title: kind });
  assert.ok(pub("run-paused"));
  assert.equal(pub("run-paused"), null, "consecutive duplicate paused deduped");
  assert.ok(pub("run-resumed"));
  assert.ok(pub("run-paused"), "second sleep cycle must notify again");
  assert.ok(pub("run-resumed"), "second wake cycle must notify again");
  assert.ok(pub("run-finished"));
  assert.equal(pub("run-finished"), null, "finished stays exactly-once");
  const appr = () => hub.publish({ kind: "approval-pending", workspaceId: "ws1", runId: "r1", approvalId: "a1", title: "x" });
  assert.ok(appr());
  assert.equal(appr(), null, "approval stays exactly-once");
});

// Presence: machine returns under a NEW deviceId (helper reinstall /
// regenerated id) while the old record is lost. Runs were paused on
// loss; the return must still report `returned` so they resume.
test("PresenceTracker: machine return under new deviceId reports returned", () => {
  let now = 1_000_000;
  const p = new PresenceTracker({ now: () => now, machineTtlMs: 45_000 });
  p.heartbeat({ workspaceId: "ws1", deviceId: "laptop-old", kind: "machine" });
  now += 50_000;
  assert.equal(p.sweep(now).length, 1);
  assert.equal(p.machineState("ws1"), "lost");
  const rec = p.heartbeat({ workspaceId: "ws1", deviceId: "laptop-new", kind: "machine" });
  assert.equal(rec.returned, true, "machine back (new id) must resume paused runs");
  assert.equal(p.machineState("ws1"), "present");
  // A second machine joining while present is not a return.
  const rec2 = p.heartbeat({ workspaceId: "ws1", deviceId: "desktop", kind: "machine" });
  assert.equal(rec2.returned, false);
});

// Persistent outcome: the contract is "end your final message with
// exactly one line". Quoting the marker earlier (plan text, code) must
// not end the run; the LAST anchored marker wins.
test("parsePersistentOutcome: last anchored marker wins, quoted markers ignored", () => {
  const text = [
    "Plan: I will finish with PERSISTENT_STATUS: DONE when verified.",
    "Not done yet; more chains needed.",
    "PERSISTENT_STATUS: CONTINUE",
    "NEXT: run the gate suite",
  ].join("\n");
  const out = parsePersistentOutcome(text);
  assert.equal(out.outcome, "continue");
  assert.equal(out.nextStep, "run the gate suite");
  const done = parsePersistentOutcome("work\nPERSISTENT_STATUS: CONTINUE\nmore work, verified\nPERSISTENT_STATUS: DONE");
  assert.equal(done.outcome, "done");
});

// Persistent checkpoint usage must survive JSON round-trip: Infinity
// serializes to null and restores as 0, silently resetting the budget.
test("normalizePersistentCheckpoint: non-finite usage cannot poison the checkpoint", () => {
  const cp = normalizePersistentCheckpoint({
    persistentId: "p1", state: "running",
    budget: { durationMs: 600_000 },
    usage: { elapsedMs: Infinity, tokens: Infinity, costUsd: Infinity, chains: 2 },
    startedAt: null, updatedAt: null,
  });
  for (const v of [cp.usage.elapsedMs, cp.usage.tokens, cp.usage.costUsd]) {
    assert.ok(Number.isFinite(v), "usage finite, got " + v);
  }
  assert.equal(cp.startedAt, null, "null startedAt stays null, not epoch 0");
  assert.equal(cp.updatedAt, null);
  assert.deepEqual(JSON.parse(JSON.stringify(cp)).usage, cp.usage, "JSON round-trip stable");
});

// Capability store: a dependent must not be planned "install" when its
// dependency is blocked / needs a credential / reference-only — the
// workflow would mount referencing a capability that is not there.
test("planAutoInstall: dependent of a credential-blocked dependency is not installed", () => {
  // pr-loop needs mcp-github (GH_TOKEN not in vault) + code-review.
  const { decisions } = planAutoInstall("open a pull request loop for this change", { vaultNames: [] });
  const byId = new Map(decisions.map((d) => [d.id, d]));
  assert.equal(byId.get("mcp-github")?.action, "needs-credential");
  assert.notEqual(byId.get("pr-loop")?.action, "install",
    "pr-loop must not install while mcp-github is unavailable: " + JSON.stringify(byId.get("pr-loop")));
  // With the credential present, both install (deps first).
  const ok = planAutoInstall("open a pull request loop for this change", { vaultNames: ["GH_TOKEN"] });
  const okById = new Map(ok.decisions.map((d) => [d.id, d]));
  assert.equal(okById.get("mcp-github")?.action, "install");
  assert.equal(okById.get("pr-loop")?.action, "install");
});

// Routing: mergeRouteOutcomes max=0 must mean keep none (slice(-0) is
// slice(0) = keep all — the opposite of the caller's bound).
test("mergeRouteOutcomes: max bound is honored at 0 and negative", () => {
  const rec = { attemptId: "a1", model: "m", outcome: "verified-success", at: 1 };
  assert.equal(mergeRouteOutcomes([], [rec], 0).length, 0);
  assert.equal(mergeRouteOutcomes([], [rec], -5).length, 0);
  assert.equal(mergeRouteOutcomes([], [rec], 1).length, 1);
});

test("posteriorFor: degenerate prior cannot produce NaN competence", () => {
  const p = posteriorFor([], { success: 0, failure: 0 });
  assert.ok(Number.isFinite(p.mean), "mean finite");
  assert.ok(Number.isFinite(p.conservative), "conservative finite");
  assert.ok(p.conservative >= 0.01 && p.conservative <= 0.99);
});

// Scheduler usage ledger: Infinity tokens/cost poison the persisted
// ledger (JSON null on save, 0 on restore — spend silently erased).
test("usage ledger: non-finite usage is rejected, not persisted as Infinity", () => {
  const store = {};
  const day = recordUsage(store, "ws1", Date.now(), { tokens: Infinity, cacheTokens: NaN, costUsd: Infinity });
  assert.ok(Number.isFinite(day.tokens));
  assert.ok(Number.isFinite(day.costUsd));
  assert.equal(day.unknownCostJobs, 1, "non-finite cost counts as unknown, never $0-known");
  const norm = normalizeUsageLedger({ ws1: { "2026-12-18": { tokens: Infinity, cacheTokens: 5, costUsd: Infinity, unknownCostJobs: 0, jobs: 1 } } });
  assert.ok(Number.isFinite(norm.ws1["2026-12-18"].tokens));
  assert.ok(Number.isFinite(norm.ws1["2026-12-18"].costUsd));
});
