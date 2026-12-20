// Token-efficiency benchmark + telemetry-HUD accuracy proof.
//
// One honesty rule, same as ops/scripts/lib/scorecards.mjs: unknown is
// never zero, and no verdict goes green by omission. A run whose provider
// never reported usage has tokens=null (not 0); a benchmark with any
// unknown-token run, too few attempts, or no targets is UNCERTAIN, never
// PASS. Nothing here invents a live number: feed it recorded runs
// (journal accounting, famous-job results, browser run exports) and it
// counts what is actually there.
//
// Usage shapes normalized (the ones Winkit actually receives):
//   OpenAI chat      {prompt_tokens, completion_tokens, total_tokens,
//                     prompt_tokens_details:{cached_tokens}}  cached ⊆ prompt
//   OpenAI responses {input_tokens, output_tokens,
//                     input_tokens_details:{cached_tokens}}   cached ⊆ input
//   Anthropic        {input_tokens, output_tokens, cache_read_input_tokens,
//                     cache_creation_input_tokens}  cache is OUTSIDE input
//   Gemini           {usageMetadata:{promptTokenCount, candidatesTokenCount,
//                     thoughtsTokenCount, cachedContentTokenCount,
//                     totalTokenCount}}  cached ⊆ prompt, thoughts outside
//                     candidates
// The subset-vs-additive cache distinction is the classic double-count /
// under-count bug: OpenAI/Gemini cached tokens are already inside the
// prompt count, Anthropic cache tokens are not inside input_tokens
// (daemon journal accounting adds them — server/winkit/daemon/runs/
// journal.mjs — and the HUD must agree with it).

export const VERDICT = Object.freeze({ PASS: "PASS", FAIL: "FAIL", UNCERTAIN: "UNCERTAIN" });

// Mirror journal.mjs / adapters MAX_USAGE_TOKENS: upstream-reported counts
// that are negative, non-finite, or absurd must not enter accounting.
export const MAX_USAGE_TOKENS = 100_000_000;

const tok = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= MAX_USAGE_TOKENS ? Math.floor(n) : 0;
};
const present = (v) => v != null && Number.isFinite(Number(v));

/**
 * Normalize one provider usage object.
 * Returns {known, prompt, completion, cacheTokens, cachedSubset, total,
 *          reportedTotal, discrepancy} — known=false when the provider
 * reported nothing usable (all counts 0), so callers keep it unknown.
 */
export function normalizeUsage(usage) {
  const u = usage && typeof usage === "object" ? usage : {};
  const g = u.usageMetadata && typeof u.usageMetadata === "object" ? u.usageMetadata : null;
  let prompt = 0, completion = 0, cacheTokens = 0, cachedSubset = 0, reportedTotal = null;
  if (g) {
    prompt = tok(g.promptTokenCount);
    completion = tok(g.candidatesTokenCount) + tok(g.thoughtsTokenCount);
    cachedSubset = Math.min(tok(g.cachedContentTokenCount), prompt);
    if (present(g.totalTokenCount)) reportedTotal = tok(g.totalTokenCount);
  } else {
    const anthropicCache = tok(u.cache_read_input_tokens) + tok(u.cache_creation_input_tokens);
    prompt = tok(u.prompt_tokens ?? u.input_tokens) + anthropicCache;
    completion = tok(u.completion_tokens ?? u.output_tokens);
    cacheTokens = anthropicCache;
    cachedSubset = Math.min(
      tok(u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens
        ?? u.cached_tokens ?? u.prompt_cache_hit_tokens),
      prompt,
    );
    if (present(u.total_tokens)) reportedTotal = tok(u.total_tokens);
  }
  const summed = prompt + completion;
  // A reported total above prompt+completion (e.g. reasoning/thought tokens
  // billed outside completion) is real spend: never undercount it. A
  // reported total below the sum is inconsistent: trust the parts.
  const total = reportedTotal == null ? summed : Math.max(reportedTotal, summed);
  return {
    known: total > 0,
    prompt, completion, cacheTokens, cachedSubset,
    total, reportedTotal,
    discrepancy: reportedTotal == null ? 0 : reportedTotal - summed,
  };
}

/** Sum a run's usage records; unknown stays unknown, never 0. */
export function runTokens(run) {
  const r = run && typeof run === "object" ? run : {};
  const usages = Array.isArray(r.usages) ? r.usages
    : r.usage ? [r.usage]
    : null;
  if (usages) {
    const parts = usages.map(normalizeUsage).filter((p) => p.known);
    if (!parts.length) return { known: false, total: null, prompt: null, completion: null, calls: usages.length };
    return {
      known: true,
      total: parts.reduce((s, p) => s + p.total, 0),
      prompt: parts.reduce((s, p) => s + p.prompt, 0),
      completion: parts.reduce((s, p) => s + p.completion, 0),
      calls: usages.length,
    };
  }
  // Pre-aggregated shapes: journal accounting {tokensUsed}, HUD/export
  // {tokens:{prompt,completion,total,calls}}, or a bare totalTokens.
  const agg = r.accounting?.tokensUsed ?? r.tokens?.total ?? r.totalTokens;
  if (present(agg) && tok(agg) > 0) {
    return {
      known: true, total: tok(agg),
      prompt: present(r.tokens?.prompt) ? tok(r.tokens.prompt) : null,
      completion: present(r.tokens?.completion) ? tok(r.tokens.completion) : null,
      calls: present(r.tokens?.calls) ? tok(r.tokens.calls) : null,
    };
  }
  return { known: false, total: null, prompt: null, completion: null, calls: null };
}

