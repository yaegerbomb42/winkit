// Trajectory compiler + resource controller for live agent runs.
//
// The intelligence/trajectory-compiler compiles a task DAG; this module is
// the live half: it compiles a deadline/quota envelope into phases
// (explore -> implement -> verify) with a *protected verification reserve*
// (time + tokens that implementation may not spend), then enforces that
// envelope against real telemetry: hard deadline, token/cost/tool quotas,
// burn-rate projection, and stall detection with bounded recovery.
// Deterministic: every clock reading is injected by the caller.
import { createPlan, compilePlan, schedulePlan, allocateBudget, planDigest }
  from "./intelligence/trajectory-compiler.mjs";

export const RESOURCE_PLAN_VERSION = 1;
const EFFORT = {
  fast: { explore: 0.15, verify: 0.10, recoveries: 1 },
  balanced: { explore: 0.20, verify: 0.15, recoveries: 2 },
  max: { explore: 0.25, verify: 0.20, recoveries: 3 },
};
const pos = (v) => (Number.isFinite(v) && v > 0 ? v : null);
const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));

/** Validate/clamp user-supplied quotas. Unknown/absent = no quota (null). */
export function normalizeQuotas(raw = {}) {
  if (!raw || typeof raw !== "object") return { tokens: null, costUsd: null, toolCalls: null };
  return {
    tokens: pos(raw.tokens) ? clampInt(raw.tokens, 1, 100_000_000) : null,
    costUsd: pos(raw.costUsd) ? Math.min(raw.costUsd, 10_000) : null,
    toolCalls: pos(raw.toolCalls) ? clampInt(raw.toolCalls, 1, 100_000) : null,
  };
}

/**
 * Compile a run envelope. deadlineMs null = until-done (quotas/stall still
 * enforced; no verify *window*, verification is prompted up front instead).
 * Phase ms/token splits always sum exactly to the deadline/quota.
 */
export function compileTrajectory({ deadlineMs = null, effort = "balanced", quotas = {}, stallMs = null, maxRecoveries = null } = {}) {
  const e = EFFORT[effort] || EFFORT.balanced;
  const deadline = pos(deadlineMs) ? clampInt(deadlineMs, 1, 86_400_000) : null;
  const q = normalizeQuotas(quotas);
  const split = (total) => {
    if (total == null) return { explore: null, implement: null, verify: null };
    const verify = Math.max(1, Math.round(total * e.verify));
    const explore = Math.max(1, Math.round(total * e.explore));
    return { explore, verify, implement: Math.max(0, total - explore - verify) };
  };
  const ms = split(deadline);
  const tokens = split(q.tokens);
  // Compile the phase DAG through the real trajectory compiler so the live
  // envelope and the intelligence core agree on one plan identity.
  const nominal = q.tokens ?? 30_000;
  const dag = createPlan({ nodes: [
    { id: "explore", type: "think", tokens: Math.round(nominal * e.explore), estMs: ms.explore ?? 60_000 },
    { id: "implement", type: "tool", deps: ["explore"], tokens: Math.round(nominal * (1 - e.explore - e.verify)), estMs: ms.implement ?? 300_000 },
    { id: "verify", type: "verify", deps: ["implement"], output: true, tokens: Math.round(nominal * e.verify), estMs: ms.verify ?? 60_000 },
  ] });
  const { plan } = compilePlan(dag);
  const schedule = deadline
    ? schedulePlan(plan, { startAt: 0, deadline, concurrency: 1, shedToDeadline: true })
    : null;
  const allocation = allocateBudget(plan, nominal);
  return {
    version: RESOURCE_PLAN_VERSION, effort: EFFORT[effort] ? effort : "balanced",
    deadlineMs: deadline, quotas: q,
    // Cost hard stop: pause-and-ask at the configured cap, absolute stop
    // at 2x even if a single provider report jumps past both.
    costCeilingUsd: q.costUsd != null ? q.costUsd * 2 : null,
    phases: ["explore", "implement", "verify"].map((id) => ({
      id, budgetMs: ms[id], budgetTokens: tokens[id],
    })),
    verifyReserveMs: ms.verify, verifyReserveTokens: tokens.verify,
    verifyStartsAtMs: deadline ? deadline - ms.verify : null,
    stallMs: pos(stallMs) ? clampInt(stallMs, 1, 3_600_000)
      : deadline ? clampInt(deadline / 6, 60_000, 600_000) : 600_000,
    maxRecoveries: maxRecoveries == null ? e.recoveries : clampInt(maxRecoveries, 0, 10),
    digest: planDigest(plan),
    scheduled: schedule ? schedule.assignments?.length ?? null : null,
    allocationFeasible: allocation.feasible,
  };
}

