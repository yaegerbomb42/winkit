// Live verification hierarchy. Higher tiers dominate lower ones:
//   deterministic > tool > reconcile > user > independent-model > self-report
// Self-report never accepts a claim on its own. A deterministic reject at
// full confidence is a hard veto.

export const VERIFICATION_HIERARCHY = Object.freeze([
  "deterministic",
  "tool",
  "reconcile",
  "user",
  "independent-model",
  "self-report",
]);

const KIND_TIER = Object.freeze({
  schema: "deterministic",
  arithmetic: "deterministic",
  citation: "deterministic",
  consistency: "deterministic",
  doc: "deterministic",
  code: "deterministic",
  research: "deterministic",
  browser: "deterministic",
  deterministic: "deterministic",
  tool: "tool",
  "tool-confirm": "tool",
  reconcile: "reconcile",
  reconciliation: "reconcile",
  user: "user",
  human: "user",
  jury: "independent-model",
  model: "independent-model",
  "independent-model": "independent-model",
  self: "self-report",
  "self-report": "self-report",
  selfreport: "self-report",
});

export const DETERMINISTIC_KINDS = Object.freeze(
  Object.entries(KIND_TIER).filter(([, t]) => t === "deterministic").map(([k]) => k),
);

export function tierOf(kind) {
  if (kind == null) return null;
  return KIND_TIER[String(kind)] ?? null;
}

export function tierRank(tier) {
  const i = VERIFICATION_HIERARCHY.indexOf(tier);
  return i < 0 ? VERIFICATION_HIERARCHY.length : i;
}

const decided = (v) => v && (v.verdict === "accept" || v.verdict === "reject");

/**
 * Apply the hierarchy to a ballot.
 * Returns { applied, decision, lean, tier, reason, override } or
 * { applied: false } when every vote is untyped (legacy society tally).
 */
export function applyHierarchy(votes = []) {
  const tiered = votes.filter((v) => v.tier && decided(v));
  if (!tiered.length) return { applied: false };

  const bestRank = Math.min(...tiered.map((v) => tierRank(v.tier)));
  const winners = tiered.filter((v) => tierRank(v.tier) === bestRank);
  const tier = winners[0].tier;
  let accept = 0, reject = 0;
  for (const v of winners) {
    const w = (Number(v.weight) || 1) * (Number(v.confidence) || 0);
    if (v.verdict === "accept") accept += w; else reject += w;
  }
  const lean = accept === reject ? null : accept > reject ? "accept" : "reject";

  if (tier === "self-report") {
    return {
      applied: true, decision: "escalate", lean, tier,
      reason: "self-report cannot accept a claim",
      override: votes.some((v) => decided(v) && v.tier && v.tier !== "self-report"),
    };
  }
  if (!lean) {
    return {
      applied: true, decision: "escalate", lean: null, tier,
      reason: `${tier} split with no lean`,
      override: false,
    };
  }
  const lowerDisagree = votes.some((v) =>
    decided(v) && v.tier && tierRank(v.tier) > bestRank && v.verdict !== lean);
  return {
    applied: true, decision: lean, lean, tier,
    reason: `${tier} decides (${lean})`,
    override: lowerDisagree,
  };
}

/** Pairwise disagreement among cast votes, plus hierarchy override flag. */
export function disagreementMetrics(votes = [], hierarchy = null) {
  const cast = votes.filter(decided);
  let pairs = 0, disagree = 0;
  for (let i = 0; i < cast.length; i++) {
    for (let j = i + 1; j < cast.length; j++) {
      pairs++;
      if (cast[i].verdict !== cast[j].verdict) disagree++;
    }
  }
  const byTier = {};
  for (const v of cast) {
    const t = v.tier ?? "untyped";
    byTier[t] ??= { accept: 0, reject: 0 };
    byTier[t][v.verdict]++;
  }
  return {
    pairs,
    disagreements: disagree,
    rate: pairs ? disagree / pairs : 0,
    byTier,
    hierarchyOverride: Boolean(hierarchy?.override),
    decidingTier: hierarchy?.tier ?? null,
  };
}
