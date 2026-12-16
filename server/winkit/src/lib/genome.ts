/**
 * Agent Genome: a hierarchical, extensible genetic representation of an agent.
 *
 * Eight chromosomes hold typed, bounded genes (cognition, thinking budget, tools, context,
 * verification, recovery, provider routing, meta-mutation) and a dynamic `traits` registry
 * carries any number of additional alleles (numeric ranges, enums, weighted maps, prompt
 * fragments) so a genome scales from a dozen genes to 1,000+ typed attributes.
 *
 * Everything here is deterministic under an injected seed and isomorphic: mutation,
 * crossover, diffing and validation run in the browser, in Node and in tests. The only
 * external dependency is the shared vision classifier in `providers/router`, so a genome
 * can never route raw images to a text-only model.
 */

import { fnv1a, genomeFingerprint, stableStringify } from "./agentConfigCompiler";
import { isVisionModel } from "./providers/router";

export { genomeFingerprint, stableStringify };

/* ───────────────────────────── alleles ───────────────────────────── */

export type AlleleKind = "numeric" | "enum" | "weighted-map" | "prompt-fragment";

export type NumericAllele = {
  kind: "numeric";
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
};

export type EnumAllele = {
  kind: "enum";
  value: string;
  options: string[];
};

export type WeightedMapAllele = {
  kind: "weighted-map";
  value: Record<string, number>;
  min?: number;
  max?: number;
};

export type PromptFragmentAllele = {
  kind: "prompt-fragment";
  value: string;
  maxChars?: number;
};

/** One typed gene in the dynamic trait registry. */
export type GenomeAllele = NumericAllele | EnumAllele | WeightedMapAllele | PromptFragmentAllele;

/** Hard ceiling on the dynamic registry: comfortably beyond the 1,000-attribute target. */
export const MAX_TRAITS = 1024;

export const numericTrait = (value: number, min = 0, max = 100, step?: number, unit?: string): NumericAllele => ({
  kind: "numeric",
  value: Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min,
  min,
  max,
  ...(step !== undefined ? { step } : {}),
  ...(unit ? { unit } : {}),
});

export const enumTrait = (value: string, options: string[]): EnumAllele => {
  const clean = [...new Set(options.filter((o) => typeof o === "string" && o.trim()))];
  return { kind: "enum", value: clean.includes(value) ? value : (clean[0] ?? ""), options: clean };
};

export const weightedTrait = (value: Record<string, number>, min = 0, max = 1): WeightedMapAllele => ({
  kind: "weighted-map",
  value: normalizeWeights(value, min, max),
  min,
  max,
});

export const fragmentTrait = (value: string, maxChars = 4000): PromptFragmentAllele => ({
  kind: "prompt-fragment",
  value: String(value ?? "").slice(0, Math.max(1, maxChars)),
  maxChars,
});

/** Normalizes a weight map: finite, non-negative values clamped to [min, max], sum scaled to 1. */
export function normalizeWeights(input: Record<string, number>, min = 0, max = 1): Record<string, number> {
  const out: Record<string, number> = {};
  let total = 0;
  for (const [key, raw] of Object.entries(input ?? {})) {
    const k = String(key).slice(0, 80);
    if (!k) continue;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) continue;
    const clamped = Math.min(max, Math.max(min, v));
    out[k] = clamped;
    total += clamped;
  }
  if (!total) return {};
  for (const key of Object.keys(out)) out[key] = Math.round((out[key] / total) * 1e6) / 1e6;
  return out;
}

/* ───────────────────────────── chromosomes ───────────────────────────── */

export const CHROMOSOME_IDS = [
  "cognition",
  "thinkingBudget",
  "toolPreferences",
  "contextAndCorpus",
  "verificationPolicy",
  "recoveryAndCircuitBreakers",
  "providerRouting",
  "metaMutation",
] as const;

export type ChromosomeId = (typeof CHROMOSOME_IDS)[number];

export type ReasoningStyle = "deliberate" | "balanced" | "reactive";
export type ThinkingEffort = "low" | "medium" | "high";
export type ThinkingMode = "off" | "fixed" | "adaptive";
export type RiskTolerance = "read-only" | "guarded" | "full";
export type VerificationGate = "none" | "tests" | "tests+lint" | "tests+lint+build";
export type QualityBar = "draft" | "standard" | "thorough" | "perfectionist";
export type FallbackScope = "same-profile" | "tier" | "any";
export type RotationStyle = "ranked" | "round-robin" | "random" | "cost-first";
export type Modality = "text" | "image" | "audio";
export type GenomeRole = "architect" | "worker" | "compactor";

export type CognitionChromosome = {
  reasoningStyle: ReasoningStyle;
  /** 0..100 */
  exploration: number;
  /** 0..100 */
  selfCritique: number;
  /** 1..12 */
  planningHorizon: number;
  /** -50..50 */
  temperatureBias: number;
  /** 0..100 */
  curiosity: number;
};

export type ThinkingBudgetChromosome = {
  mode: ThinkingMode;
  effort: ThinkingEffort;
  /** 0..32768 */
  budgetTokens: number;
  /** 1..10 */
  maxDepth: number;
};

export type ToolPreferencesChromosome = {
  riskTolerance: RiskTolerance;
  /** 1..8 */
  parallelCalls: number;
  /** 0..100 */
  breadth: number;
  jitMounting: boolean;
  /** Tool id -> preference weight (normalized). */
  favorites: Record<string, number>;
};

export type ContextAndCorpusChromosome = {
  /** 0..100 */
  breadth: number;
  /** 1_000..1_000_000 */
  maxContextTokens: number;
  /** 0..100 */
  compaction: number;
  /** Corpus id -> share of context (normalized). */
  corpusMix: Record<string, number>;
  modalities: Modality[];
};

export type VerificationPolicyChromosome = {
  /** 0..3 */
  passes: number;
  gate: VerificationGate;
  evidenceRequired: boolean;
  qualityBar: QualityBar;
};

export type RecoveryAndCircuitBreakersChromosome = {
  /** 0..8 */
  retries: number;
  circuitBreaker: boolean;
  /** 0..300_000 */
  cooldownMs: number;
  fallback: FallbackScope;
  checkpointBeforeMutation: boolean;
};

export type ProviderRoute = { profileId: string; providerId: string; model: string; role: GenomeRole };

export type ProviderRoutingChromosome = {
  rotation: RotationStyle;
  /** 0..1000 USD per million tokens. */
  costCeilingUsdPerMTok: number;
  /** Model id that must handle image turns; null when no image model is designated. */
  visionRoute: string | null;
  routes: ProviderRoute[];
};

export type MetaMutationChromosome = {
  /** 0..1 */
  mutationRate: number;
  /** 0..1 */
  crossoverRate: number;
  /** 0..1 */
  noveltyWeight: number;
  llmAssist: boolean;
  /** 1..1000 */
  maxGenerations: number;
  /** Trait keys mutation must never touch. */
  immuneTraits: string[];
};

export type Chromosomes = {
  cognition: CognitionChromosome;
  thinkingBudget: ThinkingBudgetChromosome;
  toolPreferences: ToolPreferencesChromosome;
  contextAndCorpus: ContextAndCorpusChromosome;
  verificationPolicy: VerificationPolicyChromosome;
  recoveryAndCircuitBreakers: RecoveryAndCircuitBreakersChromosome;
  providerRouting: ProviderRoutingChromosome;
  metaMutation: MetaMutationChromosome;
};

/** A complete agent genome. `parents` are lineage parent ids (empty for a seed). */
export type AgentGenome = {
  schemaVersion: 1;
  id: string;
  name: string;
  generation: number;
  parents: string[];
  createdAt: string;
  chromosomes: Chromosomes;
  traits: Record<string, GenomeAllele>;
  notes?: string;
};

