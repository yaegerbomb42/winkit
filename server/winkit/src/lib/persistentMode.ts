/**
 * Persistent Mode — honesty logic (pure, no React, no fetch).
 *
 * The contract with the engine/governor lanes is the budget shape:
 *   { durationMs | untilDone, tokenCeiling?, costCeiling? }
 * Everything user-facing about burn is derived here so it can be tested:
 * estimates are computed ONLY from a measured burn rate with a real sample
 * window — never invented. When a number cannot be computed, the copy says
 * so plainly instead of guessing.
 */

export type PersistentBudget = {
  /** Wall-clock budget. Exactly one of durationMs / untilDone is set. */
  durationMs?: number;
  untilDone?: boolean;
  tokenCeiling?: number;
  /** USD ceiling. Only meaningful for BYO-key supply. */
  costCeiling?: number;
};

/** Where the model compute comes from — decides who pays for the burn. */
export type SupplyKind = "local" | "byo-key" | "unknown";

export const BUDGET_PRESETS: { id: string; label: string; budget: PersistentBudget }[] = [
  { id: "10m", label: "10m", budget: { durationMs: 10 * 60_000 } },
  { id: "1h", label: "1h", budget: { durationMs: 60 * 60_000 } },
  { id: "6h", label: "6h", budget: { durationMs: 6 * 60 * 60_000 } },
  { id: "24h", label: "24h", budget: { durationMs: 24 * 60 * 60_000 } },
  { id: "until-done", label: "Until done", budget: { untilDone: true } },
];

/** A burn rate measured from real usage, with the window it was measured over. */
export type MeasuredBurn = {
  tokensPerMinute?: number;
  costPerMinute?: number;
  /** How long the measurement window was. Short windows are not trusted. */
  sampleMs?: number;
};

/** Minimum sample before we extrapolate. Below this we say "not enough data". */
export const MIN_BURN_SAMPLE_MS = 30_000;

/** Local endpoint (Ollama etc.) = user's electricity/time; remote + key = user's money. */
export function supplyFromEndpoint(baseUrl: string | null | undefined, hasKey: boolean): SupplyKind {
  if (baseUrl) {
    try {
      const host = new URL(baseUrl).hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return "local";
    } catch {
      /* unparseable URL: fall through to key-based guess */
    }
  }
  return hasKey ? "byo-key" : "unknown";
}

const finitePos = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const finiteNonNeg = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

