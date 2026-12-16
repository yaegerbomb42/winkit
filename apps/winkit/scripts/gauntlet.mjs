#!/usr/bin/env node
/**
 * The Winkit Gauntlet — CLI runner.
 *
 *   node --import ./tests/register-ts-loader.mjs scripts/gauntlet.mjs [options]
 *
 * Runs the 10-task torture benchmark, prints a scoreboard, persists a timestamped
 * JSON run to `.winkit/gauntlet/` and (by default) diffs it against the previous
 * baseline run.
 *
 * Options:
 *   --home <dir>     override the gauntlet home (default ~/.winkit)
 *   --tasks a,b,c    run only the listed task ids
 *   --json           machine-readable JSON output
 *   --no-delta       skip the baseline comparison
 *   --live           authorize live providers (same hermetic bench, no paid models)
 */
import { runGauntlet, computeDelta, latestBaseline, freshTmpDir, DEFAULT_GAUNTLET_HOME, GAUNTLET_DIR, roundMetric } from "../src/lib/gauntlet.ts";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes("--" + name);
  const flagValue = (name) => {
    const i = args.indexOf("--" + name);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
  };

  const home = flagValue("home") || DEFAULT_GAUNTLET_HOME();
  const only = flagValue("tasks") ? flagValue("tasks").split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  const json = flag("json");
  const withDelta = !flag("no-delta");
  const mode = flag("live") ? "live" : "fast";

  const ctx = { mode, home, tmpDir: freshTmpDir("gauntlet-run-"), deps: {} };

  const run = await runGauntlet(ctx, only);

  if (json) {
    const prev = withDelta ? latestBaseline(home) : null;
    const delta = prev ? computeDelta(prev, run) : null;
    process.stdout.write(JSON.stringify({ run, baseline: prev ? { runId: prev.runId, gauntletScore: prev.gauntletScore } : null, delta }, null, 2) + "\n");
    process.exit(0);
  }

  const pt = (s, w) => String(s).padEnd(w);
  console.log("\n  Winkit Gauntlet — scoreboard");
  console.log("  " + "-".repeat(88));
  console.log("  " + pt("task", 32) + pt("status", 9) + pt("score", 7) + pt("ms", 7) + "detail");
  console.log("  " + "-".repeat(88));
  for (const t of run.tasks) {
    console.log("  " + pt(t.id, 32) + pt(t.passed ? "PASS" : "FAIL", 9) + pt(String(t.score), 7) + pt(String(t.ms), 7) + t.detail);
  }
  console.log("  " + "-".repeat(88));
  console.log("  composite gauntletScore: " + run.gauntletScore + "/100");
  console.log("  mode: " + run.mode + "  startedAt: " + run.startedAt);
  const m = run.metrics;
  console.log(`  coldBootMs=${m.coldBootMs}  avgTurnaroundMs=${m.avgTurnaroundMs}  completionRate=${m.completionRate}`);
  console.log(`  contextTokenOverhead=${m.contextTokenOverhead}  rollbackIntegrityRate=${m.rollbackIntegrityRate}  errorRecoveryRate=${m.errorRecoveryRate}`);
  console.log("  scoreboard saved to " + path.join(GAUNTLET_DIR(home), run.runId + ".json"));

  const prev = withDelta ? latestBaseline(home) : null;
  if (prev && prev.runId !== run.runId) {
    const delta = computeDelta(prev, run);
    console.log("\n  delta vs baseline " + prev.runId + " (score " + prev.gauntletScore + " → " + run.gauntletScore + ", " + delta.scoreDeltaPct + "%)");
    for (const md of delta.metrics) {
      const pct = md.deltaPct === null ? "n/a" : (md.deltaPct >= 0 ? "+" : "") + md.deltaPct + "%";
      console.log(`    ${md.name.padEnd(22)} ${md.before} → ${md.after}  (${pct})`);
    }
  } else if (prev && prev.runId === run.runId) {
    console.log("\n  (this run is the current baseline)");
  } else {
    console.log("\n  no prior baseline yet — this run becomes the baseline");
  }

}