/* ───────────────────────────── field specs ───────────────────────────── */

export type NumberSpec = { kind: "number"; min: number; max: number; step?: number; integer?: boolean };
export type EnumSpec = { kind: "enum"; options: readonly string[] };
export type BoolSpec = { kind: "boolean" };
export type WeightedSpec = { kind: "weighted-map"; min?: number; max?: number };
export type StringListSpec = { kind: "string-list"; maxItems?: number };
export type StringSpec = { kind: "string"; maxLength?: number; nullable?: boolean };
export type RoutesSpec = { kind: "routes" };
export type FieldSpec = NumberSpec | EnumSpec | BoolSpec | WeightedSpec | StringListSpec | StringSpec | RoutesSpec;

export type ChromosomeSpec = Record<string, FieldSpec>;

/** The single source of truth for bounds used by mutation, crossover, repair and validation. */
export const CHROMOSOME_SPECS: Record<ChromosomeId, ChromosomeSpec> = {
  cognition: {
    reasoningStyle: { kind: "enum", options: ["deliberate", "balanced", "reactive"] },
    exploration: { kind: "number", min: 0, max: 100, integer: true },
    selfCritique: { kind: "number", min: 0, max: 100, integer: true },
    planningHorizon: { kind: "number", min: 1, max: 12, integer: true },
    temperatureBias: { kind: "number", min: -50, max: 50, integer: true },
    curiosity: { kind: "number", min: 0, max: 100, integer: true },
  },
  thinkingBudget: {
    mode: { kind: "enum", options: ["off", "fixed", "adaptive"] },
    effort: { kind: "enum", options: ["low", "medium", "high"] },
    budgetTokens: { kind: "number", min: 0, max: 32768, step: 1024, integer: true },
    maxDepth: { kind: "number", min: 1, max: 10, integer: true },
  },
  toolPreferences: {
    riskTolerance: { kind: "enum", options: ["read-only", "guarded", "full"] },
    parallelCalls: { kind: "number", min: 1, max: 8, integer: true },
    breadth: { kind: "number", min: 0, max: 100, integer: true },
    jitMounting: { kind: "boolean" },
    favorites: { kind: "weighted-map" },
  },
  contextAndCorpus: {
    breadth: { kind: "number", min: 0, max: 100, integer: true },
    maxContextTokens: { kind: "number", min: 1000, max: 1_000_000, step: 8000, integer: true },
    compaction: { kind: "number", min: 0, max: 100, integer: true },
    corpusMix: { kind: "weighted-map" },
    modalities: { kind: "string-list", maxItems: 3 },
  },
  verificationPolicy: {
    passes: { kind: "number", min: 0, max: 3, integer: true },
    gate: { kind: "enum", options: ["none", "tests", "tests+lint", "tests+lint+build"] },
    evidenceRequired: { kind: "boolean" },
    qualityBar: { kind: "enum", options: ["draft", "standard", "thorough", "perfectionist"] },
  },
  recoveryAndCircuitBreakers: {
    retries: { kind: "number", min: 0, max: 8, integer: true },
    circuitBreaker: { kind: "boolean" },
    cooldownMs: { kind: "number", min: 0, max: 300_000, step: 5000, integer: true },
    fallback: { kind: "enum", options: ["same-profile", "tier", "any"] },
    checkpointBeforeMutation: { kind: "boolean" },
  },
  providerRouting: {
    rotation: { kind: "enum", options: ["ranked", "round-robin", "random", "cost-first"] },
    costCeilingUsdPerMTok: { kind: "number", min: 0, max: 1000, integer: true },
    visionRoute: { kind: "string", maxLength: 200, nullable: true },
    routes: { kind: "routes" },
  },
  metaMutation: {
    mutationRate: { kind: "number", min: 0, max: 1 },
    crossoverRate: { kind: "number", min: 0, max: 1 },
    noveltyWeight: { kind: "number", min: 0, max: 1 },
    llmAssist: { kind: "boolean" },
    maxGenerations: { kind: "number", min: 1, max: 1000, integer: true },
    immuneTraits: { kind: "string-list", maxItems: 64 },
  },
};

/* ───────────────────────────── defaults ───────────────────────────── */

const DEFAULT_TRAITS = (): Record<string, GenomeAllele> => ({
  "verbosity": numericTrait(55, 0, 100),
  "voice.tone": enumTrait("direct", ["direct", "warm", "playful", "formal"]),
  "attention.code": numericTrait(70, 0, 100),
  "attention.docs": numericTrait(40, 0, 100),
  "prompt.style": fragmentTrait("Prefer concrete, verifiable steps over speculation."),
});

export type SeedGenomeOptions = {
  id?: string;
  name?: string;
  generation?: number;
  parents?: string[];
  createdAt?: string;
  chromosomes?: { [K in ChromosomeId]?: Partial<Chromosomes[K]> };
  traits?: Record<string, GenomeAllele>;
  notes?: string;
};

/** A valid, useful starting genome. Every caller gets a fresh deep copy. */
export function createSeedGenome(opts: SeedGenomeOptions = {}): AgentGenome {
  const chromosomes: Chromosomes = {
    cognition: { reasoningStyle: "balanced", exploration: 55, selfCritique: 65, planningHorizon: 6, temperatureBias: 0, curiosity: 60 },
    thinkingBudget: { mode: "adaptive", effort: "medium", budgetTokens: 8192, maxDepth: 6 },
    toolPreferences: {
      riskTolerance: "guarded",
      parallelCalls: 4,
      breadth: 60,
      jitMounting: true,
      favorites: normalizeWeights({ shell: 0.3, read: 0.3, edit: 0.25, browser: 0.15 }),
    },
    contextAndCorpus: {
      breadth: 65,
      maxContextTokens: 128_000,
      compaction: 60,
      corpusMix: normalizeWeights({ code: 0.5, docs: 0.2, tests: 0.2, history: 0.1 }),
      modalities: ["text"],
    },
    verificationPolicy: { passes: 2, gate: "tests+lint", evidenceRequired: true, qualityBar: "thorough" },
    recoveryAndCircuitBreakers: { retries: 3, circuitBreaker: true, cooldownMs: 15_000, fallback: "tier", checkpointBeforeMutation: true },
    providerRouting: { rotation: "ranked", costCeilingUsdPerMTok: 60, visionRoute: null, routes: [] },
    metaMutation: { mutationRate: 0.18, crossoverRate: 0.5, noveltyWeight: 0.4, llmAssist: true, maxGenerations: 200, immuneTraits: [] },
  };
  for (const [chromosomeId, patch] of Object.entries(opts.chromosomes ?? {})) {
    const target = chromosomes[chromosomeId as ChromosomeId] as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (value !== undefined) target[key] = value;
    }
  }
  return {
    schemaVersion: 1,
    id: opts.id ?? "genome-seed",
    name: opts.name ?? "Seed genome",
    generation: opts.generation ?? 0,
    parents: [...(opts.parents ?? [])],
    createdAt: opts.createdAt ?? "1970-01-01T00:00:00.000Z",
    chromosomes,
    traits: { ...DEFAULT_TRAITS(), ...(opts.traits ?? {}) },
    ...(opts.notes ? { notes: opts.notes } : {}),
  };
}

/* ───────────────────────────── deterministic randomness ───────────────────────────── */

/** FNV-1a hash of any string as an unsigned 32-bit seed. */
export function hashSeed(seed: string | number): number {
  return parseInt(fnv1a(String(seed)), 16) >>> 0;
}

