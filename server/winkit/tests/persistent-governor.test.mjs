import { test } from "node:test";
import assert from "node:assert/strict";
import { PersistentGovernor, normalizeBudget, MAX_DURATION_MS } from "../shared/persistent-governor.mjs";

/** Accelerated clock: tests move time explicitly, no real waiting. */
function harness(opts = {}) {
  let t = 1_000_000;
  const journal = [];
  const checkpoints = [];
  const gov = new PersistentGovernor({
    budget: { durationMs: 60_000 },
    now: () => t,
    journal: (e) => journal.push(e),
    onCheckpoint: async (reason) => { checkpoints.push(reason); },
    ...opts,
  });
  return { gov, journal, checkpoints, advance: (ms) => { t += ms; }, now: () => t };
}

test("budget spec: exactly one of durationMs/untilDone, 24h cap, positive ceilings", () => {
  assert.deepEqual(normalizeBudget({ untilDone: true }), { durationMs: null, untilDone: true, tokenCeiling: null, costCeiling: null });
  assert.equal(normalizeBudget({ durationMs: 600_000, tokenCeiling: 10, costCeiling: 1.5 }).durationMs, 600_000);
  assert.throws(() => normalizeBudget({}), /exactly one/);
  assert.throws(() => normalizeBudget({ durationMs: 1000, untilDone: true }), /exactly one/);
  assert.throws(() => normalizeBudget({ durationMs: MAX_DURATION_MS + 1 }), /24h/);
  assert.throws(() => normalizeBudget({ untilDone: true, tokenCeiling: 0 }), /tokenCeiling/);
  assert.throws(() => normalizeBudget({ untilDone: true, costCeiling: -1 }), /costCeiling/);
});

test("time cutoff is exact: runs at durationMs-1, checkpoint-then-stop at durationMs", async () => {
  const { gov, advance, checkpoints, journal } = harness();
  gov.start();
  advance(59_999);
  gov.recordProgress("step");
  assert.equal(gov.tick().action, "continue");
  assert.equal(gov.state, "running");
  advance(1); // exactly at the ceiling
  const tick = gov.tick();
  assert.equal(tick.action, "stop");
  assert.equal(tick.reason, "budget-time");
  await gov.settled();
  assert.equal(gov.state, "stopped");
  assert.deepEqual(checkpoints, ["budget-time"]); // checkpoint ran before stopped
  assert.ok(journal.some((e) => e.type === "governor.budget-exhausted" && e.ceiling === "time"));
  assert.equal(gov.checkAction({ name: "Read" }).decision, "blocked");
});

test("token and cost ceilings cut off exactly at the ceiling, not before", async () => {
  const { gov, checkpoints } = harness({ budget: { untilDone: true, tokenCeiling: 1000, costCeiling: 2 } });
  gov.start();
  gov.recordUsage({ tokens: 999, cost: 1.99 });
  assert.equal(gov.state, "running");
  assert.equal(gov.remaining().tokensRemaining, 1);
  gov.recordUsage({ tokens: 1 }); // lands exactly on 1000
  await gov.settled();
  assert.equal(gov.state, "stopped");
  assert.deepEqual(checkpoints, ["budget-tokens"]);

  const cost = harness({ budget: { untilDone: true, costCeiling: 0.5 } });
  cost.gov.start();
  cost.gov.recordUsage({ cost: 0.49 });
  assert.equal(cost.gov.state, "running");
  cost.gov.recordUsage({ cost: 0.01 });
  await cost.gov.settled();
  assert.equal(cost.gov.stopReason, "budget-cost");
});

test("budget stop drains in-flight writes before checkpointing (never mid-write)", async () => {
  const order = [];
  const { gov, advance } = harness({ onCheckpoint: async () => { order.push("checkpoint"); } });
  gov.start();
  let releaseWrite;
  const write = gov.guardWrite(() => new Promise((res) => { releaseWrite = () => { order.push("write-done"); res("ok"); }; }));
  advance(60_000);
  assert.equal(gov.tick().action, "stop");
  assert.equal(gov.state, "stopping");
  assert.equal(gov.checkAction({ name: "Write", input: { path: "/x" } }).decision, "blocked"); // no new work
  await Promise.resolve();
  assert.deepEqual(order, []); // checkpoint has NOT run mid-write
  releaseWrite();
  assert.equal(await write, "ok");
  await gov.settled();
  assert.deepEqual(order, ["write-done", "checkpoint"]);
  assert.equal(gov.state, "stopped");
});

