/**
 * Smart multi-model router: tier roles, circuit-broken failover and the
 * "$ saved vs a single frontier model" meter.
 *
 * Built on the pure routing primitives in `providers/router.ts`: the tier
 * assignments head the existing priority/fallback chain, `RoutingHealth`
 * doubles as the circuit-breaker state, and every helper is deterministic and
 * isomorphic so the browser, the API routes and the tests share one behaviour.
 */

import type { CompiledRuntimePlan } from "./agentConfigCompiler";
import { DEFAULT_MODEL_ROTATION, MAX_POOL_SIZE, normalizeModelRotation, ROTATION_STYLES, type ModelPoolEntry, type ModelRotationConfig, type RotationStyle } from "./agentConfigCompiler";
import {
  activeModelRefs,
  materializeRef,
  orderModelRefs,
  recordRouteOutcome,
  roleForModelTier,
  routeKey,
  isVisionModel,
  type ModelRef,
  type RoutingConfig,
  type RoutingHealth,
  type SettingsV2,
  type TierAssignments,
  type TierRole,
} from "./providers/router";
import { formatErrorForLog } from "@/lib/errorInfo";

export { roleForModelTier };
export type { TierRole, TierAssignments };

/* ───────────── tier roles ───────────── */

export type TierRoleInfo = { id: TierRole; label: string; short: string; description: string };

export const TIER_ROLES: TierRoleInfo[] = [
  { id: "architect", label: "Architect / Heavy", short: "architect", description: "Planning, hard debugging and review." },
  { id: "worker", label: "Worker / Fast", short: "worker", description: "Mechanical edits, tests and formatting." },
  { id: "compactor", label: "Compactor / Cheap", short: "compactor", description: "Summaries, memory extraction and cheap or free models." },
];

export const tierRoleInfo = (role: TierRole): TierRoleInfo => TIER_ROLES.find((r) => r.id === role) ?? TIER_ROLES[1];

/** Task kinds the router can classify a turn into. */
export type TaskKind = "plan" | "debug" | "review" | "edit" | "test" | "format" | "summarize" | "memory" | "extract";

const TASK_ROLE: Record<TaskKind, TierRole> = {
  plan: "architect",
  debug: "architect",
  review: "architect",
  edit: "worker",
  test: "worker",
  format: "worker",
  summarize: "compactor",
  memory: "compactor",
  extract: "compactor",
};

export function roleForTask(kind: string): TierRole {
  return TASK_ROLE[kind as TaskKind] ?? "worker";
}

const TASK_HINTS: { kind: TaskKind; re: RegExp }[] = [
  { kind: "plan", re: /\b(plan|design|architect|approach|strategy|break down)\b/i },
  { kind: "debug", re: /\b(debug|bug|error|stack trace|why does|failing|regression|root cause)\b/i },
  { kind: "review", re: /\b(review|audit|diff|pull request|critique)\b/i },
  { kind: "test", re: /\b(test|tests|spec|coverage|assert|vitest|jest)\b/i },
  { kind: "format", re: /\b(format|lint|prettier|rename|typo|whitespace)\b/i },
  { kind: "summarize", re: /\b(summar\w+|sum up|tl;?dr|recap|condense)\b/i },
  { kind: "memory", re: /\b(memory|remember|fact|compact|extract memory)\b/i },
  { kind: "extract", re: /\b(extract|parse|scrape|dataset|csv|json)\b/i },
  { kind: "edit", re: /\b(edit|fix|change|update|refactor|implement|add)\b/i },
];

/** Classifies a prompt into a task kind (first strong hint wins, edit is the default). */
export function classifyTask(prompt: string): TaskKind {
  const p = String(prompt ?? "");
  for (const h of TASK_HINTS) if (h.re.test(p)) return h.kind;
  return "edit";
}

/** The tier role a prompt should run on. */
export function roleForPrompt(prompt: string): TierRole {
  return roleForTask(classifyTask(prompt));
}

/* ───────────── tier routing ───────────── */

export type TierRoute = { role: TierRole; primary: ModelRef; candidates: ModelRef[] };

export type TierRouteOptions = { health?: RoutingHealth; now?: number; hasImages?: boolean; random?: () => number };

