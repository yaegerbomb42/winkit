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
    // Cached prompt tokens bill at cachedIn (or alphaCache x in), never full
    // price and never free-by-assumption; unknown cache price = full price.
    const cached = Math.min(prompt, num(t.cached) ?? 0);
    const cachedRate = num(price.cachedIn) ?? (num(price.alphaCache) != null ? price.in * price.alphaCache : price.in);
    return ((prompt - cached) * price.in + cached * cachedRate + completion * price.out) / 1e6;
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
          fullCostUsd: 0, verifierCostUsd: 0, humanCostUsd: 0, computeCostUsd: 0,
          humanInterventions: 0, tasks: new Map(), observations: [], attempts: [],
          successTimes: [], tokens: 0 };
        groups.set(key, g);
      }
      const journal = Array.isArray(run.journal) ? run.journal.slice(0, 1000) : [];
      const retries = journal.filter((j) => j && (j.kind === "retry" || j.kind === "fallback")).length;
      const hadError = journal.some((j) => j && ["error","tool-error","tool_error","verifier-reject","exception"].includes(j.kind));
      const hadRecoveryEvent = retries > 0 || hadError || journal.some((j) => j && j.kind === "resumed");
      const completed = DONE.has(run.status);
      const verified = completed && run.verification === "verified";
      g.n++; g.completed += completed ? 1 : 0; g.verified += verified ? 1 : 0;
      g.retries += retries;
      if (hadRecoveryEvent) { g.recoveryRuns++; if (completed) g.recovered++; }
      const cost = runCost(run, opts.pricing, key);
      const vCost = num(run.verifierCostUsd) ?? 0, hCost = num(run.humanCostUsd) ?? 0, cCost = num(run.computeCostUsd) ?? 0;
      if (cost != null) { g.costUsd += cost; g.costedRuns++; g.fullCostUsd += cost + vCost + hCost + cCost; }
      g.verifierCostUsd += vCost; g.humanCostUsd += hCost; g.computeCostUsd += cCost;
      if (run.humanIntervened) g.humanInterventions++;
      const taskId = str(run.taskId || run.objectiveId || run.id || key + "#" + g.n, 160);
      if (!g.tasks.has(taskId)) g.tasks.set(taskId, []);
      g.tasks.get(taskId).push(verified ? 1 : 0);
      if (num(run.elapsedMs) != null) g.observations.push({ ms: run.elapsedMs, event: verified ? 1 : 0 });
      g.attempts.push({ taskId, cost: cost == null ? null : cost + vCost + hCost + cCost, verified });
      if (verified && num(run.elapsedMs) != null) g.successTimes.push(run.elapsedMs);
      if (run.tokens && num(run.tokens.total) != null) g.tokens += run.tokens.total;
    }
    return [...groups.values()].map((g) => {
      const completionRate = g.n ? g.completed / g.n : null;
      const verifiedRate = g.n ? g.verified / g.n : null;
      const shrunkSuccessRate = (g.verified + PRIOR.alpha) / (g.n + PRIOR.alpha + PRIOR.beta);
      const { tasks, observations, attempts, ...pub } = g;
      return {
        ...pub,
        completionRate, verifiedRate,
        completionCI: wilson(g.completed, g.n),
        verifiedCI: wilson(g.verified, g.n),
        shrunkSuccessRate,
        retriesPerTask: g.n ? g.retries / g.n : null,
        recoveryRate: g.recoveryRuns ? g.recovered / g.recoveryRuns : null,
        // All measured spend (including failures) divided by verified
        // successes: the number a buyer actually cares about.
        costPerSuccessUsd: g.verified && g.costedRuns ? g.costUsd / g.verified : null,
        // Full CPST: inference + verifier + human cleanup + compute, all
        // attempts (failures included) over verified successes.
        cpstFullUsd: g.verified && g.costedRuns ? g.fullCostUsd / g.verified : null,
        cpstCI: bootstrapCpstCI(g.attempts, opts.bootstrap),
        passHat3: passHatK([...g.tasks.values()], 3),
        passHat4: passHatK([...g.tasks.values()], 4),
        repeatedTasks: [...g.tasks.values()].filter((t) => t.length >= 3).length,
        tts: kaplanMeierTTS(g.observations),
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

  // --- CPST measurement design (docs/cpst-measurement.md) ---
  const clamp01 = (v) => Math.min(1, Math.max(0, num(v) ?? 0));
  function comb(n, k) { if (k < 0 || k > n) return 0; let r = 1; for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1); return r; }
  // pass^k (tau-bench): probability all k trials of a task succeed, averaged
  // over tasks with >=k trials. Null when no task qualifies: no fake number.
  function passHatK(trialsPerTask, k) {
    const kk = Math.max(1, Math.trunc(k || 3));
    const scores = (Array.isArray(trialsPerTask) ? trialsPerTask : [])
      .filter((t) => Array.isArray(t) && t.length >= kk)
      .map((t) => comb(t.filter(Boolean).length, kk) / comb(t.length, kk));
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  }
  function horizonReliability(perStep, steps) { return Math.pow(clamp01(perStep), Math.max(0, Math.trunc(steps || 0))); }
  function zeroFailureUpperBound(n) { return n > 0 ? 1 - Math.pow(0.05, 1 / n) : 1; }
  // Bounded retries: correlated per-attempt rates supported via rates[].
  function expectedCpst(o) {
    o = o || {};
    const rates = Array.isArray(o.rates) && o.rates.length ? o.rates.map(clamp01)
      : Array.from({ length: Math.max(1, Math.trunc(o.maxAttempts || 1)) }, () => clamp01(o.successRate));
    let failProd = 1, expectedAttempts = 0;
    for (let j = 0; j < rates.length; j++) { expectedAttempts += failProd; failProd *= 1 - rates[j]; }
    const successProbability = 1 - failProd;
    const perAttempt = (num(o.attemptCost) ?? 0) + (num(o.verifierCost) ?? 0) + (num(o.computeCost) ?? 0);
    const expectedCost = expectedAttempts * perAttempt + failProd * (num(o.humanCost) ?? 0);
    return { successProbability, expectedAttempts, expectedCost,
      cpst: successProbability > 0 ? expectedCost / successProbability : null };
  }
  // Cheap-local first, escalate to frontier on failure/verifier reject.
  function fallbackRouteCpst(o) {
    o = o || {};
    const pL = clamp01(o.pLocal), pF = clamp01(o.pFrontier);
    const successProbability = pL + (1 - pL) * pF;
    const expectedCost = (num(o.costLocal) ?? 0)
      + (1 - pL) * ((num(o.costFrontier) ?? 0) + (num(o.verifierCost) ?? 0))
      + (1 - successProbability) * (num(o.humanCost) ?? 0);
    return { successProbability, expectedCost,
      cpst: successProbability > 0 ? expectedCost / successProbability : null,
      escalates: 1 - pL };
  }
  // Kaplan-Meier time-to-success: failures/timeouts are right-censored, never
  // dropped (dropping them biases p50/p90 down). Unreached quantile = null.
  function kaplanMeierTTS(observations) {
    const obs = (Array.isArray(observations) ? observations : [])
      .filter((x) => x && num(x.ms) != null).map((x) => ({ ms: x.ms, event: x.event ? 1 : 0 }))
      .sort((a, b) => a.ms - b.ms);
    let survival = 1; const curve = [];
    for (let i = 0; i < obs.length;) {
      const t = obs[i].ms; let d = 0, j = i;
      while (j < obs.length && obs[j].ms === t) { d += obs[j].event; j++; }
      const atRisk = obs.length - i;
      if (d) survival *= 1 - d / atRisk;
      curve.push({ ms: t, survival }); i = j;
    }
    const q = (p) => { const hit = curve.find((c) => 1 - c.survival >= p); return hit ? hit.ms : null; };
    const p50Ms = q(0.5), p90Ms = q(0.9);
    return { n: obs.length, events: obs.filter((x) => x.event).length,
      censored: obs.filter((x) => !x.event).length,
      p50Ms, p90Ms, p50Reached: p50Ms != null, p90Reached: p90Ms != null,
      successByEnd: curve.length ? 1 - curve[curve.length - 1].survival : null };
  }
  // Cluster bootstrap (resample tasks, not attempts) for the CPST ratio.
  // Deterministic seeded RNG so scorecards are reproducible.
  function bootstrapCpstCI(attempts, options) {
    const opts = options || {}, draws = Math.min(10000, Math.max(0, Math.trunc(opts.draws ?? 2000)));
    const byTask = new Map();
    for (const a of attempts || []) {
      if (a.cost == null) continue;
      if (!byTask.has(a.taskId)) byTask.set(a.taskId, []);
      byTask.get(a.taskId).push(a);
    }
    const clusters = [...byTask.values()];
    if (!draws || clusters.length < 2) return null;
    let seed = (opts.seed ?? 0x9e3779b9) >>> 0;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const ratios = [];
    for (let d = 0; d < draws; d++) {
      let cost = 0, ok = 0;
      for (let i = 0; i < clusters.length; i++)
        for (const a of clusters[Math.floor(rand() * clusters.length)]) { cost += a.cost; ok += a.verified ? 1 : 0; }
      if (ok) ratios.push(cost / ok);
    }
    if (ratios.length < draws / 2) return null;
    ratios.sort((a, b) => a - b);
    return { low: ratios[Math.floor(0.025 * ratios.length)],
      high: ratios[Math.min(ratios.length - 1, Math.floor(0.975 * ratios.length))],
      draws: ratios.length, clusters: clusters.length };
  }
  // Attempt ledger: one row per attempt, schema in docs/cpst-measurement.md.
  // Every terminal attempt is kept (survivorship bias guard); invalid excluded
  // only when the run itself is marked invalid.
  function buildAttemptLedger(runs, options) {
    const opts = options || {};
    return (Array.isArray(runs) ? runs.slice(0, 5000) : [])
      .filter((r) => r && typeof r === "object" && TERMINAL.has(r.status))
      .map((run, i) => {
        const { providerId, model } = routeOf(run);
        const journal = Array.isArray(run.journal) ? run.journal : [];
        const hadError = journal.some((j) => j && ["error","tool-error","tool_error","verifier-reject","exception","retry","fallback"].includes(j.kind));
        const verified = DONE.has(run.status) && run.verification === "verified";
        const t = run.tokens || {};
        return {
          attempt_id: str(run.id || "attempt-" + i, 160),
          task_id: str(run.taskId || run.objectiveId || run.id || "task-" + i, 160),
          task_bucket: str(run.taskBucket || "unbucketed", 40),
          parent_attempt: run.parentAttemptId ? str(run.parentAttemptId, 160) : null,
          attempt_idx: Math.max(1, Math.trunc(num(run.attemptIdx) ?? 1)),
          provider_id: providerId, model_id: model,
          prompt_ver: str(run.promptVersion || "", 80),
          route_tier: str(run.routeTier || "", 40),
          tokens_in: num(t.prompt) ?? 0, tokens_cached: num(t.cached) ?? 0, tokens_out: num(t.completion) ?? 0,
          cost_usd: runCost(run, opts.pricing, providerId + "/" + model),
          verifier_cost_usd: num(run.verifierCostUsd) ?? 0,
          human_cost_usd: num(run.humanCostUsd) ?? 0,
          compute_cost_usd: num(run.computeCostUsd) ?? 0,
          had_error: hadError, recovered: hadError && verified,
          human_intervened: !!run.humanIntervened,
          outcome: run.invalid ? "invalid" : verified ? "auto_ok"
            : run.humanIntervened && DONE.has(run.status) ? "assisted"
            : run.status === "time-up" ? "timeout" : "fail",
          elapsed_ms: num(run.elapsedMs),
        };
      });
  }
  // Rollout gates: block when CPST regresses >10%, pass^3 drops >3pp, or
  // TTS p90 regresses >20% (heuristics, labeled as such in docs).
  function evaluateGates(baseline, candidate, thresholds) {
    const t = { cpstRegression: 0.10, passHatDrop: 0.03, ttsRegression: 0.20, ...(thresholds || {}) };
    const failures = [], warnings = [];
    const b = baseline || {}, c = candidate || {};
    if (b.cpstFull != null && c.cpstFull != null && c.cpstFull > b.cpstFull * (1 + t.cpstRegression))
      failures.push(`CPST regressed ${b.cpstFull} -> ${c.cpstFull} (> ${t.cpstRegression * 100}%)`);
    if (b.passHat3 != null && c.passHat3 != null && c.passHat3 < b.passHat3 - t.passHatDrop)
      failures.push(`pass^3 dropped ${b.passHat3} -> ${c.passHat3} (> ${t.passHatDrop} )`);
    if (b.ttsP90Ms != null && c.ttsP90Ms != null && c.ttsP90Ms > b.ttsP90Ms * (1 + t.ttsRegression))
      failures.push(`TTS p90 regressed ${b.ttsP90Ms} -> ${c.ttsP90Ms}ms`);
    if (c.recoveryRate != null && c.recoveryRate < 0.65)
      warnings.push(`recovery rate ${c.recoveryRate} below 0.65 target (heuristic)`);
    if (c.cpstFull == null || c.passHat3 == null)
      warnings.push("insufficient data for CPST/pass^3 gate; do not treat as pass");
    return { pass: failures.length === 0, failures, warnings, thresholds: t };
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
      (card.cpstFullUsd == null ? ", CPST unknown" : `, CPST $${card.cpstFullUsd.toFixed(4)}/verified success` +
        (card.cpstCI ? ` (95% CI $${card.cpstCI.low.toFixed(4)}–$${card.cpstCI.high.toFixed(4)})` : "")) +
      (card.passHat3 == null ? ", pass^3 insufficient repeats" : `, pass^3 ${pct(card.passHat3)}`) +
      (card.tts && card.tts.p90Ms != null ? `, TTS p90 ${Math.round(card.tts.p90Ms / 1000)}s` : "");
  }
  return { buildScorecards, rankCandidates, wilson, formatCard, MIN_N, passHatK, horizonReliability, zeroFailureUpperBound, expectedCpst, fallbackRouteCpst, kaplanMeierTTS, bootstrapCpstCI, buildAttemptLedger, evaluateGates };
});
