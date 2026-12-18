import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const client = await import("../src/lib/autonomous.ts");

const {
  AutonomousSupervisor,
  normalizeAutonomousConfig,
  autonomousBackoffMs,
  classifyAutonomousError,
  buildAutonomousCyclePrompt,
  sanitizeAutonomousRunBody,
  idleAction,
} = daemon;

/** In-memory fs seams + fake clock so the state machine runs without a VM/provider. */
function harness({ results, config = {}, restored = null, objective = "Ship the thing" }) {
  const dir = tmp("winkit-autonomous-");
  const stateFile = path.join(dir, "state.md");
  const journalFile = path.join(dir, "journal.jsonl");
  const prompts = [];
  const sleeps = [];
  const snapshots = [];
  let now = Date.parse("2026-12-12T00:00:00Z");
  let i = 0;
  const sup = new AutonomousSupervisor({
    workspaceId: "default",
    objective,
    config: { cooldownMs: 1000, backoffBaseMs: 100, ...config },
    restored,
    deps: {
      runCycle: async (prompt) => {
        prompts.push(prompt);
        const r = results[Math.min(i++, results.length - 1)];
        if (r.stateMd !== undefined) fs.writeFileSync(stateFile, r.stateMd);
        if (r.throw) throw Object.assign(new Error(r.throw), { kind: r.kind });
        return r;
      },
      readState: () => {
        try { return fs.readFileSync(stateFile, "utf8"); } catch { return null; }
      },
      writeState: (md) => fs.writeFileSync(stateFile, md),
      appendJournal: (entry) => fs.appendFileSync(journalFile, JSON.stringify(entry) + "\n"),
      persist: (snap) => snapshots.push(snap),
      ensureVm: async () => true,
      now: () => now,
      sleep: async (ms) => { sleeps.push(ms); now += ms; },
      random: () => 0.5,
    },
  });
  const journal = () =>
    fs.existsSync(journalFile)
      ? fs.readFileSync(journalFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
  const stateMd = () => (fs.existsSync(stateFile) ? fs.readFileSync(stateFile, "utf8") : null);
  return { sup, prompts, sleeps, snapshots, journal, stateMd, advance: (ms) => { now += ms; } };
}

const stateWith = (status, next = "keep going") =>
  ["# Autonomous State", "", "## Objective", "Ship the thing", "", "## Completed milestones", "- a", "",
   "## Verified files/results", "- tests pass", "", "## Next concrete step", next, "",
   "## Blockers", "- (none)", "", "## Status", "STATUS: " + status, ""].join("\n");

test("cycle progression: next cycle gets objective + state.md only, STATUS: COMPLETE stops", async () => {
  const { sup, prompts, journal } = harness({
    results: [
      { status: "completed", text: "did step one", filesChanged: 2, stateMd: stateWith("IN_PROGRESS", "step two") },
      { status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE", "none") },
      { status: "completed", text: "must never run", filesChanged: 1 },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete");
  assert.equal(sup.cycle, 2);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /## Objective\nShip the thing/);
  assert.match(prompts[0], /no state yet/);
  assert.match(prompts[1], /step two/, "second cycle is fed the persisted handoff");
  assert.match(prompts[1], /cycle 2/);
  assert.deepEqual(journal().map((j) => j.event), ["start", "cycle", "cycle", "verify-gate", "complete"]);
});

test("state.md handoff: supervisor writes structured fallback when the agent doesn't", async () => {
  const { sup, stateMd, journal } = harness({
    results: [
      { status: "completed", text: "built the parser", filesChanged: 3 },
      { status: "completed", text: "STATUS: COMPLETE", filesChanged: 0, stateMd: stateWith("COMPLETE", "none") },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete", "state.md advanced to COMPLETE this cycle stops (quoted STATUS alone would not)");
  const md = stateMd();
  for (const section of ["## Objective", "## Completed milestones", "## Verified files/results", "## Next concrete step", "## Blockers", "## Status"]) {
    assert.ok(md.includes(section), section);
  }
  assert.match(md, /STATUS: COMPLETE/);
  assert.match(daemon.renderAutonomousState({ objective: "x", cycle: 1, status: "IN_PROGRESS", verified: ["cycle 1 changed 3 file(s)"] }), /changed 3 file\(s\)/);
  assert.ok(journal().some((j) => j.event === "cycle" && j.stateAdvanced === false));
});

test("crash/restart resume: restored snapshot continues cycle count from state.md", async () => {
  const first = harness({
    results: [{ status: "completed", text: "x", filesChanged: 1, stateMd: stateWith("IN_PROGRESS", "resume here") }],
    config: { maxNoProgressCycles: 1 },
  });
  // Simulate a daemon crash mid-run: snapshot persisted while active, then a fresh
  // supervisor is constructed from it (what autonomousBoot does).
  const restored = {
    cycle: 7,
    noProgress: 0,
    usage: { day: "2026-12-12", tokens: 5000, costUsd: 1.25 },
    totalTokens: 5000,
    totalCostUsd: 1.25,
    startedAt: "2026-12-11T00:00:00Z",
  };
  const { sup, prompts, journal } = harness({
    restored,
    results: [{ status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE") }],
  });
  // Seed the handoff the crashed daemon left behind.
  sup.deps.writeState(stateWith("IN_PROGRESS", "resume here"));
  await sup.start();
  assert.equal(sup.status, "complete");
  assert.equal(sup.cycle, 8, "cycle numbering survives the restart");
  assert.match(prompts[0], /cycle 8/);
  assert.match(prompts[0], /resume here/);
  assert.equal(journal()[0].event, "resume");
  assert.equal(first.sup.cycle, 0);
});

test("stuck-loop circuit breaker trips after N no-progress cycles with a blocker note", async () => {
  const { sup, stateMd, journal } = harness({
    config: { maxNoProgressCycles: 3 },
    results: [
      { status: "completed", text: "nothing", filesChanged: 0, toolErrors: ["boom"] },
      { status: "completed", text: "nothing", filesChanged: 0, toolErrors: ["boom"] },
      { status: "completed", text: "nothing", filesChanged: 0, toolErrors: ["boom"] },
      { status: "completed", text: "must never run", filesChanged: 5 },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "paused");
  assert.equal(sup.pauseReason, "stuck");
  assert.equal(sup.cycle, 3);
  assert.match(stateMd(), /stuck-loop circuit breaker/);
  assert.match(stateMd(), /repeating identical tool errors/);
  assert.ok(journal().some((j) => j.event === "paused" && j.reason === "stuck"));
});

test("progress resets the no-progress counter", async () => {
  const { sup } = harness({
    config: { maxNoProgressCycles: 2 },
    results: [
      { status: "completed", text: "", filesChanged: 0 },
      { status: "completed", text: "", filesChanged: 4 },
      { status: "completed", text: "", filesChanged: 0 },
      { status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE") },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete");
  assert.equal(sup.cycle, 4);
});

test("429/5xx/VM failures back off exponentially and never trip the stuck breaker", async () => {
  const { sup, sleeps, journal } = harness({
    config: { maxNoProgressCycles: 1, cooldownMs: 0 },
    results: [
      { status: "error", errorText: "API Error: 429 rate limit exceeded" },
      { status: "error", errorText: "503 service unavailable" },
      { throw: "vm is not running", kind: "vm" },
      { status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE") },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete");
  const backoffs = journal().filter((j) => j.event === "backoff");
  assert.deepEqual(backoffs.map((b) => b.kind), ["rate-limit", "server", "vm"]);
  assert.deepEqual(sleeps, [100, 200, 400], "exponential backoff from backoffBaseMs");
  assert.equal(sup.noProgress, 0);
});

test("daily token cap parks the loop, then auto-resumes after the UTC day rolls over", async () => {
  const { sup, journal, snapshots } = harness({
    config: { dailyTokenCap: 1000, cooldownMs: 0 },
    results: [
      { status: "completed", text: "", filesChanged: 1, tokens: 600, costUsd: 0.5 },
      { status: "completed", text: "", filesChanged: 1, tokens: 600, costUsd: 0.5 },
      { status: "completed", text: "next day", filesChanged: 1, tokens: 10, stateMd: stateWith("COMPLETE") },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete", "cap wait ends at the day boundary, no human restart");
  assert.equal(sup.cycle, 3);
  assert.equal(sup.usage.day, "2026-12-13");
  assert.equal(sup.usage.tokens, 10, "daily accounting reset at the boundary");
  assert.equal(sup.totalTokens, 1210, "lifetime accounting survives the reset");
  assert.ok(snapshots.some((x) => x.status === "paused" && x.pauseReason === "daily-cap"), "parked state persisted for boot resume");
  assert.ok(journal().some((j) => j.event === "paused" && j.reason === "daily-cap"));
  assert.ok(journal().some((j) => j.event === "resumed" && j.reason === "daily-cap-reset"));
});

test("stop halts the loop and persists stopped status", async () => {
  const { sup, snapshots } = harness({
    config: { cooldownMs: 0 },
    results: [{ status: "completed", text: "", filesChanged: 1 }],
  });
  const orig = sup.deps.runCycle;
  sup.deps.runCycle = async (prompt, cycle) => {
    const r = await orig(prompt, cycle);
    if (cycle === 2) sup.stop();
    return r;
  };
  await sup.start();
  assert.equal(sup.status, "stopped");
  assert.equal(sup.cycle, 2);
  assert.equal(snapshots.at(-1).status, "stopped");
});

test("idle auto-pause is suppressed while a supervisor is active", () => {
  const base = { state: "running", idleMs: 60 * 60_000, runActive: false };
  assert.equal(idleAction(base), "pause");
  assert.equal(idleAction({ ...base, autonomousActive: true }), null);
  assert.equal(idleAction({ state: "paused", idleMs: 2 * 60 * 60_000, runActive: false, autonomousActive: true }), null);
  assert.equal(idleAction({ ...base, runActive: true }), null);
});

test("config normalization and error classification (daemon + client agree)", () => {
  const cfg = normalizeAutonomousConfig({ cooldownMs: -5, maxNoProgressCycles: 0, dailyTokenCap: "2000", dailySpendCapUsd: -1 });
  assert.equal(cfg.cooldownMs, 0);
  assert.equal(cfg.maxNoProgressCycles, 1);
  assert.equal(cfg.dailyTokenCap, 2000);
  assert.equal(cfg.dailySpendCapUsd, 0);
  assert.deepEqual(client.normalizeAutonomousConfig({ cooldownMs: -5, maxNoProgressCycles: 0, dailyTokenCap: "2000" }), {
    ...cfg,
    dailySpendCapUsd: 0,
  });
  assert.equal(normalizeAutonomousConfig({}).cooldownMs, 15_000);
  assert.equal(normalizeAutonomousConfig({}).maxNoProgressCycles, 3);

  assert.equal(classifyAutonomousError("429 Too Many Requests"), "rate-limit");
  assert.equal(classifyAutonomousError("overloaded_error"), "rate-limit");
  assert.equal(classifyAutonomousError("502 Bad Gateway"), "server");
  assert.equal(classifyAutonomousError("vm is not running"), "vm");
  assert.equal(classifyAutonomousError("invalid api key"), "auth"); // terminal: engines pause, never retry-loop

  assert.equal(autonomousBackoffMs(0, { backoffBaseMs: 1000 }, () => 0.5), 1000);
  assert.equal(autonomousBackoffMs(3, { backoffBaseMs: 1000 }, () => 0.5), 8000);
  assert.equal(autonomousBackoffMs(30, { backoffBaseMs: 1000, backoffMaxMs: 5000 }, () => 0.5), 5000);
});

test("persisted run body never carries raw secrets", () => {
  const clean = sanitizeAutonomousRunBody({
    prompt: "x",
    sessionId: "s",
    browserUseKey: "k",
    provider: { profileId: "p1", apiKey: "sk-secret", model: "m" },
    env: { GH_TOKEN: "t", SAFE_FLAG: "1", MY_API_KEY: "k" },
    runtimePlan: { fingerprint: "f" },
  });
  const text = JSON.stringify(clean);
  assert.ok(!text.includes("sk-secret") && !text.includes('"t"') && !text.includes("browserUseKey"));
  assert.equal(clean.provider.profileId, "p1");
  assert.equal(clean.env.SAFE_FLAG, "1");
  assert.equal(clean.prompt, undefined);
  assert.equal(clean.sessionId, undefined);
});

test("cycle prompt carries objective, handoff, and the state.md contract", () => {
  const prompt = buildAutonomousCyclePrompt({ objective: "Do X", stateMd: stateWith("IN_PROGRESS"), cycle: 4 });
  assert.match(prompt, /cycle 4/);
  assert.match(prompt, /Do X/);
  assert.match(prompt, /STATUS: COMPLETE/);
  assert.match(prompt, /\/workspace\/\.winkit\/autonomous\/state\.md/);
  assert.equal(client.autonomousStatusLabel({ enabled: true, workspaceId: "default", status: "paused", pauseReason: "stuck", cycle: 9 }),
    "24/7 paused · stuck-loop breaker · cycle 9");
});

/* ── reliability hardening: stop responsiveness, caps, snapshot hygiene ── */

const tickUntil = async (fn, label) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("timed out waiting for " + label);
};
const withTimeout = (p, ms = 2000) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("loop did not exit promptly")), ms))]);

test("stop interrupts a long backoff immediately instead of sleeping through it", async () => {
  const { sup, snapshots } = harness({
    config: { cooldownMs: 0, backoffBaseMs: 60_000 },
    results: [
      { status: "error", errorText: "429 rate limit exceeded" },
      { status: "completed", text: "must never run", filesChanged: 1 },
    ],
  });
  sup.deps.sleep = () => new Promise(() => {}); // backoff would park for a minute
  const done = sup.start();
  await tickUntil(() => sup.status === "backoff", "backoff");
  sup.stop();
  await withTimeout(done);
  assert.equal(sup.status, "stopped");
  assert.equal(sup.cycle, 1);
  assert.equal(snapshots.at(-1).status, "stopped", "persisted state cannot resurrect on boot");
});

test("stop interrupts the daily-cap wait; cap alone never runs another cycle", async () => {
  const { sup, prompts } = harness({
    config: { dailyTokenCap: 100, cooldownMs: 0 },
    results: [
      { status: "completed", text: "", filesChanged: 1, tokens: 250 },
      { status: "completed", text: "must never run today", filesChanged: 1 },
    ],
  });
  sup.deps.sleep = () => new Promise(() => {}); // cap wait would park until midnight UTC
  const done = sup.start();
  await tickUntil(() => sup.status === "paused" && sup.pauseReason === "daily-cap", "daily-cap park");
  sup.stop();
  await withTimeout(done);
  assert.equal(sup.status, "stopped");
  assert.equal(prompts.length, 1);
});

test("restart resume keeps budget accounting and backoff attempt (no duplicate cycle)", async () => {
  const { sup, prompts, sleeps } = harness({
    config: { dailyTokenCap: 1000, cooldownMs: 0, backoffBaseMs: 100 },
    restored: {
      cycle: 7,
      noProgress: 0,
      backoffAttempt: 2,
      usage: { day: "2026-12-12", tokens: 900, costUsd: 2 },
      totalTokens: 5000,
      totalCostUsd: 9,
      startedAt: "2026-12-11T00:00:00Z",
    },
    results: [
      { status: "error", errorText: "503 service unavailable", tokens: 10 },
      { status: "completed", text: "done", filesChanged: 1, tokens: 40, stateMd: stateWith("COMPLETE") },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete");
  assert.equal(sup.cycle, 9, "interrupted cycle 8 counted once, completion is cycle 9");
  assert.match(prompts[0], /cycle 8/);
  assert.equal(sleeps[0], 400, "backoff attempt survived restart (100 * 2^2), no provider hammering");
  assert.equal(sup.usage.tokens, 950, "daily usage carried across restart");
  assert.equal(sup.totalTokens, 5050);
});

test("corrupt restored snapshot fails safe: caps still work, counters sane", async () => {
  const { sup } = harness({
    config: { dailyTokenCap: 1000, cooldownMs: 0 },
    restored: {
      cycle: -3,
      noProgress: -1,
      backoffAttempt: "x",
      usage: { day: "2026-12-12", tokens: "garbage", costUsd: NaN },
      totalTokens: -5,
      totalCostUsd: "abc",
      lastError: "auth failed for sk-abcdefgh12345678",
    },
    results: [{ status: "completed", text: "done", filesChanged: 1, tokens: 10, stateMd: stateWith("COMPLETE") }],
  });
  assert.equal(sup.cycle, 0);
  assert.equal(sup.usage.tokens, 0, "non-numeric usage cannot NaN-disable the cap");
  assert.ok(!sup.lastError.includes("sk-abcdefgh"), "restored error redacted");
  await sup.start();
  assert.equal(sup.status, "complete");
  assert.equal(sup.usage.tokens, 10);
  assert.ok(Number.isFinite(sup.totalTokens) && sup.totalTokens >= 0);
});

test("key-shaped strings in the objective never reach snapshot or journal", async () => {
  const secret = "sk-ant-abcdefgh12345678";
  const { sup, snapshots, journal } = harness({
    objective: "Ship it using " + secret + " please",
    results: [{ status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE") }],
  });
  await sup.start();
  assert.ok(sup.objective.includes(secret), "in-memory objective untouched for the live run");
  assert.ok(!JSON.stringify(snapshots).includes(secret), "persisted snapshot redacted");
  assert.ok(!JSON.stringify(journal()).includes(secret), "journal redacted");
  assert.match(snapshots.at(-1).objective, /\[redacted\]/);
});

test("snapshot store: corrupt file fails safe, perms 0600, secrets stripped on disk", () => {
  const file = path.join(process.env.WINKIT_HOME, "autonomous.json");
  fs.mkdirSync(process.env.WINKIT_HOME, { recursive: true });
  fs.writeFileSync(file, "{corrupt json", { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  assert.deepEqual(daemon.readAutonomousStore(), { workspaces: {} }, "corrupt store reads as empty, no crash");
  daemon.persistAutonomousSnapshot({
    workspaceId: "hygiene",
    objective: "key is sk-abcdefgh12345678",
    status: "running",
    cycle: 3,
  });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "snapshot file is owner-only even if it pre-existed loose");
  const onDisk = fs.readFileSync(file, "utf8");
  assert.ok(!onDisk.includes("sk-abcdefgh"), "secret stripped before disk");
  assert.equal(daemon.readAutonomousStore().workspaces.hygiene.cycle, 3);
  fs.writeFileSync(file, JSON.stringify({ workspaces: [] }));
  assert.deepEqual(daemon.readAutonomousStore(), { workspaces: {} }, "array-shaped store rejected, not silently lossy");
});

test("run-body sanitizer walks nested MCP/provider blocks", () => {
  const clean = sanitizeAutonomousRunBody({
    provider: { profileId: "p1", model: "m", apiKey: "sk-abcdefgh12345678" },
    maxContextTokens: 200000,
    mcp: { servers: [{ name: "x", env: { API_TOKEN: "t1", SAFE: "1" }, headers: { Authorization: "Bearer abcdefgh12345678" } }] },
    note: "debug with ghp_abcdefgh12345678 inside",
  });
  const text = JSON.stringify(clean);
  assert.ok(!text.includes("sk-abcdefgh") && !text.includes("t1") && !text.includes("Bearer") && !text.includes("ghp_abcdefgh"));
  assert.equal(clean.provider.profileId, "p1");
  assert.equal(clean.maxContextTokens, 200000, "token-count config is not a secret");
  assert.equal(clean.mcp.servers[0].env.SAFE, "1");
});

test("stop after completion does not overwrite the complete state", async () => {
  const { sup, snapshots } = harness({
    results: [{ status: "completed", text: "done", filesChanged: 1, stateMd: stateWith("COMPLETE") }],
  });
  await sup.start();
  assert.equal(sup.status, "complete");
  sup.stop();
  assert.equal(sup.status, "complete");
  assert.equal(snapshots.at(-1).status, "complete");
});

test("a failed cycle cannot complete the run on stale COMPLETE state", async () => {
  const { sup, prompts } = harness({
    config: { cooldownMs: 0 },
    results: [
      { status: "error", errorText: "tool exploded", filesChanged: 0 }, // generic error; auth errors now pause (reliability-errors.test)
      { status: "completed", text: "really done", filesChanged: 1, stateMd: stateWith("COMPLETE", "none") },
    ],
  });
  sup.deps.writeState(stateWith("COMPLETE", "stale from a previous run"));
  await sup.start();
  assert.equal(prompts.length, 2, "error cycle did not end the run");
  assert.equal(sup.status, "complete");
  assert.equal(sup.cycle, 2);
});

/* ── sculpting engine (the path the client actually starts) ── */

function sculptHarness({ results, config = {}, restored = null, sleep } = {}) {
  const files = new Map();
  files.set("rubric.json", JSON.stringify({
    objective: "Ship the thing",
    deliverable: "app",
    criteria: [
      { id: "correctness", label: "Correctness", weight: 0.4, pass: "works", verify: "run tests" },
      { id: "tests", label: "Tests", weight: 0.3, pass: "covered", verify: "npm test" },
      { id: "ux", label: "UX", weight: 0.2, pass: "clear", verify: "walk ui" },
      { id: "edge", label: "Edge cases", weight: 0.1, pass: "handled", verify: "try boundaries" },
    ],
    levels: { 1: { pass: "draft", verify: "run" }, 2: { pass: "structure", verify: "tests" }, 3: { pass: "detail", verify: "suite" }, 4: { pass: "masterwork", verify: "multi" } },
  }));
  const persists = [];
  let now = Date.parse("2026-12-12T12:00:00Z");
  const engine = new daemon.SculptingEngine({
    workspaceId: "default",
    objective: "Ship the thing",
    targetDepth: 3,
    config: { cooldownMs: 0, gradientEnabled: false, ...config },
    restored,
    deps: {
      runPhase: async (phase) => results(phase),
      readFile: (name) => (files.has(name) ? files.get(name) : null),
      writeFile: (name, text) => files.set(name, String(text)),
      appendFile: (name, text) => files.set(name, (files.get(name) || "") + String(text)),
      checkpoint: async () => "cp1",
      rollback: async (sha) => ({ targetSha: sha }),
      persist: (snap) => persists.push(snap),
      ensureVm: async () => true,
      collectVisuals: async () => [],
      stopCycle: () => {},
      onEvent: () => {},
      now: () => now,
      sleep: sleep || (async (ms) => { now += ms; }),
      random: () => 0.5,
    },
  });
  return { engine, files, persists };
}

test("sculpt: stop during backoff persists stopped, never resurrects as backoff", async () => {
  const { engine, persists } = sculptHarness({
    results: () => ({ status: "error", errorText: "429 rate limit exceeded", tokens: 5 }),
    sleep: () => new Promise(() => {}),
  });
  const done = engine.start();
  await tickUntil(() => engine.status === "backoff", "sculpt backoff");
  engine.stop();
  await withTimeout(done);
  assert.equal(engine.status, "stopped");
  assert.equal(persists.at(-1).status, "stopped", "boot resume keys off persisted status");
});

test("sculpt: daily cap parks, then resumes after the day rolls over", async () => {
  const criticReady = JSON.stringify({
    score: 95,
    criteriaScores: { correctness: 95 },
    currentLevel: 3,
    topFlaws: ["none"],
    readyForTargetLevel: true,
  });
  const { engine, files, persists } = sculptHarness({
    config: { dailyTokenCap: 1000 },
    restored: { cycle: 4, usage: { day: "2026-12-12", tokens: 1500, costUsd: 3 }, totalTokens: 9000, totalCostUsd: 20 },
    results: () => ({ status: "completed", text: criticReady, tokens: 10 }),
  });
  await engine.start();
  assert.equal(engine.status, "complete", "resumed on its own after cap reset and finished");
  assert.equal(engine.usage.day, "2026-12-13");
  assert.equal(engine.usage.tokens, 10);
  assert.equal(engine.totalTokens, 9010);
  assert.ok(persists.some((x) => x.status === "paused" && x.pauseReason === "daily-cap"));
  assert.match(files.get("journal.jsonl") || "", /daily-cap-reset/);
});