/**
 * Ordered candidates for one tier role. The user's assignment heads the chain,
 * then the configured fallback chain, then every other active model - with
 * cooling (circuit-open) routes demoted by the shared orderer. Unassigned
 * compactor roles prefer the cheapest active model.
 */
export function tierRoute(settings: Pick<SettingsV2, "profiles"> & { routing?: RoutingConfig; health?: RoutingHealth }, role: TierRole, opts: TierRouteOptions = {}): TierRoute | null {
  const routing: RoutingConfig = settings.routing ?? { strategy: "priority", priority: [], fallback: [] };
  const rotation = rotationFromRouting(routing);
  const mainPool = materializePool(settings, rotation.main);
  let active = mainPool.length ? mainPool : activeModelRefs(settings);
  if (!active.length) return null;
  if (role === "compactor" && !mainPool.length) {
    active = [...active].sort((a, b) => {
      const pa = priceForModel(a.model ?? "");
      const pb = priceForModel(b.model ?? "");
      return pa.output - pb.output || pa.input - pb.input || routeKey(a).localeCompare(routeKey(b));
    });
  }
  const assigned = routing.tiers?.[role] ? materializeRef(settings, routing.tiers[role] as ModelRef) : null;
  // A configured main pool is the user's explicit model list: its rotation order heads the chain.
  const poolHead = mainPool.length ? orderModelPool(mainPool, rotation.style, { cursor: poolCursorsFromRouting(routing).main, health: opts.health ?? settings.health, now: opts.now, random: opts.random }).order : [];
  const priority = assigned ? [assigned, ...poolHead] : poolHead;
  const fallback = (routing.fallback ?? []).map((r) => materializeRef(settings, r)).filter((r): r is ModelRef => !!r);
  const { order } = orderModelRefs({
    active,
    strategy: "fallback",
    priority,
    fallback,
    health: opts.health ?? settings.health,
    now: opts.now,
    random: opts.random,
    hasImages: opts.hasImages,
    vision: (r) => isVisionModel(r.model ?? ""),
  });
  if (!order.length) return null;
  return { role, primary: order[0], candidates: order };
}

/** Pure helper for the settings UI: returns a new tiers map with one role set or cleared. */
export function withTierAssignment(tiers: TierAssignments | undefined, role: TierRole, ref: ModelRef | null): TierAssignments {
  const next: TierAssignments = { ...(tiers ?? {}) };
  if (ref) next[role] = ref;
  else delete next[role];
  return next;
}

/* ───────────── main / sub-agent model pools & rotation ───────────── */

export type RotationStyleInfo = { id: RotationStyle; label: string; description: string };

export const ROTATION_STYLE_INFO: RotationStyleInfo[] = [
  { id: "ranked", label: "Ranked Fallback", description: "Try the pool in priority order and fail over on errors." },
  { id: "round-robin", label: "Round Robin", description: "Rotate to the next model in the pool every turn." },
  { id: "random", label: "Random", description: "Pick a random model from the pool each turn." },
  { id: "cost-first", label: "Cost-First", description: "Prefer the cheapest model in the pool, then fail over by price." },
];

export const rotationStyleInfo = (style: RotationStyle): RotationStyleInfo => ROTATION_STYLE_INFO.find((r) => r.id === style) ?? ROTATION_STYLE_INFO[0];

/**
 * Browser-persisted routing extras (stored on RoutingConfig without widening the
 * shared router type). `modelPools` holds the main/sub-agent pools, `rotationStyle`
 * the chosen rotation, `poolCursors` the per-pool rotation positions.
 */
export type PooledRouting = RoutingConfig & {
  modelPools?: { main?: ModelPoolEntry[]; sub?: ModelPoolEntry[] };
  rotationStyle?: RotationStyle;
  poolCursors?: { main?: number; sub?: number };
};

/** The user's pools + rotation style, normalized from a routing config. */
export function rotationFromRouting(routing: RoutingConfig | undefined | null): ModelRotationConfig {
  const r = routing as PooledRouting | undefined | null;
  return normalizeModelRotation({ style: r?.rotationStyle, main: r?.modelPools?.main, sub: r?.modelPools?.sub });
}

