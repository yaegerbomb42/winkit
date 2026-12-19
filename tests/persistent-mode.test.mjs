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