/** Small, fast, deterministic PRNG (mulberry32). Same seed -> same stream, everywhere. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededRng(seed: string | number): () => number {
  return mulberry32(hashSeed(seed));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const pick = <T,>(rng: () => number, list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];

export function cloneGenome<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ───────────────────────────── trait registry helpers ───────────────────────────── */

const TRAIT_KEY_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/;

export const isValidTraitKey = (key: unknown): key is string => typeof key === "string" && TRAIT_KEY_RE.test(key);

/** Adds or replaces a trait allele. Returns a new genome (never mutates the input). */
export function registerTrait(genome: AgentGenome, key: string, allele: GenomeAllele): AgentGenome {
  if (!isValidTraitKey(key)) throw new Error("invalid trait key: " + String(key));
  if (Object.keys(genome.traits).length >= MAX_TRAITS && !(key in genome.traits)) throw new Error("trait registry is full (" + MAX_TRAITS + ")");
  return { ...cloneGenome(genome), traits: { ...cloneGenome(genome.traits), [key]: cloneGenome(allele) } };
}

/** Reads a numeric trait with a fallback when it is missing or the wrong kind. */
export function genomeTraitNumber(genome: AgentGenome, key: string, fallback: number): number {
  const allele = genome.traits[key];
  return allele?.kind === "numeric" ? allele.value : fallback;
}

/** Reads a prompt-fragment trait, or null. */
export function genomeTraitText(genome: AgentGenome, key: string): string | null {
  const allele = genome.traits[key];
  return allele?.kind === "prompt-fragment" ? allele.value : null;
}

/* ───────────────────────────── coercion (for LLM proposals / API input) ───────────────────────────── */

/**
 * Coerces an untrusted value into an allele, using the current allele (when present) as the
 * schema: an enum string stays an enum with the same options, a numeric string stays numeric
 * inside its bounds, a plain numeric object becomes a weighted map. Returns null when the value
 * cannot be represented safely.
 */
export function coerceAllele(raw: unknown, current?: GenomeAllele): GenomeAllele | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    if (current?.kind === "numeric") return numericTrait(raw, current.min, current.max, current.step, current.unit);
    return numericTrait(raw, 0, 100);
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    if (current?.kind === "enum") return enumTrait(text, current.options);
    if (current?.kind === "numeric") {
      const n = Number(text);
      if (Number.isFinite(n)) return numericTrait(n, current.min, current.max, current.step, current.unit);
    }
    if (current?.kind === "prompt-fragment") return fragmentTrait(text, current.maxChars ?? 4000);
    return fragmentTrait(text.slice(0, 4000));
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const kind = typeof obj.kind === "string" ? obj.kind : null;
    if (kind === "numeric" || current?.kind === "numeric") {
      const n = Number(obj.value);
      if (!Number.isFinite(n)) return null;
      const cur = current?.kind === "numeric" ? current : null;
      const min = Number.isFinite(Number(obj.min)) ? Number(obj.min) : (cur?.min ?? 0);
      const max = Number.isFinite(Number(obj.max)) ? Number(obj.max) : (cur?.max ?? 100);
      return numericTrait(n, Math.min(min, max), Math.max(min, max), cur?.step, typeof obj.unit === "string" ? obj.unit : cur?.unit);
    }
    if (kind === "enum" || current?.kind === "enum") {
      const options = Array.isArray(obj.options)
        ? obj.options.filter((o): o is string => typeof o === "string")
        : current?.kind === "enum"
          ? current.options
          : [];
      if (!options.length || typeof obj.value !== "string") return null;
      return enumTrait(obj.value, options);
    }
    if (kind === "prompt-fragment" || current?.kind === "prompt-fragment") {
      if (typeof obj.value !== "string") return null;
      return fragmentTrait(obj.value, current?.kind === "prompt-fragment" ? (current.maxChars ?? 4000) : 4000);
    }
    if (kind === "weighted-map" || current?.kind === "weighted-map") {
      const source = obj.value && typeof obj.value === "object" ? (obj.value as Record<string, number>) : (obj as Record<string, number>);
      const weights = normalizeWeights(source, current?.kind === "weighted-map" ? (current.min ?? 0) : 0, current?.kind === "weighted-map" ? (current.max ?? 1) : 1);
      return Object.keys(weights).length ? { kind: "weighted-map", value: weights } : null;
    }
    const weights = normalizeWeights(obj as Record<string, number>);
    if (Object.keys(weights).length) return { kind: "weighted-map", value: weights };
  }
  return null;
}

/* ───────────────────────────── validation ───────────────────────────── */

export type GenomeIssueCode =
  | "shape"
  | "field-range"
  | "field-enum"
  | "field-type"
  | "empty-map"
  | "duplicate-list"
  | "trait-key"
  | "trait-limit"
  | "allele"
  | "provider-model-mismatch"
  | "foreign-provider-slug"
  | "openrouter-bare-slug"
  | "image-modality-text-only-route"
  | "text-only-vision-route"
  | "vision-route-not-in-routes"
  | "route-shape"
  | "no-routes";

export type GenomeIssue = { path: string; code: GenomeIssueCode; message: string; severity: "error" | "warning" };

export type GenomeValidation = { ok: boolean; errors: GenomeIssue[]; warnings: GenomeIssue[] };

const issue = (path: string, code: GenomeIssueCode, message: string, severity: GenomeIssue["severity"] = "error"): GenomeIssue => ({ path, code, message, severity });

type ProviderRule = { pattern: RegExp; label: string };

/**
 * What a provider's own API accepts. Direct providers get bare ids; OpenRouter is the only
 * gateway that takes `vendor/model` slugs. Anything else is a cross-provider leak.
 */
export const PROVIDER_MODEL_RULES: Record<string, ProviderRule> = {
  anthropic: { pattern: /^claude-/i, label: "Anthropic Claude" },
  openai: { pattern: /^(gpt-|o[1-9]|chatgpt|codex)/i, label: "OpenAI" },
  gemini: { pattern: /^gemini-/i, label: "Google Gemini" },
  xai: { pattern: /^grok-/i, label: "xAI Grok" },
  inception: { pattern: /^mercury-/i, label: "Inception Mercury" },
  mistral: { pattern: /^(mistral|ministral|codestral|devstral|pixtral)/i, label: "Mistral" },
};

const KNOWN_VENDOR_PREFIXES = new Set([
  "inception",
  "google",
  "openai",
  "anthropic",
  "deepseek",
  "qwen",
  "meta-llama",
  "mistralai",
  "moonshotai",
  "x-ai",
  "xai",
  "groq",
  "nvidia",
  "cohere",
  "amazon",
  "microsoft",
  "codestral",
  "llama",
  "mercury",
]);

const vendorPrefix = (model: string): string | null => {
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\//.exec(String(model ?? "").trim());
  return m ? m[1].toLowerCase() : null;
};

/**
 * Semantic routing check for one provider/model pair: the model must belong to the provider it
 * is routed to, and a vendor-prefixed slug may only go to OpenRouter (or a custom gateway).
 * Returns errors for real leaks and warnings for soft smells.
 */
export function validateRouteModel(providerId: string, model: string): GenomeIssue[] {
  const pid = String(providerId ?? "").trim().toLowerCase();
  const m = String(model ?? "").trim();
  const path = "chromosomes.providerRouting.routes";
  if (!m) return [issue(path, "route-shape", "route model is required")];
  const out: GenomeIssue[] = [];
  const rule = PROVIDER_MODEL_RULES[pid];
  if (rule && !rule.pattern.test(m)) {
    out.push(issue(path, "provider-model-mismatch", `model '${m}' is not a ${rule.label} model id; never forward one provider's slug to another`));
  }
  const prefix = vendorPrefix(m);
  if (prefix && pid !== "openrouter" && pid !== "custom" && KNOWN_VENDOR_PREFIXES.has(prefix)) {
    out.push(issue(path, "foreign-provider-slug", `model '${m}' carries the '${prefix}/' vendor prefix but is routed to '${pid}'; only OpenRouter accepts prefixed slugs`));
  }
  if (pid === "openrouter" && !m.includes("/")) {
    out.push(issue(path, "openrouter-bare-slug", `OpenRouter expects 'vendor/model', got '${m}'`, "warning"));
  }
  return out;
}