export function poolCursorsFromRouting(routing: RoutingConfig | undefined | null): { main: number; sub: number } {
  const c = (routing as PooledRouting | undefined | null)?.poolCursors;
  const norm = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return { main: norm(c?.main), sub: norm(c?.sub) };
}

export type PoolRoutingPatch = { modelPools?: { main?: ModelPoolEntry[]; sub?: ModelPoolEntry[] }; rotationStyle?: RotationStyle; poolCursors?: { main?: number; sub?: number } };

/** Re-types a pool patch as a routing patch (extra keys merge into the stored routing object). */
export function poolRoutingPatch(patch: PoolRoutingPatch): Partial<RoutingConfig> {
  return patch as unknown as Partial<RoutingConfig>;
}

/** Cursor patch after one turn picked from each pool; null when nothing changed. */
export function poolCursorPatch(routing: RoutingConfig | undefined | null, cursors: { main?: number; sub?: number }): Partial<RoutingConfig> | null {
  const cur = poolCursorsFromRouting(routing);
  const next = { main: cursors.main ?? cur.main, sub: cursors.sub ?? cur.sub };
  if (next.main === cur.main && next.sub === cur.sub) return null;
  return poolRoutingPatch({ poolCursors: next });
}

/**
 * Resolves a pool against the user's live settings: entries pointing at disabled
 * providers/models are dropped, empty models fill from the profile default, and
 * duplicates are removed. Only configured, available models ever reach the UI or a run.
 */
export function materializePool(settings: Pick<SettingsV2, "profiles">, pool: ModelPoolEntry[] | undefined): ModelRef[] {
  const active = new Set(activeModelRefs(settings).map(routeKey));
  const out: ModelRef[] = [];
  for (const entry of pool ?? []) {
    const ref = materializeRef(settings, entry);
    if (ref && active.has(routeKey(ref))) out.push(ref);
  }
  return dedupeRefs(out);
}

export type PoolOrderOptions = {
  /** Round-robin position (persisted in routing.poolCursors). */
  cursor?: number;
  random?: () => number;
  health?: RoutingHealth;
  now?: number;
  /** Price resolver for cost-first; defaults to the router's family price table. */
  price?: (ref: ModelRef) => ModelPrice;
};

/**
 * Orders one model pool for a turn according to the rotation style:
 * - ranked: the user's priority order;
 * - round-robin: rotates one position per turn (the returned cursor is persisted);
 * - random: a fresh shuffle (injectable RNG keeps tests deterministic);
 * - cost-first: cheapest output price first, then input price, then pool order.
 * Cooling (circuit-open) models are always demoted behind ready ones, soonest-ready first.
 */
export function orderModelPool(pool: ModelRef[], style: RotationStyle, opts: PoolOrderOptions = {}): { order: ModelRef[]; cursor: number } {
  const clean = dedupeRefs(pool ?? []);
  const length = clean.length;
  if (!length) return { order: [], cursor: 0 };
  const start = Math.max(0, Math.floor(opts.cursor ?? 0));
  let order: ModelRef[];
  let cursor = start % length;
  switch (style) {
    case "round-robin": {
      order = [...clean.slice(cursor), ...clean.slice(0, cursor)];
      cursor = (cursor + 1) % length;
      break;
    }
    case "random": {
      const random = opts.random ?? Math.random;
      order = [...clean];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      cursor = (cursor + 1) % length;
      break;
    }
    case "cost-first": {
      const price = opts.price ?? ((ref: ModelRef) => priceForModel(ref.model ?? ""));
      order = clean
        .map((ref, index) => ({ ref, index, price: price(ref) }))
        .sort((a, b) => a.price.output - b.price.output || a.price.input - b.price.input || a.index - b.index)
        .map((x) => x.ref);
      break;
    }
    case "ranked":
    default:
      order = [...clean];
      break;
  }
  const now = opts.now ?? Date.now();
  const cooling = (ref: ModelRef) => (opts.health?.[routeKey(ref)]?.cooldownUntil ?? 0) > now;
  const ready = order.filter((ref) => !cooling(ref));
  const cooled = order.filter(cooling).sort((a, b) => (opts.health?.[routeKey(a)]?.cooldownUntil ?? 0) - (opts.health?.[routeKey(b)]?.cooldownUntil ?? 0));
  return { order: [...ready, ...cooled], cursor };
}

