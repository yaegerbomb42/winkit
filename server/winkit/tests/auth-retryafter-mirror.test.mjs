import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (runtime/proof lane, queued triage after #768):
// server classifyAutonomousError treats auth/billing failures as terminal
// ("auth") and both autonomous engines pause for a human instead of
// retry-looping a dead key; server backoff also honors a provider
// retry-after as a floor (parseRetryAfterMs). The apps daemon had none of
// it: 401/403/invalid-key/insufficient-credits fell through to generic
// "error", counted toward the stuck breaker, and burned cycles against a
// key that can never self-heal (account-lock risk), and a 429
// "retry-after: 120" was retried on our own ~seconds schedule.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-auth-retryafter-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

test("apps classifyAutonomousError: auth/billing is terminal, wins over transient kinds", () => {
  assert.equal(daemon.classifyAutonomousError("401 Unauthorized"), "auth");
  assert.equal(daemon.classifyAutonomousError("403 Forbidden"), "auth");
  assert.equal(daemon.classifyAutonomousError("invalid api key"), "auth");
  assert.equal(daemon.classifyAutonomousError("authentication_error: bad x-api-key"), "auth");
  assert.equal(daemon.classifyAutonomousError("insufficient credits"), "auth");
  assert.equal(daemon.classifyAutonomousError("402 payment required"), "auth");
  assert.equal(daemon.classifyAutonomousError("401 rate limit exceeded"), "auth", "auth checked before rate-limit");
  assert.equal(daemon.classifyAutonomousError("429 Too Many Requests"), "rate-limit");
  assert.equal(daemon.classifyAutonomousError("502 Bad Gateway"), "server");
});

test("apps parseRetryAfterMs: delta-seconds, prose, cap, none", () => {
  assert.equal(typeof daemon.parseRetryAfterMs, "function");
  assert.equal(daemon.parseRetryAfterMs("120"), 120_000);
  assert.equal(daemon.parseRetryAfterMs("429 retry-after: 90"), 90_000);
  assert.equal(daemon.parseRetryAfterMs("try again in 2 minutes"), 120_000);
  assert.equal(daemon.parseRetryAfterMs("retry-after: 99999"), 3_600_000, "capped at 1h");
  assert.equal(daemon.parseRetryAfterMs("429 too many requests"), 0);
  assert.equal(daemon.parseRetryAfterMs(""), 0);
  assert.equal(daemon.parseRetryAfterMs(null), 0);
});

test("apps autonomousBackoffMs: provider retry-after is a floor, capped 1h", () => {
  assert.equal(daemon.autonomousBackoffMs(0, { backoffBaseMs: 1000 }, () => 0.5), 1000);
  assert.equal(daemon.autonomousBackoffMs(0, { backoffBaseMs: 1000 }, () => 0.5, 120_000), 120_000);
  assert.equal(daemon.autonomousBackoffMs(0, { backoffBaseMs: 1000 }, () => 0.5, 7_200_000), 3_600_000);
  assert.equal(daemon.autonomousBackoffMs(3, { backoffBaseMs: 1000 }, () => 0.5, 10), 8000, "own schedule wins when longer");
});

test("apps AutonomousSupervisor: auth failure pauses recovery-required after one cycle, no retry loop", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-auth-sup-"));
  const stateFile = path.join(dir, "state.md");
  const prompts = [];
  const sleeps = [];
  const snapshots = [];
  let now = Date.parse("2026-12-23T00:00:00Z");
  const sup = new daemon.AutonomousSupervisor({
    workspaceId: "default",
    objective: "Ship the thing",
    config: { cooldownMs: 1000, backoffBaseMs: 100 },
    restored: null,
    deps: {
      runCycle: async (prompt) => {
        prompts.push(prompt);
        return { status: "error", errorText: "401 invalid api key" };
      },
      readState: () => {
        try { return fs.readFileSync(stateFile, "utf8"); } catch { return null; }
      },
      writeState: (md) => fs.writeFileSync(stateFile, md),
      appendJournal: () => {},
      persist: (snap) => snapshots.push(snap),
      ensureVm: async () => true,
      now: () => now,
      sleep: async (ms) => { sleeps.push(ms); now += ms; },
      random: () => 0.5,
    },
  });
  await sup.start();
  assert.equal(prompts.length, 1, "dead key is tried exactly once");
  assert.equal(sup.status, "paused");
  assert.equal(sup.pauseReason, "recovery-required");
  assert.match(sup.lastError, /fix the API key or credits/);
  assert.deepEqual(sleeps, [], "no backoff sleep on terminal auth");
  assert.equal(snapshots.at(-1).pauseReason, "recovery-required");
});

test("apps SculptingEngine.recoverOrPause: auth pauses, retry-after floors the backoff sleep", async () => {
  const mk = () => {
    const e = Object.create(daemon.SculptingEngine.prototype);
    e.lastError = "";
    e.backoffAttempt = 0;
    e.noProgress = 0;
    e.stopRequested = false;
    e.config = { maxNoProgressCycles: 3, backoffBaseMs: 1000 };
    e.journalEntries = [];
    e.journal = (entry) => e.journalEntries.push(entry);
    e.transitions = [];
    e.transition = (status, extra = {}) => { e.status = status; e.pauseReason = extra.pauseReason ?? e.pauseReason; e.transitions.push([status, extra]); };
    e.sleeps = [];
    e.deps = {
      random: () => 0.5,
      sleep: async (ms) => { e.sleeps.push(ms); },
      ensureVm: async () => true,
      readFile: () => null,
      writeFile: () => {},
    };
    return e;
  };

  const auth = mk();
  assert.equal(await auth.recoverOrPause("build", { errorText: "403 forbidden: invalid api key" }), false);
  assert.equal(auth.status, "paused");
  assert.equal(auth.pauseReason, "recovery-required");
  assert.deepEqual(auth.sleeps, []);
  assert.equal(auth.noProgress, 0, "auth never counts toward stuck breaker");

  const limited = mk();
  assert.equal(await limited.recoverOrPause("build", { errorText: "429 rate limit, retry-after: 120" }), true);
  assert.deepEqual(limited.sleeps, [120_000], "provider retry-after honored as floor");
});
