/**
 * Smart multi-model router: tier roles, circuit-broken failover and the
 * frozen active-profile savings meter.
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
  contextWindowForModel,
  type ModelRef,
  type RoutingConfig,
  type RoutingHealth,
  type SettingsV2,
  type TierAssignments,
  type TierRole,
} from "./providers/router";

import {
  bucketPosteriors, contextBand, mergeRouteOutcomes, outcomeBucketKey, resolvePrice,
  savingsSnapshot, selectMeasured, shadowDecision, summarizeEconomics, tierOutcomeReport,
  type PriceSource, type RouteOutcome,
} from "../../shared/route-outcomes.mjs";

export { bucketPosteriors, contextBand, mergeRouteOutcomes, outcomeBucketKey, selectMeasured, shadowDecision, summarizeEconomics, tierOutcomeReport };
export type { PriceSource, RouteOutcome };
import { ollamaCapabilityScore, routingTierForOllamaModel, type MeasuredScore } from "../../shared/ollama-catalog.mjs";
import { FREE_TIER, providerById } from "../../shared/providers.mjs";

export { roleForModelTier };
export type { MeasuredScore };
export type { TierRole, TierAssignments };

/* ───────────── tier roles ───────────── */

export type TierRoleInfo = { id: TierRole; label: string; short: string; description: string };

export const TIER_ROLES: TierRoleInfo[] = [
  { id: "architect", label: "Architect / Heavy", short: "architect", description: "Planning, hard debugging and review." },
  { id: "worker", label: "Worker / Fast", short: "worker", description: "Mechanical edits, tests and formatting." },
  { id: "compactor", label: "Compactor / Cheap", short: "compactor", description: "Summaries, memory extraction and cheap or free models." },
];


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

/**
 * Leading-verb classes. The verb the user opens with is the action they want;
 * nouns later in the prompt ("rename the auth variable", "summarize the
 * security audit") are mentions, not instructions, and must not outvote it.
 */
export type LeadingVerbClass = "compactor" | "mechanical" | "implement" | "architect" | null;

const LEADING_STRIP = /^(?:please|can you|could you|would you|i need you to|i want you to|go ahead and|now)[\s,]+/i;
const COMPACTOR_VERB = /^(?:summar\w+|recap|condense|digest|extract|parse|classify|categori[sz]e|label|tag|translate|transcribe|remember|compact|tl;?dr)\b/i;
const MECHANICAL_VERB = /^(?:rename|format|lint|list|show|print|count|run|execute|copy|move|bump|delete|remove|grep|find)\b/i;
const IMPLEMENT_VERB = /^(?:implement|add|build|create|develop|support|refactor|write|integrate|wire|change|update|fix)\b/i;
const ARCHITECT_VERB = /^(?:design|redesign|architect|plan|audit|review|critique|investigate|debug|diagnose|migrate|rewrite|optimi[sz]e|secure|compare|prevent|resolve|explain)\b/i;
const MECHANICAL_OBJECT = /\b(typo|indent(?:ation)?|whitespace|unused|dead code|changelog|readme|version|badge|comment|docstring)\b/i;

export function leadingVerbClass(prompt: string): LeadingVerbClass {
  let p = String(prompt ?? "").trim();
  for (let i = 0; i < 3 && LEADING_STRIP.test(p); i++) p = p.replace(LEADING_STRIP, "");
  if (COMPACTOR_VERB.test(p)) return "compactor";
  if (MECHANICAL_VERB.test(p)) return "mechanical";
  // "fix the typo" is mechanical; "fix the handler" is implementation.
  if (/^(?:fix|correct)\b/i.test(p) && MECHANICAL_OBJECT.test(p)) return "mechanical";
  if (/^(?:update|change)\b/i.test(p) && MECHANICAL_OBJECT.test(p)) return "mechanical";
  if (IMPLEMENT_VERB.test(p)) return "implement";
  if (ARCHITECT_VERB.test(p)) return "architect";
  return null;
}

const LEADING_KIND: [RegExp, TaskKind][] = [
  [/^(?:summar\w+|recap|condense|digest|tl;?dr)\b/i, "summarize"],
  [/^(?:extract|parse|classify|categori[sz]e|label|tag|translate|transcribe)\b/i, "extract"],
  [/^(?:remember|compact)\b/i, "memory"],
  [/^(?:rename|format|lint)\b/i, "format"],
  [/^(?:design|redesign|architect|plan)\b/i, "plan"],
  [/^(?:debug|investigate|diagnose)\b/i, "debug"],
  [/^(?:review|audit|critique)\b/i, "review"],
  [/^test\b/i, "test"],
  [/^(?:implement|add|build|create|develop|support|refactor|write|integrate|wire|change|update|fix)\b/i, "edit"],
];

/** Classifies a prompt into a task kind (leading verb wins, then first strong hint, edit is the default). */
export function classifyTask(prompt: string): TaskKind {
  const p = String(prompt ?? "");
  let lead = p.trim();
  for (let i = 0; i < 3 && LEADING_STRIP.test(lead); i++) lead = lead.replace(LEADING_STRIP, "");
  if (/^fix\b/i.test(lead) && MECHANICAL_OBJECT.test(lead)) return "format";
  for (const [re, kind] of LEADING_KIND) if (re.test(lead)) return kind;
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
    // Cheapest *known* price first: free-local = $0; a model with no known
    // list price sorts behind every known price, never at an invented default.
    const sortPrice = (r: ModelRef): ModelPrice =>
      isFreeModel(r, settings.profiles[r.profileId]) ? { input: 0, output: 0 }
      : listPriceForModel(r.model ?? "") ?? { input: Infinity, output: Infinity };
    active = [...active].sort((a, b) => {
      const pa = sortPrice(a);
      const pb = sortPrice(b);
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
  const start = Math.max(0, Math.floor(typeof opts.cursor === "number" && Number.isFinite(opts.cursor) ? opts.cursor : 0));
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
        const roll = random();
        const j = Math.min(i, Math.max(0, Math.floor((typeof roll === "number" && Number.isFinite(roll) ? roll : 0) * (i + 1))));
        [order[i], order[j]] = [order[j], order[i]];
      }
      cursor = (cursor + 1) % length;
      break;
    }
    case "cost-first": {
      // Unknown list price ranks last (Infinity), never at the invented
      // DEFAULT_MODEL_PRICE (which would pose as cheap); name-free = $0.
      const price = opts.price ?? ((ref: ModelRef) => {
        const m = String(ref.model ?? "");
        if (/:free$/i.test(m) || m.includes("-free")) return { input: 0, output: 0 };
        return listPriceForModel(m) ?? { input: Infinity, output: Infinity };
      });
      // NaN/negative prices rank as unknown (last, like the Infinity
      // sentinel), never as cheapest-by-pool-position.
      const sanePrice = (p: ModelPrice): ModelPrice => ({
        input: typeof p?.input === "number" && !Number.isNaN(p.input) && p.input >= 0 ? p.input : Infinity,
        output: typeof p?.output === "number" && !Number.isNaN(p.output) && p.output >= 0 ? p.output : Infinity,
      });
      order = clean
        .map((ref, index) => ({ ref, index, price: sanePrice(price(ref)) }))
        .sort((a, b) => a.price.output - b.price.output || a.price.input - b.price.input || a.index - b.index)
        .map((x) => x.ref);
      break;
    }
    case "ranked":
    default:
      order = [...clean];
      break;
  }
  const now = typeof opts.now === "number" && Number.isFinite(opts.now) ? opts.now : Date.now();
  const cooldownUntil = (ref: ModelRef) => {
    const v = opts.health?.[routeKey(ref)]?.cooldownUntil;
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  };
  const cooling = (ref: ModelRef) => cooldownUntil(ref) > now;
  const ready = order.filter((ref) => !cooling(ref));
  const cooled = order.filter(cooling).sort((a, b) => cooldownUntil(a) - cooldownUntil(b));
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
  return status === 401 || status === 402 || status === 403 || status === 408 || status === 425 || status === 429 || status >= 500;
}

const finiteCooldown = (health: RoutingHealth | undefined, key: string): number => {
  const v = health?.[key]?.cooldownUntil;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
};
const finiteNow = (now: number): number => (typeof now === "number" && Number.isFinite(now) ? now : Date.now());

export function circuitOpen(health: RoutingHealth | undefined, key: string, now = Date.now()): boolean {
  return finiteCooldown(health, key) > finiteNow(now);
}