/** Prompt block that binds the envelope to agent behaviour (token-compact). */
export function trajectoryPrompt(plan) {
  const bits = [];
  if (plan.deadlineMs) bits.push(`deadline ${Math.round(plan.deadlineMs / 1000)}s, final ${Math.round(plan.verifyReserveMs / 1000)}s protected verification reserve (verify/report only)`);
  else bits.push("no fixed deadline; verify before reporting done");
  if (plan.quotas.tokens) bits.push(`tokens<=${plan.quotas.tokens} (${plan.verifyReserveTokens} verify)`);
  if (plan.quotas.costUsd) bits.push(`cost cap $${plan.quotas.costUsd} pause-and-ask, absolute stop $${plan.costCeilingUsd}`);
  if (plan.quotas.toolCalls) bits.push(`tools<=${plan.quotas.toolCalls}`);
  bits.push(`stall ${Math.round(plan.stallMs / 1000)}s triggers recovery (max ${plan.maxRecoveries})`);
  return `Winkit trajectory [${plan.digest}]: ${bits.join("; ")}. Partial verified beats larger unverified.`;
}

// Conservative list-price estimate (USD per 1M tokens) for mid-run cost
// when the provider has reported usage tokens but no dollar total yet.
// The provider-reported total_cost_usd overrides this estimate on arrival;
// unknown models price at the top tier so the cap errs toward stopping.
const MODEL_PRICE_USD_PER_MTOK = [
  [/haiku/i, { input: 1, output: 5 }],
  [/sonnet/i, { input: 3, output: 15 }],
  [/opus/i, { input: 5, output: 25 }],
];
export function estimateUsageCostUsd(rec) {
  if (!rec || rec.kind !== "usage") return 0;
  if (Number.isFinite(rec.estimatedCostUsd) && rec.estimatedCostUsd >= 0) return rec.estimatedCostUsd;
  const [, price] = MODEL_PRICE_USD_PER_MTOK.find(([re]) => re.test(String(rec.model || "")))
    || [null, { input: 5, output: 25 }];
  const input = Math.max(0, rec.inputTokens || 0);
  const cacheRead = Math.max(0, rec.cacheReadTokens || 0);
  const cacheCreate = Math.max(0, rec.cacheCreationTokens || 0);
  const output = Math.max(0, rec.outputTokens || 0);
  return (input * price.input + cacheRead * price.input * 0.1
    + cacheCreate * price.input * 1.25 + output * price.output) / 1_000_000;
}

const PROGRESS = new Set(["session", "message", "thinking", "tool", "command", "file", "tool-result", "result"]);
const TOOL_KINDS = new Set(["tool", "command", "file"]);