const isSuccess = (r) => r?.success === true
  || (r?.success == null && (r?.status === "done" || r?.status === "success"));
// A success only counts toward tokens-per-success when it was verified;
// an unverified "done" is an attempt, not a proven task completion.
const isVerifiedSuccess = (r) => isSuccess(r) && r?.verified !== false
  && r?.verification !== "unverified";

export function wilsonInterval(successes, n, z = 1.96) {
  if (!n) return { low: null, high: null };
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

const quantile = (sorted, q) => {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, i)];
};

/**
 * Score recorded runs.
 * runs: [{id?, kind?, success?|status?, verified?|verification?,
 *         usage?|usages?|tokens?|accounting?|totalTokens?, durationMs?,
 *         model?, pending?}]
 * opts: {minAttempts=5, targetSuccessRate?, targetTokensPerSuccess?}
 * Pending runs (corpus kinds never run) are counted separately and force
 * UNCERTAIN: an unrun eval is not a pass and not a failure.
 */
export function scoreBenchmark(runs, opts = {}) {
  const list = Array.isArray(runs) ? runs : [];
  const minAttempts = opts.minAttempts ?? 5;
  const pending = list.filter((r) => r?.pending === true);
  const attempted = list.filter((r) => r?.pending !== true);
  const rows = attempted.map((r) => ({
    id: r?.id ?? null, kind: r?.kind ?? null, model: r?.model ?? null,
    success: isSuccess(r), verifiedSuccess: isVerifiedSuccess(r),
    durationMs: present(r?.durationMs) ? Number(r.durationMs) : null,
    ...runTokens(r),
  }));
  const successes = rows.filter((r) => r.success).length;
  const verifiedSuccesses = rows.filter((r) => r.verifiedSuccess).length;
  const known = rows.filter((r) => r.known);
  const unknown = rows.length - known.length;
  const totalTokens = known.reduce((s, r) => s + r.total, 0);
  const wastedTokens = known.filter((r) => !r.verifiedSuccess)
    .reduce((s, r) => s + r.total, 0);
  const perAttempt = known.map((r) => r.total).sort((a, b) => a - b);
  // Tokens per verified success charges ALL measured spend (failures
  // included) to the successes — that is the efficiency number a user
  // actually pays. Only meaningful at full token coverage.
  const tokensPerVerifiedSuccess = verifiedSuccesses > 0 && unknown === 0
    ? totalTokens / verifiedSuccesses : null;
  const measuredTokensPerVerifiedSuccess = verifiedSuccesses > 0 && known.length > 0
    ? totalTokens / verifiedSuccesses : null;
  const successRate = rows.length ? successes / rows.length : null;
  const verifiedRate = rows.length ? verifiedSuccesses / rows.length : null;

  const blockers = [];
  if (pending.length) blockers.push(`${pending.length} pending (never run): ${pending.map((r) => r.id ?? r.kind ?? "?").join(", ")}`);
  if (unknown) blockers.push(`${unknown}/${rows.length} attempted runs have unknown tokens (provider reported no usage)`);
  if (rows.length < minAttempts) blockers.push(`only ${rows.length} attempted runs (< minAttempts ${minAttempts})`);
  if (!verifiedSuccesses) blockers.push("no verified successes yet");
  const hasTargets = opts.targetSuccessRate != null || opts.targetTokensPerSuccess != null;
  if (!hasTargets) blockers.push("no targets supplied (verdict cannot go green by omission)");

  let verdict = VERDICT.UNCERTAIN;
  const targetMisses = [];
  if (opts.targetSuccessRate != null && verifiedRate != null && verifiedRate < opts.targetSuccessRate) {
    targetMisses.push(`verified success rate ${verifiedRate.toFixed(3)} < target ${opts.targetSuccessRate}`);
  }
  if (opts.targetTokensPerSuccess != null && tokensPerVerifiedSuccess != null
      && tokensPerVerifiedSuccess > opts.targetTokensPerSuccess) {
    targetMisses.push(`tokens/verified success ${Math.round(tokensPerVerifiedSuccess)} > target ${opts.targetTokensPerSuccess}`);
  }
  if (targetMisses.length) verdict = VERDICT.FAIL;
  else if (!blockers.length) verdict = VERDICT.PASS;

  return {
    verdict, blockers, targetMisses,
    attempts: rows.length, pending: pending.length,
    successes, verifiedSuccesses, successRate, verifiedRate,
    successRateCI95: wilsonInterval(successes, rows.length),
    verifiedRateCI95: wilsonInterval(verifiedSuccesses, rows.length),
    tokenCoverage: rows.length ? known.length / rows.length : null,
    totalTokens: known.length ? totalTokens : null,
    wastedTokens: known.length ? wastedTokens : null,
    wastedShare: totalTokens > 0 ? wastedTokens / totalTokens : null,
    tokensPerAttemptMedian: quantile(perAttempt, 0.5),
    tokensPerAttemptP95: quantile(perAttempt, 0.95),
    tokensPerVerifiedSuccess, measuredTokensPerVerifiedSuccess,
    rows,
  };
}

