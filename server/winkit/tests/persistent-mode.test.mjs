import test from "node:test";
import assert from "node:assert/strict";
import { tmp, daemon } from "./helpers.mjs";
import { RunJournal } from "../daemon/runs/journal.mjs";
import { PersistentRunEngine } from "../daemon/runs/persistent.mjs";
import {
  PERSISTENT_BUDGET_PRESETS,
  buildPersistentChainPrompt,
  canPersistentTransition,
  normalizePersistentBudget,
  normalizePersistentSpec,
  parsePersistentOutcome,
  persistentBudgetStatus,
  reducePersistentEvents,
} from "../shared/persistent-mode.mjs";

const MIN = 60_000;
const spec = (budget = { durationMs: 4 * 60 * MIN }) => {
  const n = normalizePersistentSpec({ objective: "ship the thing", budget, contextRefs: [{ id: "ctx-1", label: "main" }] });
  assert.equal(n.ok, true, JSON.stringify(n.errors));
  return n.spec;
};
const noTimers = { setIntervalFn: () => 0, clearIntervalFn: () => {} };

test("contract: budget normalization bounds time, ceilings, until-done", () => {
  assert.deepEqual(PERSISTENT_BUDGET_PRESETS.map((p) => p.id), ["10m", "30m", "1h", "4h", "8h", "24h", "until-done"]);
  assert.equal(normalizePersistentBudget({ durationMs: 30_000 }).ok, false); // below floor
  assert.equal(normalizePersistentBudget({ durationMs: 25 * 60 * MIN }).ok, false); // above 24h
  assert.equal(normalizePersistentBudget({ durationMs: 60 * MIN, untilDone: true }).ok, false);
  assert.equal(normalizePersistentBudget({}).ok, false);
  assert.equal(normalizePersistentBudget({ untilDone: true }).ok, false); // unbounded forever rejected
  const ud = normalizePersistentBudget({ untilDone: true, tokenCeiling: 1_000_000 });
  assert.equal(ud.ok, true);
  assert.equal(ud.budget.durationMs, null);
  assert.equal(ud.budget.maxChains, 48);
  const b = normalizePersistentBudget({ durationMs: 60 * MIN, costCeilingUsd: 5 }).budget;
  assert.equal(persistentBudgetStatus(b, { elapsedMs: 30 * MIN, chains: 1 }).remainingMs, 30 * MIN);
  assert.equal(persistentBudgetStatus(b, { elapsedMs: 61 * MIN }).exhaustedBy, "time");
  assert.equal(persistentBudgetStatus(b, { costUsd: 5 }).exhaustedBy, "cost");
  assert.equal(persistentBudgetStatus(ud.budget, { tokens: 1_000_000 }).exhaustedBy, "tokens");
  assert.equal(canPersistentTransition("running", "sleeping"), true);
  assert.equal(canPersistentTransition("done", "running"), false);
  assert.equal(normalizePersistentSpec({ objective: " ", budget: { durationMs: 60 * MIN } }).ok, false);
});

test("contract: outcome markers and handoff-seeded chain prompt", () => {
  assert.equal(parsePersistentOutcome("did stuff\nPERSISTENT_STATUS: DONE").outcome, "done");
  assert.equal(parsePersistentOutcome("no marker").outcome, "continue");
  const blocked = parsePersistentOutcome("stuck\nNEXT: ask about keys\nPERSISTENT_STATUS: BLOCKED");
  assert.equal(blocked.outcome, "blocked");
  assert.equal(blocked.nextStep, "ask about keys");
  const prompt = buildPersistentChainPrompt({
    objective: "ship", chainIndex: 1, budget: spec().budget, remainingMs: 90 * MIN,
    handoff: { summary: "chain one built the parser", nextStep: "wire the CLI", artifacts: ["src/parser.ts"] },
  });
  assert.match(prompt, /chain 2/);
  assert.match(prompt, /plan -> execute -> inspect/);
  assert.match(prompt, /chain one built the parser/);
  assert.match(prompt, /Next concrete step: wire the CLI/);
});

