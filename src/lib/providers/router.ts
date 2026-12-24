/**
 * Model selector + multi-strategy router (docs/notes/03). Isomorphic: the browser, API routes,
 * the tests and the daemon (public/winkit.mjs mirrors these pure functions) share one behaviour.
 */
import type { AuthScheme, BuiltInProviderId, WireProtocol } from "./detect";
import { registryVision, registryContextWindow, resolveModelCapabilities, perceptionTier, type ModelCapabilities, type CapabilityMeta } from "../../../shared/model-capabilities.mjs";

export { resolveModelCapabilities, perceptionTier };
export type { ModelCapabilities, CapabilityMeta };

export type ModelTier = "fast" | "balanced" | "frontier";

export type CredentialMeta = { hasSecret: boolean; fingerprint: string | null };

export type ProviderProfile = {
  id: string;
  label: string;
  providerId: BuiltInProviderId | string;
  protocol: WireProtocol;
  authScheme: AuthScheme;
  baseUrl: string;
  model: string;
  models: string[];
  tierModels?: Partial<Record<ModelTier, string>>;
  credentialMeta: CredentialMeta;
  /** Provider-level on/off switch for routing. Missing means enabled. */
  enabled?: boolean;
  /** Per-model on/off switches. A model missing here is active. */
  modelStates?: Record<string, boolean>;
};

export type ModelRoute = { profileId: string; model?: string };

/* ───────────── routing strategies ───────────── */

export type RoutingStrategy = "priority" | "fallback" | "round-robin" | "random" | "auto";

export const ROUTING_STRATEGIES: { id: RoutingStrategy; label: string; description: string }[] = [
  { id: "priority", label: "Priority-ranked", description: "Use the first active model in your ranked list." },
  { id: "fallback", label: "Fallback chain", description: "Use the primary model, then fail over on 429/5xx/timeout." },
  { id: "round-robin", label: "Round-robin", description: "Distribute turns evenly across active models." },
  { id: "random", label: "Random", description: "Pick a random active model per turn." },
  { id: "auto", label: "Auto / Agent-managed", description: "The agent can inspect and switch models mid-trajectory through the winkit-models MCP tool." },
];

/** A concrete profile+model pair. `model` empty means the profile's own model/tier model. */
export type ModelRef = { profileId: string; model?: string };

/** Roles of the smart multi-model router: heavy reasoning, fast mechanical work, cheap compaction. */
export type TierRole = "architect" | "worker" | "compactor";

/** TierRole -> the model the user assigned to it. */
export type TierAssignments = Partial<Record<TierRole, ModelRef>>;

export type RoutingConfig = {
  learnedOptIn?: boolean;
  strategy: RoutingStrategy;
  /** Ordered preference list (priority ranking and the head of the fallback chain). */
  priority: ModelRef[];
  /** Explicit failover order used by the fallback strategy and as a tail everywhere else. */
  fallback: ModelRef[];
  /** Round-robin cursor, persisted so distribution survives reloads. */
  roundRobinCursor?: number;
  /** Last model chosen by the agent through the winkit-models MCP tool (auto strategy). */
  agentOverride?: ModelRef | null;
  /** Tier-role assignments for the smart router (architect / worker / compactor). */
  tiers?: TierAssignments;
};

export const DEFAULT_ROUTING: RoutingConfig = { strategy: "priority", priority: [], fallback: [], roundRobinCursor: 0, agentOverride: null, tiers: {} };

/** Maps the attribute compiler's model tier onto a smart-router role. */
export function roleForModelTier(tier: ModelTier): TierRole {
  return tier === "frontier" ? "architect" : tier === "fast" ? "compactor" : "worker";
}

/** The model assigned to a role, or null when the role is on auto. */
export function tierAssignment(routing: RoutingConfig | undefined | null, role: TierRole): ModelRef | null {
  return routing?.tiers?.[role] ?? null;
}

export type RouteHealth = {
  status: "ok" | "error" | "unknown";
  latencyMs?: number;
  checkedAt?: number;
  cooldownUntil?: number;
  failures?: number;
  lastStatus?: number;
};

export type RoutingHealth = Record<string, RouteHealth>;

/** Stable key for a profile+model pair. */
export function routeKey(ref: ModelRef): string {
  return ref.profileId + "::" + (ref.model || "*");
}

export function sameModelRef(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
  if (!a || !b) return false;
  return a.profileId === b.profileId && (a.model || "") === (b.model || "");
}

/* ───────────── capability helpers ───────────── */

/** Registry vision check; capability metadata overrides via resolveModelCapabilities. */
export function isVisionModel(model: string): boolean {
  return registryVision(model);
}