/**
 * HUD accuracy: compare what the trajectory HUD shows against ground truth
 * (the run's recorded usage records, or journal accounting). Flags the
 * failure modes that make a HUD lie: dropped usage, omitted Anthropic
 * cache tokens, double-counted cached subset, negative/absurd counts,
 * and burn-rate inflation from a near-zero elapsed denominator.
 */
export function hudAccuracy({ hud, usages, accounting, elapsedMs } = {}) {
  const truth = accounting?.tokensUsed != null
    ? { known: tok(accounting.tokensUsed) > 0, total: tok(accounting.tokensUsed) || null }
    : runTokens({ usages });
  const shown = present(hud?.total) ? Number(hud.total) : null;
  const flags = [];
  if (!truth.known) flags.push("ground-truth-unknown");
  if (shown == null || shown === 0) {
    if (truth.known) flags.push("hud-shows-no-usage");
  } else if (shown < 0 || shown > MAX_USAGE_TOKENS) {
    flags.push("hud-absurd-total");
  } else if (truth.known && shown !== truth.total) {
    flags.push(shown < truth.total ? "hud-undercounts" : "hud-overcounts");
  }
  if (present(hud?.prompt) && Number(hud.prompt) < 0) flags.push("hud-negative-prompt");
  if (present(hud?.completion) && Number(hud.completion) < 0) flags.push("hud-negative-completion");
  // Burn = total / elapsed-minutes. Under ~30s the average is dominated
  // by the first call landing, so a displayed /min rate is noise dressed
  // as measurement; the HUD must show "—" instead.
  const burnShown = present(hud?.burnPerMin) && Number(hud.burnPerMin) > 0;
  if (burnShown && !(elapsedMs >= 30_000)) flags.push("burn-rate-premature");
  if (burnShown && truth.known && elapsedMs >= 30_000) {
    const expected = truth.total / (elapsedMs / 60_000);
    if (Math.abs(Number(hud.burnPerMin) - expected) > Math.max(1, expected * 0.05)) {
      flags.push("burn-rate-mismatch");
    }
  }
  const pctError = truth.known && shown != null && truth.total > 0
    ? (shown - truth.total) / truth.total : null;
  return {
    verdict: !truth.known ? VERDICT.UNCERTAIN
      : flags.length ? VERDICT.FAIL : VERDICT.PASS,
    flags, shownTotal: shown, truthTotal: truth.total, pctError,
  };
}

const fmt = (v, digits = 3) => v == null || !Number.isFinite(Number(v))
  ? "—" : String(Number(Number(v).toFixed(digits)));
const fmtInt = (v) => v == null ? "—" : String(Math.round(v));

export function formatBenchmark(card, title = "Token-efficiency benchmark") {
  const lines = [
    `# ${title}`,
    `Verdict: ${card.verdict}`,
    `attempts=${card.attempts} pending=${card.pending} successes=${card.successes} verified=${card.verifiedSuccesses}`,
    `success rate=${fmt(card.successRate)} (95% CI ${fmt(card.successRateCI95.low)}–${fmt(card.successRateCI95.high)})`
      + ` verified rate=${fmt(card.verifiedRate)} (95% CI ${fmt(card.verifiedRateCI95.low)}–${fmt(card.verifiedRateCI95.high)})`,
    `token coverage=${card.tokenCoverage == null ? "—" : fmt(card.tokenCoverage)}`
      + ` total tokens (measured)=${fmtInt(card.totalTokens)}`
      + ` wasted on non-verified=${fmtInt(card.wastedTokens)} (${card.wastedShare == null ? "—" : fmt(card.wastedShare)})`,
    `tokens/attempt median=${fmtInt(card.tokensPerAttemptMedian)} p95=${fmtInt(card.tokensPerAttemptP95)}`,
    `tokens/verified success=${fmtInt(card.tokensPerVerifiedSuccess)}`
      + (card.tokensPerVerifiedSuccess == null && card.measuredTokensPerVerifiedSuccess != null
        ? ` (measured-subset only: ${fmtInt(card.measuredTokensPerVerifiedSuccess)} — not a claim while coverage < 100%)` : ""),
  ];
  if (card.targetMisses.length) lines.push(`Target misses: ${card.targetMisses.join("; ")}`);
  if (card.blockers.length) lines.push(`Blockers to PASS: ${card.blockers.join("; ")}`);
  for (const r of card.rows) {
    lines.push(`- ${r.id ?? r.kind ?? "run"}: ${r.verifiedSuccess ? "verified-success" : r.success ? "success-unverified" : "not-success"}`
      + ` tokens=${r.known ? r.total : "unknown"}${r.durationMs != null ? ` ${r.durationMs}ms` : ""}`);
  }
  return lines.join("\n");
}
