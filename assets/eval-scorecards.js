/* Winkit agent evaluation scorecards.
   Benchmarks measure isolated answers; delegation buys completed tasks.
   This module aggregates real run journals per provider/model:
   whole-task completion, retries, error recovery, verified correctness,
   cost per successful task, and time to successful completion.
   Small samples are shrunk toward a neutral prior and shown with Wilson
   intervals + n. Catalog/benchmark data is only a labeled cold-start
   prior. Pure: browser (window.WinkitEval) and Node (module.exports). */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WinkitEval = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";
  const TERMINAL = new Set(["done", "failed", "time-up", "step-limit", "killed", "interrupted"]);
  const DONE = new Set(["done", "time-up", "step-limit"]);
  const PRIOR = { alpha: 2, beta: 2 }; // neutral Beta(2,2): 1/1 != proven
  const MIN_N = 5;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const str = (v, cap) => String(v == null ? "" : v).slice(0, cap || 160);
  const median = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  function wilson(successes, n, z) {
    if (!n) return { low: 0, high: 1 };
    const zz = (z || 1.96) ** 2, p = successes / n;
    const den = 1 + zz / n;
    const center = (p + zz / (2 * n)) / den;
    const half = ((z || 1.96) * Math.sqrt((p * (1 - p) + zz / (4 * n)) / n)) / den;
    return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
  }
  function routeOf(run) {
    const cp = run && typeof run.checkpoint === "object" ? run.checkpoint : {};
    const providerId = str(run.providerId || cp.providerId || run.provider || "", 80);
    const model = str(run.model || cp.model || "", 160);
    return { providerId: providerId || "unknown", model: model || "unknown" };
  }
  function runCost(run, pricing, key) {
    const direct = num(run.costUsd);
    if (direct != null) return direct;
    const price = pricing && pricing[key];
    const t = run.tokens || {};
    const prompt = num(t.prompt), completion = num(t.completion);
    if (!price || prompt == null || completion == null || num(price.in) == null || num(price.out) == null) return null;
    return (prompt * price.in + completion * price.out) / 1e6;
  }
  function buildScorecards(runs, options) {
    const opts = options || {};
    const groups = new Map();
    for (const run of Array.isArray(runs) ? runs.slice(0, 5000) : []) {
      if (!run || typeof run !== "object" || !TERMINAL.has(run.status)) continue;
      const { providerId, model } = routeOf(run);
      const key = providerId + "/" + model;
      let g = groups.get(key);
      if (!g) {
        g = { key, providerId, model, n: 0, completed: 0, verified: 0, retries: 0,
          recoveryRuns: 0, recovered: 0, costUsd: 0, costedRuns: 0,
          successTimes: [], tokens: 0 };
        groups.set(key, g);
      }
      const journal = Array.isArray(run.journal) ? run.journal.slice(0, 1000) : [];
      const retries = journal.filter((j) => j && (j.kind === "retry" || j.kind === "fallback")).length;
      const hadRecoveryEvent = retries > 0 || journal.some((j) => j && j.kind === "resumed");
      const completed = DONE.has(run.status);
      const verified = completed && run.verification === "verified";
      g.n++; g.completed += completed ? 1 : 0; g.verified += verified ? 1 : 0;
      g.retries += retries;
      if (hadRecoveryEvent) { g.recoveryRuns++; if (completed) g.recovered++; }
      const cost = runCost(run, opts.pricing, key);
      if (cost != null) { g.costUsd += cost; g.costedRuns++; }
      if (verified && num(run.elapsedMs) != null) g.successTimes.push(run.elapsedMs);
      if (run.tokens && num(run.tokens.total) != null) g.tokens += run.tokens.total;
    }
    return [...groups.values()].map((g) => {
      const completionRate = g.n ? g.completed / g.n : null;
      const verifiedRate = g.n ? g.verified / g.n : null;
      const shrunkSuccessRate = (g.verified + PRIOR.alpha) / (g.n + PRIOR.alpha + PRIOR.beta);
      return {
        ...g,
        completionRate, verifiedRate,
        completionCI: wilson(g.completed, g.n),
        verifiedCI: wilson(g.verified, g.n),
        shrunkSuccessRate,
        retriesPerTask: g.n ? g.retries / g.n : null,
        recoveryRate: g.recoveryRuns ? g.recovered / g.recoveryRuns : null,
        // All measured spend (including failures) divided by verified
        // successes: the number a buyer actually cares about.
        costPerSuccessUsd: g.verified && g.costedRuns ? g.costUsd / g.verified : null,
        costCoverage: g.n ? g.costedRuns / g.n : 0,
        medianTimeToSuccessMs: median(g.successTimes),
        insufficientData: g.n < MIN_N,
        evidence: "trajectory",
      };
    }).sort((a, b) => b.shrunkSuccessRate - a.shrunkSuccessRate || b.n - a.n);
  }
  function rankCandidates(candidates, options) {
    const opts = options || {};
    const exploreEvery = Math.max(0, Math.trunc(opts.exploreEvery ?? 10));
    const exploring = exploreEvery > 0 && Number(opts.runOrdinal) > 0 && Number(opts.runOrdinal) % exploreEvery === 0;
    const ranked = (Array.isArray(candidates) ? candidates : []).map((c, index) => {
      const card = c.scorecard || null;
      const prior = Math.min(0.95, Math.max(0.01, num(c.priorSuccessRate) ?? 0.5));
      const success = card && card.n ? card.shrunkSuccessRate : prior;
      const attempt = num(c.expectedAttemptCostUsd);
      const expected = attempt == null ? null : attempt / Math.max(success, 0.01);
      return { ...c, index, successProbability: success,
        expectedCostPerSuccessUsd: expected,
        evidence: card && card.n ? "trajectory" : "catalog-prior",
        insufficientData: !card || card.insufficientData,
        exploration: false,
        // Unknown cost cannot win on price; rank by success then cost.
        score: expected == null ? 1e9 - success : expected };
    }).sort((a, b) => a.score - b.score || b.successProbability - a.successProbability || a.index - b.index);
    if (exploring) {
      const cold = ranked.find((c) => c.evidence === "catalog-prior");
      if (cold) {
        cold.exploration = true;
        return [cold, ...ranked.filter((c) => c !== cold)];
      }
    }
    return ranked;
  }
  function formatCard(card) {
    if (!card || !card.n) return "insufficient data (n=0)";
    const pct = (v) => v == null ? "—" : Math.round(v * 100) + "%";
    const ci = card.completionCI;
    return `${card.providerId}/${card.model}: ${pct(card.completionRate)} complete ` +
      `(95% CI ${pct(ci.low)}–${pct(ci.high)}, n=${card.n})` +
      (card.insufficientData ? ", insufficient data" : "") +
      `, ${card.retriesPerTask.toFixed(2)} retries/task` +
      (card.recoveryRate == null ? "" : `, ${pct(card.recoveryRate)} recovery`) +
      (card.costPerSuccessUsd == null ? ", cost/success unknown" : `, $${card.costPerSuccessUsd.toFixed(4)}/verified success`);
  }
  return { buildScorecards, rankCandidates, wilson, formatCard, MIN_N };
});