export function cooldownRemainingMs(health: RoutingHealth | undefined, key: string, now = Date.now()): number {
  return Math.max(0, finiteCooldown(health, key) - finiteNow(now));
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
  const pool = ready.length ? ready : unique.filter(r => ![402, 429].includes(health[routeKey(r)]?.lastStatus ?? 0)).sort((a, b) => cooldownRemainingMs(health, routeKey(a), t) - cooldownRemainingMs(health, routeKey(b), t));
  if (!pool.length) return { ok: false, health, attempts, error: "Provider quota exhausted", status: 429 };
  // NaN maxAttempts would make every cap comparison false and try the
  // whole pool; non-finite values fall back to the default cap.
  const requestedAttempts = typeof opts.maxAttempts === "number" && Number.isFinite(opts.maxAttempts)
    ? Math.floor(opts.maxAttempts)
    : pool.length;
  const maxAttempts = Math.max(1, Math.min(requestedAttempts, pool.length, 5));
  let last: FailoverAttempt | null = null;
  const exhausted = new Set<string>();
  for (const ref of pool) {
    if (attempts.length >= maxAttempts) break;
    if (exhausted.has(ref.profileId)) continue;
    if (opts.isAborted?.()) return { ok: false, health, attempts, error: "aborted" };
    const key = routeKey(ref);
    const t0 = now();
    try {
      const value = await attempt(ref, attempts.length);
      const latencyMs = Math.max(0, finiteNow(now()) - finiteNow(t0));
      health = recordRouteOutcome(health, key, { ok: true, latencyMs, now: now() });
      const info: FailoverAttempt = { ref, key, status: 200, ok: true, latencyMs };
      attempts.push(info);
      opts.onAttempt?.(info);
      return { ok: true, ref, value, health, attempts };
    } catch (e) {
      const err = e as (Error & { status?: number; retryAfterMs?: number }) | undefined;
      const status = typeof err?.status === "number" && Number.isFinite(err.status) ? Math.floor(err.status) : 0;
      const latencyMs = Math.max(0, finiteNow(now()) - finiteNow(t0));
      health = recordRouteOutcome(health, key, { ok: false, status, retryAfterMs: err?.retryAfterMs, latencyMs, now: now() });
      const info: FailoverAttempt = { ref, key, status, ok: false, error: `Provider request failed (${status})`, latencyMs };
      attempts.push(info);
      opts.onAttempt?.(info);
      last = info;
      if (status === 402 || status === 429) exhausted.add(ref.profileId);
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

/** List price only when the family is actually known; null = unknown, never $0/default. */
const listPriceMemo = new Map<string, ModelPrice | null>();
export function listPriceForModel(model: string): ModelPrice | null {
  const m = String(model ?? "");
  if (!m) return null;
  const hit = listPriceMemo.get(m);
  if (hit !== undefined) return hit;
  let price: ModelPrice | null = null;
  for (const [re, p] of PRICE_TABLE) if (re.test(m)) { price = p; break; }
  if (listPriceMemo.size >= 512) listPriceMemo.clear();
  listPriceMemo.set(m, price);
  return price;
}

/** Price with provenance: reported > free-local > known list > unknown. */
export function priceInfoForModel(model: string, opts: { freeLocal?: boolean; reportedPrice?: ModelPrice | null } = {}): { price: ModelPrice | null; source: PriceSource } {
  return resolvePrice({ reportedPrice: opts.reportedPrice ?? null, listPrice: listPriceForModel(model), freeLocal: !!opts.freeLocal });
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
  /** Assistant message id — the dedupe key that makes recording exactly-once. */
  id?: string;
  tier?: RoutingTier;
  model: string;
  profileId?: string;
  role?: TierRole;
  at?: number;
  /** Decision-time economics snapshot (Worker 12): frozen, never rewritten. */
  costUsd?: number | null;
  priceSource?: PriceSource;
  baselineModel?: string | null;
  baselineCostUsd?: number | null;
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

/** A recorded USD amount is usable only when finite and non-negative; else unknown (null). */
const validUsd = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Known USD cost of one turn, or null when the price is unknown.
 * Snapshot costUsd wins verbatim (null stays unknown, 0 = free-local);
 * pre-snapshot turns fall back to a *known* list price or an explicit
 * free-local source — never to DEFAULT_MODEL_PRICE.
 */
export function turnCost(turn: UsageTurn, price?: ModelPrice): number | null {
  if (price) return costForTokens(turn, price);
  if (turn.costUsd !== undefined) return validUsd(turn.costUsd);
  if (turn.priceSource === "free-local") return 0;
  const list = listPriceForModel(turn.model);
  return list ? costForTokens(turn, list) : null;
}

export type TurnSavings = {
  actual: number | null; baseline: number | null; saved: number | null;
  /** False when the actual price is unknown; actual is null and excluded, never $0 evidence. */
  actualKnown: boolean;
  /** False when the baseline price is unknown; baseline/saved are null and excluded. */
  baselineKnown: boolean;
};

/** What this turn cost vs. running the same tokens on the baseline frontier model. */
export function savingsForTurn(turn: UsageTurn, baselineModel: string = BASELINE_FRONTIER_MODEL): TurnSavings {
  // Frozen decision-time snapshot wins; later price/baseline revisions never
  // rewrite history. An unknown side (null/invalid snapshot cost, or no known
  // list price for actual/baseline model) stays null — never $0, never
  // "baseline = actual" — and saved is null unless both sides are known.
  if (turn.costUsd !== undefined || turn.baselineCostUsd !== undefined) {
    const actual = validUsd(turn.costUsd);
    const baseline = validUsd(turn.baselineCostUsd);
    return { actual, baseline, saved: actual != null && baseline != null ? baseline - actual : null, actualKnown: actual != null, baselineKnown: baseline != null };
  }
  const actual = turnCost(turn);
  const list = listPriceForModel(baselineModel);
  const baseline = list ? costForTokens(turn, list) : null;
  return { actual, baseline, saved: actual != null && baseline != null ? baseline - actual : null, actualKnown: actual != null, baselineKnown: baseline != null };
}

/**
 * Builds the frozen economics snapshot for a turn at decision time.
 * Baseline is the user's actual would-have-served model — never silently
 * replaced by an unrelated frontier model; pass null when none is known.
 */
export function snapshotTurnEconomics(turn: UsageTurn, baselineModel: string | null, opts: { freeLocal?: boolean; baselineFreeLocal?: boolean } = {}): UsageTurn {
  const snap = savingsSnapshot(
    // UsageTurn.inputTokens includes cached tokens; Anthropic snapshots don't.
    { ...turn, inputTokens: Math.max(0, turn.inputTokens - nonNeg(turn.cacheReadTokens) - nonNeg(turn.cacheWriteTokens)) },
    priceInfoForModel(turn.model, { freeLocal: opts.freeLocal ?? isFreeModel({ model: turn.model, profileId: "" }) }),
    baselineModel,
    baselineModel ? priceInfoForModel(baselineModel, { freeLocal: opts.baselineFreeLocal ?? isFreeModel({ model: baselineModel, profileId: "" }) }) : resolvePrice({}),
  );
  return { ...turn, costUsd: snap.costUsd, priceSource: snap.priceSource, baselineModel: snap.baselineModel, baselineCostUsd: snap.baselineCostUsd };
}

const round = (n: number, digits = 6) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export type SavingsBucket = {
  turns: number; inputTokens: number; outputTokens: number;
  /** Spend over turns with a known actual price. */
  actualCost: number;
  /** Baseline/saved over paired turns (both prices known) only. */
  baselineCost: number; saved: number;
  /** Actual spend over the paired subset, so baselineCost − pairedActualCost = saved. */
  pairedActualCost: number;
  /** Turns whose actual price is unknown — excluded from every $ total, never $0. */
  unknownCostTurns: number;
  /** Turns with both prices known (the population `saved` is computed over). */
  baselineKnownTurns: number;
  knownCostTurns: number;
  knownBaselineTurns: number;
  unknownBaselineTurns: number;
  knownSavingsTurns: number;
  /** Turns served free/local (priceSource free-local): $0 actual, savings only vs a known baseline. */
  freeLocalTurns: number;
};

export type SavingsSummary = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  actualCost: number;
  baselineCost: number;
  saved: number;
  savedPct: number;
  baselineModel: string;
  excluded: number;
  unknownCostTurns: number;
  knownCostTurns: number;
  baselineKnownTurns: number;
  pairedActualCost: number;
  unknownBaselineTurns: number;
  knownSavingsTurns: number;
  byPriceSource: Record<string, number>;
  /** Free/local turns in the summary ($0 actual API fees; hardware excluded). */
  freeLocalTurns: number;
  /** Turns evicted by the USAGE_LEDGER_MAX cap — surfaced, never silent. */
  droppedTurns: number;
  byRole: Record<string, SavingsBucket>;
  byModel: Record<string, SavingsBucket>;
};

const emptyBucket = (): SavingsBucket => ({ turns: 0, inputTokens: 0, outputTokens: 0, actualCost: 0, baselineCost: 0, saved: 0, pairedActualCost: 0, unknownCostTurns: 0, baselineKnownTurns: 0, knownCostTurns: 0, knownBaselineTurns: 0, unknownBaselineTurns: 0, knownSavingsTurns: 0, freeLocalTurns: 0 });

function addToBucket(b: SavingsBucket, turn: UsageTurn, s: TurnSavings) {
  b.turns++;
  if (turn.priceSource === "free-local") b.freeLocalTurns++;
  b.inputTokens += nonNeg(turn.inputTokens);
  b.outputTokens += nonNeg(turn.outputTokens);
  if (s.actual == null) b.unknownCostTurns++;
  else { b.knownCostTurns++; b.actualCost += s.actual; }
  if (s.baseline == null) b.unknownBaselineTurns++;
  else b.knownBaselineTurns++;
  // Baseline and savings count only paired turns (both prices known):
  // an unknown actual price must never pose as $0 actual / 100% saved.
  if (s.actual != null && s.baseline != null && s.saved != null) {
    b.baselineKnownTurns++;
    b.knownSavingsTurns++;
    b.pairedActualCost += s.actual;
    b.baselineCost += s.baseline;
    b.saved += s.saved;
  }
}

/**
 * Aggregates recorded turns into the live meter (actual spend, frontier-only spend, savings).
 * Unknown-priced turns count in `turns`/tokens and in `unknownCostTurns`, but
 * contribute to no $ total. `baselineModel` in the result is the frozen
 * per-turn baseline when turns carry snapshots (one shared value, or
 * "mixed (frozen per turn)"), otherwise the caller's baseline argument.
 */
export function summarizeSavings(turns: UsageTurn[], baselineModel: string = BASELINE_FRONTIER_MODEL, opts: { droppedTurns?: number } = {}): SavingsSummary {
  const total = emptyBucket();
  const byRole: Record<string, SavingsBucket> = Object.create(null);
  const byModel: Record<string, SavingsBucket> = Object.create(null);
  const seen = new Set<string>();
  const frozen = new Set<string | null>();
  const byPriceSource: Record<string, number> = {};
  let excluded = 0;
  for (const turn of turns ?? []) {
    if (!turn || typeof turn.model !== "string" || !turn.model) continue;
    if (turn.id && seen.has(turn.id)) continue;
    if (turn.id) seen.add(turn.id);
    if (turn.costUsd === null || turn.baselineCostUsd === null ||
        ((turn.costUsd === undefined) !== (turn.baselineCostUsd === undefined))) excluded++;
    const s = savingsForTurn(turn, baselineModel);
    addToBucket(total, turn, s);
    if (turn.baselineModel !== undefined) frozen.add(turn.baselineModel);
    const source = turn.priceSource ?? (s.actualKnown ? "list" : "unknown");
    byPriceSource[source] = (byPriceSource[source] ?? 0) + 1;
    const role = turn.role ?? "unassigned";
    addToBucket((byRole[role] ??= emptyBucket()), turn, s);
    addToBucket((byModel[turn.model] ??= emptyBucket()), turn, s);
  }
  const reportedBaseline = frozen.size === 1 ? ([...frozen][0] ?? "none recorded") : frozen.size > 1 ? "mixed (frozen per turn)" : baselineModel;
  return {
    turns: total.turns,
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    actualCost: round(total.actualCost),
    baselineCost: round(total.baselineCost),
    saved: round(total.saved),
    savedPct: total.baselineCost > 0 ? round((total.saved / total.baselineCost) * 100, 1) : 0,
    baselineModel: reportedBaseline,
    excluded,
    unknownCostTurns: total.unknownCostTurns,
    knownCostTurns: total.turns - total.unknownCostTurns,
    baselineKnownTurns: total.baselineKnownTurns,
    pairedActualCost: round(total.pairedActualCost),
    unknownBaselineTurns: total.unknownBaselineTurns,
    knownSavingsTurns: total.knownSavingsTurns,
    byPriceSource,
    freeLocalTurns: total.freeLocalTurns,
    droppedTurns: Math.max(0, Math.floor(opts.droppedTurns ?? (turns === usageTurns ? usageDroppedTurns : 0))),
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
/** Turns evicted by the ledger cap (persisted sidecar so the meter never silently drops history). */
let usageDroppedTurns = 0;
const USAGE_DROPPED_KEY = "winkit.usage.dropped.v1";
const recordedIds = new Set<string>();
let storageDirty = false;
const usageListeners = new Set<() => void>();

function normalizeUsageTurn(turn: UsageTurn): UsageTurn {
  return {
    id: turn.id ? String(turn.id) : undefined,
    tier: turn.tier,
    model: String(turn.model ?? "").slice(0, 200),
    profileId: turn.profileId ? String(turn.profileId).slice(0, 120) : undefined,
    role: turn.role,
    inputTokens: Math.round(nonNeg(turn.inputTokens)),
    outputTokens: Math.round(nonNeg(turn.outputTokens)),
    cacheReadTokens: turn.cacheReadTokens ? Math.round(nonNeg(turn.cacheReadTokens)) : undefined,
    cacheWriteTokens: turn.cacheWriteTokens ? Math.round(nonNeg(turn.cacheWriteTokens)) : undefined,
    at: typeof turn.at === "number" && Number.isFinite(turn.at) ? turn.at : Date.now(),
    costUsd: turn.costUsd === null ? null : typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd) ? turn.costUsd : undefined,
    priceSource: turn.priceSource,
    baselineModel: turn.baselineModel ? String(turn.baselineModel).slice(0, 200) : turn.baselineModel === null ? null : undefined,
    baselineCostUsd: turn.baselineCostUsd === null ? null : typeof turn.baselineCostUsd === "number" && Number.isFinite(turn.baselineCostUsd) ? turn.baselineCostUsd : undefined,
  };
}

function loadUsage(): void {
  if (usageLoaded || typeof window === "undefined") return;
  usageLoaded = true;
  try {
    const raw = window.localStorage.getItem(USAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    const data = parsed as { turns?: unknown; ids?: unknown } | null;
    const rows = Array.isArray(parsed) ? parsed : data?.turns; // migrate v1 arrays
    if (Array.isArray(data?.ids)) for (const id of data.ids) if (typeof id === "string") recordedIds.add(id);
    if (Array.isArray(rows)) {
      const all = rows.filter((t): t is UsageTurn => !!t && typeof t.model === "string").map(normalizeUsageTurn);
      usageDroppedTurns += Math.max(0, all.length - USAGE_LEDGER_MAX);
      usageTurns = all.slice(-USAGE_LEDGER_MAX);
      for (const t of usageTurns) if (t.id) recordedIds.add(t.id);
    }
    const dropped = Number(window.localStorage.getItem(USAGE_DROPPED_KEY));
    if (Number.isFinite(dropped) && dropped > 0) usageDroppedTurns += Math.floor(dropped);
  } catch {
    // Keep in-memory rows: a transient corrupt/partial read must not wipe
    // the visible ledger on the next persist.
  }
}

function persistUsage(): void {
  try {
    if (typeof window !== "undefined") { window.localStorage.setItem(USAGE_KEY, JSON.stringify({ turns: usageTurns, ids: [...recordedIds] })); window.localStorage.setItem(USAGE_DROPPED_KEY, String(usageDroppedTurns)); }
    storageDirty = false;
  } catch {
    storageDirty = true; // preserve this tab’s uncommitted IDs when storage is unavailable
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
  const next = (Array.isArray(input) ? input : [input]).map(normalizeUsageTurn).filter(t => {
    if (!t.model || (t.id && recordedIds.has(t.id))) return false;
    if (t.id) recordedIds.add(t.id); // reserve immediately, including within a batch
    return true;
  });
  if (!next.length) return usageTurns;
  const merged = [...usageTurns, ...next];
  usageDroppedTurns += Math.max(0, merged.length - USAGE_LEDGER_MAX);
  usageTurns = merged.slice(-USAGE_LEDGER_MAX);
  persistUsage();
  return usageTurns;
}

/** Only the tab that commits an identified message may increment session stats.
 * The snapshot and tombstones share a single atomic localStorage write. */
export async function commitUsage(turn: UsageTurn): Promise<boolean> {
  const commit = () => {
    if (!storageDirty && typeof window !== "undefined") usageLoaded = false;
    loadUsage();
    if (!turn.id || !turn.model || recordedIds.has(turn.id)) return false;
    recordUsageTurn(turn);
    return true;
  };
  return typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks.request(USAGE_KEY, commit) : commit();
}

export function getUsageDroppedTurns(): number {
  loadUsage();
  return usageDroppedTurns;
}

export function clearUsageTurns(): void {
  loadUsage();
  recordedIds.clear();
  usageTurns = EMPTY_USAGE;
  usageDroppedTurns = 0;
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

/* ───────────── router v2: classify → tier → escalate → ledger ─────────────
 * Super-intelligent routing: pro models only when the task earns them.
 * Deterministic-first classification with logged reasons; optional cheap-model
 * classification only when the deterministic pass is uncertain. Tier policy
 * maps pro/standard/grunt/compactor onto the user's available models
 * (free paths first, context-window aware); user pins always win; budget caps
 * downgrade gracefully; failure escalates with hysteresis so tiers never
 * oscillate. Every decision is recorded for the trajectory. */


export type RoutingTier = "pro" | "standard" | "grunt" | "compactor";

export const ROUTING_TIERS: { id: RoutingTier; label: string; role: TierRole; description: string }[] = [
  { id: "pro", label: "Pro", role: "architect", description: "Frontier reasoning: architecture, hard debugging, risky changes." },
  { id: "standard", label: "Standard", role: "worker", description: "Everyday implementation with a capable mid-tier model." },
  { id: "grunt", label: "Grunt", role: "worker", description: "Mechanical work on the cheapest adequate model." },
  { id: "compactor", label: "Compactor", role: "compactor", description: "Summaries, extraction, classification on free/cheap models." },
];

export const tierRole = (tier: RoutingTier): TierRole => ROUTING_TIERS.find((t) => t.id === tier)?.role ?? "worker";
const TIER_RANK: Record<RoutingTier, number> = { compactor: 0, grunt: 1, standard: 2, pro: 3 };
export const tierRank = (t: RoutingTier): number => TIER_RANK[t];

export type TaskSignals = {
  /** Files the user attached / referenced. */
  fileCount?: number;
  /** Estimated context tokens the turn will carry. */
  contextTokens?: number;
  hasImages?: boolean;
  /** Prior failures on this task (retries, test fails). */
  priorFailures?: number;
};

export type TaskClassification = {
  kind: TaskKind;
  tier: RoutingTier;
  role: TierRole;
  /** 0-100 deterministic complexity score. */
  complexity: number;
  /** 0-1; below UNCERTAIN_CONFIDENCE a cheap-model classifier may refine. */
  confidence: number;
  uncertain: boolean;
  reasons: string[];
};

export const UNCERTAIN_CONFIDENCE = 0.55;

/**
 * Signal classes: "hard" = the difficulty/risk is intrinsic wherever it
 * appears (deadlock, data loss) and forces pro. "mention" = a domain or
 * architecture noun that only implies pro work when the requested action is
 * itself architectural — "rename the auth variable" and "summarize the
 * security audit" mention risky nouns but are grunt/compactor work.
 * "scope" = breadth/reasoning signals that count regardless of verb.
 */
type ProSignalClass = "hard" | "mention" | "scope";
const PRO_SIGNALS: [RegExp, number, string, ProSignalClass][] = [
  [/\b(architect|design|redesign|migration|migrate|rewrite|overhaul)\b/i, 30, "architecture/migration scope", "mention"],
  [/\b(root cause|race condition|deadlock|memory leak|intermittent|flaky|heisenbug)\b/i, 30, "hard debugging", "hard"],
  [/\b(data loss|drop table|irreversible|privilege escalation)\b/i, 30, "high-risk change", "hard"],
  [/\b(delete|drop|wipe|purge|destroy)\b[^.]{0,40}\b(database|table|data|users?|records?|production|accounts?)\b/i, 30, "destructive action", "hard"],
  [/\b(security|auth|payment|billing|production|prod|password reset)\b/i, 30, "sensitive domain", "mention"],
  [/\b(why does|why is|explain why|trade-?offs?|compare .* (vs|versus|or))\b/i, 18, "reasoning depth", "scope"],
  [/\b(across|throughout|everywhere|all (the )?(files|modules|services)|codebase|system-?wide)\b/i, 18, "wide scope", "scope"],
  [/\b(optimi[sz]e|performance|latency|throughput|scal(e|ing)|concurren\w+)\b/i, 16, "performance reasoning", "scope"],
  [/\b(plan|strategy|roadmap|approach|break down|spec)\b/i, 14, "planning", "mention"],
  [/\b(review|audit|critique)\b/i, 12, "review judgment", "mention"],
];
const GRUNT_SIGNALS: [RegExp, number, string][] = [
  [/\b(typo|rename|format|lint|prettier|whitespace|indent(?:ation)?|comment|docstring)\b/i, 30, "mechanical edit"],
  [/\b(bump|update (the )?version|changelog|readme|badge)\b/i, 22, "mechanical update"],
  [/\b(run|execute)\b[^.]{0,30}\b(tests?|lint|build|script|command|suite)\b/i, 24, "command execution"],
  [/\b(list|show|print|count|find (all )?(the )?files?|grep|search for)\b/i, 18, "lookup"],
  [/\b(copy|move|duplicate|boilerplate|scaffold|stub)\b/i, 16, "boilerplate"],
  [/\b(delete|remove)\b[^.]{0,30}\b(unused|dead code|import|whitespace|comment)\b/i, 24, "mechanical removal"],
];
const COMPACTOR_SIGNALS: [RegExp, number, string][] = [
  [/\b(summar\w+|tl;?dr|recap|condense|digest)\b/i, 40, "summarization"],
  [/\b(extract|parse|classify|categori[sz]e|label|tag)\b/i, 34, "extraction/classification"],
  [/\b(remember|memory|note that|compact)\b/i, 30, "memory work"],
  [/\b(translate|transcribe)\b/i, 26, "translation/transcription"],
];
const AMBIGUITY = /\b(somehow|maybe|whatever|make it (better|nice|good)|improve|fix it|broken|not working|help)\b/i;

/**
 * Deterministic task classification. Scores complexity from scope, ambiguity,
 * risk, reasoning depth and mechanical-ness; maps to a routing tier with
 * human-readable reasons. Pure and synchronous — the cheap-model refinement
 * (classifyWithModel) only runs when `uncertain`.
 */
export function extractTaskFeatures(prompt: string, signals: TaskSignals = {}) {
  const p = String(prompt ?? "");
  const implementing = /^(?:please\s+)?(?:implement|add|build|support|create|develop)\b/i.test(p.trim());
  const leak = /\bmemory leak\b/i.test(p);
  const kind = leak ? "debug" : implementing ? "edit" : classifyTask(p);
  const reasons: string[] = [];
  let pro = 0, grunt = 0, compactor = 0;
  let proMention = 0;
  let risky = false;
  for (const [re, w, why, cls] of PRO_SIGNALS) if (re.test(p)) {
    pro += w; reasons.push(why);
    if (cls === "hard") risky = true;
    if (cls === "mention") proMention += w;
  }
  for (const [re, w, why] of GRUNT_SIGNALS) if (re.test(p)) { grunt += w; reasons.push(why); }
  if (!implementing && !leak) {
    for (const [re, w, why] of COMPACTOR_SIGNALS) if (re.test(p)) { compactor += w; reasons.push(why); }
  }
  // Mention-vs-action: when the leading verb is mechanical, compactor or
  // everyday implementation, sensitive/architecture nouns are the object of
  // cheap work, not a request for pro reasoning — cap their contribution.
  // Hard signals (deadlock, data loss, destructive action) are never capped.
  const lead = leadingVerbClass(p);
  const dominated = !risky && (lead === "mechanical" || lead === "compactor" || lead === "implement");
  if (dominated && proMention > 8) {
    pro -= proMention - 8;
    reasons.push("sensitive nouns are mentions under a " + lead + " verb");
  }
  // "Summarize X, then implement Y" is implementation work with a summary
  // preamble, not compactor work.
  const compactorThenImplement = lead === "compactor" && /\b(then|and)\b[^.]{0,30}\b(implement|build|fix|add|create|refactor)\b/i.test(p);
  const words = p.split(/\s+/).filter(Boolean).length;
  if (words > 220) { pro += 16; reasons.push("long, detailed brief"); }
  else if (words > 90) { pro += 8; reasons.push("substantial brief"); }
  // pro<=8 means only capped mention nouns fired — no real pro signal, so a
  // short mechanical ask ("copy the sample auth config") still counts short.
  else if (words <= 12 && pro <= 8) { grunt += 10; reasons.push("short request"); }
  const codeBlocks = (p.match(/```/g) ?? []).length / 2;
  if (codeBlocks >= 2) { pro += 10; reasons.push("multiple code blocks"); }
  const paths = new Set(p.match(/[\w./-]+\.(ts|tsx|js|jsx|mjs|py|rs|go|java|c|cpp|css|html|json|md)\b/g) ?? []).size;
  const files = Math.max(paths, signals.fileCount ?? 0);
  if (files >= 6) { pro += 18; reasons.push(files + " files in scope"); }
  else if (files >= 3) { pro += 10; reasons.push(files + " files in scope"); }
  else if (files === 1 && !pro) { grunt += 6; reasons.push("single file"); }
  if (AMBIGUITY.test(p) && words < 40) {
    // A vague ask with no concrete leading verb ("it's broken, make it
    // better somehow") is judgment work; with a concrete verb the verb wins.
    pro += lead === null ? 28 : 12;
    reasons.push("ambiguous ask needs judgment");
  }
  if ((signals.contextTokens ?? 0) > 120_000) { pro += 12; reasons.push("very large context"); }
  if ((signals.priorFailures ?? 0) >= 2) { pro += 30; reasons.push(signals.priorFailures + " prior failures"); }
  else if ((signals.priorFailures ?? 0) === 1) { pro += 8; reasons.push("one prior failure"); }
  if (signals.hasImages) reasons.push("image input (vision model required)");

  // Technical nouns are not instructions to compress. Hard risk beats cheap hints.
  return { p, kind, words, files, codeBlocks, pro, grunt, compactor, risky, reasons, lead, compactorThenImplement };
}

export function classifyTaskDetailed(prompt: string, signals: TaskSignals = {}): TaskClassification {
  const { p, kind, pro, grunt, compactor, risky, reasons, compactorThenImplement } = extractTaskFeatures(prompt, signals);
  const complexity = Math.max(0, Math.min(100, 30 + pro - grunt - Math.floor(compactor / 2)));
  let tier: RoutingTier;
  if (risky || (signals.priorFailures ?? 0) >= 2) tier = "pro";
  else if (compactorThenImplement) tier = pro >= 28 ? "pro" : "standard";
  else if (compactor >= 26 && (compactor >= pro || /^(summarize|recap|condense)\b/i.test(p))) tier = "compactor";
  else if (pro >= 28 || complexity >= 68) tier = "pro";
  else if (grunt >= 18 && pro < 14 && !/^(support|implement|build)\b/i.test(p)) tier = "grunt";
  else tier = "standard";
  const top = Math.max(pro, grunt, compactor);
  const second = [pro, grunt, compactor].sort((a, b) => b - a)[1] ?? 0;
  let confidence = top === 0 ? 0.4 : Math.min(0.97, 0.55 + (top - second) / 90 + top / 220);
  if (top <= 10 || (AMBIGUITY.test(p) && top < 26)) confidence = Math.min(confidence, 0.45); // vague/no-signal asks are uncertain by definition
  if (!reasons.length) reasons.push("no strong signals — standard tier default");
  return { kind, tier, role: tierRole(tier), complexity, confidence: Math.round(confidence * 100) / 100, uncertain: confidence < UNCERTAIN_CONFIDENCE, reasons: [...new Set(reasons)].slice(0, 6) };
}

/** Prompt for the optional cheap-model classifier (compactor-tier call). */
export function classifierPrompt(prompt: string): string {
  return [
    "Classify this coding-agent task into exactly one tier. Reply with JSON only:",
    '{"tier":"pro|standard|grunt|compactor","why":"<=8 words"}',
    "pro = architecture, hard debugging, risky/ambiguous. standard = everyday implementation.",
    "grunt = mechanical edits, renames, formatting, running commands. compactor = summarize/extract/classify.",
    "Task: " + String(prompt ?? "").slice(0, 1200),
  ].join("\n");
}

/** Parses a cheap-model classifier reply; null on anything unusable (deterministic tier stands). */
export function parseClassifierReply(text: string): { tier: RoutingTier; why: string } | null {
  const m = String(text ?? "").match(/\{[^{}]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { tier?: unknown; why?: unknown };
    if (j.tier !== "pro" && j.tier !== "standard" && j.tier !== "grunt" && j.tier !== "compactor") return null;
    return { tier: j.tier, why: typeof j.why === "string" ? j.why.slice(0, 80) : "" };
  } catch { return null; }
}

/**
 * Optional cheap-model refinement: only when deterministic confidence is low.
 * `callModel` is injected (compactor-tier completion); any failure or garbage
 * reply keeps the deterministic classification. Never escalates to pro on a
 * weak signal alone — the model may move one rank at most.
 */
export async function classifyWithModel(
  prompt: string,
  base: TaskClassification,
  callModel: (prompt: string) => Promise<string>,
): Promise<TaskClassification> {
  if (!base.uncertain) return base;
  try {
    const parsed = parseClassifierReply(await callModel(classifierPrompt(prompt)));
    if (!parsed) return base;
    const delta = tierRank(parsed.tier) - tierRank(base.tier);
    if (Math.abs(delta) > 1) return { ...base, reasons: [...base.reasons, "cheap classifier suggested " + parsed.tier + " (ignored: >1 rank jump)"] };
    if (delta === 0) return { ...base, confidence: Math.max(base.confidence, 0.75), uncertain: false, reasons: [...base.reasons, "cheap classifier agrees: " + parsed.why] };
    return { ...base, tier: parsed.tier, role: tierRole(parsed.tier), confidence: 0.7, uncertain: false, reasons: [...base.reasons, "cheap classifier: " + parsed.why] };
  } catch { return base; }
}

/* ── tier → model mapping over the user's available models ── */

/**
 * True for models that cost the user nothing (local, :free variants, and
 * catalog free-tier models). Free-tier truth is shared/providers.mjs
 * FREE_TIER: only status "free"/"local" with the exact model listed in
 * freeModels counts — trial credit (cerebras) and not-free lookalikes stay
 * priced/unknown, and a free provider id pointed at a foreign host (paid
 * proxy) is not free. Without this, groq/zai/cloudflare free lanes priced
 * as unknown (router deprioritised them behind paid lanes) and gemini/
 * nvidia free turns were ledgered at list price.
 */
/** Loopback / LAN hosts: the user's own hardware, $0 per token whoever the profile claims to be. */
function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "::1" || h === "0.0.0.0") return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(h) || /^10\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h)) return true;
  const m = /^172\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return /^f[cd][0-9a-f]{2}:/i.test(h); // IPv6 unique-local
}

export function isFreeModel(ref: ModelRef, profile?: { providerId?: string; baseUrl?: string }): boolean {
  const model = String(ref.model ?? "").trim().toLowerCase();
  const pid = String(profile?.providerId ?? "").trim().toLowerCase();
  const base = String(profile?.baseUrl ?? "");
  let host = "";
  if (base) {
    try { host = new URL(base).hostname.toLowerCase(); } catch { return false; }
    if (isLocalHost(host)) return true;
  }
  // Foreign-host guard applies to every free claim, not just FREE_TIER: a
  // paid proxy/cloud endpoint is not $0 because the profile is labelled
  // ollama/lmstudio/local or the model id ends in :free (OpenRouter's
  // convention, honoured only on OpenRouter itself / unlabelled profiles).
  if (model.endsWith(":free") || model === "openrouter/free") {
    return host === "openrouter.ai" || (!host && (pid === "openrouter" || pid === ""));
  }
  if (pid === "ollama" || pid === "lmstudio" || pid === "local") return !host;
  const tier = FREE_TIER[pid];
  if (!tier || (tier.status !== "free" && tier.status !== "local")) return false;
  if (!tier.freeModels.some((m) => m.toLowerCase() === model)) return false;
  if (!host) return true;
  const catalogBase = providerById(pid)?.baseUrl ?? "";
  try { return host === new URL(catalogBase.replace("{account_id}", "x")).hostname.toLowerCase(); }
  catch { return false; }
}

/**
 * Capability heuristic 0-100 from family/price/context — ordering only, never
 * billed. Ollama-tagged ids (`qwen3:32b`) resolve through the local catalog
 * (size proxy); a measured tool-calling harness score is the only way a
 * local model reaches the pro floor. Simulated scores are refused upstream
 * in the catalog module. Unmeasured scores are memoized (mirror routing).
 */
const capabilityMemo = new Map<string, number>();

export function capabilityScore(ref: ModelRef, measured?: MeasuredScore | null): number {
  const m = String(ref.model ?? "").toLowerCase();
  if (m.includes(":")) {
    const local = ollamaCapabilityScore(m, measured);
    if (local !== null) return local;
  }
  if (!measured) {
    const hit = capabilityMemo.get(m);
    if (hit !== undefined) return hit;
  }
  const score = capabilityScoreUncached(m);
  if (!measured) {
    if (capabilityMemo.size >= 512) capabilityMemo.clear();
    capabilityMemo.set(m, score);
  }
  return score;
}

function capabilityScoreUncached(m: string): number {
  let s = 40;
  if (/mini|nano|8b\b|7b\b|3b\b|1b\b/.test(m)) s = /mini/.test(m) ? 62 : 35;
  else if (m === "openrouter/free" || m === "gpt-oss-120b") s = 62;
  else if (/opus|gpt-5|o3|gemini-2\.5-pro|grok-4/.test(m)) s = 95;
  else if (/sonnet|gpt-4\.1|gpt-4o|deepseek-r1|qwen.*(max|235b)|llama-4/.test(m)) s = 82;
  else if (/haiku|flash|mini|mercury|codestral|devstral|deepseek|qwen|mistral|llama-3\.3/.test(m)) s = 62;
  else if (/8b|7b|3b|1b|small|nano|tiny/.test(m)) s = 35;
  const win = contextWindowForModel(m);
  if (win && win >= 400_000) s += 4;
  else if (win && win >= 200_000) s += 2;
  return Math.min(100, s);
}

/** Capability floors (0-100 heuristic) per tier: a model below its tier's floor
 * is demoted behind adequate ones, so junk never wins a tier it cannot serve.
 * Never dead-ends: when every candidate is below the floor, the best available
 * still wins. */
export const TIER_MIN_CAPABILITY: Record<RoutingTier, number> = { pro: 0, standard: 62, grunt: 45, compactor: 30 };

export type TierModelChoice = { ref: ModelRef; tier: RoutingTier; reasons: string[] };

const FLOOR: Record<RoutingTier, number> = { pro: 90, standard: 75, grunt: 45, compactor: 30 };
export function routeEstimate(ref: ModelRef, profile: { providerId?: string; baseUrl?: string }, tier: RoutingTier,
  opts: { contextTokens?: number; outputTokens?: number; confidence?: number; success?: number; measured?: MeasuredScore | null } = {}) {
  const price = listPriceForModel(ref.model ?? "");
  // Score inputs are untrusted (persisted settings, classifier output):
  // NaN/negative token counts once produced NaN expected cost — silently
  // swapping the selected model while claiming "price unknown" — or a
  // fake $0. Invalid values fall back to the documented defaults.
  const saneTokens = (v: number | undefined, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
  const usage = { inputTokens: saneTokens(opts.contextTokens, 2048), outputTokens: saneTokens(opts.outputTokens, ({ pro: 2048, standard: 1024, grunt: 256, compactor: 512 })[tier]) };
  const cost = isFreeModel(ref, profile) ? 0 : price ? costForTokens(usage, price) : null;
  const score = capabilityScore(ref, opts.measured);
  // Explicit cold-start prior, not a benchmark. Conservative measured success
  // replaces this in opt-in mode. Independent retry model: E[cost] = c / p.
  const confidence = typeof opts.confidence === "number" && Number.isFinite(opts.confidence)
    ? Math.min(1, Math.max(0, opts.confidence)) : 1;
  const prior = 0.8 + (score - FLOOR[tier]) / 200 - (1 - confidence) * 0.2;
  const success = Math.max(0.01, Math.min(0.99,
    typeof opts.success === "number" && Number.isFinite(opts.success) ? opts.success : prior));
  return { cost, success, score, adequate: score >= FLOOR[tier], expected: cost === null ? Infinity : cost / success };
}

export function selectTierModel(
  settings: Pick<SettingsV2, "profiles"> & { routing?: RoutingConfig; health?: RoutingHealth },
  tier: RoutingTier,
  opts: { hasImages?: boolean; contextTokens?: number; outputTokens?: number; confidence?: number; now?: number; baselineModel?: string | null; measuredByModel?: Record<string, MeasuredScore> } = {},
): TierModelChoice | null {
  const role = tierRole(tier);
  const pinned = settings.routing?.tiers?.[role] ? materializeRef(settings, settings.routing.tiers[role] as ModelRef) : null;
  let active = activeModelRefs(settings);
  if (!active.length) return null;
  if (opts.hasImages) {
    const vision = active.filter((r) => isVisionModel(r.model ?? ""));
    if (vision.length) active = vision;
  }
  if (pinned && active.some((r) => routeKey(r) === routeKey(pinned))) {
    return { ref: pinned, tier, reasons: ["user pin for " + role + " wins"] };
  }
  const now = opts.now ?? Date.now();
  const cooling = (r: ModelRef) => (settings.health?.[routeKey(r)]?.cooldownUntil ?? 0) > now;
  const fits = (r: ModelRef) => {
    const win = contextWindowForModel(r.model ?? "");
    return !win || !opts.contextTokens || win >= opts.contextTokens;
  };
  const ranked = active.map(ref => ({ ref, fits: fits(ref), cooling: cooling(ref), key: routeKey(ref), ...routeEstimate(ref, settings.profiles[ref.profileId], tier, { ...opts, measured: opts.measuredByModel?.[String(ref.model ?? "").toLowerCase()] ?? null }) }));
  // Pro escalation must not silently outspend the user's configured model:
  // candidates more capable than the baseline demote below at-or-under ones.
  const baselineCap = tier === "pro" && opts.baselineModel ? capabilityScore({ profileId: "", model: opts.baselineModel }) : null;
  const overBaseline = (r: (typeof ranked)[number]) => baselineCap != null && r.score > baselineCap;
  ranked.sort((a, b) => Number(a.cooling) - Number(b.cooling) ||
    Number(b.fits) - Number(a.fits) ||
    Number(overBaseline(a)) - Number(overBaseline(b)) ||
    // Unknown price never ranks as cheap: a priced candidate beats an unpriced
    // one even when the unpriced model is more capable (no invented price).
    Number(Number.isFinite(b.expected)) - Number(Number.isFinite(a.expected)) ||
    Number(b.adequate) - Number(a.adequate) ||
    (!a.adequate ? b.score - a.score : 0) || a.expected - b.expected || b.score - a.score ||
    a.key.localeCompare(b.key));
  const { ref, expected, adequate, success } = ranked[0];
  const reasons = [adequate ? "minimum estimated cost within tier floor" : "no adequate lane; best available capability",
    Number.isFinite(expected) ? `estimated $${expected.toFixed(6)} per success (prior ${Math.round(success * 100)}%)` : "price unknown"];
  if (baselineCap != null && !overBaseline(ranked[0])) reasons.push("capped at baseline model capability (no silent escalation spend)");
  if (!ranked[0].fits) reasons.push("warning: known context window may be tight");
  if (ranked[0].cooling) reasons.push("all candidates cooling; gateway admission required");
  return { ref, tier, reasons };
}

/* ── step 55: role-based routing (planner/editor/explorer/compactor/verifier) ──
 * The tier engine above routes by task difficulty (pro/standard/grunt/
 * compactor). Step 55 adds the five agent roles the formless morph moves
 * through, each routable per model with explicit cost/latency/quality
 * scoring and a disclosed explanation. Honesty rules, same as the rest of
 * this file: unknown price/latency score 0 on that component and are
 * disclosed as unknown — never invented cheap/fast; invalid (NaN/negative/
 * infinite) score inputs fall back to documented defaults, never silently
 * swap the chosen model; a verifier is never silently the producer model when the caller supplies it (agent.ts wires the last served model). Explorer has no TaskKind mapping yet — routable via selectRoleModel, not auto-classified. */

export type AgentRole = "planner" | "editor" | "explorer" | "compactor" | "verifier";
export type RoleWeights = { quality: number; cost: number; latency: number };
export type AgentRoleInfo = { id: AgentRole; label: string; tier: RoutingTier; weights: RoleWeights; description: string };

export const AGENT_ROLES: AgentRoleInfo[] = [
  { id: "planner", label: "Planner", tier: "pro", weights: { quality: 0.6, cost: 0.25, latency: 0.15 }, description: "Decompose the task, name done conditions and risks." },
  { id: "editor", label: "Editor", tier: "standard", weights: { quality: 0.45, cost: 0.35, latency: 0.2 }, description: "Implement and edit with a capable mid-tier model." },
  { id: "explorer", label: "Explorer", tier: "grunt", weights: { quality: 0.25, cost: 0.35, latency: 0.4 }, description: "Search, read and investigate fast and cheap in parallel." },
  { id: "compactor", label: "Compactor", tier: "compactor", weights: { quality: 0.2, cost: 0.6, latency: 0.2 }, description: "Summarize, extract and classify on the cheapest adequate model." },
  { id: "verifier", label: "Verifier", tier: "pro", weights: { quality: 0.65, cost: 0.2, latency: 0.15 }, description: "Independently check the output — never silently the producer model." },
];

const ROLE_TASK: Record<TaskKind, AgentRole> = {
  plan: "planner", debug: "planner", review: "verifier",
  edit: "editor", test: "editor", format: "editor",
  summarize: "compactor", memory: "compactor", extract: "compactor",
};
export function agentRoleForTask(kind: string): AgentRole {
  return ROLE_TASK[kind as TaskKind] ?? "editor";
}

/** Finite number in [min,max], else the fallback. NaN/Infinity never pass. */
const saneNum = (v: unknown, fallback: number, min = -Infinity, max = Infinity): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Caller weights sanitized + normalized; any invalid set keeps role defaults. */
function saneWeights(input: Partial<RoleWeights> | undefined, fallback: RoleWeights): RoleWeights {
  if (!input) return fallback;
  const w = { quality: saneNum(input.quality, NaN, 0), cost: saneNum(input.cost, NaN, 0), latency: saneNum(input.latency, NaN, 0) };
  const sum = w.quality + w.cost + w.latency;
  if (!Number.isFinite(sum) || sum <= 0) return fallback;
  return { quality: w.quality / sum, cost: w.cost / sum, latency: w.latency / sum };
}

export type RoleCandidateScore = {
  ref: ModelRef;
  score: number;
  components: RoleWeights;
  quality: number;
  expectedCostUsd: number | null;
  costKnown: boolean;
  latencyMs: number | null;
  latencyKnown: boolean;
  adequate: boolean;
  cooling: boolean;
  fits: boolean;
  excluded: boolean;
};
export type RoleModelChoice = {
  role: AgentRole; tier: RoutingTier; ref: ModelRef; score: number;
  weights: RoleWeights; candidates: RoleCandidateScore[]; reasons: string[];
};

/**
 * Scores every active model for one agent role and explains the pick.
 * Components are bounded [0,1]: quality = capability/100 saturated
 * above the tier floor (excess counts 0.25x), cost =
 * 1/(1+expectedCostPerSuccess/$0.01) (free = 1, unknown price = 0 +
 * disclosed), latency = 1/(1+measuredMs/1000) (unmeasured = 0 + disclosed).
 * Cooling, context-misfit, below-floor and (verifier) producer-excluded
 * candidates demote below eligible ones but stay disclosed in `candidates`
 * (capped at 8). A user tier pin wins, with any verifier-independence
 * conflict stated in the reasons instead of hidden.
 */
export function selectRoleModel(
  settings: Pick<SettingsV2, "profiles"> & { routing?: RoutingConfig; health?: RoutingHealth },
  role: AgentRole,
  opts: { hasImages?: boolean; contextTokens?: number; outputTokens?: number; confidence?: number; now?: number;
          excludeRefs?: ModelRef[]; weights?: Partial<RoleWeights>; measuredByModel?: Record<string, MeasuredScore>;
          /** Effective tier after budget/escalation; defaults to the role's tier. */
          tier?: RoutingTier;
          /** Pro roles never silently outspend this model's capability (selectTierModel parity). */
          baselineModel?: string | null } = {},
): RoleModelChoice | null {
  const info = AGENT_ROLES.find((r) => r.id === role) ?? AGENT_ROLES[1];
  const tier = opts.tier && FLOOR[opts.tier] !== undefined ? opts.tier : info.tier;
  const weights = saneWeights(opts.weights, info.weights);
  let active = activeModelRefs(settings);
  if (!active.length) return null;
  if (opts.hasImages) {
    const vision = active.filter((r) => isVisionModel(r.model ?? ""));
    if (vision.length) active = vision;
  }
  const now = saneNum(opts.now, Date.now());
  const excludedKeys = new Set((opts.excludeRefs ?? []).filter((r) => r?.profileId).map(routeKey));
  const candidates: RoleCandidateScore[] = active.map((ref) => {
    const est = routeEstimate(ref, settings.profiles[ref.profileId], tier,
      { contextTokens: opts.contextTokens, outputTokens: opts.outputTokens, confidence: opts.confidence,
        measured: opts.measuredByModel?.[String(ref.model ?? "").toLowerCase()] ?? null });
    const rawLatency = settings.health?.[routeKey(ref)]?.latencyMs;
    const latencyMs = typeof rawLatency === "number" && Number.isFinite(rawLatency) && rawLatency >= 0 ? rawLatency : null;
    const costKnown = Number.isFinite(est.expected);
    // Quality saturates above the tier floor: capability beyond adequate is
    // worth a quarter as much, so an overkill frontier model cannot outscore
    // an adequate mid-tier lane on quality alone and silently spend 5x on
    // standard work (routing cost drift: 66% of all-pro, target <60%).
    const capScore = saneNum(est.score, 0, 0, 100);
    const floor = FLOOR[tier];
    const components: RoleWeights = {
      quality: (capScore <= floor ? capScore : floor + (capScore - floor) * 0.25) / 100,
      cost: costKnown ? 1 / (1 + est.expected / 0.01) : 0,
      latency: latencyMs === null ? 0 : 1 / (1 + latencyMs / 1000),
    };
    const win = contextWindowForModel(ref.model ?? "");
    const ctx = saneNum(opts.contextTokens, 0, 0);
    return {
      ref, components,
      score: weights.quality * components.quality + weights.cost * components.cost + weights.latency * components.latency,
      quality: est.score,
      expectedCostUsd: costKnown ? est.expected : null,
      costKnown, latencyMs, latencyKnown: latencyMs !== null,
      adequate: est.adequate,
      cooling: finiteCooldown(settings.health, routeKey(ref)) > now,
      fits: !win || !ctx || win >= ctx,
      excluded: excludedKeys.has(routeKey(ref)),
    };
  });
  // Producer exclusion outweighs every other demotion: an inadequate but
  // independent verifier beats an adequate self-verify. Then cooling,
  // context fit, capability floor — in that order.
  const baselineCap = tier === "pro" && opts.baselineModel
    ? capabilityScore({ profileId: "", model: opts.baselineModel }) : null;
  const overBaseline = (c: RoleCandidateScore) => baselineCap !== null && c.quality > baselineCap;
  const demoted = (c: RoleCandidateScore) =>
    Number(c.excluded) * 16 + Number(c.cooling) * 8 + Number(!c.fits) * 4
    + Number(overBaseline(c)) * 2 + Number(!c.adequate);
  candidates.sort((a, b) => demoted(a) - demoted(b) || b.score - a.score || routeKey(a.ref).localeCompare(routeKey(b.ref)));

  const tierPinRole = tierRole(tier);
  const pinned = settings.routing?.tiers?.[tierPinRole]
    ? materializeRef(settings, settings.routing.tiers[tierPinRole] as ModelRef) : null;
  const pinCandidate = pinned ? candidates.find((c) => routeKey(c.ref) === routeKey(pinned)) : undefined;
  const winner = pinCandidate ?? candidates[0];
  const reasons: string[] = [];
  if (pinCandidate) {
    reasons.push("user pin for " + tierPinRole + " wins");
    if (winner.excluded) reasons.push("pin overrides verifier independence: pinned model is the producer — disclosed, not silent");
  } else {
    const w = winner.components;
    reasons.push(info.label + " score " + winner.score.toFixed(3) +
      " = quality " + w.quality.toFixed(2) + "×" + weights.quality.toFixed(2) +
      " + cost " + w.cost.toFixed(2) + "×" + weights.cost.toFixed(2) +
      " + latency " + w.latency.toFixed(2) + "×" + weights.latency.toFixed(2));
    const runner = candidates.find((c) => c !== winner && demoted(c) === demoted(winner));
    if (runner) {
      const gains = (["quality", "cost", "latency"] as const)
        .map((k) => ({ k, d: weights[k] * (winner.components[k] - runner.components[k]) }))
        .sort((a, b) => b.d - a.d);
      if (gains[0].d > 0) reasons.push("beats " + (runner.ref.model || runner.ref.profileId) + " mainly on " + gains[0].k);
    }
  }
  if (!winner.costKnown) reasons.push("price unknown — cost component scored 0, never as cheap");
  else reasons.push("estimated $" + (winner.expectedCostUsd as number).toFixed(6) + " per success");
  if (!winner.latencyKnown) reasons.push("latency unmeasured — latency component scored 0, never as fast");
  else reasons.push("measured latency " + Math.round(winner.latencyMs as number) + "ms");
  if (winner.excluded && !pinCandidate)
    reasons.push("verifier independence unavailable: only the producer model is connected/eligible — same-model verify disclosed");
  else if (role === "verifier" && excludedKeys.size && !winner.excluded)
    reasons.push("independent of producer model (" + [...excludedKeys].join(", ") + " excluded)");
  if (baselineCap !== null && !overBaseline(winner)) reasons.push("capped at baseline model capability (no silent escalation spend)");
  if (!winner.adequate) reasons.push("no adequate lane for " + tier + " floor; best available capability");
  if (winner.cooling) reasons.push(candidates.every((c) => c.cooling)
    ? "all candidates cooling; gateway admission required"
    : "selected model is cooling (pin/precedence); gateway admission required");
  if (!winner.fits) reasons.push("warning: known context window may be tight");
  return { role: info.id, tier, ref: winner.ref, score: winner.score, weights, candidates: candidates.slice(0, 8), reasons };
}
/* ── /step 55 ── */

/* ── Ollama measured capability → tier-role assignment ── */

/**
 * Assign local Ollama models to the smart-router roles from catalog size
 * plus measured tool-calling reliability (shared/ollama-catalog.mjs).
 * "pro"/architect is earned only by a measured harness score — an
 * unmeasured 70B still maps to standard. Returns assignments ready to merge
 * into RoutingConfig.tiers, the per-model tier, and honest reasons.
 */
export function ollamaTierAssignments(
  profileId: string,
  modelIds: string[],
  measuredByModel: Record<string, MeasuredScore> = {},
): { assignments: TierAssignments; tiers: Record<string, RoutingTier | null>; reasons: string[] } {
  const tiers: Record<string, RoutingTier | null> = {};
  const ranked = modelIds
    .map((model) => {
      const measured = measuredByModel[model.toLowerCase()] ?? null;
      const tier = routingTierForOllamaModel(model, measured);
      tiers[model] = tier;
      return { model, tier, score: ollamaCapabilityScore(model, measured) ?? -1, measured };
    })
    .filter((r) => r.tier !== null)
    .sort((a, b) => b.score - a.score || a.model.localeCompare(b.model));
  const assignments: TierAssignments = {};
  const reasons: string[] = [];
  if (!ranked.length) {
    reasons.push("no catalogued tool-capable Ollama model to assign");
    return { assignments, tiers, reasons };
  }
  const ref = (model: string): ModelRef => ({ profileId, model });
  const best = ranked[0];
  assignments.architect = ref(best.model);
  reasons.push(best.tier === "pro"
    ? `${best.model} earned architect/pro with measured tool-calling ${Math.round((best.measured?.score ?? 0) * 100)}% over ${best.measured?.tasks} harness tasks`
    : `${best.model} is the strongest local model (${best.tier}); pro requires a measured harness score, so hard tasks may still want a cloud lane`);
  const worker = ranked.find((r) => r.model !== best.model && (r.tier === "standard" || r.tier === "grunt")) ?? best;
  assignments.worker = ref(worker.model);
  const compactor = [...ranked].reverse().find((r) => r.tier === "compactor" || r.tier === "grunt") ?? worker;
  assignments.compactor = ref(compactor.model);
  if (worker.model !== best.model) reasons.push(`${worker.model} takes worker/grunt work`);
  if (compactor.model !== worker.model) reasons.push(`${compactor.model} takes compaction`);
  return { assignments, tiers, reasons };
}

/* ── budget caps with graceful downgrade ── */

export type RoutingBudget = { perRunUsd?: number; perDayUsd?: number };
export type BudgetState = { spentRunUsd: number; spentDayUsd: number };

export function normalizeRoutingBudget(input: unknown): RoutingBudget {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const cap = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, 100_000) : undefined);
  return { perRunUsd: cap(b.perRunUsd), perDayUsd: cap(b.perDayUsd) };
}

/** Routing extras persisted on RoutingConfig (budget caps), like modelPools. */
export type BudgetedRouting = RoutingConfig & { budget?: RoutingBudget };
export const budgetFromRouting = (routing: RoutingConfig | undefined | null): RoutingBudget =>
  normalizeRoutingBudget((routing as BudgetedRouting | undefined | null)?.budget);

/**
 * Downgrades the tier as budget is consumed: ≥70% of a cap drops one rank,
 * ≥100% drops to grunt (compactor tasks stay compactor). User pins are the
 * caller's responsibility — apply budget before pin resolution or skip when
 * pinned; this helper only computes the effective tier + reason.
 */
export function applyBudget(tier: RoutingTier, budget: RoutingBudget, state: BudgetState): { tier: RoutingTier; reasons: string[] } {
  // NaN spend once fell through every comparison and downgraded the tier
  // with a "budget NaN% consumed" reason; invalid spend counts as 0 here
  // (the ledger, not this helper, owns spend truth).
  const spentFrac = (spent: number, cap?: number) =>
    cap && typeof spent === "number" && Number.isFinite(spent) && spent > 0 ? spent / cap : 0;
  const frac = Math.max(spentFrac(state.spentRunUsd, budget.perRunUsd), spentFrac(state.spentDayUsd, budget.perDayUsd));
  if (frac < 0.7 || tier === "compactor" || tier === "grunt") return { tier, reasons: [] };
  if (frac >= 1) return { tier: "grunt", reasons: ["budget cap reached (" + Math.round(frac * 100) + "%) — downgraded to grunt"] };
  const down: RoutingTier = tier === "pro" ? "standard" : "grunt";
  return { tier: down, reasons: ["budget " + Math.round(frac * 100) + "% consumed — downgraded " + tier + "→" + down] };
}

/**
 * Spend in the ledger for today / a run window (for budget state).
 * Uses each turn's frozen snapshot cost when present (free-local snapshots
 * count $0, unknown-price snapshots are excluded) — never reprices a snapshotted
 * turn at today's list/default price.
 */
export function spendSince(turns: UsageTurn[], sinceMs: number): number {
  return round((turns ?? []).filter((t) => (t.at ?? 0) >= sinceMs).reduce((s, t) => s + (turnCost(t) ?? 0), 0));
}

/* ── escalation / de-escalation with hysteresis ── */

export type EscalationSignal = "test-fail" | "watchdog-drift" | "retry" | "low-confidence" | "success-routine" | "success-hard";
export type EscalationState = {
  tier: RoutingTier;
  failures: number;
  routineSuccesses: number;
  escalations: number;
  deescalations: number;
  /** Direction of last move; opposite moves need double evidence (no oscillation). */
  lastMove: "up" | "down" | null;
};
export const MAX_ESCALATIONS = 2;
export const newEscalationState = (tier: RoutingTier): EscalationState =>
  ({ tier, failures: 0, routineSuccesses: 0, escalations: 0, deescalations: 0, lastMove: null });

const UP: Partial<Record<RoutingTier, RoutingTier>> = { compactor: "grunt", grunt: "standard", standard: "pro" };
const DOWN: Partial<Record<RoutingTier, RoutingTier>> = { pro: "standard", standard: "grunt", grunt: "compactor" };

/**
 * One signal → next state. Escalation needs 2 failures (1 if watchdog drift,
 * the strongest signal) and caps at MAX_ESCALATIONS per run; de-escalation
 * needs 3 routine successes at pro/standard. Reversing direction needs double
 * evidence. Pure — the caller logs the returned reason to the trajectory.
 */
export function escalationStep(state: EscalationState, signal: EscalationSignal, confidence = 1): { state: EscalationState; moved: boolean; reason: string } {
  const s = { ...state };
  if (signal === "success-routine" || signal === "success-hard") {
    s.failures = 0;
    if (signal === "success-routine") s.routineSuccesses++;
    const need = s.lastMove === "up" ? 6 : 3;
    if (s.routineSuccesses >= need && DOWN[s.tier] && s.tier !== "grunt") {
      const from = s.tier;
      s.tier = DOWN[s.tier] as RoutingTier;
      s.routineSuccesses = 0;
      s.deescalations++;
      s.lastMove = "down";
      return { state: s, moved: true, reason: "routine successes — de-escalated " + from + "→" + s.tier + " to save cost" };
    }
    return { state: s, moved: false, reason: "success recorded" };
  }
  s.routineSuccesses = 0;
  s.failures += signal === "watchdog-drift" || (signal === "test-fail" && confidence < UNCERTAIN_CONFIDENCE) ? 2 : 1;
  const need = s.lastMove === "down" ? 4 : 2;
  if (s.failures >= need && UP[s.tier] && s.escalations < MAX_ESCALATIONS) {
    const from = s.tier;
    s.tier = UP[s.tier] as RoutingTier;
    s.failures = 0;
    s.escalations++;
    s.lastMove = "up";
    return { state: s, moved: true, reason: signal + (confidence < UNCERTAIN_CONFIDENCE ? " (low confidence)" : "") + " — escalated " + from + "→" + s.tier + " with context handoff" };
  }
  if (s.failures >= need && s.escalations >= MAX_ESCALATIONS)
    return { state: s, moved: false, reason: "escalation cap reached — staying on " + s.tier + ", surface to user" };
  return { state: s, moved: false, reason: signal + " recorded (" + s.failures + "/" + need + " toward escalation)" };
}

/* ── decision log (trajectory-visible) ── */

export type RoutingDecision = {
  at: number;
  promptPreview: string;
  kind: TaskKind;
  tier: RoutingTier;
  model: string;
  source: string;
  complexity: number;
  confidence: number;
  reasons: string[];
};
const DECISION_KEY = "winkit.routing-decisions.v1";
export const DECISION_LOG_MAX = 100;
let decisions: RoutingDecision[] = [];
let decisionsLoaded = false;
const decisionListeners = new Set<() => void>();

function loadDecisions(): void {
  if (decisionsLoaded || typeof window === "undefined") return;
  decisionsLoaded = true;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DECISION_KEY) ?? "[]") as unknown;
    if (Array.isArray(parsed)) decisions = parsed.filter((d): d is RoutingDecision => !!d && typeof (d as RoutingDecision).tier === "string").slice(-DECISION_LOG_MAX);
  } catch { decisions = []; }
}
export function getRoutingDecisions(): RoutingDecision[] { loadDecisions(); return decisions; }
export function recordRoutingDecision(d: RoutingDecision): RoutingDecision[] {
  loadDecisions();
  decisions = [...decisions, { ...d, promptPreview: d.promptPreview.slice(0, 120), reasons: d.reasons.slice(0, 6) }].slice(-DECISION_LOG_MAX);
  try { if (typeof window !== "undefined") window.localStorage.setItem(DECISION_KEY, JSON.stringify(decisions)); } catch {}
  decisionListeners.forEach((l) => l());
  return decisions;
}
export function subscribeRoutingDecisions(listener: () => void): () => void {
  decisionListeners.add(listener);
  return () => { decisionListeners.delete(listener); };
}
export const EMPTY_DECISIONS: RoutingDecision[] = [];

/** One-line trajectory label: plain language, router internals stay in settings/log. */
export const routingDecisionLine = (d: Pick<RoutingDecision, "tier" | "model" | "reasons">): string =>
  (d.tier === "grunt" || d.tier === "compactor" ? "Working" : d.tier === "pro" ? "Deep thinking" : "Planning") + (d.model ? " · " + d.model : "");

/** Honest savings methodology, shown wherever the ledger is. */
export const SAVINGS_METHODOLOGY =
  "Actual cost uses provider-reported prices when available, else approximate public list prices per known model family; " +
  "unknown prices are excluded, never counted as $0. Cache reads priced at 10% and cache writes at 125% of input rate. " +
  "Baseline = identical tokens on the active profile at run start (legacy estimates use Opus 4.1); negative savings are shown. " +
  "Free/local models count as $0 API fees (hardware excluded). Each assistant message is recorded exactly once (deduped by message id). " +
  "Learned routing runs in shadow mode unless explicitly opted in.";

/* ───────────── measured routing: outcome ledger + shadow mode (W12) ───────────── */

/** Learned-routing config persisted on RoutingConfig. Shadow is the default. */
export type LearnedRoutingConfig = { learnedOptIn?: boolean; reliabilityFloor?: number };
export const learnedFromRouting = (routing: RoutingConfig | undefined | null): Required<LearnedRoutingConfig> => {
  const r = (routing ?? {}) as RoutingConfig & LearnedRoutingConfig;
  return {
    learnedOptIn: r.learnedOptIn === true,
    reliabilityFloor: typeof r.reliabilityFloor === "number" && r.reliabilityFloor > 0 && r.reliabilityFloor < 1 ? r.reliabilityFloor : 0.5,
  };
};

const OUTCOME_KEY = "winkit.route-outcomes.v1";
export const OUTCOME_LEDGER_MAX = 2000;
export const EMPTY_OUTCOMES: RouteOutcome[] = [];
let routeOutcomes: RouteOutcome[] = EMPTY_OUTCOMES;
let outcomesLoaded = false;
const outcomeListeners = new Set<() => void>();

function loadOutcomes(): void {
  if (outcomesLoaded || typeof window === "undefined") return;
  outcomesLoaded = true;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(OUTCOME_KEY) ?? "[]") as unknown;
    if (Array.isArray(parsed)) routeOutcomes = mergeRouteOutcomes([], parsed, OUTCOME_LEDGER_MAX);
  } catch { routeOutcomes = []; }
}
export function getRouteOutcomes(): RouteOutcome[] { loadOutcomes(); return routeOutcomes; }
/** Exactly-once merge: one terminal outcome per attemptId. */
export function recordRouteOutcomes(incoming: unknown[]): RouteOutcome[] {
  loadOutcomes();
  const merged = mergeRouteOutcomes(routeOutcomes, incoming, OUTCOME_LEDGER_MAX);
  // Replay/reconnect redelivery of already-merged attempts is a no-op:
  // same attemptIds with same outcome/terminal evidence -> no persist/notify.
  const sig = (rs: RouteOutcome[]) => rs.map((r) => r.attemptId + "\u0000" + r.outcome + "\u0000" + (r.terminalStream ?? "")).join("\n");
  if (sig(merged) === sig(routeOutcomes)) return routeOutcomes;
  routeOutcomes = merged;
  try { if (typeof window !== "undefined") window.localStorage.setItem(OUTCOME_KEY, JSON.stringify(routeOutcomes)); } catch {}
  outcomeListeners.forEach((l) => l());
  return routeOutcomes;
}
export function rateCompletedAttempt(attemptId: string, passed: boolean): boolean {
  const row = getRouteOutcomes().find(r => r.attemptId === attemptId);
  if (!row?.runId || row.attribution !== "known" || row.terminalStream !== "completed" || row.outcome !== "unknown") return false;
  recordRouteOutcomes([{ ...row, verificationSource: "user", outcome: passed ? "verified-success" : "verified-failure" }]);
  return true;
}
export function subscribeRouteOutcomes(listener: () => void): () => void {
  outcomeListeners.add(listener);
  return () => { outcomeListeners.delete(listener); };
}
export function clearRouteOutcomes(): void {
  loadOutcomes();
  routeOutcomes = [];
  try { if (typeof window !== "undefined") window.localStorage.setItem(OUTCOME_KEY, "[]"); } catch {}
  outcomeListeners.forEach((l) => l());
}

/**
 * The measured-routing producer: daemon gateway attempts are the only real
 * routing outcomes (browser runWithFailover serves only the gauntlet), and
 * the daemon journals each run-attributed attempt as
 * `{type:"winkit", event:"route:outcome", outcome}` (emitRouteOutcome in
 * public/winkit.mjs: success headers, provider-outage/model-failure on
 * failover, cancelled, terminal stream evidence). Ingesting that journal
 * event here is what feeds bucketPosteriors/shadowDecision in agent.ts;
 * without it the ledger stays empty and learned routing is permanently
 * immature. Exactly-once merge makes live + replay delivery safe.
 *
 * Only `attribution:"known"` records are ingested — the daemon journals
 * nothing else, and unknown attribution is never guessed into a bucket.
 * `ctx` is the run's classified taskKind/tier: daemon records carry the
 * normalize defaults (edit/standard), not the classified values, so the
 * caller's run context wins when present (absent on replay after reload,
 * where defaults stand). Returns the ledger, or null when the event is
 * not a route outcome / carries no ingestible record.
 */
export function ingestRouteOutcomeEvent(
  ev: unknown,
  ctx?: { taskKind?: TaskKind; tier?: RoutingTier },
): RouteOutcome[] | null {
  if (!ev || typeof ev !== "object") return null;
  const e = ev as { type?: unknown; event?: unknown; outcome?: unknown };
  if (e.type !== "winkit" || e.event !== "route:outcome") return null;
  const raw = Array.isArray(e.outcome) ? e.outcome : [e.outcome];
  const known = raw.filter(
    (r): r is Record<string, unknown> =>
      !!r && typeof r === "object" && (r as { attribution?: unknown }).attribution === "known",
  );
  if (!known.length) return null;
  const stamped = ctx?.taskKind || ctx?.tier
    ? known.map((r) => ({ ...r, ...(ctx.taskKind ? { taskKind: ctx.taskKind } : {}), ...(ctx.tier ? { tier: ctx.tier } : {}) }))
    : known;
  return recordRouteOutcomes(stamped);
}