/**
 * Conservative known context windows by model family (tokens), or null when unknown.
 * Mirrors contextWindowForModel in public/winkit.mjs — keep the two in sync. The daemon's
 * effective per-turn budget is min(user maxContextTokens, smallest known candidate window),
 * which is what long-session compaction tracks against.
 */
export function contextWindowForModel(model: string): number | null {
  return registryContextWindow(model);
}

const CLAUDE_ALIAS = /^(claude-|(opus|sonnet|haiku)(\[1m\])?$)/i;

/** Claude Code sends claude-* ids (plus opus[1m]/sonnet[1m]/haiku[1m]) that no third-party API knows. */
export function isClaudeModelAlias(model: string): boolean {
  return CLAUDE_ALIAS.test(String(model || "").trim());
}

export function tierForClaudeAlias(model: string): ModelTier | null {
  const m = String(model || "").toLowerCase();
  if (m.includes("haiku")) return "fast";
  if (m.includes("opus")) return "frontier";
  if (m.includes("sonnet")) return "balanced";
  return null;
}

/**
 * Maps a requested model id onto a configured profile model. Claude aliases resolve through the
 * profile's tier hints (haiku -> fast, sonnet -> balanced, opus -> frontier) and fall back to the
 * profile's default model; any other id is passed through untouched.
 */
export function resolveModelAlias(requested: string, profile: { model: string; tierModels?: Partial<Record<ModelTier, string>> }, tier?: ModelTier | null): string {
  if (!isClaudeModelAlias(requested)) return requested || profile.model;
  const aliasTier = tierForClaudeAlias(requested) ?? tier ?? null;
  return (aliasTier && profile.tierModels?.[aliasTier]) || profile.model;
}

/* ───────────── active models ───────────── */

export function profileEnabled(p: ProviderProfile): boolean {
  return p.enabled !== false;
}

export function modelEnabled(p: ProviderProfile, model: string): boolean {
  return p.modelStates?.[model] !== false;
}

/** Every model of a profile that is switched on. */
export function activeModelsOf(p: ProviderProfile): string[] {
  const models = p.models?.length ? p.models : p.model ? [p.model] : [];
  return models.filter((m) => modelEnabled(p, m));
}

/** All active profile+model pairs, in profile order. */
export function activeModelRefs(settings: Pick<SettingsV2, "profiles">): ModelRef[] {
  const out: ModelRef[] = [];
  for (const p of Object.values(settings.profiles)) {
    if (!profileEnabled(p)) continue;
    for (const m of activeModelsOf(p)) out.push({ profileId: p.id, model: m });
  }
  return out;
}

/** Fills an empty ref model from the profile's tier hint or default model. */
export function materializeRef(settings: Pick<SettingsV2, "profiles">, ref: ModelRef, tier?: ModelTier): ModelRef | null {
  const p = settings.profiles[ref.profileId];
  if (!p) return null;
  return { profileId: p.id, model: ref.model || (tier && p.tierModels?.[tier]) || p.model };
}

/* ───────────── strategy ordering (pure) ───────────── */

export type OrderInput = {
  /** Every active pair. */
  active: ModelRef[];
  strategy: RoutingStrategy;
  priority?: ModelRef[];
  fallback?: ModelRef[];
  agentOverride?: ModelRef | null;
  cursor?: number;
  health?: RoutingHealth;
  now?: number;
  random?: () => number;
  hasImages?: boolean;
  vision?: (ref: ModelRef) => boolean;
};