/** The head of an ordered pool, plus the full failover order and the next cursor. */
export function selectPoolModel(pool: ModelRef[], style: RotationStyle, opts: PoolOrderOptions = {}): { ref: ModelRef | null; order: ModelRef[]; cursor: number } {
  const { order, cursor } = orderModelPool(pool, style, opts);
  return { ref: order[0] ?? null, order, cursor: order.length ? cursor : 0 };
}

/** Claude Code sub-agent environment for the selected model (`CLAUDE_CODE_SUBAGENT_MODEL`). */
export function subAgentEnv(ref: ModelRef | null | undefined): Record<string, string> {
  const model = ref?.model ? String(ref.model).trim() : "";
  return model ? { CLAUDE_CODE_SUBAGENT_MODEL: model } : {};
}

/** UI helper: the label shown on a pool pill. */
export function poolEntryLabel(settings: Pick<SettingsV2, "profiles">, ref: ModelRef): string {
  const profile = settings.profiles[ref.profileId];
  const name = profile?.label || ref.profileId;
  const model = ref.model || profile?.model || "";
  return model && model !== name ? name + " · " + model : name;
}

/** UI helper: every selectable model (only enabled providers with enabled models), deduped. */
export function availablePoolModels(settings: Pick<SettingsV2, "profiles">): ModelRef[] {
  return dedupeRefs(activeModelRefs(settings));
}

export { ROTATION_STYLES, DEFAULT_MODEL_ROTATION, MAX_POOL_SIZE };
export type { ModelPoolEntry, ModelRotationConfig, RotationStyle };


/* ───────────── failover with circuit breaker ───────────── */