test("simulated long run: accelerated clock, 3 chained trajectories, journal reconstruction", async () => {
  const dir = tmp("winkit-persist-");
  let now = 1_700_000_000_000;
  const journal = new RunJournal("persist-sim", { dir, now: () => now, meta: { workspaceId: "ws1", persistent: true } });
  const prompts = [];
  const outcomes = [
    "built parser\nNEXT: wire CLI\nPERSISTENT_STATUS: CONTINUE",
    "wired CLI, tests red on flags\nNEXT: fix flag parsing\nPERSISTENT_STATUS: CONTINUE",
    "flag parsing fixed, full suite green\nPERSISTENT_STATUS: DONE",
  ];
  const engine = new PersistentRunEngine({
    persistentId: "persist-sim", workspaceId: "ws1", spec: spec(), journal,
    now: () => now, ...noTimers,
    executeChain: async ({ prompt, chainIndex, reportPhase }) => {
      prompts.push(prompt);
      for (const phase of ["plan", "execute", "inspect", "verify"]) reportPhase(phase);
      now += 50 * MIN; // 50 simulated minutes per chain
      return { runId: `run-chain-${chainIndex}`, status: "completed", text: outcomes[chainIndex], tokens: 10_000, costUsd: 0 };
    },
  });
  const final = await engine.start();
  assert.equal(final.state, "done");
  assert.equal(final.usage.chains, 3);
  assert.equal(final.usage.elapsedMs, 150 * MIN);
  assert.equal(final.usage.tokens, 30_000);
  assert.equal(final.lastRunId, "run-chain-2");
  // Connected trajectories: each chain's prompt is seeded by the prior output.
  assert.match(prompts[1], /built parser/);
  assert.match(prompts[1], /Next concrete step: wire CLI/);
  assert.match(prompts[2], /tests red on flags/);
  assert.match(prompts[2], /Next concrete step: fix flag parsing/);
  // Journal carries checkpoints + chain links; reduction reconstructs exactly.
  const frames = journal.readDisk(0);
  const links = frames.filter((f) => f.event === "persistent.chain-link");
  assert.equal(links.length, 2);
  assert.deepEqual(links.map((l) => [l.link.fromChain, l.link.toChain, l.link.fromRunId]), [
    [0, 1, "run-chain-0"], [1, 2, "run-chain-1"],
  ]);
  assert.ok(frames.some((f) => f.event === "persistent.heartbeat"));
  const reduced = reducePersistentEvents(frames);
  assert.equal(reduced.state, "done");
  assert.equal(reduced.usage.chains, 3);
  assert.equal(reduced.usage.elapsedMs, 150 * MIN);
  assert.equal(journal.meta.status, "done");
  assert.equal(journal.meta.persistentState, "done");
});

test("checkpoint/resume mid-run: exact state reconstruction, then finish", async () => {
  const dir = tmp("winkit-persist-");
  let now = 1_700_000_000_000;
  const journal = new RunJournal("persist-resume", { dir, now: () => now, meta: { workspaceId: "ws1", persistent: true } });
  let engine;
  engine = new PersistentRunEngine({
    persistentId: "persist-resume", workspaceId: "ws1", spec: spec({ durationMs: 8 * 60 * MIN }), journal,
    now: () => now, ...noTimers,
    executeChain: async ({ chainIndex }) => {
      now += 30 * MIN;
      if (chainIndex === 1) engine.pause("tab closed / daemon restarting");
      return { runId: `run-${chainIndex}`, status: "completed", tokens: 5_000, costUsd: 0.25,
        text: `chain ${chainIndex} progress\nNEXT: step ${chainIndex + 1}\nPERSISTENT_STATUS: CONTINUE` };
    },
  });
  const loop = engine.start();
  while (engine.state !== "paused") await new Promise((r) => setImmediate(r));
  const before = engine.snapshot();
  assert.equal(before.usage.chains, 2);
  assert.equal(before.chainIndex, 2);
  // Exact reconstruction from journal frames alone.
  const reduced = reducePersistentEvents(journal.readDisk(0));
  const { links, lastHeartbeatAt, ...reducedCp } = reduced;
  assert.deepEqual(reducedCp, before);
  assert.equal(links.length, 2); // 0->1 and 1->2 (link precedes the pause)

  // Daemon dies here: stop the old loop without touching the journal state,
  // then a fresh engine + journal segment resumes from the reduced state.
  engine.stop();
  await loop;
  const journal2 = new RunJournal("persist-resume-s2", { dir, now: () => now, meta: { workspaceId: "ws1", persistent: true, persistentId: "persist-resume" } });
  const prompts = [];
  const resumed = new PersistentRunEngine({
    persistentId: "persist-resume", workspaceId: "ws1", spec: spec({ durationMs: 8 * 60 * MIN }),
    journal: journal2, restored: reduced, now: () => now, ...noTimers,
    executeChain: async ({ prompt, chainIndex }) => {
      prompts.push(prompt);
      now += 30 * MIN;
      return { runId: `run-${chainIndex}`, status: "completed", tokens: 5_000, costUsd: 0.25,
        text: "finished and verified\nPERSISTENT_STATUS: DONE" };
    },
  });
  const final = await resumed.start();
  assert.equal(final.state, "done");
  assert.equal(final.usage.chains, 3); // 2 before crash + 1 after, none repeated
  assert.equal(final.usage.elapsedMs, 90 * MIN);
  assert.equal(final.usage.tokens, 15_000);
  assert.match(prompts[0], /chain 1 progress/); // handoff survived the restart
  assert.match(prompts[0], /Next concrete step: step 2/);
});