test("stall -> replan signals, repeated stall -> escalate/pause with report; progress resets", () => {
  const { gov, advance, journal } = harness({ budget: { untilDone: true }, stall: { windowMs: 10_000, maxStalls: 2 } });
  gov.start();
  advance(9_999);
  assert.equal(gov.tick().action, "continue");
  advance(1); // full window, no progress
  assert.deepEqual([gov.tick().action, gov.state], ["replan", "running"]);
  advance(10_000);
  assert.equal(gov.tick().action, "replan");
  advance(10_000); // third consecutive stall exceeds maxStalls=2
  const tick = gov.tick();
  assert.equal(tick.action, "escalate");
  assert.equal(gov.state, "paused");
  assert.equal(gov.pauseReason, "stall-escalation");
  assert.match(tick.report, /stalled 3 consecutive windows/);
  assert.equal(journal.filter((e) => e.type === "governor.stall-replan").length, 2);
  assert.ok(journal.some((e) => e.type === "governor.escalated"));

  // Progress after a replan clears the streak: no escalation.
  const h2 = harness({ budget: { untilDone: true }, stall: { windowMs: 10_000, maxStalls: 1 } });
  h2.gov.start();
  h2.advance(10_000);
  assert.equal(h2.gov.tick().action, "replan");
  h2.gov.recordProgress("tests-passed");
  h2.advance(9_999);
  assert.equal(h2.gov.tick().action, "continue");
  assert.equal(h2.gov.consecutiveStalls, 0);
});

test("approval gate only for destructive/external; read/write/execute pass autonomously", () => {
  const { gov, journal } = harness({ territory: { paths: ["/work/proj"] }, cwd: "/work/proj" });
  gov.start();
  assert.equal(gov.checkAction({ name: "Read", input: { path: "/work/proj/a.txt" } }).decision, "allow");
  assert.equal(gov.checkAction({ name: "Write", input: { path: "/work/proj/b.txt" } }).decision, "allow");
  assert.equal(gov.checkAction({ name: "Bash", input: { command: "npm test" } }).decision, "allow");
  const destructive = gov.checkAction({ name: "Bash", input: { command: "rm -rf build" } });
  assert.equal(destructive.decision, "approval-required");
  assert.equal(destructive.risk, "destructive_or_external");
  assert.equal(gov.checkAction({ name: "send_email", input: {} }).decision, "approval-required");
  assert.equal(gov.checkAction({ name: "Bash", input: { command: "git push --force origin main" } }).decision, "approval-required");
  assert.equal(gov.state, "running"); // gating does not pause the run
  // After user approval the same action passes.
  assert.equal(gov.checkAction({ name: "Bash", input: { command: "rm -rf build" } }, { approved: true }).decision, "allow");
  assert.equal(journal.filter((e) => e.type === "governor.approval-required").length, 3);
});

test("scope guard: path/origin outside declared territory pauses + flags; traversal caught", () => {
  const { gov, journal } = harness({
    territory: { paths: ["/work/proj"], origins: ["https://example.com"] },
    cwd: "/work/proj",
  });
  gov.start();
  assert.equal(gov.checkAction({ name: "Write", input: { path: "src/ok.txt" } }).decision, "allow");
  assert.equal(gov.checkAction({ name: "fetch_url", input: { url: "https://example.com/page" } }).decision, "allow");
  const escape = gov.checkAction({ name: "Write", input: { path: "../outside.txt" } });
  assert.equal(escape.decision, "paused-scope");
  assert.equal(escape.violation.resolved, "/work/outside.txt");
  assert.equal(gov.state, "paused");
  assert.equal(gov.pauseReason, "scope-violation");
  assert.ok(journal.some((e) => e.type === "governor.scope-violation"));
  gov.resume();
  const badOrigin = gov.checkAction({ name: "fetch_url", input: { url: "https://evil.example.net/x" } });
  assert.equal(badOrigin.decision, "paused-scope");
  assert.equal(badOrigin.violation.kind, "origin");
  // Prefix trick: /work/proj-evil is not inside /work/proj.
  gov.resume();
  assert.equal(gov.checkAction({ name: "Read", input: { path: "/work/proj-evil/secret" } }).decision, "paused-scope");
});

test("kill switch is immediate + journaled, blocks actions, checkpoint after drain", async () => {
  const { gov, journal, checkpoints } = harness();
  gov.start();
  let releaseWrite;
  const write = gov.guardWrite(() => new Promise((res) => { releaseWrite = () => res("done"); }));
  const snap = gov.kill("user pressed stop");
  assert.equal(snap.state, "killed"); // synchronous, write still in flight
  assert.equal(gov.checkAction({ name: "Read" }).decision, "blocked");
  assert.ok(journal.some((e) => e.type === "governor.killed" && e.reason === "user pressed stop"));
  releaseWrite();
  assert.equal(await write, "done");
  await gov.settled();
  assert.deepEqual(checkpoints, ["killed:user pressed stop"]);
  assert.equal(gov.state, "killed");
});

test("pause/resume: paused time counts against neither budget nor stall window", async () => {
  const { gov, advance, journal } = harness({ stall: { windowMs: 10_000, maxStalls: 0 } });
  gov.start();
  advance(30_000);
  gov.recordProgress("halfway");
  gov.pause("user");
  advance(3_600_000); // an hour paused
  assert.equal(gov.elapsedMs(), 30_000);
  assert.equal(gov.tick().action, "none");
  gov.resume();
  assert.ok(journal.some((e) => e.type === "governor.paused"));
  assert.ok(journal.some((e) => e.type === "governor.resumed" && e.pausedForMs === 3_600_000));
  advance(9_999); // stall window restarted at resume
  assert.equal(gov.tick().action, "continue");
  gov.recordProgress("more");
  advance(20_001); // 30s + 9.999s + 20.001s = exactly 60s active
  assert.equal(gov.tick().action, "stop");
  await gov.settled();
  assert.equal(gov.stopReason, "budget-time");
});