function validateSpecValue(path: string, value: unknown, spec: FieldSpec, out: GenomeIssue[]): void {
  switch (spec.kind) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        out.push(issue(path, "field-type", "expected a finite number"));
        return;
      }
      if (value < spec.min || value > spec.max) out.push(issue(path, "field-range", `${value} is outside ${spec.min}..${spec.max}`));
      if (spec.integer && !Number.isInteger(value)) out.push(issue(path, "field-type", "expected an integer"));
      return;
    }
    case "enum": {
      if (typeof value !== "string" || !spec.options.includes(value)) out.push(issue(path, "field-enum", `expected one of ${spec.options.join(", ")}`));
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") out.push(issue(path, "field-type", "expected a boolean"));
      return;
    }
    case "weighted-map": {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        out.push(issue(path, "field-type", "expected a weight map"));
        return;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      if (!entries.length) out.push(issue(path, "empty-map", "weight map needs at least one entry"));
      for (const [k, v] of entries) {
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) out.push(issue(path + "." + k, "field-range", "weights must be finite and non-negative"));
      }
      return;
    }
    case "string-list": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        out.push(issue(path, "field-type", "expected a list of strings"));
        return;
      }
      if (spec.maxItems && value.length > spec.maxItems) out.push(issue(path, "field-range", `at most ${spec.maxItems} item(s)`));
      if (new Set(value).size !== value.length) out.push(issue(path, "duplicate-list", "list entries must be unique"));
      return;
    }
    case "string": {
      if (value === null && spec.nullable) return;
      if (typeof value !== "string") {
        out.push(issue(path, "field-type", "expected a string" + (spec.nullable ? " or null" : "")));
        return;
      }
      if (spec.maxLength && value.length > spec.maxLength) out.push(issue(path, "field-range", `at most ${spec.maxLength} chars`));
      return;
    }
    case "routes": {
      if (!Array.isArray(value)) {
        out.push(issue(path, "field-type", "expected a list of routes"));
        return;
      }
      if (value.length > 8) out.push(issue(path, "field-range", "at most 8 routes"));
      value.forEach((r, i) => {
        const route = r as Partial<ProviderRoute> | null;
        const p = `${path}[${i}]`;
        if (!route || typeof route !== "object" || typeof route.profileId !== "string" || !route.profileId.trim() || typeof route.providerId !== "string" || !route.providerId.trim() || typeof route.model !== "string" || !route.model.trim()) {
          out.push(issue(p, "route-shape", "route needs profileId, providerId and model"));
          return;
        }
        if (!["architect", "worker", "compactor"].includes(String(route.role))) out.push(issue(p, "route-shape", "role must be architect, worker or compactor"));
        out.push(...validateRouteModel(route.providerId, route.model).map((e) => ({ ...e, path: `${p}.model` })));
      });
      return;
    }
  }
}

function validateAllele(path: string, key: string, allele: unknown, out: GenomeIssue[]): void {
  if (!isValidTraitKey(key)) {
    out.push(issue(path, "trait-key", `invalid trait key '${key}' (letters, digits, _ . : -)`));
    return;
  }
  if (!allele || typeof allele !== "object") {
    out.push(issue(path, "allele", "allele must be an object"));
    return;
  }
  const a = allele as Partial<GenomeAllele> & Record<string, unknown>;
  switch (a.kind) {
    case "numeric": {
      const { value, min, max } = a as Partial<NumericAllele>;
      if (typeof value !== "number" || !Number.isFinite(value) || typeof min !== "number" || typeof max !== "number" || !Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
        out.push(issue(path, "allele", "numeric allele needs finite value and min < max"));
      } else if (value < min || value > max) out.push(issue(path, "allele", `value ${value} is outside ${min}..${max}`));
      return;
    }
    case "enum": {
      const { value, options } = a as Partial<EnumAllele>;
      if (typeof value !== "string" || !Array.isArray(options) || !options.length || options.some((o) => typeof o !== "string") || !options.includes(value)) {
        out.push(issue(path, "allele", "enum allele needs a value from its options"));
      }
      return;
    }
    case "weighted-map": {
      const value = a.value as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        out.push(issue(path, "allele", "weighted-map allele needs an object value"));
        return;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      if (!entries.length) out.push(issue(path, "allele", "weighted-map allele needs at least one weight"));
      for (const [k, v] of entries) {
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) out.push(issue(path + "." + k, "allele", "weights must be finite and non-negative"));
      }
      return;
    }
    case "prompt-fragment": {
      const { value, maxChars } = a as Partial<PromptFragmentAllele>;
      if (typeof value !== "string" || !value.trim()) out.push(issue(path, "allele", "prompt-fragment allele needs non-empty text"));
      else if (typeof maxChars === "number" && value.length > maxChars) out.push(issue(path, "allele", `prompt fragment exceeds ${maxChars} chars`));
      return;
    }
    default:
      out.push(issue(path, "allele", "unknown allele kind"));
  }
}

export type ValidateGenomeOptions = {
  /** Require at least one provider route (activation does; archive storage does not). */
  requireRoutes?: boolean;
  maxTraits?: number;
};