test("machine sleep: heartbeat gap and vm-offline freeze the budget clock", async () => {
  let now = 1_700_000_000_000;
  const events = [];
  let engine;
  engine = new PersistentRunEngine({
    persistentId: "persist-sleep", workspaceId: "ws1", spec: spec(), now: () => now, ...noTimers,
    onEvent: (f) => events.push(f),
    executeChain: async ({ chainIndex }) => {
      if (chainIndex === 0) {
        now += 2 * 60 * MIN; // machine asleep mid-chain
        engine.tick(); // heartbeat gap detected on wake
        now += 10 * MIN;
        return { runId: "run-0", status: "completed", text: "woke up\nNEXT: finish\nPERSISTENT_STATUS: CONTINUE", tokens: 1, costUsd: 0 };
      }
      now += 10 * MIN;
      return { runId: "run-1", status: "completed", text: "done\nPERSISTENT_STATUS: DONE", tokens: 1, costUsd: 0 };
    },
  });
  const final = await engine.start();
  assert.equal(final.state, "done");
  // 2h sleep excluded (minus one heartbeat interval of grace): 10m + 15s + 10m.
  assert.equal(final.usage.elapsedMs, 20 * MIN + 15_000);
  assert.ok(events.some((f) => f.event === "persistent.state" && f.state === "sleeping"));

  // Executor-reported heartbeat loss retries the same chain, uncounted.
  let attempts = 0;
  const engine2 = new PersistentRunEngine({
    persistentId: "persist-offline", workspaceId: "ws1", spec: spec(), now: () => now, ...noTimers,
    sleep: async (ms) => { now += 60 * MIN; }, // slept an hour between retries
    executeChain: async () => {
      if (++attempts === 1) { const e = new Error("vm down"); e.kind = "vm-offline"; throw e; }
      now += 5 * MIN;
      return { runId: "run-x", status: "completed", text: "done\nPERSISTENT_STATUS: DONE", tokens: 1, costUsd: 0 };
    },
  });
  const final2 = await engine2.start();
  assert.equal(final2.state, "done");
  assert.equal(final2.usage.chains, 1);
  assert.equal(final2.usage.elapsedMs, 5 * MIN);
});

test("budget exhaustion, blocked pause/resume, and kill switch", async () => {
  let now = 1_700_000_000_000;
  const mk = (executeChain, budget = { durationMs: 60 * MIN }) => new PersistentRunEngine({
    persistentId: "persist-x", workspaceId: "ws1", spec: spec(budget), now: () => now, ...noTimers, executeChain,
  });
  // Time budget: two 40m chains against a 60m budget.
  const exhausted = await mk(async () => {
    now += 40 * MIN;
    return { status: "completed", text: "more\nPERSISTENT_STATUS: CONTINUE", tokens: 1, costUsd: 0 };
  }).start();
  assert.equal(exhausted.state, "budget-exhausted");
  assert.match(exhausted.reason, /time/);
  assert.equal(exhausted.usage.chains, 2);

  // Blocked parks paused until a human resumes.
  let chain = 0;
  const blockedEngine = mk(async () => ({
    status: "completed", tokens: 1, costUsd: 0,
    text: chain++ === 0 ? "need a decision\nNEXT: pick a database\nPERSISTENT_STATUS: BLOCKED" : "done\nPERSISTENT_STATUS: DONE",
  }), { durationMs: 4 * 60 * MIN });
  const loop = blockedEngine.start();
  while (blockedEngine.state !== "paused") await new Promise((r) => setImmediate(r));
  assert.match(blockedEngine.reason, /blocked/);
  blockedEngine.resume();
  assert.equal((await loop).state, "done");

  // Kill switch during a chain ends stopped after it settles.
  let killEngine;
  killEngine = mk(async () => {
    killEngine.stop();
    return { status: "completed", text: "more\nPERSISTENT_STATUS: CONTINUE", tokens: 1, costUsd: 0 };
  }, { durationMs: 4 * 60 * MIN });
  assert.equal((await killEngine.start()).state, "stopped");
});