export function fmtDuration(ms: number): string {
  if (!finiteNonNeg(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export function fmtTokens(n: number | null | undefined): string {
  if (!finiteNonNeg(n)) return "not reported";
  if (n < 1000) return `${Math.round(n)}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
}

/** null/undefined cost means "the backend did not report it" — never shown as $0. */
export function fmtCost(n: number | null | undefined): string {
  if (!finiteNonNeg(n)) return "not reported";
  if (n === 0) return "$0";
  if (n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

export function budgetLabel(budget: PersistentBudget): string {
  const base = budget.untilDone ? "until done (no time limit)" : finitePos(budget.durationMs) ? fmtDuration(budget.durationMs) : "no budget set";
  const caps: string[] = [];
  if (finitePos(budget.tokenCeiling)) caps.push(`${fmtTokens(budget.tokenCeiling)} token ceiling`);
  if (finitePos(budget.costCeiling)) caps.push(`${fmtCost(budget.costCeiling)} cost ceiling`);
  return caps.length ? `${base} · ${caps.join(" · ")}` : base;
}

/**
 * Estimated total burn for a budget, extrapolated from a measured rate.
 * Returns null when it cannot be computed honestly: until-done (unbounded),
 * no/short measurement sample, or no usable rate. Callers must show the
 * "can't estimate" copy in that case, not a made-up number.
 */
export function estimateBurn(
  budget: PersistentBudget,
  measured: MeasuredBurn | null | undefined,
): { tokens?: number; cost?: number; sampleMs: number } | null {
  if (budget.untilDone || !finitePos(budget.durationMs)) return null;
  if (!measured || !finitePos(measured.sampleMs) || measured.sampleMs < MIN_BURN_SAMPLE_MS) return null;
  const minutes = budget.durationMs / 60_000;
  const out: { tokens?: number; cost?: number; sampleMs: number } = { sampleMs: measured.sampleMs };
  if (finitePos(measured.tokensPerMinute)) out.tokens = Math.round(measured.tokensPerMinute * minutes);
  if (finitePos(measured.costPerMinute)) out.cost = measured.costPerMinute * minutes;
  return out.tokens !== undefined || out.cost !== undefined ? out : null;
}

/** Derive a measured rate from a finished/ongoing run's real totals. */
export function measuredFromTotals(totals: { tokens?: number | null; cost?: number | null; elapsedMs?: number | null }): MeasuredBurn | null {
  if (!finitePos(totals.elapsedMs) || totals.elapsedMs < MIN_BURN_SAMPLE_MS) return null;
  const minutes = totals.elapsedMs / 60_000;
  const out: MeasuredBurn = { sampleMs: totals.elapsedMs };
  if (finitePos(totals.tokens)) out.tokensPerMinute = totals.tokens / minutes;
  if (finitePos(totals.cost)) out.costPerMinute = totals.cost / minutes;
  return out.tokensPerMinute !== undefined || out.costPerMinute !== undefined ? out : null;
}

export type EnableWarning = {
  headline: string;
  lines: string[];
  /** Present only when computable from a measured rate; otherwise null. */
  estimate: string | null;
};

/**
 * The pre-enable warning. Plain copy, no softening: persistent mode loops
 * plan→execute→inspect→verify without waiting for you, so it burns
 * substantially more than a normal turn — and who pays depends on supply.
 */
export function enableWarning(budget: PersistentBudget, supply: SupplyKind, measured?: MeasuredBurn | null): EnableWarning {
  const lines: string[] = [
    "Persistent Mode keeps working on its own — planning, executing, inspecting and verifying in a loop, without waiting for you between steps.",
    "That burns substantially more tokens and compute than a normal request. It only stops when the task is verified done, the budget runs out, or you pause/kill it.",
  ];
  if (supply === "local") {
    lines.push("Your model runs on your machine, so the cost is your electricity and your machine's time — it will stay busy (and warm) for the whole budget.");
  } else if (supply === "byo-key") {
    lines.push("You are using your own API key, so this spends your money with your provider. A long budget can add up fast — set a cost ceiling if that matters.");
  } else {
    lines.push("Depending on your setup, that cost lands on your machine (local model: electricity and time) or your API bill (your own key: real money).");
  }
  if (budget.untilDone) {
    lines.push("“Until done” has no time limit. Without a token or cost ceiling, the only stops are verified completion, a stall the governor can't break, or you.");
  }
  const est = estimateBurn(budget, measured);
  let estimate: string | null = null;
  if (est) {
    const parts: string[] = [];
    if (est.tokens !== undefined) parts.push(`~${fmtTokens(est.tokens)} tokens`);
    if (est.cost !== undefined && supply !== "local") parts.push(`~${fmtCost(est.cost)}`);
    if (parts.length) {
      estimate = `At your measured burn rate (last ${fmtDuration(est.sampleMs)} of real usage), ${budgetLabel(budget)} could use ${parts.join(" / ")}. Actual burn varies with the task — this is an extrapolation, not a quote.`;
    }
  }
  if (!estimate && !budget.untilDone) {
    estimate = "We can't estimate the burn yet — there's no measured usage rate to extrapolate from. The budget and any ceilings you set are the hard limits.";
  }
  return { headline: "Before you turn this on", lines, estimate };
}

export type Consumed = { elapsedMs?: number | null; tokens?: number | null; cost?: number | null };

export type BurnState = {
  /** 0..1+ per dimension; null when that dimension has no cap or no data. */
  timeFraction: number | null;
  tokenFraction: number | null;
  costFraction: number | null;
  /** Highest known fraction — drives the burn bar. Null = nothing measurable. */
  fraction: number | null;
  remainingMs: number | null;
  overBudget: ("time" | "tokens" | "cost")[];
};

export function burnState(budget: PersistentBudget, consumed: Consumed): BurnState {
  const frac = (used: number | null | undefined, cap: number | undefined) =>
    finiteNonNeg(used) && finitePos(cap) ? used / cap : null;
  const timeFraction = budget.untilDone ? null : frac(consumed.elapsedMs, budget.durationMs);
  const tokenFraction = frac(consumed.tokens, budget.tokenCeiling);
  const costFraction = frac(consumed.cost, budget.costCeiling);
  const known = [timeFraction, tokenFraction, costFraction].filter((f): f is number => f !== null);
  const overBudget: BurnState["overBudget"] = [];
  if (timeFraction !== null && timeFraction >= 1) overBudget.push("time");
  if (tokenFraction !== null && tokenFraction >= 1) overBudget.push("tokens");
  if (costFraction !== null && costFraction >= 1) overBudget.push("cost");
  return {
    timeFraction,
    tokenFraction,
    costFraction,
    fraction: known.length ? Math.max(...known) : null,
    remainingMs:
      !budget.untilDone && finitePos(budget.durationMs) && finiteNonNeg(consumed.elapsedMs)
        ? Math.max(0, budget.durationMs - consumed.elapsedMs)
        : null,
    overBudget,
  };
}

/** Parse optional ceiling inputs. Empty = no ceiling; junk = an honest error. */
export function parseCeilings(tokenInput: string, costInput: string): { tokenCeiling?: number; costCeiling?: number; error?: string } {
  const out: { tokenCeiling?: number; costCeiling?: number; error?: string } = {};
  const t = tokenInput.trim().replace(/,/g, "");
  if (t) {
    const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(t);
    if (!m) return { error: "Token ceiling must be a number like 500k or 2000000." };
    const v = Number(m[1]) * (m[2]?.toLowerCase() === "m" ? 1_000_000 : m[2] ? 1000 : 1);
    if (!finitePos(v)) return { error: "Token ceiling must be greater than zero." };
    out.tokenCeiling = Math.round(v);
  }
  const c = costInput.trim().replace(/^\$/, "");
  if (c) {
    const v = Number(c);
    if (!finitePos(v)) return { error: "Cost ceiling must be a dollar amount greater than zero, like 5 or 12.50." };
    out.costCeiling = v;
  }
  return out;
}

/* ── defensive parsing of engine/governor payloads ─────────────────────────
   The backend lanes land in parallel; anything malformed becomes null /
   empty rather than crashing the panel or rendering invented data. */

export type PersistentRunStatus = "running" | "paused" | "done" | "killed" | "budget-exhausted" | "failed" | "unknown";

export type TrajectoryEvent = { at: number | null; label: string; kind: string };
export type CheckpointMark = { at: number | null; label: string; sha: string | null };
export type PendingApproval = { id: string; label: string; detail: string | null };

export type PersistentRun = {
  id: string | null;
  status: PersistentRunStatus;
  budget: PersistentBudget;
  startedAt: number | null;
  consumed: Consumed;
  events: TrajectoryEvent[];
  checkpoints: CheckpointMark[];
  /** Non-null ONLY when the governor is actually gating on the user. */
  pendingApproval: PendingApproval | null;
};

export type PersistentReport = {
  outcome: string;
  verified: boolean | null;
  evidence: string[];
  budget: PersistentBudget;
  consumed: Consumed;
  stopReason: string | null;
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (finiteNonNeg(v) ? v : null);
const ts = (v: unknown): number | null => {
  if (finitePos(v)) return v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};

export function parseBudget(v: unknown): PersistentBudget {
  const o = obj(v);
  if (!o) return {};
  const out: PersistentBudget = {};
  if (o.untilDone === true) out.untilDone = true;
  else if (finitePos(o.durationMs)) out.durationMs = o.durationMs;
  if (finitePos(o.tokenCeiling)) out.tokenCeiling = o.tokenCeiling;
  if (finitePos(o.costCeiling)) out.costCeiling = o.costCeiling;
  return out;
}

function parseConsumed(o: Record<string, unknown>): Consumed {
  const c = obj(o.consumed) ?? obj(o.usage) ?? o;
  return {
    elapsedMs: num(c.elapsedMs),
    tokens: num(c.tokens ?? c.tokensUsed),
    cost: num(c.cost ?? c.costUsd),
  };
}

const STATUSES: PersistentRunStatus[] = ["running", "paused", "done", "killed", "budget-exhausted", "failed"];

export function parsePersistentRun(v: unknown): PersistentRun | null {
  const o = obj(v);
  if (!o) return null;
  const rawState = (str(o.status) ?? str(o.state))?.toLowerCase() ?? "";
  // Engine states -> panel statuses (sleeping/queued are still live runs).
  const rawStatus = { sleeping: "running", queued: "running", stopped: "killed", error: "failed" }[rawState] ?? rawState;
  const events: TrajectoryEvent[] = (Array.isArray(o.events) ? o.events : Array.isArray(o.trajectory) ? o.trajectory : [])
    .map((e) => {
      const eo = obj(e);
      if (!eo) return null;
      const label = str(eo.label ?? eo.summary ?? eo.message);
      return label ? { at: ts(eo.at ?? eo.ts ?? eo.createdAt), label, kind: str(eo.kind ?? eo.type) ?? "step" } : null;
    })
    .filter((e): e is TrajectoryEvent => e !== null);
  const checkpoints: CheckpointMark[] = (Array.isArray(o.checkpoints) ? o.checkpoints : [])
    .map((c) => {
      const co = obj(c);
      if (!co) return null;
      const sha = str(co.sha ?? co.postSha ?? co.id);
      const label = str(co.label) ?? (sha ? `Checkpoint ${sha.slice(0, 8)}` : null);
      return label ? { at: ts(co.at ?? co.createdAt), label, sha } : null;
    })
    .filter((c): c is CheckpointMark => c !== null);
  const ap = obj(o.pendingApproval ?? o.approval);
  const approvalId = ap ? str(ap.id) : null;
  return {
    id: str(o.id ?? o.runId ?? o.persistentId),
    status: (STATUSES as string[]).includes(rawStatus) ? (rawStatus as PersistentRunStatus) : "unknown",
    budget: parseBudget(o.budget),
    startedAt: ts(o.startedAt),
    consumed: parseConsumed(o),
    events,
    checkpoints,
    pendingApproval:
      ap && approvalId
        ? { id: approvalId, label: str(ap.label ?? ap.summary) ?? "Approval requested", detail: str(ap.detail ?? ap.reason) }
        : null,
  };
}

export function parsePersistentReport(v: unknown): PersistentReport | null {
  const o = obj(v);
  if (!o) return null;
  const outcome = str(o.outcome ?? o.summary);
  if (!outcome) return null;
  const evidence = (Array.isArray(o.evidence) ? o.evidence : Array.isArray(o.verification) ? o.verification : [])
    .map((e) => (typeof e === "string" ? str(e) : str(obj(e)?.label ?? obj(e)?.summary)))
    .filter((e): e is string => e !== null);
  return {
    outcome,
    verified: typeof o.verified === "boolean" ? o.verified : null,
    evidence,
    budget: parseBudget(o.budget),
    consumed: parseConsumed(o),
    stopReason: str(o.stopReason ?? o.reason),
  };
}

/** Final-report lines. Missing evidence/budget data is stated, never padded. */
export function reportLines(report: PersistentReport): { label: string; value: string }[] {
  const burn = burnState(report.budget, report.consumed);
  const consumedParts: string[] = [];
  if (finiteNonNeg(report.consumed.elapsedMs)) consumedParts.push(`${fmtDuration(report.consumed.elapsedMs)} elapsed`);
  consumedParts.push(`${fmtTokens(report.consumed.tokens)} tokens`);
  consumedParts.push(`${fmtCost(report.consumed.cost)} cost`);
  if (burn.fraction !== null) consumedParts.push(`${Math.round(burn.fraction * 100)}% of budget`);
  return [
    { label: "Outcome", value: report.outcome },
    {
      label: "Verification",
      value:
        report.verified === true
          ? report.evidence.length
            ? `Verified — ${report.evidence.join("; ")}`
            : "Marked verified, but no evidence was reported."
          : report.verified === false
            ? report.evidence.length
              ? `Not verified — ${report.evidence.join("; ")}`
              : "Not verified, and no evidence was reported."
            : report.evidence.length
              ? `Evidence reported: ${report.evidence.join("; ")}`
              : "No verification evidence was reported.",
    },
    { label: "Budget", value: budgetLabel(report.budget) },
    { label: "Consumed", value: consumedParts.join(" · ") },
    ...(report.stopReason ? [{ label: "Stopped because", value: report.stopReason }] : []),
  ];
}
