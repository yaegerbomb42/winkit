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
  assert.deepEqual(journal().map((j) => j.event), ["start", "cycle", "cycle", "complete"]);
});

test("state.md handoff: supervisor writes structured fallback when the agent doesn't", async () => {
  const { sup, stateMd, journal } = harness({
    results: [
      { status: "completed", text: "built the parser", filesChanged: 3 },
      { status: "completed", text: "STATUS: COMPLETE", filesChanged: 0 },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "complete", "STATUS: COMPLETE in cycle result also stops");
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

test("daily token/spend cap pauses before the next cycle", async () => {
  const { sup, journal } = harness({
    config: { dailyTokenCap: 1000, cooldownMs: 0 },
    results: [
      { status: "completed", text: "", filesChanged: 1, tokens: 600, costUsd: 0.5 },
      { status: "completed", text: "", filesChanged: 1, tokens: 600, costUsd: 0.5 },
      { status: "completed", text: "must never run", filesChanged: 1 },
    ],
  });
  await sup.start();
  assert.equal(sup.status, "paused");
  assert.equal(sup.pauseReason, "daily-cap");
  assert.equal(sup.cycle, 2);
  assert.equal(sup.usage.tokens, 1200);
  assert.ok(journal().some((j) => j.event === "paused" && j.reason === "daily-cap"));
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