test("daemon API surface: toggle endpoints wired, idle status honest", () => {
  assert.equal(typeof daemon.startPersistent, "function");
  assert.equal(typeof daemon.stopPersistent, "function");
  assert.equal(typeof daemon.pausePersistent, "function");
  assert.equal(typeof daemon.resumePersistent, "function");
  assert.equal(typeof daemon.persistentBoot, "function");
  assert.deepEqual(daemon.persistentStatus({ id: "ws-never-ran" }), { enabled: false, workspaceId: "ws-never-ran", state: "idle" });
});

// --- Persistent Mode UI honesty tests (focus/persist-ui) ---
const pm = await import("../src/lib/persistentMode.ts");

test("presets cover 10m/1h/6h/24h/until-done in the agreed budget shape", () => {
  assert.deepEqual(
    pm.BUDGET_PRESETS.map((p) => p.budget),
    [{ durationMs: 600_000 }, { durationMs: 3_600_000 }, { durationMs: 21_600_000 }, { durationMs: 86_400_000 }, { untilDone: true }],
  );
});

test("supply: localhost is local, remote+key is byo, remote without key is unknown", () => {
  assert.equal(pm.supplyFromEndpoint("http://localhost:11434/v1", false), "local");
  assert.equal(pm.supplyFromEndpoint("http://127.0.0.1:11434/v1", true), "local");
  assert.equal(pm.supplyFromEndpoint("https://api.openai.com/v1", true), "byo-key");
  assert.equal(pm.supplyFromEndpoint("https://api.openai.com/v1", false), "unknown");
  assert.equal(pm.supplyFromEndpoint("", false), "unknown");
  assert.equal(pm.supplyFromEndpoint("not a url", true), "byo-key");
});

test("warning copy: plain burn warning, who-pays by supply, until-done unbounded", () => {
  const local = pm.enableWarning({ durationMs: 3_600_000 }, "local");
  assert.match(local.lines.join(" "), /substantially more tokens and compute/);
  assert.match(local.lines.join(" "), /electricity/);
  const byo = pm.enableWarning({ durationMs: 3_600_000 }, "byo-key");
  assert.match(byo.lines.join(" "), /spends your money/);
  const until = pm.enableWarning({ untilDone: true }, "byo-key");
  assert.match(until.lines.join(" "), /no time limit/);
  assert.equal(until.estimate, null); // unbounded: never a fabricated total
});

