/**
 * The receipt: what was predicted, what happened, and what to do next.
 * Unknown values stay null and render as "not measured" — never as zero.
 */
export const RECEIPT_STATUS = Object.freeze({
  verified: "Verified Pass",
  best: "Best Checkpoint",
  input: "Needs Input",
  failed: "Failed",
});

export function decideStatus({ exit, stop, checks, pendingApprovals, best }) {
  if (stop === "gate" || pendingApprovals > 0) return ["input", "An action needs your approval."];
  if (stop === "loop") {
    return best
      ? ["best", "The same step failed twice; rolled back to the last green checkpoint."]
      : ["failed", "The same step failed twice and nothing had passed yet."];
  }
  if (stop === "deadline" || stop === "budget") {
    const why = stop === "deadline" ? "Deadline reached" : "Spend cap reached";
    if (best?.outcome === "pause") return ["input", `${why}. Paused for your call.`];
    return best ? ["best", `${why}. Kept the last green checkpoint.`] : ["input", `${why} before anything passed a check.`];
  }
  if (stop === "user") return best ? ["best", "You stopped the run; last green checkpoint kept."] : ["input", "You stopped the run."];
  if (exit !== "completed") return ["failed", "The run ended with an error."];
  if (checks.failed > 0 && !checks.lastPassed) return ["failed", "A check is still failing."];
  if (checks.passed > 0 && checks.lastPassed) return ["verified", "The last check command passed. This is not an independent audit."];
  return ["input", "Finished, but nothing verified it. Review the output."];
}

export function buildReceipt({
  runId, card, classification, exit = "completed", stop = null, onTimeout = "best",
  checks = { passed: 0, failed: 0, lastPassed: false }, pendingApprovals = 0,
  costUsd = null, costBasis = "not measured", tokens = null, durationMs = 0, best = null,
  rollbacks = 0, savedTokens = null, cachePct = null, brief = null, ttsMs = null, sample = false,
}) {
  const [key, reason] = decideStatus({
    exit, stop, checks, pendingApprovals,
    best: best ? { ...best, outcome: onTimeout === "pause" ? "pause" : "best" } : null,
  });
  return {
    runId,
    sample,
    status: key,
    statusLabel: RECEIPT_STATUS[key],
    reason,
    lane: card.lane,
    laneName: card.name,
    taskType: classification.taskType,
    kind: classification.kind,
    predicted: { costRange: card.costRange, capUsd: card.capUsd, seconds: card.deadlineSec, confidence: card.confidence, basis: card.confidenceBasis },
    actual: {
      costUsd: costUsd == null ? null : Math.round(costUsd * 10000) / 10000,
      costBasis,
      tokens,
      durationMs: Math.round(durationMs),
      // Observed evidence, not a second guess at confidence.
      checksPassed: checks.passed,
      checksFailed: checks.failed,
    },
    savedTokens,
    cachePct,
    rollbacks,
    best: best ? { label: best.label, ref: best.ref, atMs: Math.round(best.atMs) } : null,
    brief,
    ttsMs: ttsMs == null ? null : Math.round(ttsMs),
    stop,
    next: nextActions(key, card.lane),
  };
}

export function nextActions(status, lane) {
  const actions = [];
  if (lane !== "max") actions.push("retry-higher");
  actions.push("fork");
  actions.push(status === "input" ? "answer" : "next");
  return actions;
}

export function higherLane(lane) {
  const order = ["scout", "fast", "balanced", "thorough", "max"];
  return order[Math.min(order.length - 1, order.indexOf(lane) + 1)] || "balanced";
}
