// Experiment registry (product sprint): every experiment declares its flag,
// variants, primary metric, and kill criteria up front. Assignment is sticky
// and deterministic from the anonymous id — same visitor, same variant,
// no server round-trip and no identity beyond the metrics anon id.
// Verdicts are honest: below the minimum sample the answer is
// "insufficient-data", never a winner.

export const EXPERIMENT_REGISTRY = [
  {
    id: "landing-abc",
    flag: "WINKIT_EXP_LANDING_ABC",
    status: "running",
    hypothesis:
      "Deadline framing ('give it a deadline, walk away') converts to second_task better than free/local or Brain-intelligence framing for indie builders.",
    primaryMetric: "second_task",
    variants: [
      { id: "deadline", label: "Deadline agent", weight: 1 },
      { id: "free-local", label: "Free & local", weight: 1 },
      { id: "brain", label: "Brain intelligence", weight: 1 },
    ],
    killCriteria: {
      // Business-plan kill rule, per variant: after 100 first runs, a variant
      // under 10% second-task is a product/positioning failure — kill it.
      minFirstRunsPerVariant: 100,
      killIfSecondTaskRateBelow: 0.1,
      // A variant may only be declared winner with a real margin.
      winnerMargin: 0.05,
    },
  },
];

export function experimentById(id) {
  return EXPERIMENT_REGISTRY.find((e) => e.id === id) || null;
}

// FNV-1a: small, stable across processes/browsers (no Math.random, no Date).
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

// A weight/count is only usable when finite: Infinity/NaN would poison the
// bucket math (everyone pinned to the last variant) or the verdicts below.
const usableWeight = (v) => {
  const n = Number(v?.weight);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const usableCount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Sticky weighted assignment: deterministic in (experimentId, anonId). */
export function assignVariant(experiment, anonId) {
  if (!experiment || !Array.isArray(experiment.variants) || !experiment.variants.length) return null;
  const total = experiment.variants.reduce((sum, v) => sum + usableWeight(v), 0);
  if (total <= 0) return experiment.variants[0].id;
  let bucket = hashString(experiment.id + ":" + String(anonId || "")) % total;
  for (const variant of experiment.variants) {
    bucket -= usableWeight(variant);
    if (bucket < 0) return variant.id;
  }
  return experiment.variants.at(-1).id;
}

/**
 * Evaluate one experiment against per-variant funnel stats
 * ({ [variantId]: { visit, first_run, second_task, votes } }).
 * Returns per-variant verdicts + overall state. Kill/winner only at/above
 * the registered minimum sample.
 */
export function evaluateExperiment(experiment, stats = {}) {
  const criteria = experiment?.killCriteria || {};
  const minRaw = Number(criteria.minFirstRunsPerVariant);
  const minFirstRuns = Number.isFinite(minRaw) && minRaw > 0 ? minRaw : 100;
  const killRaw = Number(criteria.killIfSecondTaskRateBelow ?? 0.1);
  const killBelow = Number.isFinite(killRaw) && killRaw >= 0 && killRaw <= 1 ? killRaw : 0.1;
  const marginRaw = Number(criteria.winnerMargin ?? 0.05);
  const margin = Number.isFinite(marginRaw) && marginRaw >= 0 ? marginRaw : 0.05;
  const registered = Array.isArray(experiment?.variants) ? experiment.variants : [];
  const variants = registered.map((v) => {
    const s = (stats && typeof stats === "object" ? stats[v.id] : null) || {};
    const firstRuns = usableCount(s.first_run);
    const secondTasks = usableCount(s.second_task);
    // Public ingestion accepts second_task without first_run, so stats can
    // be inconsistent (second > first). That is not a >100% rate: the
    // variant is undecidable until the funnel data is consistent, and it
    // must never win or be killed on poisoned numbers.
    const consistent = secondTasks <= firstRuns;
    const rate = consistent && firstRuns > 0 ? secondTasks / firstRuns : null;
    let verdict = "insufficient-data";
    if (rate !== null && firstRuns >= minFirstRuns) verdict = rate < killBelow ? "kill" : "continue";
    return {
      id: v.id,
      label: v.label,
      visit: usableCount(s.visit),
      firstRun: firstRuns,
      secondTask: secondTasks,
      votes: usableCount(s.votes),
      secondTaskRate: rate === null ? null : Math.round(rate * 10000) / 10000,
      verdict,
    };
  });
  const eligible = variants.filter((v) => v.verdict === "continue" && v.secondTaskRate !== null);
  let winner = null;
  if (eligible.length >= 2) {
    const sorted = [...eligible].sort((a, b) => b.secondTaskRate - a.secondTaskRate);
    if (sorted[0].secondTaskRate - sorted[1].secondTaskRate >= margin) winner = sorted[0].id;
  }
  return {
    id: experiment?.id ?? null,
    flag: experiment?.flag ?? null,
    status: experiment?.status ?? null,
    hypothesis: experiment?.hypothesis ?? null,
    primaryMetric: experiment?.primaryMetric ?? null,
    killCriteria: criteria,
    variants,
    winner,
    state: winner ? "winner" : variants.length > 0 && variants.every((v) => v.verdict === "kill") ? "all-killed" : variants.some((v) => v.verdict !== "insufficient-data") ? "running" : "insufficient-data",
  };
}

export function evaluateRegistry(variantStatsByExperiment = {}) {
  return EXPERIMENT_REGISTRY.map((exp) => evaluateExperiment(exp, variantStatsByExperiment[exp.id] || {}));
}