/** Structural + semantic validation. Provider slugs and image routing are checked here. */
export function validateGenome(genome: AgentGenome, opts: ValidateGenomeOptions = {}): GenomeValidation {
  const errors: GenomeIssue[] = [];
  const warnings: GenomeIssue[] = [];
  const all: GenomeIssue[] = [];
  if (!genome || typeof genome !== "object") {
    return { ok: false, errors: [issue("$", "shape", "genome must be an object")], warnings };
  }
  if (genome.schemaVersion !== 1) all.push(issue("schemaVersion", "shape", "unsupported genome schema"));
  if (typeof genome.id !== "string" || !genome.id.trim() || genome.id.length > 120) all.push(issue("id", "shape", "id must be a non-empty string (<=120 chars)"));
  if (typeof genome.name !== "string" || !genome.name.trim() || genome.name.length > 160) all.push(issue("name", "shape", "name must be a non-empty string (<=160 chars)"));
  if (!Number.isInteger(genome.generation) || genome.generation < 0 || genome.generation > 100_000) all.push(issue("generation", "shape", "generation must be a non-negative integer"));
  if (!Array.isArray(genome.parents) || genome.parents.some((p) => typeof p !== "string")) all.push(issue("parents", "shape", "parents must be a list of ids"));
  else if (new Set(genome.parents).size !== genome.parents.length) all.push(issue("parents", "duplicate-list", "parent ids must be unique"));
  if (typeof genome.createdAt !== "string" || !genome.createdAt) all.push(issue("createdAt", "shape", "createdAt must be an ISO timestamp"));

  const chromosomes = genome.chromosomes as unknown as Record<string, Record<string, unknown>> | undefined;
  for (const chromosomeId of CHROMOSOME_IDS) {
    const data = chromosomes?.[chromosomeId];
    if (!data || typeof data !== "object") {
      all.push(issue("chromosomes." + chromosomeId, "shape", "missing chromosome"));
      continue;
    }
    for (const [field, spec] of Object.entries(CHROMOSOME_SPECS[chromosomeId])) {
      validateSpecValue(`chromosomes.${chromosomeId}.${field}`, data[field], spec, all);
    }
  }

  const traits = genome.traits ?? {};
  if (!traits || typeof traits !== "object" || Array.isArray(traits)) all.push(issue("traits", "shape", "traits must be an object"));
  else {
    const keys = Object.keys(traits);
    const limit = opts.maxTraits ?? MAX_TRAITS;
    if (keys.length > limit) all.push(issue("traits", "trait-limit", `${keys.length} traits exceeds the ${limit} limit`));
    for (const [key, allele] of Object.entries(traits)) validateAllele("traits." + key, key, allele, all);
  }

  /* semantic routing: images never reach a text-only model */
  const routing = genome.chromosomes?.providerRouting;
  if (routing) {
    if (!routing.routes?.length) {
      warnings.push(issue("chromosomes.providerRouting.routes", "no-routes", "genome has no provider routes; activation will use the session's configured route"));
      if (opts.requireRoutes) errors.push(issue("chromosomes.providerRouting.routes", "no-routes", "at least one provider route is required"));
    }
    const wantsImages = Array.isArray(genome.chromosomes.contextAndCorpus?.modalities) && genome.chromosomes.contextAndCorpus.modalities.includes("image");
    if (wantsImages) {
      const textOnly = (routing.routes ?? []).filter((r) => !isVisionModel(r.model));
      const vision = routing.visionRoute ? String(routing.visionRoute) : null;
      if (vision) {
        if (!isVisionModel(vision)) {
          all.push(issue("chromosomes.providerRouting.visionRoute", "text-only-vision-route", `vision route '${vision}' is a text-only model; it cannot receive raw images`));
        } else {
          if (textOnly.length) warnings.push(issue("chromosomes.providerRouting.routes", "image-modality-text-only-route", `text-only routes (${textOnly.map((r) => r.model).join(", ")}) are excluded from image turns; '${vision}' handles them`, "warning"));
          if (!(routing.routes ?? []).some((r) => r.model === vision)) warnings.push(issue("chromosomes.providerRouting.visionRoute", "vision-route-not-in-routes", `vision route '${vision}' is not one of the configured routes`));
        }
      } else if (textOnly.length) {
        errors.push(issue("chromosomes.providerRouting.routes", "image-modality-text-only-route", `image input is enabled but route(s) ${textOnly.map((r) => r.model).join(", ")} are text-only; set a vision route or remove image modality`));
      }
    }
  }

  for (const i of all) (i.severity === "warning" ? warnings : errors).push(i);
  return { ok: errors.length === 0, errors, warnings };
}

/* ───────────────────────────── repair ───────────────────────────── */

