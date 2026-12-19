import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, daemon } from "./helpers.mjs";
import { MODEL_CATALOG } from "../shared/hardware.mjs";
import { DEFAULT_RESERVE_GB, catalogEntry } from "../shared/ollama-catalog.mjs";
import { PersistentRunEngine } from "../daemon/runs/persistent.mjs";
import { PersistentGovernor } from "../shared/persistent-governor.mjs";
import { normalizePersistentSpec } from "../shared/persistent-mode.mjs";

const L = await import("../src/lib/landing.ts");
const PM = await import("../src/lib/persistentMode.ts");

test("seam 4: helper MODEL_CATALOG is derived from the one ollama catalog", () => {
  assert.ok(MODEL_CATALOG.length >= 5);
  for (const m of MODEL_CATALOG) {
    const e = catalogEntry(m.id);
    assert.ok(e, `${m.id} must exist in shared/ollama-catalog.mjs`);
    assert.equal(m.downloadGb, e.sizeGB, m.id);
    assert.equal(m.paramsB, e.paramsB, m.id);
    assert.equal(m.minRamGb, e.minRamGB + DEFAULT_RESERVE_GB, m.id);
    assert.equal(e.toolCalling, "native", `${m.id} helper pick must tool-call`);
  }
  const mins = MODEL_CATALOG.map((m) => m.minRamGb);
  assert.deepEqual(mins, [...mins].sort((a, b) => a - b), "tiers ascending");
});

test("seam 1: daemon reads helper.json; landing prefers it over host report", () => {
  const home = tmp("winkit-helper-");
  assert.equal(daemon.readHelperProfile(home), null);
  fs.writeFileSync(
    path.join(home, "helper.json"),
    JSON.stringify({
      format: "winkit-helper",
      version: 1,
      installedAt: "2026-12-18T00:00:00Z",
      hardware: { platform: "darwin", arch: "arm64", cpuModel: "Apple M3", cores: 10, ramGb: 32, diskFreeGb: 200, gpu: { vendor: "apple", model: "Apple M3", vramGb: 0, unified: true } },
      model: "qwen3:32b",
      ollamaHost: "http://127.0.0.1:11434",
      vm: { id: "medium", cpus: 4, memGb: 4, diskGb: 20 },
      warnings: [],
    }),
  );
  const profile = daemon.readHelperProfile(home);
  assert.equal(profile.source, "helper");
  assert.equal(profile.model, "qwen3:32b");
  assert.equal(profile.hardware.ramGb, 32);

  const hw = L.daemonHardware({
    host: { platform: "linux", cores: 4, memTotal: 8 * 1024 ** 3 },
    helper: profile,
  });
  assert.equal(hw.source, "helper");
  assert.equal(hw.ramGb, 32);
  assert.equal(hw.cores, 10);
  // Cached profile round-trips through the localStorage parser.
  const cached = L.parseHelperProfile(JSON.stringify(hw));
  assert.equal(cached.ramGb, 32);
  assert.equal(cached.cores, 10);
});

test("seam 2: machine presence only for local installs; env forces", () => {
  const home = tmp("winkit-presence-");
  assert.equal(daemon.machinePresenceEnabled(home, {}), false, "remote daemon must not claim machine presence");
  fs.writeFileSync(path.join(home, "install.json"), "{}");
  assert.equal(daemon.machinePresenceEnabled(home, {}), true);
  assert.equal(daemon.machinePresenceEnabled(home, { WINKIT_MACHINE_PRESENCE: "0" }), false);
  assert.equal(daemon.machinePresenceEnabled(tmp("winkit-presence2-"), { WINKIT_MACHINE_PRESENCE: "1" }), true);
  assert.match(daemon.MACHINE_DEVICE_ID, /^machine-/);
});

test("seam 3: engine status view maps to panel run/report shapes", () => {
  const run = PM.parsePersistentRun({
    persistentId: "persist-abc",
    state: "sleeping",
    budget: { durationMs: 3_600_000, tokenCeiling: 500_000 },
    usage: { elapsedMs: 60_000, tokens: 12_000, costUsd: 0.5, chains: 2 },
    startedAt: 1_700_000_000_000,
  });
  assert.equal(run.id, "persist-abc");
  assert.equal(run.status, "running", "sleeping is still a live run");
  assert.equal(run.consumed.tokens, 12_000);
  assert.equal(run.consumed.cost, 0.5);
  assert.equal(PM.parsePersistentRun({ state: "stopped", budget: {}, usage: {} }).status, "killed");
  assert.equal(PM.parsePersistentRun({ state: "error", budget: {}, usage: {} }).status, "failed");
});

test("seam 3: governor wired into engine — usage, progress, ceiling finish", async () => {
  const norm = normalizePersistentSpec({ objective: "ship it", budget: { durationMs: 60 * 60_000, tokenCeiling: 100 } });
  assert.equal(norm.ok, true, JSON.stringify(norm.errors));
  const governor = new PersistentGovernor({ budget: norm.spec.budget, stall: { windowMs: 60_000, maxStalls: 2 } });
  let chains = 0;
  const engine = new PersistentRunEngine({
    persistentId: "persist-gov-test",
    workspaceId: "default",
    spec: norm.spec,
    governor,
    setIntervalFn: () => 0,
    clearIntervalFn: () => {},
    executeChain: async ({ reportPhase }) => {
      chains += 1;
      reportPhase("execute");
      return { runId: `run-${chains}`, status: "completed", text: "working", tokens: 60, costUsd: 0 };
    },
  });
  const snap = await engine.start();
  assert.equal(snap.state, "budget-exhausted", "token ceiling finishes as budget-exhausted, not stopped");
  assert.equal(chains, 2, "60+60 tokens crosses the 100 ceiling after chain 2");
  assert.equal(governor.snapshot().remaining.tokensUsed, 120);
  assert.ok(governor.events.some((e) => e.type === "governor.budget-exhausted"));
  assert.equal(engine.statusView().governor.remaining.tokensUsed, 120);
});

test("seam 3: governor stall escalation pauses the engine", async () => {
  let now = 1_000_000;
  const norm = normalizePersistentSpec({ objective: "stall", budget: { durationMs: 60 * 60_000 } });
  const governor = new PersistentGovernor({
    budget: norm.spec.budget,
    stall: { windowMs: 1_000, maxStalls: 0 },
    now: () => now,
  });
  const engine = new PersistentRunEngine({
    persistentId: "persist-stall-test",
    workspaceId: "default",
    spec: norm.spec,
    governor,
    now: () => now,
    setIntervalFn: () => 0,
    clearIntervalFn: () => {},
    executeChain: async () => {
      now += 5_000; // chain runs long with no phase/progress report
      engine.tick(); // heartbeat cadence: governor sees the stall window pass
      return { status: "completed", text: "still working", tokens: 1, costUsd: 0 };
    },
  });
  const loop = engine.start();
  // Escalation parks the engine in paused; stop it to settle the loop.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(engine.pauseRequested, true);
  assert.match(engine.pauseReason, /stall escalation/);
  engine.stop();
  const snap = await loop;
  assert.equal(snap.state, "stopped");
});
