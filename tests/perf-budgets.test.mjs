/* Step 91 — performance budgets. The old gate only capped per-app gzip at
   warn 750KB / fail 2000KB: the landing page and the 1MB catalog were not
   measured at all, the largest chunk / request count / inline JS were
   unbounded, an app could grow 3.5x before failing, and there were no
   LCP/INP/API-p95/trajectory/catalog-load budgets. Missing measurements
   must read UNCERTAIN, never pass. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  PERF_BUDGETS, evaluateMetric, evaluateSurface, evaluateSamples, percentile,
} from "../ops/scripts/lib/perf-budgets.mjs";

test("budgets cover bundle, landing, catalog and runtime surfaces, frozen", () => {
  for (const s of ["app", "landing", "catalog", "runtime"]) assert.ok(PERF_BUDGETS[s], s);
  assert.ok(Object.isFrozen(PERF_BUDGETS) && Object.isFrozen(PERF_BUDGETS.app));
  // App fail budget must actually bite: measured 569KB gzip on main, so a
  // 2000KB cap (3.5x headroom) is not a budget.
  assert.ok(PERF_BUDGETS.app.gzipBytes.fail < 1024 * 1024);
  assert.ok(PERF_BUDGETS.app.largestGzipBytes.fail > 0);
  assert.ok(PERF_BUDGETS.runtime.lcpMs.fail <= 4000);
  assert.ok(PERF_BUDGETS.runtime.inpMs.fail <= 500);
  assert.ok(PERF_BUDGETS.runtime.apiP95Ms.fail > 0);
  assert.ok(PERF_BUDGETS.runtime.trajectoryRenderP95Ms.fail > 0);
  assert.ok(PERF_BUDGETS.runtime.catalogLoadP95Ms.fail > 0);
});

test("evaluateMetric: pass/warn/fail, missing is UNCERTAIN never pass", () => {
  const b = { warn: 100, fail: 200 };
  assert.equal(evaluateMetric("x", 50, b).status, "pass");
  assert.equal(evaluateMetric("x", 150, b).status, "warn");
  assert.equal(evaluateMetric("x", 250, b).status, "fail");
  assert.equal(evaluateMetric("x", undefined, b).status, "uncertain");
  assert.equal(evaluateMetric("x", null, b).status, "uncertain");
  assert.equal(evaluateMetric("x", NaN, b).status, "uncertain");
  assert.equal(evaluateMetric("x", -1, b).status, "uncertain");
  assert.equal(evaluateMetric("x", Infinity, b).status, "fail");
});

test("regression vs baseline fails even under the absolute cap", () => {
  const KB = 1024;
  const b = { warn: 750 * KB, fail: 2000 * KB };
  // 569KB -> 700KB is under warn but +23% growth: must not sail through.
  const v = evaluateMetric("gzipBytes", 700 * KB, b, { baseline: 569 * KB });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /regression/);
  // Small absolute growth inside the floor is noise, not a regression.
  assert.equal(evaluateMetric("gzipBytes", 575 * KB, b, { baseline: 569 * KB }).status, "pass");
  // Shrinkage is fine.
  assert.equal(evaluateMetric("gzipBytes", 500 * KB, b, { baseline: 569 * KB }).status, "pass");
});

test("evaluateSurface aggregates worst verdict and names every metric", () => {
  const r = evaluateSurface("app", { gzipBytes: 10, requests: 999 });
  assert.equal(r.status, "fail");
  assert.ok(r.verdicts.some((v) => v.metric === "requests" && v.status === "fail"));
  // Unmeasured budgeted metrics are uncertain, so surface cannot be "pass".
  const partial = evaluateSurface("runtime", { lcpMs: 100 });
  assert.equal(partial.status, "uncertain");
  assert.ok(partial.verdicts.filter((v) => v.status === "uncertain").length >= 4);
  assert.throws(() => evaluateSurface("nope", {}), /unknown surface/);
});

test("percentile is exact and sample evaluation needs enough samples", () => {
  assert.equal(percentile([1, 2, 3, 4, 100], 95), 100);
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([5], 95), 5);
  const few = evaluateSamples("apiP95Ms", [10, 20], PERF_BUDGETS.runtime.apiP95Ms);
  assert.equal(few.status, "uncertain"); // 2 samples cannot prove p95
  const many = evaluateSamples("apiP95Ms", Array(100).fill(100), PERF_BUDGETS.runtime.apiP95Ms);
  assert.equal(many.status, "pass");
  const slow = evaluateSamples("apiP95Ms", Array(100).fill(99999), PERF_BUDGETS.runtime.apiP95Ms);
  assert.equal(slow.status, "fail");
  const junk = evaluateSamples("apiP95Ms", [...Array(99).fill(100), NaN], PERF_BUDGETS.runtime.apiP95Ms);
  assert.equal(junk.status, "uncertain"); // poisoned samples never pass
});

test("perf-budget CLI measures landing + catalog and emits verdicts", () => {
  const out = execFileSync("node", ["ops/scripts/perf-budget.mjs", "--json"], { encoding: "utf8" });
  const r = JSON.parse(out);
  const names = r.surfaces.map((s) => s.surface);
  assert.ok(names.includes("landing"), "landing measured");
  assert.ok(names.includes("catalog"), "catalog measured");
  assert.ok(names.includes("app:winkit"), "app measured");
  for (const s of r.surfaces) {
    assert.ok(["pass", "warn", "fail", "uncertain"].includes(s.status), s.surface);
    assert.ok(s.verdicts.length >= 2, s.surface);
  }
  const catalog = r.surfaces.find((s) => s.surface === "catalog");
  assert.ok(catalog.measured.gzipBytes > 100 * 1024, "real catalog bytes");
  const landing = r.surfaces.find((s) => s.surface === "landing");
  assert.ok(landing.measured.gzipBytes > 50 * 1024, "real landing bytes");
  // Runtime metrics are not measured by this static gate: honest UNCERTAIN.
  const runtime = r.surfaces.find((s) => s.surface === "runtime");
  assert.equal(runtime.status, "uncertain");
});

test("audit fix: prototype surface / invalid limits / non-number values never pass", () => {
  for (const s of ["constructor", "__proto__", "toString"]) {
    assert.throws(() => evaluateSurface(s, {}), /unknown surface/);
  }
  assert.equal(evaluateMetric("x", 10, { warn: NaN, fail: NaN }).status, "fail");
  assert.equal(evaluateMetric("x", 10, { warn: 200, fail: 100 }).status, "fail");
  assert.equal(evaluateMetric("x", "999999", { warn: 100, fail: 200 }).status, "uncertain");
  assert.equal(evaluateMetric("x", true, { warn: 100, fail: 200 }).status, "uncertain");
  assert.equal(percentile([1, 2, 3], NaN), null);
  assert.equal(percentile([1, "x", 3], 95), null);
  assert.equal(percentile([1, 2, 3], 101), null);
});

test("audit fix: regression floors are per-unit (requests/CLS/ms can fail)", () => {
  assert.equal(evaluateMetric("requests", 30, { warn: 20, fail: 40 }, { baseline: 14 }).status, "fail");
  assert.equal(evaluateMetric("cls", 0.24, { warn: 0.1, fail: 0.25 }, { baseline: 0.05 }).status, "fail");
  assert.equal(evaluateMetric("lcpMs", 3900, { warn: 2500, fail: 4000 }, { baseline: 1000 }).status, "fail");
  assert.equal(evaluateMetric("gzipBytes", 105 * 1024, { warn: 200 * 1024, fail: 300 * 1024 }, { baseline: 100 * 1024 }).status, "pass");
});
