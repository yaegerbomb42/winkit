/**
 * Run Budget Governor (experiment).
 *
 * A pure state machine that watches a run's cumulative usage against
 * token / cost / wall-clock caps and decides, at each turn boundary, whether
 * to continue, warn, or checkpoint-and-stop.
 *
 * The twist over a reactive cap: it predicts the NEXT turn from an EWMA of the
 * per-turn cost and asks for a checkpoint *before* the predicted crossing, so
 * the saved state is inside the budget. The price of that safety is a possible
 * premature stop on a one-off spike -- the demo measures both.
 *
 * No clock, no I/O, no app imports: fully deterministic and unit-testable.
 */

export type BudgetLimits = {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxCostUsd?: number;
  maxWallMs?: number;
  /** Fraction of a cap at which a warning is emitted (default 0.8, clamped to 0.5..1). */
  warnAt?: number;
};

export type TurnUsage = {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Wall-clock timestamp for this turn (injectable for determinism). */
  atMs?: number;
};

export type NormalizedLimits = {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxCostUsd?: number;
  maxWallMs?: number;
  warnAt: number;
};

export type BudgetUsed = { inputTokens: number; outputTokens: number; costUsd: number; wallMs: number };
export type BudgetRemaining = { inputTokens: number; outputTokens: number; costUsd: number; wallMs: number };

export type GovernorState = {
  limits: NormalizedLimits;
  used: BudgetUsed;
  turns: number;
  lastCostUsd: number;
  ewmaCostUsd: number;
  lastTurnMs: number;
  ewmaTurnMs: number;
  startedAt: number;
  now: number;
  checkpointed: boolean;
};

export type GovernorStatus = "ok" | "warning" | "exhausted";

export type GovernorDecision = {
  action: "continue" | "warn" | "checkpoint" | "stop";
  status: GovernorStatus;
  reason: string | null;
  remaining: BudgetRemaining;
  predictedNextCostUsd: number;
  predictedExhaustion: boolean;
};

export const EWMA_ALPHA = 0.4;

const positive = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export function normalizeLimits(limits: BudgetLimits = {}): NormalizedLimits {
  const warnAt = Number(limits.warnAt);
  return {
    maxInputTokens: positive(limits.maxInputTokens),
    maxOutputTokens: positive(limits.maxOutputTokens),
    maxCostUsd: positive(limits.maxCostUsd),
    maxWallMs: positive(limits.maxWallMs),
    warnAt: Number.isFinite(warnAt) ? Math.min(1, Math.max(0.5, warnAt)) : 0.8,
  };
}

export function createGovernor(limits: BudgetLimits = {}, now = 0): GovernorState {
  return {
    limits: normalizeLimits(limits),
    used: { inputTokens: 0, outputTokens: 0, costUsd: 0, wallMs: 0 },
    turns: 0,
    lastCostUsd: 0,
    ewmaCostUsd: 0,
    lastTurnMs: 0,
    ewmaTurnMs: 0,
    startedAt: now,
    now,
    checkpointed: false,
  };
}

const nonNeg = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Folds one completed turn into a NEW state (the input is not mutated). */
export function recordTurn(state: GovernorState, usage: TurnUsage): GovernorState {
  const cost = nonNeg(usage.costUsd);
  const now = usage.atMs === undefined ? state.now : Number(usage.atMs);
  const turnMs = Math.max(0, now - state.now);
  const alpha = EWMA_ALPHA;
  return {
    ...state,
    used: {
      inputTokens: state.used.inputTokens + nonNeg(usage.inputTokens),
      outputTokens: state.used.outputTokens + nonNeg(usage.outputTokens),
      costUsd: state.used.costUsd + cost,
      wallMs: Math.max(state.used.wallMs, now - state.startedAt),
    },
    turns: state.turns + 1,
    lastCostUsd: cost,
    ewmaCostUsd: state.turns === 0 ? cost : alpha * cost + (1 - alpha) * state.ewmaCostUsd,
    lastTurnMs: turnMs,
    ewmaTurnMs: state.turns === 0 ? turnMs : alpha * turnMs + (1 - alpha) * state.ewmaTurnMs,
    now,
  };
}

export function markCheckpointed(state: GovernorState): GovernorState {
  return { ...state, checkpointed: true };
}

