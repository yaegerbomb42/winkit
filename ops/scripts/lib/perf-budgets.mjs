// Step 91 — performance budgets (pure core, no I/O).
//
// One frozen budget table for every surface the plan names: app bundle,
// landing page, provider catalog, and runtime (LCP/INP/CLS, API p95,
// trajectory render p95, catalog load p95). Verdicts are honest states:
// a metric nobody measured is "uncertain", never "pass", and growth past
// the regression allowance fails even under the absolute cap — that is
// what stops a 569KB app drifting to a 2000KB cap one PR at a time.
//
// Budgets are set from measured main (2026-12-22): app 569KB gzip /
// largest chunk 352KB / 14 requests; landing ~168KB gzip with 233KB raw
// inline script; catalog 1.02MB raw / 157KB gzip. Warn = start paying
// attention, fail = CI blocks. Tighten as the surfaces shrink; never
// loosen to make a red gate green without naming the debt.

const KB = 1024;
const budget = (warn, fail) => Object.freeze({ warn, fail });

export const PERF_BUDGETS = Object.freeze({
  app: Object.freeze({
    gzipBytes: budget(650 * KB, 800 * KB),
    largestGzipBytes: budget(400 * KB, 500 * KB),
    jsGzipBytes: budget(600 * KB, 750 * KB),
    requests: budget(20, 30),
    inlineScriptBytes: budget(32 * KB, 64 * KB),
  }),
  landing: Object.freeze({
    gzipBytes: budget(224 * KB, 288 * KB),
    largestGzipBytes: budget(96 * KB, 128 * KB),
    requests: budget(24, 36),
    inlineScriptBytes: budget(256 * KB, 320 * KB),
  }),
  catalog: Object.freeze({
    gzipBytes: budget(192 * KB, 256 * KB),
    rawBytes: budget(1280 * KB, 1536 * KB),
  }),
  // Runtime budgets are evaluated from real samples (evaluateSamples /
  // evaluateSurface) by whatever harness measures them. The static CI
  // gate does not measure them and reports them UNCERTAIN.
  runtime: Object.freeze({
    lcpMs: budget(2500, 4000),
    inpMs: budget(200, 500),
    cls: budget(0.1, 0.25),
    apiP95Ms: budget(800, 1500),
    trajectoryRenderP95Ms: budget(100, 250),
    catalogLoadP95Ms: budget(1000, 2000),
  }),
});

// Growth allowance vs a recorded baseline: fail when a metric grows by
// more than both 5% and the absolute floor (floor keeps tiny metrics
// from failing on noise; 5% keeps big ones honest).
export const REGRESSION = Object.freeze({ ratio: 0.05, floor: 8 * KB });
// Per-metric regression floors in the metric's own unit: an 8KB floor on
// requests/CLS/ms made those regressions mathematically unable to fail.
export function regressionFloor(metric) {
  if (metric.endsWith("Bytes")) return 8 * KB;
  if (metric === "requests") return 2;
  if (metric === "cls") return 0.02;
  if (metric.endsWith("Ms")) return 50;
  return 0;
}

const RANK = { pass: 0, warn: 1, uncertain: 2, fail: 3 };

export function evaluateMetric(metric, value, limits, opts = {}) {
  const base = { metric, value: value ?? null, warn: limits?.warn ?? null, fail: limits?.fail ?? null };
  // Invalid limits or non-number values never pass: NaN limits made every
  // comparison false and reported "pass".
  if (!limits || !Number.isFinite(limits.warn) || !Number.isFinite(limits.fail)
    || limits.warn < 0 || limits.fail < limits.warn) {
    return { ...base, status: "fail", reason: "invalid budget limits" };
  }
  if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
    return { ...base, status: "uncertain", reason: "not measured" };
  }
  if (!Number.isFinite(value)) {
    return { ...base, status: "fail", reason: "unbounded measurement" };
  }
  const baseline = opts.baseline;
  if (Number.isFinite(baseline) && baseline > 0) {
    const growth = value - baseline;
    const allowance = Math.max(baseline * REGRESSION.ratio, opts.floor ?? regressionFloor(metric));
    if (growth > allowance) {
      return {
        ...base, status: "fail", baseline,
        reason: `regression: +${Math.round(growth)} vs baseline ${Math.round(baseline)} (allowance ${Math.round(allowance)})`,
      };
    }
  }
  if (value > limits.fail) return { ...base, status: "fail", reason: `over fail budget ${limits.fail}` };
  if (value > limits.warn) return { ...base, status: "warn", reason: `over warn budget ${limits.warn}` };
  return { ...base, status: "pass", reason: "within budget" };
}

export function evaluateSurface(surface, measured = {}, baselines = {}) {
  // Own-property only: "constructor"/"__proto__" resolved through the
  // prototype to a truthy non-table and reported pass with zero verdicts.
  const table = Object.hasOwn(PERF_BUDGETS, surface) ? PERF_BUDGETS[surface] : null;
  if (!table) throw new Error(`unknown surface: ${surface}`);
  const verdicts = Object.entries(table).map(([metric, limits]) =>
    evaluateMetric(metric, measured?.[metric], limits, { baseline: baselines?.[metric] }));
  const status = verdicts.reduce(
    (worst, v) => (RANK[v.status] > RANK[worst] ? v.status : worst), "pass");
  return { surface, status, measured: { ...(measured ?? {}) }, verdicts };
}

// Nearest-rank percentile. Returns null for no samples — callers must
// surface that as UNCERTAIN, not 0.
export function percentile(samples, p) {
  if (!Array.isArray(samples) || !samples.length || samples.length > 100000) return null;
  if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) return null;
  if (samples.some((v) => typeof v !== "number" || !Number.isFinite(v) || v < 0)) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export const MIN_P95_SAMPLES = 20;

// A p95 from a handful of samples (or poisoned ones) proves nothing.
export function evaluateSamples(metric, samples, limits, opts = {}) {
  const clean = Array.isArray(samples) ? samples : [];
  if (clean.length < MIN_P95_SAMPLES || clean.some((s) => !Number.isFinite(s) || s < 0)) {
    return {
      metric, value: null, warn: limits.warn, fail: limits.fail,
      status: "uncertain",
      reason: `insufficient/invalid samples (${clean.length}, need ${MIN_P95_SAMPLES} finite)`,
    };
  }
  return evaluateMetric(metric, percentile(clean, 95), limits, opts);
}