function dedupe(refs: ModelRef[]): ModelRef[] {
  const seen = new Set<string>();
  const out: ModelRef[] = [];
  for (const r of refs) {
    if (!r || !r.profileId) continue;
    const k = routeKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

// Routing numerics come from persisted/browser-supplied config, where JSON
// 1e999 parses to Infinity and corrupt imports carry strings/NaN. A
// non-finite cursor must restart rotation, never wedge it on NaN forever.
const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

function rotate<T>(list: T[], by: number): T[] {
  if (!list.length) return list;
  const safe = Math.floor(finiteOr(by, 0));
  const n = ((safe % list.length) + list.length) % list.length;
  return [...list.slice(n), ...list.slice(0, n)];
}

function shuffle<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    // Clamp the RNG into [0, i]: an out-of-contract value (>=1, NaN,
    // negative) would swap undefined into the candidate list.
    const j = Math.min(i, Math.max(0, Math.floor(finiteOr(random(), 0) * (i + 1))));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Orders every active model for one request:
 * strategy -> vision preference -> cooldown demotion. Always returns every active pair, so a
 * request can still succeed when everything is cooling down (the least-recently-failed comes first).
 */
export function orderModelRefs(input: OrderInput): { order: ModelRef[]; cursor: number } {
  const { active, strategy } = input;
  const health: RoutingHealth = input.health && typeof input.health === "object" ? input.health : {};
  const now = finiteOr(input.now, Date.now());
  const all = dedupe(active);
  const inActive = (r: ModelRef) => all.some((a) => routeKey(a) === routeKey(r));
  const priority = dedupe(input.priority ?? []).filter(inActive);
  const fallback = dedupe(input.fallback ?? []).filter((r) => inActive(r) && !priority.some((p) => routeKey(p) === routeKey(r)));
  const claimed = new Set([...priority, ...fallback].map(routeKey));
  const rest = all.filter((r) => !claimed.has(routeKey(r)));

  let base: ModelRef[];
  let cursor = Math.floor(finiteOr(input.cursor, 0));
  switch (strategy) {
    case "fallback": {
      const primary = priority[0] ?? all[0];
      base = dedupe([primary, ...fallback, ...priority.slice(primary ? 1 : 0), ...rest]);
      break;
    }
    case "round-robin": {
      const ring = [...priority, ...fallback, ...rest];
      base = rotate(ring, cursor);
      cursor = ring.length ? (cursor + 1) % ring.length : 0;
      break;
    }
    case "random":
      base = shuffle([...priority, ...fallback, ...rest], input.random ?? Math.random);
      break;
    case "auto": {
      const override = input.agentOverride && inActive(input.agentOverride) ? [input.agentOverride] : [];
      base = dedupe([...override, ...priority, ...rest, ...fallback]);
      break;
    }
    case "priority":
    default:
      base = [...priority, ...fallback, ...rest];
      break;
  }

  if (input.hasImages) {
    const vision = input.vision ?? (() => false);
    base = [...base.filter(vision), ...base.filter((r) => !vision(r))];
  }

  // Only a finite cooldownUntil demotes: Infinity/string values from corrupt
  // persisted health would otherwise park a route behind ready ones forever.
  const cooldownUntil = (r: ModelRef) => finiteOr(health[routeKey(r)]?.cooldownUntil, 0);
  const cooling = (r: ModelRef) => cooldownUntil(r) > now;
  const ready = base.filter((r) => !cooling(r));
  const coolingRefs = base.filter(cooling).sort((a, b) => cooldownUntil(a) - cooldownUntil(b));
  return { order: [...ready, ...coolingRefs], cursor };
}

/**
 * Records the outcome of one upstream attempt and computes its cooldown:
 * 429 honours retry-after (15 s default), 5xx/timeouts back off 5 s, auth errors 60 s. Repeated
 * failures double the window up to 5 minutes; a success clears everything.
 */
export function recordRouteOutcome(
  health: RoutingHealth,
  key: string,
  outcome: { ok: boolean; status?: number; latencyMs?: number; retryAfterMs?: number; now?: number; error?: string },
): RoutingHealth {
  const now = finiteOr(outcome.now, Date.now());
  const rawPrev = Object.prototype.hasOwnProperty.call(health, key) ? health[key] : undefined;
  const prev: RouteHealth = rawPrev && typeof rawPrev === "object" ? rawPrev : { status: "unknown" };
  const latencyMs = outcome.latencyMs !== undefined && finiteOr(outcome.latencyMs, -1) >= 0
    ? outcome.latencyMs
    : finiteOr(prev.latencyMs, -1) >= 0 ? prev.latencyMs : undefined;
  if (outcome.ok) {
    return { ...health, [key]: { status: "ok", latencyMs, checkedAt: now, cooldownUntil: 0, failures: 0 } };
  }
  // Corrupt persisted failures (NaN/string/Infinity) restart the count;
  // NaN would otherwise poison cooldownUntil and disable the circuit.
  const failures = Math.max(0, Math.floor(finiteOr(prev.failures, 0))) + 1;
  const status = Math.floor(finiteOr(outcome.status, 0));
  let base = 0;
  if (status === 402) base = 300_000;
  else if (status === 429) base = finiteOr(outcome.retryAfterMs, 0) > 0 ? finiteOr(outcome.retryAfterMs, 0) : 15_000;
  else if (status >= 500) base = 5_000;
  else if (status === 401 || status === 403) base = 60_000;
  else if (!status) base = 5_000; // network error / timeout
  else base = 2_000;
  const cooldown = Math.min(base * Math.min(failures, 4), 5 * 60_000);
  return {
    ...health,
    [key]: { ...prev, status: "error", lastStatus: status || undefined, failures, cooldownUntil: now + cooldown, checkedAt: now, latencyMs },
  };
}

export type SelectedRoute = { primary: ModelRef; candidates: ModelRef[]; strategy: RoutingStrategy; cursor: number; visionRerouted: boolean };

/** Full selection for one request, over the active models of a SettingsV2 snapshot. */
export function selectRoute(
  settings: Pick<SettingsV2, "profiles">,
  routing: RoutingConfig = DEFAULT_ROUTING,
  opts: { health?: RoutingHealth; now?: number; random?: () => number; hasImages?: boolean; tier?: ModelTier } = {},
): SelectedRoute | null {
  const active = activeModelRefs(settings).map((r) => materializeRef(settings, r, opts.tier)).filter((r): r is ModelRef => !!r);
  if (!active.length) return null;
  const vision = (r: ModelRef) => isVisionModel(r.model || settings.profiles[r.profileId]?.model || "");
  // A tier-role assignment heads the chain for this request; profile-only refs are materialized
  // so a ranking entry without a model still matches an active pair.
  const materializeAll = (refs: ModelRef[] | undefined) => dedupe((refs ?? []).map((r) => materializeRef(settings, r, opts.tier)).filter((r): r is ModelRef => !!r));
  const assigned = opts.tier ? tierAssignment(routing, roleForModelTier(opts.tier)) : null;
  const tierRef = assigned ? materializeAll([assigned]) : [];
  const priority = dedupe([...tierRef, ...materializeAll(routing.priority)]);
  const fallback = materializeAll(routing.fallback).filter((r) => !priority.some((p) => routeKey(p) === routeKey(r)));
  const { order, cursor } = orderModelRefs({
    active,
    strategy: routing.strategy,
    priority,
    fallback,
    agentOverride: routing.agentOverride,
    cursor: routing.roundRobinCursor,
    health: opts.health,
    now: opts.now,
    random: opts.random,
    hasImages: opts.hasImages,
    vision,
  });
  if (!order.length) return null;
  const primary = order[0];
  const visionRerouted = !!opts.hasImages && !vision(primary) && order.some(vision);
  return { primary, candidates: order, strategy: routing.strategy, cursor, visionRerouted };
}

/* ───────────── SettingsV2 ───────────── */

export type SettingsV2 = {
  version: 2;
  activeProfileId: string | null;
  utilityRoute: ModelRoute | null;
  profiles: Record<string, ProviderProfile>;
  /** TopographicField preset id -> route. */
  presetRoutes: Record<string, ModelRoute>;
  fallbackProfileId?: string | null;
  /** Model selector + router configuration. */
  routing?: RoutingConfig;
  /** Live probe results / cooldowns, persisted in the browser. */
  health?: RoutingHealth;
};

export const EMPTY_SETTINGS_V2: SettingsV2 = {
  version: 2,
  activeProfileId: null,
  utilityRoute: null,
  profiles: {},
  presetRoutes: {},
  fallbackProfileId: null,
  routing: DEFAULT_ROUTING,
  health: {},
};

export type ResolvedRoute = { profileId: string; model: string; protocol: WireProtocol; source: "override" | "preset" | "active" | "fallback" | "routing" };

/** True when the user configured anything beyond the defaults (so routing should win over preset routes). */
export function routingIsConfigured(routing: RoutingConfig | undefined | null): boolean {
  if (!routing) return false;
  return routing.strategy !== "priority" || routing.priority.length > 0 || routing.fallback.length > 0 || !!routing.agentOverride || Object.values(routing.tiers ?? {}).some(Boolean);
}

/**
 * Precedence: explicit override -> configured router selection -> TopographicField preset route ->
 * active profile -> fallback profile. A route without a model picks the profile's tier model for
 * the compiled tier when available.
 */
export function resolveProviderRoute(
  settings: SettingsV2,
  opts: { presetId?: string | null; override?: ModelRoute | null; tier?: ModelTier; routing?: RoutingConfig; health?: RoutingHealth; now?: number; random?: () => number; hasImages?: boolean } = {},
): ResolvedRoute | null {
  const pick = (route: ModelRoute | null | undefined, source: ResolvedRoute["source"]): ResolvedRoute | null => {
    if (!route) return null;
    const p = settings.profiles[route.profileId];
    if (!p || !profileEnabled(p)) return null;
    const model = route.model || (opts.tier && p.tierModels?.[opts.tier]) || p.model;
    if (!modelEnabled(p, model)) return null;
    return { profileId: p.id, model, protocol: p.protocol, source };
  };
  const routing = opts.routing ?? settings.routing;
  const selected = routing && routingIsConfigured(routing) ? selectRoute(settings, routing, { health: opts.health ?? settings.health, now: opts.now, random: opts.random, hasImages: opts.hasImages, tier: opts.tier }) : null;
  return (
    pick(opts.override, "override") ??
    pick(selected?.primary, "routing") ??
    pick(opts.presetId ? settings.presetRoutes[opts.presetId] : null, "preset") ??
    pick(settings.activeProfileId ? { profileId: settings.activeProfileId } : null, "active") ??
    pick(settings.fallbackProfileId ? { profileId: settings.fallbackProfileId } : null, "fallback")
  );
}