function repairSpecValue(value: unknown, spec: FieldSpec): unknown {
  switch (spec.kind) {
    case "number": {
      const n = Number(value);
      const v = Number.isFinite(n) ? clamp(n, spec.min, spec.max) : spec.min;
      return spec.integer ? Math.round(v) : round2(v);
    }
    case "enum":
      return typeof value === "string" && spec.options.includes(value) ? value : spec.options[0];
    case "boolean":
      return typeof value === "boolean" ? value : Boolean(value);
    case "weighted-map":
      return normalizeWeights((value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, number>, spec.min ?? 0, spec.max ?? 1);
    case "string-list": {
      const list = Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : [];
      return spec.maxItems ? list.slice(0, spec.maxItems) : list;
    }
    case "string": {
      if (value === null && spec.nullable) return null;
      const text = typeof value === "string" ? value.trim() : "";
      if (!text) return spec.nullable ? null : "";
      return spec.maxLength ? text.slice(0, spec.maxLength) : text;
    }
    case "routes": {
      const list = Array.isArray(value) ? (value as ProviderRoute[]) : [];
      const seen = new Set<string>();
      return list
        .filter((r) => r && typeof r.profileId === "string" && typeof r.providerId === "string" && typeof r.model === "string" && r.profileId.trim() && r.providerId.trim() && r.model.trim())
        .filter((r) => {
          const key = r.providerId + "::" + r.model;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 8)
        .map((r) => ({ profileId: r.profileId.slice(0, 120), providerId: r.providerId.slice(0, 80), model: r.model.slice(0, 200), role: (["architect", "worker", "compactor"] as const).includes(r.role) ? r.role : "worker" }));
    }
  }
}

/** Clamps every gene back into its declared bounds and drops unrepresentable traits. */
export function repairGenome(genome: AgentGenome): AgentGenome {
  const next = cloneGenome(genome);
  const chromosomes = next.chromosomes as unknown as Record<string, Record<string, unknown>>;
  for (const chromosomeId of CHROMOSOME_IDS) {
    if (!chromosomes[chromosomeId] || typeof chromosomes[chromosomeId] !== "object") chromosomes[chromosomeId] = {};
    for (const [field, spec] of Object.entries(CHROMOSOME_SPECS[chromosomeId])) {
      chromosomes[chromosomeId][field] = repairSpecValue(chromosomes[chromosomeId][field], spec);
    }
  }
  const modalities = chromosomes.contextAndCorpus.modalities as string[];
  if (!modalities.includes("text")) modalities.unshift("text");
  chromosomes.contextAndCorpus.modalities = [...new Set(modalities)].slice(0, 3);
  if (chromosomes.providerRouting.visionRoute === "") chromosomes.providerRouting.visionRoute = null;
  const traits: Record<string, GenomeAllele> = {};
  for (const [key, allele] of Object.entries(next.traits ?? {})) {
    if (!isValidTraitKey(key)) continue;
    const coerced = coerceAllele(allele);
    if (coerced) traits[key] = coerced;
    if (Object.keys(traits).length >= MAX_TRAITS) break;
  }
  next.traits = traits;
  if (!next.parents) next.parents = [];
  next.parents = [...new Set(next.parents.filter((p) => typeof p === "string"))];
  if (!next.createdAt) next.createdAt = "1970-01-01T00:00:00.000Z";
  if (!Number.isInteger(next.generation) || next.generation < 0) next.generation = 0;
  if (!next.id) next.id = "genome-" + fnv1a(stableStringify(next.chromosomes));
  if (!next.name) next.name = "Unnamed genome";
  next.schemaVersion = 1;
  return next;
}

/** Parses an untrusted genome payload (API body, stored JSON) into a valid genome or null. */
export function parseGenome(raw: unknown, opts: ValidateGenomeOptions = {}): { genome: AgentGenome | null; validation: GenomeValidation } {
  if (!raw || typeof raw !== "object" || !(raw as AgentGenome).chromosomes || typeof (raw as AgentGenome).chromosomes !== "object") {
    const validation: GenomeValidation = { ok: false, errors: [{ path: "$", code: "shape", message: "expected a genome object with chromosomes", severity: "error" }], warnings: [] };
    return { genome: null, validation };
  }
  const repaired = repairGenome(raw as AgentGenome);
  const validation = validateGenome(repaired, opts);
  return { genome: validation.ok ? repaired : null, validation };
}

/* ───────────────────────────── mutation ───────────────────────────── */

const mutateNumber = (value: number, spec: NumberSpec, rng: () => number): number => {
  const span = spec.max - spec.min;
  const step = spec.step ?? Math.max(1, span * 0.12);
  const next = value + (rng() * 2 - 1) * step;
  const clamped = clamp(next, spec.min, spec.max);
  return spec.integer ? Math.round(clamped) : round2(clamped);
};

const mutateWeights = (map: Record<string, number>, rng: () => number, rate: number, min = 0, max = 1): Record<string, number> => {
  if (rng() > rate) return { ...map };
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(map)) out[key] = clamp(value + (rng() * 2 - 1) * 0.3, min, max);
  const normalized = normalizeWeights(out, min, max);
  return Object.keys(normalized).length ? normalized : { ...map };
};

const mutateRoutes = (routes: ProviderRoute[], rng: () => number, rate: number): ProviderRoute[] => {
  const out = routes.map((r) => ({ ...r }));
  if (out.length < 2 || rng() > rate) return out;
  // Roles are behavior, provider/model pairs are capability: only swap roles, never rewrite a
  // model id, so mutation can never create a cross-provider slug leak.
  const i = Math.floor(rng() * out.length);
  const j = Math.floor(rng() * out.length);
  [out[i].role, out[j].role] = [out[j].role, out[i].role];
  return out;
};

function mutateChromosomes(chromosomes: Chromosomes, rng: () => number, rate: number): Chromosomes {
  const next = cloneGenome(chromosomes) as unknown as Record<string, Record<string, unknown>>;
  for (const chromosomeId of CHROMOSOME_IDS) {
    for (const [field, spec] of Object.entries(CHROMOSOME_SPECS[chromosomeId])) {
      const value = next[chromosomeId][field];
      const roll = rng() < rate;
      switch (spec.kind) {
        case "number":
          if (roll) next[chromosomeId][field] = mutateNumber(Number(value), spec, rng);
          break;
        case "enum":
          if (roll) {
            const alternatives = spec.options.filter((o) => o !== value);
            if (alternatives.length) next[chromosomeId][field] = pick(rng, alternatives);
          }
          break;
        case "boolean":
          if (rng() < rate * 0.6) next[chromosomeId][field] = !value;
          break;
        case "weighted-map":
          next[chromosomeId][field] = mutateWeights((value ?? {}) as Record<string, number>, rng, rate, spec.min ?? 0, spec.max ?? 1);
          break;
        case "string-list":
          // Protected metadata (immune traits, modalities): keep exact lists; modalities are
          // edited explicitly through `mutateModalities` so "text" can never be dropped.
          break;
        case "string":
          // A designated vision route is a capability decision, not a random gene: keep it.
          break;
        case "routes":
          next[chromosomeId][field] = mutateRoutes((value ?? []) as ProviderRoute[], rng, rate);
          break;
      }
    }
  }
  // Occasional modality toggle: image/audio can be gained or lost, text is permanent.
  const modalities = next.contextAndCorpus.modalities as Modality[];
  if (rng() < rate * 0.5) {
    const optional = (["image", "audio"] as const).filter((m) => !modalities.includes(m));
    if (optional.length && modalities.length < 3) modalities.push(pick(rng, optional));
    else if (modalities.length > 1) {
      const removable = modalities.filter((m) => m !== "text");
      if (removable.length) modalities.splice(modalities.indexOf(pick(rng, removable)), 1);
    }
  }
  next.contextAndCorpus.modalities = [...new Set(modalities)];
  return next as unknown as Chromosomes;
}

function mutateTraits(traits: Record<string, GenomeAllele>, immune: Set<string>, rng: () => number, rate: number): Record<string, GenomeAllele> {
  const out: Record<string, GenomeAllele> = {};
  for (const [key, allele] of Object.entries(traits)) {
    if (immune.has(key) || rng() > rate) {
      out[key] = cloneGenome(allele);
      continue;
    }
    switch (allele.kind) {
      case "numeric": {
        const span = allele.max - allele.min;
        const step = allele.step ?? Math.max(0.01, span * 0.12);
        const value = clamp(allele.value + (rng() * 2 - 1) * step, allele.min, allele.max);
        out[key] = { ...allele, value: Math.round(value * 100) / 100 };
        break;
      }
      case "enum": {
        const alternatives = allele.options.filter((o) => o !== allele.value);
        out[key] = alternatives.length ? { ...allele, value: pick(rng, alternatives) } : { ...allele };
        break;
      }
      case "weighted-map":
        out[key] = { ...allele, value: mutateWeights(allele.value, rng, 1, allele.min ?? 0, allele.max ?? 1) };
        break;
      case "prompt-fragment":
        // Text is authored, never randomly shuffled; LLM-assisted mutation refines it.
        out[key] = { ...allele };
        break;
    }
  }
  return out;
}

export type MutateOptions = {
  /** Per-gene mutation probability; defaults to the genome's metaMutation.mutationRate. */
  rate?: number;
  /** Deterministic seed; defaults to the genome id + generation. */
  seed?: string | number;
  /** Injected RNG (overrides seed). */
  rng?: () => number;
  /** LLM-proposed traits merged after deterministic mutation. */
  llmTraits?: Record<string, GenomeAllele>;
  /** Clock for the child's createdAt; defaults to inheriting the parent's timestamp (deterministic). */
  now?: () => string;
};

/** Deterministic mutation: the same genome + seed always yields the same child. */
export function mutateGenome(genome: AgentGenome, opts: MutateOptions = {}): AgentGenome {
  const rng = opts.rng ?? seededRng(opts.seed ?? genome.id + ":" + genome.generation);
  const rate = clamp(opts.rate ?? genome.chromosomes.metaMutation.mutationRate, 0, 1);
  const immune = new Set(genome.chromosomes.metaMutation.immuneTraits ?? []);
  const chromosomes = mutateChromosomes(genome.chromosomes, rng, rate);
  const traits = mutateTraits(genome.traits, immune, rng, rate);
  for (const [key, allele] of Object.entries(opts.llmTraits ?? {})) {
    const coerced = coerceAllele(allele, traits[key]);
    if (coerced && isValidTraitKey(key) && Object.keys(traits).length < MAX_TRAITS) traits[key] = coerced;
  }
  const child = repairGenome({
    ...cloneGenome(genome),
    id: genome.id + "-m" + fnv1a(stableStringify({ seed: opts.seed ?? genome.id + ":" + genome.generation, traits, chromosomes })).slice(0, 6),
    name: genome.name.length > 140 ? genome.name.slice(0, 140) + " (mutant)" : genome.name + " (mutant)",
    generation: genome.generation + 1,
    parents: [genome.id],
    createdAt: opts.now ? opts.now() : genome.createdAt,
    chromosomes,
    traits,
  });
  return child;
}

export type LlmMutationProposal = { traits?: Record<string, unknown>; promptFragment?: string; rationale?: string };
export type LlmMutationProposer = (input: { genome: AgentGenome; summary: string; traitKeys: string[] }) => Promise<LlmMutationProposal | null>;

export type LlmMutationResult = { genome: AgentGenome; usedLlm: boolean; rationale?: string };

/**
 * LLM-assisted mutation: deterministic mutation first, then a proposer may add or refine traits.
 * Every proposal is coerced through the existing allele schema and validated; anything invalid is
 * discarded, so a model can never corrupt a genome or smuggle in an unsafe route.
 */
export async function mutateGenomeWithLlm(genome: AgentGenome, opts: MutateOptions & { proposer: LlmMutationProposer }): Promise<LlmMutationResult> {
  const deterministic = mutateGenome(genome, opts);
  let proposal: LlmMutationProposal | null = null;
  try {
    proposal = await opts.proposer({ genome: deterministic, summary: genomeSummary(deterministic), traitKeys: Object.keys(deterministic.traits) });
  } catch {
    proposal = null;
  }
  if (!proposal || typeof proposal !== "object") return { genome: deterministic, usedLlm: false };
  const traits = cloneGenome(deterministic.traits);
  let applied = 0;
  for (const [key, raw] of Object.entries(proposal.traits ?? {})) {
    if (!isValidTraitKey(key) || (!(key in traits) && Object.keys(traits).length >= MAX_TRAITS)) continue;
    const coerced = coerceAllele(raw, traits[key]);
    if (coerced) {
      traits[key] = coerced;
      applied++;
    }
  }
  if (typeof proposal.promptFragment === "string" && proposal.promptFragment.trim() && Object.keys(traits).length < MAX_TRAITS) {
    traits["llm.mutation." + fnv1a(proposal.promptFragment).slice(0, 6)] = fragmentTrait(proposal.promptFragment.trim().slice(0, 2000));
    applied++;
  }
  if (!applied) return { genome: deterministic, usedLlm: false };
  const candidate = repairGenome({ ...deterministic, traits });
  const validation = validateGenome(candidate);
  if (!validation.ok) return { genome: deterministic, usedLlm: false };
  return { genome: candidate, usedLlm: true, rationale: typeof proposal.rationale === "string" ? proposal.rationale.slice(0, 500) : undefined };
}

/* ───────────────────────────── crossover ───────────────────────────── */

function crossoverAllele(a: GenomeAllele, b: GenomeAllele, rng: () => number): GenomeAllele {
  if (a.kind === "numeric" && b.kind === "numeric") {
    const min = Math.max(a.min, b.min);
    const max = Math.min(a.max, b.max);
    if (min < max && rng() < 0.5) {
      const value = Math.round(((a.value + b.value) / 2) * 100) / 100;
      return numericTrait(clamp(value, min, max), min, max, a.step ?? b.step, a.unit ?? b.unit);
    }
    return cloneGenome(rng() < 0.5 ? a : b);
  }
  if (a.kind === "weighted-map" && b.kind === "weighted-map") {
    const merged: Record<string, number> = {};
    for (const [k, v] of Object.entries(a.value)) merged[k] = (merged[k] ?? 0) + v / 2;
    for (const [k, v] of Object.entries(b.value)) merged[k] = (merged[k] ?? 0) + v / 2;
    return { kind: "weighted-map", value: normalizeWeights(merged, Math.min(a.min ?? 0, b.min ?? 0), Math.max(a.max ?? 1, b.max ?? 1)), min: a.min ?? b.min, max: a.max ?? b.max };
  }
  if (a.kind === "enum" && b.kind === "enum" && rng() < 0.5) {
    const shared = a.options.filter((o) => b.options.includes(o));
    if (shared.length) return enumTrait(pick(rng, shared), shared);
  }
  return cloneGenome(rng() < 0.5 ? a : b);
}

function crossoverChromosomes(a: Chromosomes, b: Chromosomes, rng: () => number): Chromosomes {
  const out = cloneGenome(a) as unknown as Record<string, Record<string, unknown>>;
  const other = b as unknown as Record<string, Record<string, unknown>>;
  for (const chromosomeId of CHROMOSOME_IDS) {
    for (const [field, spec] of Object.entries(CHROMOSOME_SPECS[chromosomeId])) {
      const av = out[chromosomeId][field];
      const bv = other[chromosomeId][field];
      switch (spec.kind) {
        case "number": {
          const an = Number(av);
          const bn = Number(bv);
          const roll = rng();
          const blended = roll < 0.25 ? (an + bn) / 2 : roll < 0.625 ? an : bn;
          out[chromosomeId][field] = spec.integer ? Math.round(blended) : round2(blended);
          break;
        }
        case "weighted-map": {
          const merged: Record<string, number> = {};
          for (const [k, v] of Object.entries((av ?? {}) as Record<string, number>)) merged[k] = (merged[k] ?? 0) + v / 2;
          for (const [k, v] of Object.entries((bv ?? {}) as Record<string, number>)) merged[k] = (merged[k] ?? 0) + v / 2;
          out[chromosomeId][field] = normalizeWeights(merged, spec.min ?? 0, spec.max ?? 1);
          break;
        }
        case "string-list": {
          const list = [...new Set([...(Array.isArray(av) ? av : []), ...(Array.isArray(bv) ? bv : [])])] as string[];
          out[chromosomeId][field] = spec.maxItems ? list.slice(0, spec.maxItems) : list;
          break;
        }
        case "routes":
          out[chromosomeId][field] = cloneGenome(rng() < 0.5 ? av : bv);
          break;
        case "enum":
        case "boolean":
        case "string":
          out[chromosomeId][field] = rng() < 0.5 ? av : bv;
          break;
      }
    }
  }
  return out as unknown as Chromosomes;
}

export type CrossoverOptions = { seed?: string | number; rng?: () => number; now?: () => string; name?: string };

/** Uniform crossover over genes plus allele-level blending for shared traits. */
export function crossoverGenomes(a: AgentGenome, b: AgentGenome, opts: CrossoverOptions = {}): AgentGenome {
  const rng = opts.rng ?? seededRng(opts.seed ?? [a.id, b.id].sort().join("x") + ":" + Math.max(a.generation, b.generation));
  const chromosomes = crossoverChromosomes(a.chromosomes, b.chromosomes, rng);
  const traits: Record<string, GenomeAllele> = {};
  for (const key of [...new Set([...Object.keys(a.traits), ...Object.keys(b.traits)])].sort()) {
    const aa = a.traits[key];
    const bb = b.traits[key];
    traits[key] = !aa ? cloneGenome(bb) : !bb ? cloneGenome(aa) : crossoverAllele(aa, bb, rng);
  }
  const parents = [...new Set([a.id, b.id])];
  const child = repairGenome({
    ...cloneGenome(a),
    id: "genome-" + fnv1a(stableStringify({ parents: parents.sort(), traits, chromosomes })).slice(0, 8),
    name: (opts.name ?? a.name + " × " + b.name).slice(0, 160),
    generation: Math.max(a.generation, b.generation) + 1,
    parents,
    createdAt: opts.now ? opts.now() : a.createdAt,
    chromosomes,
    traits,
  });
  const validation = validateGenome(child);
  if (!validation.ok) throw new Error("crossover produced an invalid genome: " + validation.errors.map((e) => e.path + ": " + e.message).join("; "));
  return child;
}

/* ───────────────────────────── blending (2D archive coordinates) ───────────────────────────── */

export type GenomeContribution = { genome: AgentGenome; weight: number };

export type BlendOptions = { seed?: string | number; rng?: () => number; now?: () => string; name?: string };

/**
 * Weighted blend of genomes: numeric genes average, enums/booleans choose by weight, weighted maps
 * merge, routes and protected lists come from the strongest contributor (so capability pairs stay
 * intact), and trait keys are unioned.
 */
export function blendGenomes(contributions: GenomeContribution[], opts: BlendOptions = {}): AgentGenome {
  const valid = contributions.filter((c) => c.genome && Number.isFinite(c.weight) && c.weight > 0).sort((a, b) => a.genome.id.localeCompare(b.genome.id));
  if (!valid.length) throw new Error("blendGenomes needs at least one weighted genome");
  const total = valid.reduce((s, c) => s + c.weight, 0);
  const weights = valid.map((c) => ({ ...c, weight: c.weight / total }));
  const strongest = [...weights].sort((a, b) => b.weight - a.weight || a.genome.id.localeCompare(b.genome.id))[0];
  const rng = opts.rng ?? seededRng(opts.seed ?? weights.map((c) => c.genome.id + ":" + c.weight.toFixed(4)).join("|"));
  const chromosomes = cloneGenome(strongest.genome.chromosomes) as unknown as Record<string, Record<string, unknown>>;
  for (const chromosomeId of CHROMOSOME_IDS) {
    for (const [field, spec] of Object.entries(CHROMOSOME_SPECS[chromosomeId])) {
      switch (spec.kind) {
        case "number": {
          let value = 0;
          for (const c of weights) value += Number((c.genome.chromosomes[chromosomeId] as unknown as Record<string, number>)[field]) * c.weight;
          chromosomes[chromosomeId][field] = spec.integer ? Math.round(value) : round2(value);
          break;
        }
        case "weighted-map": {
          const merged: Record<string, number> = {};
          for (const c of weights) {
            const map = ((c.genome.chromosomes[chromosomeId] as unknown as Record<string, Record<string, number>>)[field] ?? {}) as Record<string, number>;
            for (const [k, v] of Object.entries(map)) merged[k] = (merged[k] ?? 0) + v * c.weight;
          }
          chromosomes[chromosomeId][field] = normalizeWeights(merged, spec.min ?? 0, spec.max ?? 1);
          break;
        }
        case "enum": {
          const options = new Map<string, number>();
          for (const c of weights) {
            const value = String((c.genome.chromosomes[chromosomeId] as unknown as Record<string, string>)[field]);
            options.set(value, (options.get(value) ?? 0) + c.weight);
          }
          const ranked = [...options.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
          chromosomes[chromosomeId][field] = ranked.length && rng() < 0.75 ? ranked[0][0] : pick(rng, ranked.map((e) => e[0]));
          break;
        }
        case "boolean": {
          let mass = 0;
          for (const c of weights) if ((c.genome.chromosomes[chromosomeId] as unknown as Record<string, boolean>)[field]) mass += c.weight;
          chromosomes[chromosomeId][field] = mass >= 0.5;
          break;
        }
        case "string-list": {
          // Modalities follow the strongest contributor so a blended genome never claims image
          // input its inherited routes cannot serve; other lists (immune traits) union.
          if (chromosomeId === "contextAndCorpus" && field === "modalities") {
            chromosomes[chromosomeId][field] = [...strongest.genome.chromosomes.contextAndCorpus.modalities];
            break;
          }
          const union = [...new Set(weights.flatMap((c) => ((c.genome.chromosomes[chromosomeId] as unknown as Record<string, string[]>)[field] ?? [])))];
          chromosomes[chromosomeId][field] = spec.maxItems ? union.slice(0, spec.maxItems) : union;
          break;
        }
        case "string": {
          // Capability strings (the vision route) follow the strongest contributor so they stay
          // consistent with the inherited route list; other strings vote by weight.
          if (chromosomeId === "providerRouting" && field === "visionRoute") {
            chromosomes[chromosomeId][field] = strongest.genome.chromosomes.providerRouting.visionRoute;
            break;
          }
          const votes = new Map<string, number>();
          for (const c of weights) {
            const value = (c.genome.chromosomes[chromosomeId] as unknown as Record<string, string | null>)[field];
            if (typeof value === "string" && value) votes.set(value, (votes.get(value) ?? 0) + c.weight);
          }
          const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
          chromosomes[chromosomeId][field] = ranked.length ? ranked[0][0] : null;
          break;
        }
        case "routes":
          chromosomes[chromosomeId][field] = cloneGenome(strongest.genome.chromosomes.providerRouting.routes);
          break;
      }
    }
  }
  const traits: Record<string, GenomeAllele> = {};
  for (const key of [...new Set(weights.flatMap((c) => Object.keys(c.genome.traits)))].sort()) {
    const alleles = weights.filter((c) => c.genome.traits[key]).map((c) => ({ allele: c.genome.traits[key], weight: c.weight }));
    if (!alleles.length) continue;
    const top = alleles.sort((a, b) => b.weight - a.weight)[0];
    const numeric = alleles.filter((x) => x.allele.kind === "numeric");
    if (numeric.length === alleles.length) {
      const min = Math.min(...numeric.map((x) => (x.allele as NumericAllele).min));
      const max = Math.max(...numeric.map((x) => (x.allele as NumericAllele).max));
      let value = 0;
      for (const x of numeric) value += (x.allele as NumericAllele).value * x.weight;
      traits[key] = numericTrait(value, min, max);
    } else if (alleles.every((x) => x.allele.kind === "weighted-map")) {
      const merged: Record<string, number> = {};
      for (const x of alleles) for (const [k, v] of Object.entries((x.allele as WeightedMapAllele).value)) merged[k] = (merged[k] ?? 0) + v * x.weight;
      traits[key] = { kind: "weighted-map", value: normalizeWeights(merged) };
    } else {
      traits[key] = cloneGenome(top.allele);
    }
  }
  const child = repairGenome({
    ...cloneGenome(strongest.genome),
    id: "genome-blend-" + fnv1a(stableStringify({ sources: weights.map((c) => [c.genome.id, Math.round(c.weight * 1e4)]), traits })).slice(0, 8),
    name: (opts.name ?? "Blend of " + weights.map((c) => c.genome.name).slice(0, 3).join(" + ")).slice(0, 160),
    generation: Math.max(...weights.map((c) => c.genome.generation)) + 1,
    parents: weights.map((c) => c.genome.id).sort(),
    createdAt: opts.now ? opts.now() : strongest.genome.createdAt,
    chromosomes: chromosomes as unknown as Chromosomes,
    traits,
  });
  const validation = validateGenome(child);
  if (!validation.ok) throw new Error("blend produced an invalid genome: " + validation.errors.map((e) => e.path + ": " + e.message).join("; "));
  return child;
}

/* ───────────────────────────── diffing ───────────────────────────── */

export type GenomeDiffEntry = { path: string; kind: "added" | "removed" | "changed"; before?: unknown; after?: unknown };

function walkDiff(path: string, a: unknown, b: unknown, out: GenomeDiffEntry[]): void {
  if (a === b) return;
  const bothObjects = a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b);
  if (bothObjects) {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()) {
      const p = path ? path + "." + key : key;
      if (!(key in ao)) out.push({ path: p, kind: "added", after: bo[key] });
      else if (!(key in bo)) out.push({ path: p, kind: "removed", before: ao[key] });
      else walkDiff(p, ao[key], bo[key], out);
    }
    return;
  }
  const bothArrays = Array.isArray(a) && Array.isArray(b);
  if (bothArrays) {
    const al = a as unknown[];
    const bl = b as unknown[];
    const len = Math.max(al.length, bl.length);
    for (let i = 0; i < len; i++) {
      const p = path + "[" + i + "]";
      if (i >= al.length) out.push({ path: p, kind: "added", after: bl[i] });
      else if (i >= bl.length) out.push({ path: p, kind: "removed", before: al[i] });
      else walkDiff(p, al[i], bl[i], out);
    }
    return;
  }
  out.push({ path: path || "$", kind: "changed", before: a, after: b });
}