export class FailoverError extends Error {
  status?: number;
  retryAfterMs?: number;
  constructor(message: string, opts: { status?: number; retryAfterMs?: number } = {}) {
    super(message);
    this.name = "FailoverError";
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

export type FailoverAttempt = { ref: ModelRef; key: string; status: number; ok: boolean; error?: string; latencyMs?: number };

export type FailoverResult<T> =
  | { ok: true; ref: ModelRef; value: T; health: RoutingHealth; attempts: FailoverAttempt[] }
  | { ok: false; health: RoutingHealth; attempts: FailoverAttempt[]; error: string; status?: number };

/** Statuses that should fail over to the next provider (mirrors the daemon gateway). */
export function retryableStatus(status: number | undefined): boolean {
  // 0/undefined = timeout or network error.
  if (!status) return true;
  return status === 401 || status === 403 || status === 408 || status === 425 || status === 429 || status >= 500;
}

export function circuitOpen(health: RoutingHealth | undefined, key: string, now = Date.now()): boolean {
  return (health?.[key]?.cooldownUntil ?? 0) > now;
}

export function cooldownRemainingMs(health: RoutingHealth | undefined, key: string, now = Date.now()): number {
  return Math.max(0, (health?.[key]?.cooldownUntil ?? 0) - now);
}

function dedupeRefs(refs: ModelRef[]): ModelRef[] {
  const seen = new Set<string>();
  const out: ModelRef[] = [];
  for (const r of refs) {
    if (!r?.profileId) continue;
    const k = routeKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

export type FailoverOptions = {
  /** Circuit-breaker state; the returned health map includes this run's outcomes. */
  health?: RoutingHealth;
  now?: () => number;
  maxAttempts?: number;
  onAttempt?: (attempt: FailoverAttempt) => void;
  isAborted?: () => boolean;
};

/**
 * Runs `attempt` over the ordered candidates until one succeeds:
 * - 429 / 5xx / timeout / network errors fail over and open the circuit with the
 *   shared backoff policy (retry-after honoured, escalating up to 5 minutes);
 * - open circuits are skipped, and when every circuit is open the soonest-ready
 *   candidate is still tried (the existing orderer's "never dead-end" rule);
 * - other 4xx errors (bad request, unsupported model) surface immediately.
 */
export async function runWithFailover<T>(candidates: ModelRef[], attempt: (ref: ModelRef, attemptIndex: number) => Promise<T>, opts: FailoverOptions = {}): Promise<FailoverResult<T>> {
  const now = opts.now ?? (() => Date.now());
  let health: RoutingHealth = { ...(opts.health ?? {}) };
  const attempts: FailoverAttempt[] = [];
  const unique = dedupeRefs(candidates);
  if (!unique.length) return { ok: false, health, attempts, error: "no candidate models" };
  const t = now();
  const ready = unique.filter((r) => !circuitOpen(health, routeKey(r), t));
  const pool = ready.length ? ready : [...unique].sort((a, b) => cooldownRemainingMs(health, routeKey(a), t) - cooldownRemainingMs(health, routeKey(b), t));
  const maxAttempts = Math.max(1, Math.min(opts.maxAttempts ?? pool.length, pool.length, 5));
  let last: FailoverAttempt | null = null;
  for (let i = 0; i < maxAttempts; i++) {
    if (opts.isAborted?.()) return { ok: false, health, attempts, error: "aborted" };
    const ref = pool[i];
    const key = routeKey(ref);
    const t0 = now();
    try {
      const value = await attempt(ref, i);
      const latencyMs = now() - t0;
      health = recordRouteOutcome(health, key, { ok: true, latencyMs, now: now() });
      const info: FailoverAttempt = { ref, key, status: 200, ok: true, latencyMs };
      attempts.push(info);
      opts.onAttempt?.(info);
      return { ok: true, ref, value, health, attempts };
    } catch (e) {
      const err = e as (Error & { status?: number; retryAfterMs?: number }) | undefined;
      const status = typeof err?.status === "number" ? err.status : 0;
      const latencyMs = now() - t0;
      health = recordRouteOutcome(health, key, { ok: false, status, retryAfterMs: err?.retryAfterMs, latencyMs, now: now() });
      const info: FailoverAttempt = { ref, key, status, ok: false, error: String(err?.message ?? e ?? "attempt failed"), latencyMs };
      attempts.push(info);
      opts.onAttempt?.(info);
      last = info;
      if (!retryableStatus(status)) break;
    }
  }
  return { ok: false, health, attempts, error: last?.error ?? "all candidates failed", status: last?.status };
}

/* ───────────── pricing & savings meter ───────────── */

export type ModelPrice = { input: number; output: number };

/** USD per million tokens. Approximate public list prices; regex-matched by family. */
const PRICE_TABLE: [RegExp, ModelPrice][] = [
  [/claude-opus|opus\[1m\]/i, { input: 15, output: 75 }],
  [/claude-sonnet|sonnet\[1m\]/i, { input: 3, output: 15 }],
  [/claude-haiku|haiku\[1m\]/i, { input: 1, output: 5 }],
  [/gpt-5/i, { input: 1.25, output: 10 }],
  [/(^|\/)o4-mini/i, { input: 1.1, output: 4.4 }],
  [/(^|\/)o3/i, { input: 2, output: 8 }],
  [/gpt-4o/i, { input: 2.5, output: 10 }],
  [/gpt-4\.1/i, { input: 2, output: 8 }],
  [/gemini-2\.5-pro/i, { input: 1.25, output: 10 }],
  [/gemini-2\.5-flash/i, { input: 0.3, output: 2.5 }],
  [/gemini/i, { input: 1.25, output: 5 }],
  [/grok-4/i, { input: 3, output: 15 }],
  [/grok/i, { input: 2, output: 10 }],
  [/deepseek/i, { input: 0.28, output: 0.42 }],
  [/qwen/i, { input: 0.3, output: 1.2 }],
  [/llama-4/i, { input: 0.2, output: 0.6 }],
  [/llama-3/i, { input: 0.59, output: 0.79 }],
  [/mercury/i, { input: 0.25, output: 1 }],
  [/mistral|mixtral|codestral|devstral/i, { input: 0.4, output: 2 }],
];

export const DEFAULT_MODEL_PRICE: ModelPrice = { input: 1, output: 4 };

/** The single frontier model the savings meter compares against. */
export const BASELINE_FRONTIER_MODEL = "claude-opus-4-1";

export function priceForModel(model: string): ModelPrice {
  const m = String(model ?? "");
  if (!m) return DEFAULT_MODEL_PRICE;
  for (const [re, price] of PRICE_TABLE) if (re.test(m)) return price;
  return DEFAULT_MODEL_PRICE;
}

/** Fraction of the input price charged for cache reads / writes. */
const CACHE_READ_FACTOR = 0.1;
const CACHE_WRITE_FACTOR = 1.25;

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

export type UsageTurn = TokenUsage & {
  model: string;
  profileId?: string;
  role?: TierRole;
  at?: number;
};

const nonNeg = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** USD cost of one turn at the given price (cache reads/writes priced from the input rate). */
export function costForTokens(usage: TokenUsage, price: ModelPrice = DEFAULT_MODEL_PRICE): number {
  const input = nonNeg(usage.inputTokens);
  const output = nonNeg(usage.outputTokens);
  const cacheRead = Math.min(input, nonNeg(usage.cacheReadTokens));
  const cacheWrite = Math.min(Math.max(0, input - cacheRead), nonNeg(usage.cacheWriteTokens));
  const uncached = Math.max(0, input - cacheRead - cacheWrite);
  return (uncached * price.input + cacheRead * price.input * CACHE_READ_FACTOR + cacheWrite * price.input * CACHE_WRITE_FACTOR + output * price.output) / 1_000_000;
}

export function turnCost(turn: UsageTurn, price: ModelPrice = priceForModel(turn.model)): number {
  return costForTokens(turn, price);
}

export type TurnSavings = { actual: number; baseline: number; saved: number };

/** What this turn cost vs. running the same tokens on the baseline frontier model. */
export function savingsForTurn(turn: UsageTurn, baselineModel: string = BASELINE_FRONTIER_MODEL): TurnSavings {
  const actual = turnCost(turn);
  const baseline = costForTokens(turn, priceForModel(baselineModel));
  return { actual, baseline, saved: baseline - actual };
}

const round = (n: number, digits = 6) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export type SavingsBucket = { turns: number; inputTokens: number; outputTokens: number; actualCost: number; baselineCost: number; saved: number };

export type SavingsSummary = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  actualCost: number;
  baselineCost: number;
  saved: number;
  savedPct: number;
  baselineModel: string;
  byRole: Record<string, SavingsBucket>;
  byModel: Record<string, SavingsBucket>;
};

const emptyBucket = (): SavingsBucket => ({ turns: 0, inputTokens: 0, outputTokens: 0, actualCost: 0, baselineCost: 0, saved: 0 });

function addToBucket(b: SavingsBucket, turn: UsageTurn, s: TurnSavings) {
  b.turns++;
  b.inputTokens += nonNeg(turn.inputTokens);
  b.outputTokens += nonNeg(turn.outputTokens);
  b.actualCost += s.actual;
  b.baselineCost += s.baseline;
  b.saved += s.saved;
}

/** Aggregates recorded turns into the live meter (actual spend, frontier-only spend, savings). */
export function summarizeSavings(turns: UsageTurn[], baselineModel: string = BASELINE_FRONTIER_MODEL): SavingsSummary {
  const total = emptyBucket();
  const byRole: Record<string, SavingsBucket> = {};
  const byModel: Record<string, SavingsBucket> = {};
  for (const turn of turns ?? []) {
    if (!turn || typeof turn.model !== "string" || !turn.model) continue;
    const s = savingsForTurn(turn, baselineModel);
    addToBucket(total, turn, s);
    const role = turn.role ?? "unassigned";
    addToBucket((byRole[role] ??= emptyBucket()), turn, s);
    addToBucket((byModel[turn.model] ??= emptyBucket()), turn, s);
  }
  return {
    turns: total.turns,
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    actualCost: round(total.actualCost),
    baselineCost: round(total.baselineCost),
    saved: round(total.saved),
    savedPct: total.baselineCost > 0 ? round((total.saved / total.baselineCost) * 100, 1) : 0,
    baselineModel,
    byRole,
    byModel,
  };
}

/** Compact USD label: "$0.42", "<$0.01", "-$0.03". */
export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return "$0.00";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs > 0 && abs < 0.01) return sign + "<$0.01";
  return sign + "$" + abs.toFixed(abs >= 100 ? 0 : 2);
}

/** Planning estimate for one turn (never presented as measured usage). */
export function estimateTurnTokens(plan: Pick<CompiledRuntimePlan, "memory" | "reasoning" | "limits">): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: Math.round(plan.memory.maxContextPerTurn * 0.5),
    outputTokens: Math.round((plan.reasoning.enabled ? plan.reasoning.budgetTokens : 512) + 1024),
  };
}