test("80% budget warning fires once per ceiling; report summarizes usage", () => {
  const { gov, journal } = harness({ budget: { untilDone: true, tokenCeiling: 100 } });
  gov.start();
  gov.recordUsage({ tokens: 79 });
  assert.equal(journal.filter((e) => e.type === "governor.budget-warning").length, 0);
  gov.recordUsage({ tokens: 1 });
  gov.recordUsage({ tokens: 5 });
  assert.equal(journal.filter((e) => e.type === "governor.budget-warning").length, 1);
  assert.match(gov.report(), /tokens 85 \/ 100/);
});

test("step58: canonical costCeilingUsd is honored, conflicting spellings rejected", async () => {
  assert.equal(normalizeBudget({ durationMs: 60_000, costCeilingUsd: 5 }).costCeiling, 5);
  assert.equal(normalizeBudget({ durationMs: 60_000, costCeiling: 5, costCeilingUsd: 5 }).costCeiling, 5);
  assert.throws(() => normalizeBudget({ durationMs: 60_000, costCeiling: 5, costCeilingUsd: 6 }), /costCeiling/);
  assert.throws(() => normalizeBudget({ durationMs: 60_000, costCeilingUsd: -1 }), /costCeiling/);
  const { gov } = harness({ budget: { durationMs: 60_000, costCeilingUsd: 0.5 } });
  gov.start();
  gov.recordUsage({ cost: 0.5 });
  await gov.settled();
  assert.equal(gov.stopReason, "budget-cost");
});

test("step58: seeded elapsed survives restart; deadline fires on remaining, not full budget", async () => {
  const { gov, advance } = harness({ budget: { durationMs: 3_600_000 } });
  gov.seedElapsed(59 * 60_000); // 59m of a 60m budget consumed before daemon restart
  gov.start();
  assert.equal(gov.elapsedMs(), 59 * 60_000);
  assert.equal(gov.remaining().timeRemainingMs, 60_000);
  advance(59_999);
  gov.recordProgress("step");
  assert.equal(gov.tick().action, "continue");
  advance(1);
  assert.equal(gov.tick().reason, "budget-time");
  await gov.settled();
  assert.equal(gov.state, "stopped");
  // Seeding is a pre-start restore operation, never a mid-run clock reset.
  assert.throws(() => gov.seedElapsed(0), /before start/);
  const bad = harness();
  assert.throws(() => bad.gov.seedElapsed(-1), /seedElapsed/);
  assert.throws(() => bad.gov.seedElapsed(Number.NaN), /seedElapsed/);
  const ctor = harness({ initialElapsedMs: 30_000 });
  ctor.gov.start();
  assert.equal(ctor.gov.remaining().timeRemainingMs, 30_000);
});

test("step58: excluded sleep span does not consume budget or stall window", () => {
  const { gov, advance } = harness({ budget: { durationMs: 3_600_000 }, stall: { windowMs: 60_000, maxStalls: 0 } });
  gov.start();
  advance(10 * 60_000);
  gov.recordProgress("work");
  advance(2 * 3_600_000); // machine asleep 2h; engine heartbeat gap detects it
  gov.excludeElapsed(2 * 3_600_000 - 15_000);
  assert.equal(gov.elapsedMs(), 10 * 60_000 + 15_000);
  assert.equal(gov.tick().action, "continue"); // no budget-time, no stall escalation
  assert.throws(() => gov.excludeElapsed(-1), /excludeElapsed/);
});

test("step58 audit: excludeElapsed while paused/idle never refunds budget", () => {
  let t = 5_000_000; const now = () => t;
  const g = new PersistentGovernor({ budget: { durationMs: 3_600_000 }, now });
  g.excludeElapsed(600_000); // idle: no-op, must not offset the coming run
  g.start(); t += 600_000;
  assert.equal(g.elapsedMs(), 600_000);
  g.pause("user");
  g.excludeElapsed(3_000_000); // slept while paused: resume() accounts it once
  assert.equal(g.elapsedMs(), 600_000, "paused exclusion must not refund active time");
  t += 3_000_000; g.resume();
  assert.equal(g.elapsedMs(), 600_000);
  assert.equal(g.remaining().timeRemainingMs, 3_000_000);
});

test("step58 audit: excludeElapsed is capped at elapsed (no future deadline extension)", () => {
  let t = 9_000_000; const now = () => t;
  const g = new PersistentGovernor({ budget: { durationMs: 3_600_000 }, now });
  g.start(); t += 600_000;
  g.excludeElapsed(7_200_000);
  assert.equal(g.elapsedMs(), 0);
  t += 3_600_000;
  assert.equal(g.elapsedMs(), 3_600_000, "over-exclusion must not grant extra future time");
  assert.equal(g.tick().action, "stop");
});