/** Structural diff across chromosomes, traits and lineage metadata. */
export function diffGenomes(a: AgentGenome, b: AgentGenome): GenomeDiffEntry[] {
  const out: GenomeDiffEntry[] = [];
  walkDiff("chromosomes", a.chromosomes, b.chromosomes, out);
  walkDiff("traits", a.traits, b.traits, out);
  walkDiff("meta", { id: a.id, name: a.name, generation: a.generation, parents: a.parents }, { id: b.id, name: b.name, generation: b.generation, parents: b.parents }, out);
  return out;
}

/* ───────────────────────────── summaries ───────────────────────────── */

/** One-line human summary used by the UI, the archive and LLM mutation prompts. */
export function genomeSummary(genome: AgentGenome): string {
  const c = genome.chromosomes;
  return [
    genome.name + " [" + genome.id + "]",
    "gen " + genome.generation,
    genome.parents.length ? "parents " + genome.parents.join(", ") : "seed",
    c.thinkingBudget.mode + "/" + c.thinkingBudget.effort + " " + c.thinkingBudget.budgetTokens + "t",
    c.verificationPolicy.passes + "x verify (" + c.verificationPolicy.gate + ")",
    c.toolPreferences.riskTolerance,
    c.providerRouting.routes.length + " route" + (c.providerRouting.routes.length === 1 ? "" : "s"),
    Object.keys(genome.traits).length + " traits",
  ].join(" · ");
}