/** Projected savings of running one estimated turn on `model` instead of the baseline. */
export function projectTurnSavings(model: string, plan: Pick<CompiledRuntimePlan, "memory" | "reasoning" | "limits">, baselineModel: string = BASELINE_FRONTIER_MODEL): TurnSavings {
  return savingsForTurn({ model, ...estimateTurnTokens(plan) }, baselineModel);
}

/* ───────────── per-turn usage ledger (browser-persisted) ───────────── */

const USAGE_KEY = "winkit.usage.v1";
export const USAGE_LEDGER_MAX = 500;
export const EMPTY_USAGE: UsageTurn[] = [];

let usageTurns: UsageTurn[] = EMPTY_USAGE;
let usageLoaded = false;
const usageListeners = new Set<() => void>();

function normalizeUsageTurn(turn: UsageTurn): UsageTurn {
  return {
    model: String(turn.model ?? "").slice(0, 200),
    profileId: turn.profileId ? String(turn.profileId).slice(0, 120) : undefined,
    role: turn.role,
    inputTokens: Math.round(nonNeg(turn.inputTokens)),
    outputTokens: Math.round(nonNeg(turn.outputTokens)),
    cacheReadTokens: turn.cacheReadTokens ? Math.round(nonNeg(turn.cacheReadTokens)) : undefined,
    cacheWriteTokens: turn.cacheWriteTokens ? Math.round(nonNeg(turn.cacheWriteTokens)) : undefined,
    at: typeof turn.at === "number" && Number.isFinite(turn.at) ? turn.at : Date.now(),
  };
}

