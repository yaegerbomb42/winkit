// Install/first-run lane: cold-path fetch behavior (see packaging.test.mjs),
// purge guard, honest failure summary, plain messages, and the timing
// instrumentation (per-step ms + run total) for runInstall/ensureOllama.
// Run with: node --import ./tests/register-ts-loader.mjs --test tests/install-first-run.test.mjs

import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const install = await import("../scripts/install.mjs");
const { createClock, elapsed, roundMs } = await import("../scripts/lib/timing.mjs");
const { ensureOllama } = await import("../scripts/lib/helper.mjs");
const { runHelper } = await import("../scripts/helper.mjs");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/* ── timing primitives (pure) ── */

test("timing primitives: createClock/elapsed/roundMs with an injected clock", () => {
  let t = 0;
  const clock = createClock({ now: () => (t += 10, t) });
  const start = clock.now();
  assert.equal(roundMs(elapsed(start, clock)), 10);
  assert.equal(roundMs(5.6), 6);
  assert.ok(roundMs(-0.4) === 0, "negative fractions round to 0, never -0");
  const def = createClock();
  assert.equal(typeof def.now(), "number");
});

/* ── validatePrefix message names the offending system prefix ── */

test("validatePrefix message names the system prefix, not a garbled one", () => {
  const home = tmp("winkit-home-msg-");
  const problem = install.validatePrefix("/usr/local", home);
  assert.ok(problem, "expected a refusal for /usr/local");
  assert.match(problem, /\/usr/);
  assert.doesNotMatch(problem, /must not be inside \/us\b/);
});

/* ── --purge only removes a real Winkit prefix ── */

test("planUninstall --purge refuses a directory that is not a Winkit prefix", () => {
  const dir = tmp("winkit-purge-guard-");
  const plan = install.planUninstall({ prefix: dir, purge: true });
  assert.equal(plan.ok, false);
  assert.match(plan.error, /only removes a Winkit prefix/);
  assert.equal(plan.remove.length, 0);
  // A real prefix (install.json present) is allowed.
  fs.writeFileSync(path.join(dir, "install.json"), "{}");
  const ok = install.planUninstall({ prefix: dir, purge: true });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.remove, [dir]);
});

/* ── runInstall execution steps carry ms; skips carry null ── */

test("runInstall execution steps record wall time (ms) and a run total", async () => {
  const prefix = tmp("winkit-timing-");
  let t = 0;
  const clock = { now: () => (t += 7, t) };
  const r = await install.runInstall(
    { prefix, source: ROOT, runner: true, start: false, skipDeps: true, skipBuild: true, json: true },
    { hasGit: true, hasDocker: false, exec: () => ({ ok: true, status: 0, stdout: "", stderr: "" }), clock },
  );
  assert.equal(r.code, 0, JSON.stringify(r.result && r.result.steps));
  const result = r.result;
  assert.ok(result.timing, "result.timing must exist");
  assert.equal(typeof result.timing.totalMs, "number");
  assert.ok(result.timing.totalMs >= 0);
  for (const st of result.steps) {
    assert.ok("ms" in st, `step ${st.id} must carry ms`);
    if (st.status === "ok") {
      assert.equal(typeof st.ms, "number", `ok step ${st.id} must have a numeric ms`);
      assert.ok(st.ms >= 0);
    } else {
      assert.equal(st.ms, null, `skip step ${st.id} must have ms null`);
    }
  }
  const byId = Object.fromEntries(result.steps.map((s) => [s.id, s]));
  assert.equal(byId.prefix.status, "ok");
  assert.equal(byId.source.status, "ok");
  assert.equal(byId.config.status, "ok");
  assert.equal(byId.launcher.status, "ok");
  assert.equal(byId.deps.status, "skip");
  assert.equal(byId.build.status, "skip");
  assert.equal(byId.start.status, "skip");
  assert.ok(byId.prefix.ms >= 0);
  assert.equal(byId.deps.ms, null);
});

/* ── ensureOllama step ms with an injected clock ── */

test("ensureOllama step records: ok steps carry ms, the model skip carries null", async () => {
  const prefix = tmp("winkit-ensure-timing-");
  let t = 0;
  const clock = { now: () => (t += 4, t) };
  const r = await ensureOllama({
    prefix,
    model: "qwen3:8b",
    deps: {
      fetch: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3:8b" }] }) }),
      exec: () => ({ ok: true, status: 0, stdout: "", stderr: "" }),
      clock,
    },
  });
  const ollama = r.steps.find((s) => s.id === "ollama");
  assert.equal(ollama.status, "ok");
  assert.equal(typeof ollama.ms, "number", "ok step ollama must carry a numeric ms");
  assert.ok(ollama.ms >= 0);
  const model = r.steps.find((s) => s.id === "model");
  assert.equal(model.status, "skip");
  assert.equal(model.ms, null, "skip step model must have ms null");
});

/* ── runInstall start/vm steps record wall time (ms) ── */