export class ResourceController {
  constructor(plan, { startedAt = Date.now() } = {}) {
    this.plan = plan;
    this.startedAt = startedAt;
    this.lastProgressAt = startedAt;
    this.phase = "explore";
    this.recoveries = 0;
    this.verifyStarted = false;
    this.terminal = null; // exactly-once stop decision
    this.pausedAt = null;
    this.usageTokens = 0; this.resultTokens = 0; this.costUsd = null;
    this.estimatedCostUsd = 0; this.providerCostUsd = null;
    this.toolCalls = 0; this.decisions = [];
  }
  get tokensUsed() { return Math.max(this.usageTokens, this.resultTokens); }
  /** Pause freezes the resource clock (deadline/stall), resume shifts it. */
  pause(now = Date.now()) { if (this.pausedAt == null) this.pausedAt = now; }
  resume(now = Date.now()) {
    if (this.pausedAt == null) return;
    const shift = Math.max(0, now - this.pausedAt);
    this.startedAt += shift; this.lastProgressAt += shift; this.pausedAt = null;
  }
  observe(rec, now = Date.now()) {
    if (!rec || this.pausedAt != null) return;
    if (PROGRESS.has(rec.kind)) this.lastProgressAt = now;
    if (TOOL_KINDS.has(rec.kind)) this.toolCalls += 1;
    if (rec.kind === "usage") {
      this.usageTokens += (rec.inputTokens || 0) + (rec.outputTokens || 0);
      this.estimatedCostUsd += estimateUsageCostUsd(rec);
    }
    if (rec.kind === "result") {
      this.resultTokens = Math.max(this.resultTokens, (rec.inputTokens || 0) + (rec.outputTokens || 0));
      if (typeof rec.costUsd === "number" && Number.isFinite(rec.costUsd) && rec.costUsd >= 0)
        this.providerCostUsd = rec.costUsd;
    }
    this.costUsd = this.providerCostUsd != null
      ? Math.max(this.providerCostUsd, this.estimatedCostUsd || 0) || this.providerCostUsd
      : (this.estimatedCostUsd > 0 ? this.estimatedCostUsd : null);
    const elapsed = now - this.startedAt;
    if (this.phase === "explore" && this.plan.phases[0].budgetMs != null && elapsed >= this.plan.phases[0].budgetMs) this.phase = "implement";
  }
  snapshot(now = Date.now()) {
    const elapsedMs = Math.max(0, (this.pausedAt ?? now) - this.startedAt);
    const { deadlineMs, quotas } = this.plan;
    const remainingMs = deadlineMs ? Math.max(0, deadlineMs - elapsedMs) : null;
    const tokensPerMin = elapsedMs > 0 ? this.tokensUsed / (elapsedMs / 60_000) : 0;
    return {
      phase: this.phase, elapsedMs, remainingMs, recoveries: this.recoveries,
      tokensUsed: this.tokensUsed, costUsd: this.costUsd, toolCalls: this.toolCalls,
      costCapUsd: quotas.costUsd, costCeilingUsd: this.plan.costCeilingUsd ?? null,
      costSource: this.providerCostUsd != null ? "provider"
        : this.estimatedCostUsd > 0 ? "estimated-from-provider-usage" : null,
      quotas, deadlineMs, verifyReserveMs: this.plan.verifyReserveMs,
      verifyReserveTokens: this.plan.verifyReserveTokens,
      timeFraction: deadlineMs ? elapsedMs / deadlineMs : null,
      tokenFraction: quotas.tokens ? this.tokensUsed / quotas.tokens : null,
      tokensPerMin: Math.round(tokensPerMin),
      projectedTokensAtDeadline: deadlineMs ? Math.round(this.tokensUsed + tokensPerMin * (remainingMs / 60_000)) : null,
      stallForMs: Math.max(0, (this.pausedAt ?? now) - this.lastProgressAt),
      paused: this.pausedAt != null,
    };
  }
  #decide(action, reason, now) {
    const d = { action, reason, at: now, ...this.snapshot(now) };
    this.decisions.push(d);
    if (action === "stop") this.terminal = d;
    return d;
  }
  /**
   * One enforcement tick. Returns {action: continue|verify-now|recover|stop}.
   * Precedence: terminal > deadline > quota > verify-window > stall, so the
   * verification reserve is entered even if the run also looks stalled.
   */
  check(now = Date.now()) {
    if (this.terminal) return this.terminal;
    if (this.pausedAt != null) return { action: "continue", reason: "paused", at: now, ...this.snapshot(now) };
    const s = this.snapshot(now);
    const { quotas, deadlineMs } = this.plan;
    if (deadlineMs && s.elapsedMs >= deadlineMs) return this.#decide("stop", "deadline", now);
    // Token quota: implementation may not spend the verification reserve.
    const tokenCap = quotas.tokens == null ? null
      : this.verifyStarted ? quotas.tokens : quotas.tokens - (this.plan.verifyReserveTokens || 0);
    if (tokenCap != null && this.tokensUsed >= tokenCap)
      return this.verifyStarted || !deadlineMs
        ? this.#decide("stop", "quota-tokens", now)
        : this.#enterVerify("quota-tokens-reserve", now);
    if (quotas.costUsd != null && this.costUsd != null && this.costUsd >= quotas.costUsd * 2)
      return this.#decide("stop", "quota-cost-ceiling", now);
    if (quotas.costUsd != null && this.costUsd != null && this.costUsd >= quotas.costUsd)
      return this.#decide("stop", "quota-cost", now);
    if (quotas.toolCalls != null && this.toolCalls >= quotas.toolCalls)
      return this.#decide("stop", "quota-tools", now);
    if (deadlineMs && !this.verifyStarted && s.elapsedMs >= this.plan.verifyStartsAtMs)
      return this.#enterVerify("verify-window", now);
    if (s.stallForMs >= this.plan.stallMs) {
      const reserveLeft = !deadlineMs || s.remainingMs > (this.plan.verifyReserveMs || 0);
      if (this.recoveries < this.plan.maxRecoveries && reserveLeft) {
        this.recoveries += 1; this.lastProgressAt = now;
        return this.#decide("recover", "stall", now);
      }
      return this.#decide("stop", "stalled", now);
    }
    return { action: "continue", reason: "within-envelope", at: now, ...s };
  }
  #enterVerify(reason, now) {
    this.verifyStarted = true; this.phase = "verify"; this.lastProgressAt = now;
    return this.#decide("verify-now", reason, now);
  }
}