function loadUsage(): void {
  if (usageLoaded || typeof window === "undefined") return;
  usageLoaded = true;
  try {
    const raw = window.localStorage.getItem(USAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(parsed)) usageTurns = parsed.filter((t): t is UsageTurn => !!t && typeof (t as UsageTurn).model === "string").map(normalizeUsageTurn).slice(-USAGE_LEDGER_MAX);
  } catch {
    usageTurns = EMPTY_USAGE;
  }
}

function persistUsage(): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(USAGE_KEY, JSON.stringify(usageTurns));
  } catch (e) {
    console.warn("[b3:persistUsage]", formatErrorForLog(e));
    /* storage full or unavailable: the in-memory meter still works */
  }
  usageListeners.forEach((l) => l());
}

export function getUsageTurns(): UsageTurn[] {
  loadUsage();
  return usageTurns;
}

/** Appends one or more turns (kept to the newest USAGE_LEDGER_MAX) and notifies subscribers. */
export function recordUsageTurn(turn: UsageTurn): UsageTurn[];
export function recordUsageTurn(turns: UsageTurn[]): UsageTurn[];
export function recordUsageTurn(input: UsageTurn | UsageTurn[]): UsageTurn[] {
  loadUsage();
  const next = (Array.isArray(input) ? input : [input]).map(normalizeUsageTurn).filter((t) => t.model);
  if (!next.length) return usageTurns;
  usageTurns = [...usageTurns, ...next].slice(-USAGE_LEDGER_MAX);
  persistUsage();
  return usageTurns;
}

export function clearUsageTurns(): void {
  loadUsage();
  usageTurns = EMPTY_USAGE;
  persistUsage();
}

export function subscribeUsage(listener: () => void): () => void {
  usageListeners.add(listener);
  return () => {
    usageListeners.delete(listener);
  };
}

/** Average measured turn size (for "next turn" estimates); null before any turn is recorded. */
export function averageTurnTokens(turns: UsageTurn[]): { inputTokens: number; outputTokens: number } | null {
  const valid = (turns ?? []).filter((t) => t && t.model);
  if (!valid.length) return null;
  const sum = valid.reduce((acc, t) => ({ inputTokens: acc.inputTokens + nonNeg(t.inputTokens), outputTokens: acc.outputTokens + nonNeg(t.outputTokens) }), { inputTokens: 0, outputTokens: 0 });
  return { inputTokens: Math.round(sum.inputTokens / valid.length), outputTokens: Math.round(sum.outputTokens / valid.length) };
}