test("runInstall start and vm steps record wall time (ms) and a run total", async () => {
  const prefix = tmp("winkit-timing-start-");
  let t = 0;
  const clock = { now: () => (t += 5, t) };
  const deps = {
    hasGit: true,
    hasDocker: false,
    hardware: { platform: "linux", arch: "x64", cpuModel: "CPU", cores: 8, ramGb: 16, diskFreeGb: 200, gpu: null },
    ensureOllama: async () => ({
      steps: [
        { id: "ollama", status: "ok", detail: "Ollama already running at http://127.0.0.1:11434", ms: 3 },
        { id: "model", status: "skip", detail: "qwen3:8b already pulled", ms: null },
      ],
      installedByHelper: false,
      pulledByHelper: false,
    }),
    startServices: async () => ({ ok: true, summary: "daemon: up" }),
    clock,
  };
  const r = await install.runInstall(
    { prefix, source: ROOT, web: false, skipDeps: true, skipBuild: true, json: true, open: false },
    deps,
  );
  assert.equal(r.code, 0, JSON.stringify(r.result && r.result.steps));
  const byId = Object.fromEntries(r.result.steps.map((s) => [s.id, s]));
  assert.equal(byId.start.status, "ok", "start step ok when startServices succeeds");
  assert.equal(typeof byId.start.ms, "number");
  assert.ok(byId.start.ms >= 0);
  assert.equal(byId.vm.status, "warn", "no Docker -> honest VM warn");
  assert.equal(typeof byId.vm.ms, "number");
  assert.ok(byId.vm.ms >= 0);
  assert.equal(typeof r.result.timing.totalMs, "number");
  assert.ok(r.result.timing.totalMs >= 0);
});

/* ── runHelper step ms + run total ── */

test("runHelper step records carry ms (ok/fail numeric, skip null) and timing.totalMs", async () => {
  const prefix = tmp("winkit-helper-timing-");
  fs.mkdirSync(path.join(prefix, "logs"), { recursive: true });
  fs.writeFileSync(path.join(prefix, "token"), "operator-token-fixture\n", { mode: 0o600 });
  let t = 0;
  const clock = { now: () => (t += 3, t) };
  const r = await runHelper(
    { prefix, model: null, vm: true, open: false, dryRun: false, check: false, json: true, skipOllamaInstall: false },
    {
      platform: "linux",
      exec: () => ({ ok: true, status: 0, stdout: "", stderr: "" }),
      log: () => {},
      sleep: async () => {},
      clock,
      hardware: { platform: "linux", arch: "x64", cpuModel: "CPU", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 200 },
      ollama: { binary: true, online: true, models: [] },
      ensureOllama: async () => ({
        steps: [{ id: "model", status: "ok", detail: "qwen3:8b pulled", ms: 4 }],
        installedByHelper: false,
        pulledByHelper: true,
      }),
      installWinkit: async () => ({ code: 0 }),
      startVm: async () => ({ action: "created" }),
      requestPairCode: async () => {
        fs.appendFileSync(path.join(prefix, "logs", "daemon.log"), "pairing code, valid 2 min:\n  http://localhost:3000/#pair=fixturecode123\n");
      },
    },
  );
  assert.equal(r.code, 0, JSON.stringify(r.result));
  const result = r.result;
  assert.equal(typeof result.timing.totalMs, "number", "runHelper result.timing.totalMs must be a number");
  assert.ok(result.timing.totalMs >= 0);
  for (const st of result.results) {
    assert.ok("ms" in st, `step ${st.id} must carry ms`);
    if (st.status === "ok" || st.status === "fail") {
      assert.equal(typeof st.ms, "number", `ok/fail step ${st.id} must have a numeric ms`);
      assert.ok(st.ms >= 0);
    } else {
      assert.equal(st.ms, null, `skip step ${st.id} must have ms null`);
    }
  }
  const modelStep = result.results.find((s) => s.id === "model");
  assert.equal(modelStep.status, "ok");
  assert.equal(modelStep.ms, 4, "merged ensureOllama sub-step forwards its own ms");
});

/* ── honest failure summary: no "Winkit is installed." when a step failed ── */

test("runInstall reports a failed start step and ok=false (no success claim)", async () => {
  const prefix = tmp("winkit-timing-fail-");
  const r = await install.runInstall(
    { prefix, source: ROOT, runner: true, start: true, skipDeps: true, skipBuild: true, json: true },
    { hasGit: true, hasDocker: false, exec: () => ({ ok: true, status: 0, stdout: "", stderr: "" }), startServices: async () => ({ ok: false, summary: "daemon did not become healthy in time" }) },
  );
  assert.equal(r.code, 1);
  const startStep = r.result.steps.find((s) => s.id === "start");
  assert.equal(startStep.status, "fail");
  assert.equal(startStep.detail, "daemon did not become healthy in time");
  assert.equal(r.result.ok, false);
  // The installer must not claim "Winkit is installed." when a step failed.
  const src = fs.readFileSync(path.join(ROOT, "scripts", "install.mjs"), "utf8");
  assert.match(src, /finished with .* failed step\(s\)/);
});