const remainingOf = (state: GovernorState): BudgetRemaining => {
  const { limits, used } = state;
  return {
    inputTokens: limits.maxInputTokens === undefined ? Number.POSITIVE_INFINITY : limits.maxInputTokens - used.inputTokens,
    outputTokens: limits.maxOutputTokens === undefined ? Number.POSITIVE_INFINITY : limits.maxOutputTokens - used.outputTokens,
    costUsd: limits.maxCostUsd === undefined ? Number.POSITIVE_INFINITY : limits.maxCostUsd - used.costUsd,
    wallMs: limits.maxWallMs === undefined ? Number.POSITIVE_INFINITY : limits.maxWallMs - used.wallMs,
  };
};

/**
 * The decision at a turn boundary.
 * - `checkpoint` means: save state now and stop the run (once);
 * - after `markCheckpointed`, the same pressure reports `stop`;
 * - `warn` means: over the warning line but the next turn is predicted to fit.
 */
export function evaluate(state: GovernorState): GovernorDecision {
  const remaining = remainingOf(state);
  const { limits } = state;
  const predictedNextCostUsd = state.ewmaCostUsd;
  const predictedNextMs = state.ewmaTurnMs;

  const hard: string[] = [];
  if (remaining.inputTokens <= 0) hard.push(`input tokens ${state.used.inputTokens}/${limits.maxInputTokens}`);
  if (remaining.outputTokens <= 0) hard.push(`output tokens ${state.used.outputTokens}/${limits.maxOutputTokens}`);
  if (remaining.costUsd <= 0) hard.push(`cost $${state.used.costUsd.toFixed(4)}/$${limits.maxCostUsd}`);
  if (remaining.wallMs <= 0) hard.push(`wall ${state.used.wallMs}ms/${limits.maxWallMs}ms`);

  const predicted: string[] = [];
  if (remaining.costUsd > 0 && predictedNextCostUsd > 0 && predictedNextCostUsd >= remaining.costUsd) {
    predicted.push(`cost: next turn ~$${predictedNextCostUsd.toFixed(4)} vs $${remaining.costUsd.toFixed(4)} left`);
  }
  if (remaining.wallMs > 0 && predictedNextMs > 0 && predictedNextMs >= remaining.wallMs) {
    predicted.push(`wall: next turn ~${Math.round(predictedNextMs)}ms vs ${Math.round(remaining.wallMs)}ms left`);
  }

  const warnLines: string[] = [];
  const warn = (cap: number | undefined, used: number, label: string) => {
    if (cap !== undefined && used >= cap * limits.warnAt && used < cap) warnLines.push(`${label} ${Math.round((used / cap) * 100)}%`);
  };
  warn(limits.maxInputTokens, state.used.inputTokens, "input tokens");
  warn(limits.maxOutputTokens, state.used.outputTokens, "output tokens");
  warn(limits.maxCostUsd, state.used.costUsd, "cost");
  warn(limits.maxWallMs, state.used.wallMs, "wall");

  if (hard.length) {
    return {
      action: state.checkpointed ? "stop" : "checkpoint",
      status: "exhausted",
      reason: `cap reached: ${hard.join(", ")}`,
      remaining,
      predictedNextCostUsd,
      predictedExhaustion: true,
    };
  }
  if (predicted.length) {
    return {
      action: state.checkpointed ? "stop" : "checkpoint",
      status: "warning",
      reason: `predicted crossing: ${predicted.join(", ")}`,
      remaining,
      predictedNextCostUsd,
      predictedExhaustion: true,
    };
  }
  if (warnLines.length) {
    return { action: "warn", status: "warning", reason: `near cap: ${warnLines.join(", ")}`, remaining, predictedNextCostUsd, predictedExhaustion: false };
  }
  return { action: "continue", status: "ok", reason: null, remaining, predictedNextCostUsd, predictedExhaustion: false };
}

/** Compact label for a UI badge. */
export function budgetLabel(state: GovernorState): string {
  const parts: string[] = [];
  const { limits, used } = state;
  if (limits.maxCostUsd) parts.push(`$${used.costUsd.toFixed(3)}/$${limits.maxCostUsd.toFixed(2)}`);
  if (limits.maxInputTokens) parts.push(`${used.inputTokens}/${limits.maxInputTokens} in`);
  if (limits.maxOutputTokens) parts.push(`${used.outputTokens}/${limits.maxOutputTokens} out`);
  if (limits.maxWallMs) parts.push(`${Math.round(used.wallMs / 1000)}s/${Math.round(limits.maxWallMs / 1000)}s`);
  return parts.join(" · ") || "no limits";
}