test("estimate only from a real measured sample; otherwise says it can't", () => {
  const budget = { durationMs: 3_600_000 };
  assert.match(pm.enableWarning(budget, "byo-key").estimate, /can't estimate/);
  assert.match(pm.enableWarning(budget, "byo-key", { tokensPerMinute: 1000, sampleMs: 5_000 }).estimate, /can't estimate/);
  assert.equal(pm.estimateBurn(budget, { tokensPerMinute: 0, sampleMs: 600_000 }), null);
  const est = pm.estimateBurn(budget, { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 });
  assert.equal(est.tokens, 60_000);
  assert.equal(est.cost, 6);
  assert.match(pm.enableWarning(budget, "byo-key", { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 }).estimate, /60k tokens \/ ~\$6\.00/);
  // Local supply never shows a dollar estimate.
  assert.doesNotMatch(pm.enableWarning(budget, "local", { tokensPerMinute: 1000, costPerMinute: 0.1, sampleMs: 600_000 }).estimate, /\$/);
});

test("measuredFromTotals needs a real window and real totals", () => {
  assert.equal(pm.measuredFromTotals({ tokens: 5000, cost: 1, elapsedMs: 10_000 }), null);
  assert.equal(pm.measuredFromTotals({ tokens: 0, cost: 0, elapsedMs: 600_000 }), null);
  const m = pm.measuredFromTotals({ tokens: 60_000, cost: 6, elapsedMs: 600_000 });
  assert.equal(m.tokensPerMinute, 6000);
  assert.equal(m.costPerMinute, 0.6);
});

test("burnState: fractions, remaining, over-budget; uncapped dims are null", () => {
  const b = pm.burnState(
    { durationMs: 3_600_000, tokenCeiling: 100_000, costCeiling: 5 },
    { elapsedMs: 1_800_000, tokens: 120_000, cost: 1 },
  );
  assert.equal(b.timeFraction, 0.5);
  assert.equal(b.tokenFraction, 1.2);
  assert.equal(b.fraction, 1.2);
  assert.equal(b.remainingMs, 1_800_000);
  assert.deepEqual(b.overBudget, ["tokens"]);
  const until = pm.burnState({ untilDone: true }, { elapsedMs: 999_999_999, tokens: 5 });
  assert.equal(until.fraction, null); // nothing capped -> nothing measurable, not 0%
  assert.equal(until.remainingMs, null);
  assert.deepEqual(until.overBudget, []);
});

test("ceilings parse k/M and dollars; junk is an error, empty is no ceiling", () => {
  assert.deepEqual(pm.parseCeilings("", ""), {});
  assert.deepEqual(pm.parseCeilings("500k", "$12.50"), { tokenCeiling: 500_000, costCeiling: 12.5 });
  assert.deepEqual(pm.parseCeilings("2M", "5"), { tokenCeiling: 2_000_000, costCeiling: 5 });
  assert.match(pm.parseCeilings("lots", "").error, /Token ceiling/);
  assert.match(pm.parseCeilings("", "-3").error, /Cost ceiling/);
  assert.match(pm.parseCeilings("0", "").error, /greater than zero/);
});

test("formatting: missing cost/tokens are 'not reported', never $0", () => {
  assert.equal(pm.fmtCost(null), "not reported");
  assert.equal(pm.fmtCost(undefined), "not reported");
  assert.equal(pm.fmtCost(0), "$0");
  assert.equal(pm.fmtTokens(null), "not reported");
  assert.equal(pm.fmtDuration(90_000), "1m 30s");
  assert.equal(pm.fmtDuration(90 * 60_000), "1h 30m");
  assert.equal(pm.budgetLabel({ untilDone: true, costCeiling: 5 }), "until done (no time limit) · $5.00 cost ceiling");
});

test("defensive parsing: garbage in, null/empty out; approval only when gated", () => {
  assert.equal(pm.parsePersistentRun(null), null);
  assert.equal(pm.parsePersistentRun("running"), null);
  assert.equal(pm.parsePersistentReport({}), null);
  const run = pm.parsePersistentRun({
    id: "r1", status: "running", budget: { durationMs: 3_600_000, tokenCeiling: 1000 },
    startedAt: "2026-12-18T17:00:00Z", consumed: { elapsedMs: 60_000, tokensUsed: 500 },
    events: [{ at: 1, label: "planned", kind: "plan" }, { nope: true }, "junk"],
    checkpoints: [{ postSha: "abcdef012345", createdAt: 2 }],
  });
  assert.equal(run.status, "running");
  assert.equal(run.consumed.tokens, 500);
  assert.equal(run.consumed.cost, null);
  assert.equal(run.events.length, 1);
  assert.equal(run.checkpoints[0].label, "Checkpoint abcdef01");
  assert.equal(run.pendingApproval, null); // no gate reported -> no prompt
  const gated = pm.parsePersistentRun({ status: "paused", pendingApproval: { id: "a1", label: "Delete files?", detail: "destructive" } });
  assert.equal(gated.pendingApproval.id, "a1");
  assert.equal(pm.parsePersistentRun({ status: "weird" }).status, "unknown");
  assert.deepEqual(pm.parseBudget({ durationMs: -5, untilDone: "yes" }), {});
});

test("report lines: outcome, evidence honesty, budget consumed", () => {
  const rows = pm.reportLines({
    outcome: "Tests pass", verified: true, evidence: ["vitest 42/42"],
    budget: { durationMs: 3_600_000 }, consumed: { elapsedMs: 1_800_000, tokens: 60_000, cost: null },
    stopReason: "verified done",
  });
  const by = Object.fromEntries(rows.map((r) => [r.label, r.value]));
  assert.equal(by.Outcome, "Tests pass");
  assert.match(by.Verification, /Verified — vitest 42\/42/);
  assert.match(by.Consumed, /30m elapsed · 60k tokens · not reported cost · 50% of budget/);
  assert.equal(by["Stopped because"], "verified done");
  const bare = pm.reportLines({ outcome: "Gave up", verified: null, evidence: [], budget: { untilDone: true }, consumed: {}, stopReason: null });
  assert.match(bare.find((r) => r.label === "Verification").value, /No verification evidence was reported/);
});

test("step58: restored run keeps deadline+cost envelope mid-chain (restart continuity)", async () => {
  const { PersistentGovernor } = await import("../shared/persistent-governor.mjs");
  let now = 1_700_000_000_000;
  const s = spec({ durationMs: 60 * MIN, costCeilingUsd: 5 });
  const governor = new PersistentGovernor({ budget: s.budget, now: () => now, stall: { windowMs: 30 * MIN, maxStalls: 2 } });
  let seen = null;
  let engine;
  engine = new PersistentRunEngine({
    persistentId: "persist-step58", workspaceId: "ws1", spec: s, governor,
    restored: {
      state: "running", chainIndex: 1, objective: s.objective, budget: s.budget,
      usage: { elapsedMs: 59 * MIN, tokens: 100, costUsd: 1, chains: 1 },
      handoff: { summary: "before restart", nextStep: "finish", artifacts: [] },
      startedAt: now - 59 * MIN, lastRunId: "run-0",
    },
    now: () => now, ...noTimers,
    executeChain: async ({ signal }) => {
      seen = { remainingMs: governor.remaining().timeRemainingMs, costCeiling: governor.remaining().costCeiling };
      for (let i = 0; i < 5; i++) { now += 15_000; engine.tick(); } // heartbeat cadence past the deadline
      return { runId: "run-1", status: signal.aborted ? "stopped" : "completed",
        text: "still going\nPERSISTENT_STATUS: CONTINUE", tokens: 1, costUsd: 0 };
    },
  });
  const final = await engine.start();
  assert.deepEqual(seen, { remainingMs: MIN, costCeiling: 5 }); // not reset to 60m / null
  assert.equal(final.state, "budget-exhausted");
  assert.match(final.reason, /governor budget cutoff \(budget-time\)/);
});

test("park durability: pause/stop/resume intent checkpoints immediately (boot never resurrects)", async () => {
  // Daemon death between a pause/stop request and the loop parking must not
  // leave a "running" checkpoint on disk: persistentBoot auto-resumes
  // running/sleeping/queued, so a user-parked 24/7 run would resurrect.
  const dir = tmp("winkit-persist-park-");
  let now = 1_700_000_000_000;
  const journal = new RunJournal("persist-park", { dir, now: () => now, meta: { workspaceId: "ws1", persistent: true } });
  const checkpoints = [];
  let releaseChain;
  const gate = new Promise((r) => { releaseChain = r; });
  const engine = new PersistentRunEngine({
    persistentId: "persist-park", workspaceId: "ws1", spec: spec(), journal,
    now: () => now, ...noTimers,
    onCheckpoint: (cp) => checkpoints.push(cp),
    executeChain: async ({ chainIndex }) => {
      if (chainIndex === 0) await gate; // long chain in flight when user acts
      return { runId: `run-${chainIndex}`, status: "completed", tokens: 1, costUsd: 0,
        text: "progress\nNEXT: more\nPERSISTENT_STATUS: CONTINUE" };
    },
  });
  const loop = engine.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(engine.state, "running");
  engine.pause("user parked it");
  // Mid-chain, before the loop can park: durable checkpoint already paused.
  assert.equal(checkpoints.at(-1).state, "paused");
  assert.equal(checkpoints.at(-1).reason, "user parked it");
  assert.equal(reducePersistentEvents(journal.readDisk(0)).state, "paused");
  engine.resume();
  assert.equal(checkpoints.at(-1).state, "running");
  engine.pause("park again");
  assert.equal(checkpoints.at(-1).state, "paused");
  releaseChain();
  while (engine.state !== "paused") await new Promise((r) => setImmediate(r));
  engine.resume();
  assert.equal(checkpoints.at(-1).state, "running"); // resume intent durable before loop wakes
  engine.stop("user stopped it");
  assert.equal(checkpoints.at(-1).state, "stopped");
  assert.equal(checkpoints.at(-1).reason, "user stopped it");
  const final = await loop;
  assert.equal(final.state, "stopped");
  assert.equal(reducePersistentEvents(journal.readDisk(0)).state, "stopped");
});
