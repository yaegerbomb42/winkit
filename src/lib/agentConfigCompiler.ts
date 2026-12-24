/**
 * Attribute-to-runtime compiler (docs/notes/06).
 * Zero-dependency and isomorphic: safe in the browser, Node and tests.
 *
 * Translates the 12 normalized TopographicField attributes (0..100) into a deterministic
 * CompiledRuntimePlan tagged with an FNV-1a fingerprint.
 */

import { classifyToolRisk as classifySharedToolRisk } from "../../shared/tool-risk.mjs";
import { jitSummary, selectJitContext, type McpServerCandidate, type SkillCandidate, type JitTokenStats } from "./skillRouter";
import type { AgentGenome, GenomeAllele } from "./genome";

export const ATTRIBUTE_NAMES = [
  "Quality",
  "Throughput",
  "Speed",
  "Effort",
  "Creativity",
  "Rigor",
  "Conciseness",
  "Autonomy",
  "Tool Depth",
  "Determinism",
  "Context Breadth",
  "Verification",
] as const;

export type AttributeName = (typeof ATTRIBUTE_NAMES)[number];
export type AttributeInput = Partial<Record<AttributeName, number>> | readonly number[] | null | undefined;

export type ModelTier = "fast" | "balanced" | "frontier";
export type ReasoningEffort = "low" | "medium" | "high";
export type HitlMode = "strict" | "guarded" | "delegated" | "autonomous";
export type ToolRisk = "read" | "write" | "execute" | "destructive_or_external";

/* ───────────── model rotation (main / sub-agent pools) ───────────── */

export const ROTATION_STYLES = ["ranked", "round-robin", "random", "cost-first"] as const;
export type RotationStyle = (typeof ROTATION_STYLES)[number];

/** One profile+model entry of a rotation pool; `model` empty means the profile's default. */
export type ModelPoolEntry = { profileId: string; model?: string };

/** The two model pools Claude Code runs with, plus how the pool rotates between turns. */
export type ModelRotationConfig = { style: RotationStyle; main: ModelPoolEntry[]; sub: ModelPoolEntry[] };

export const DEFAULT_MODEL_ROTATION: ModelRotationConfig = { style: "ranked", main: [], sub: [] };

export const MAX_POOL_SIZE = 8;

const normalizePool = (list: unknown): ModelPoolEntry[] => {
  if (!Array.isArray(list)) return [];
  const out: ModelPoolEntry[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const profileId = typeof (raw as ModelPoolEntry).profileId === "string" ? (raw as ModelPoolEntry).profileId.trim().slice(0, 120) : "";
    if (!profileId) continue;
    const model = typeof (raw as ModelPoolEntry).model === "string" && (raw as ModelPoolEntry).model!.trim() ? (raw as ModelPoolEntry).model!.trim().slice(0, 200) : undefined;
    const key = profileId + "::" + (model ?? "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(model ? { profileId, model } : { profileId });
    if (out.length >= MAX_POOL_SIZE) break;
  }
  return out;
};

/** Clamps arbitrary input into a valid rotation config (unknown styles fall back to ranked). */
export function normalizeModelRotation(input: Partial<ModelRotationConfig> | null | undefined): ModelRotationConfig {
  const style = ROTATION_STYLES.includes(input?.style as RotationStyle) ? (input!.style as RotationStyle) : DEFAULT_MODEL_ROTATION.style;
  return { style, main: normalizePool(input?.main), sub: normalizePool(input?.sub) };
}

export type Directive = { id: string; priority: number; text: string };

export type CompiledRuntimePlan = {
  version: 1;
  fingerprint: string;
  attributes: Record<AttributeName, number>;
  tier: { model: ModelTier; tierScore: number; speedIndex: number; capabilityIndex: number };
  sampling: { temperature: number; effectiveTemperature: number; topP: number; seed: number | null };
  reasoning: { enabled: boolean; effort: ReasoningEffort; budgetTokens: number; score: number };
  limits: { maxTurns: number; maxParallelToolCalls: number };
  trajectory: Trajectory;
  directives: Directive[];
  runtimePolicy: string;
  hitl: {
    mode: HitlMode;
    cautionIndex: number;
    approvalRequiredFor: ToolRisk[];
    checkpointBeforeWrite: boolean;
  };
  memory: {
    effectiveContextCap: number;
    /**
     * Per-turn max context budget (tokens) applied to every workspace context when Claude Code
     * reads it through the winkit-contexts MCP. Equals the user's max-context-per-turn setting
     * when configured, otherwise the effective context cap.
     */
    maxContextPerTurn: number;
    stmTokens: number;
    ltmTokens: number;
    historyTokens: number;
    compactionTriggerTokens: number;
    compactionTargetTokens: number;
  };
  /** JIT skill/MCP selection for this turn; null when no skills or MCP servers were supplied. */
  context: ContextPlan | null;
  /** Main/sub-agent model pools and the rotation style applied to them. */
  rotation: ModelRotationConfig;
  inspectorSummary: { label: string; value: string }[];
};

/** What the JIT selector mounted this turn and how many tokens it saved. */
export type ContextPlan = {
  mountedSkills: string[];
  mountedMcp: string[];
  mountedTools: string[];
  /** Unmounted skill ids, listed in the one-line on-demand index. */
  indexed: string[];
  /** Unmounted MCP server ids, listed in the one-line on-demand index. */
  indexedMcp: string[];
  /** Every MCP server the JIT selector considered (daemon filters these to mounted). */
  candidateMcp: string[];
  tokens: JitTokenStats;
  /** The rendered <jit_context> block appended to the runtime policy. */
  text: string;
};

export type CompileOptions = {
  /** Model context window in tokens; the effective cap is limited to 90% of it. */
  modelWindow?: number;
  presetId?: string;
  /** User-configured max context per turn (tokens), e.g. 32k / 64k / 128k / 200k or a custom value. */
  maxContextTokens?: number;
  /** Active prompt text for the JIT skill/MCP selector. */
  prompt?: string;
  /** File paths touched this turn (workspace-relative or absolute). */
  touchedFiles?: string[];
  /** Installed skills the selector can mount. */
  skills?: SkillCandidate[];
  /** Enabled MCP servers with their tool schemas. */
  mcpServers?: McpServerCandidate[];
  /** JIT tuning; `enabled: false` skips selection entirely. */
  jit?: { enabled?: boolean; maxSkills?: number; maxMcpServers?: number; maxToolsPerServer?: number; maxChars?: number; indexMaxChars?: number; minScore?: number };
  /** Main/sub-agent model pools + rotation style carried with the compiled plan. */
  rotation?: Partial<ModelRotationConfig> | null;
};

export const MIN_MAX_CONTEXT_TOKENS = 1_000;
export const MAX_MAX_CONTEXT_TOKENS = 1_000_000;

/** Normalizes a max-context-per-turn value; null when absent or invalid. */
export function normalizeMaxContextTokens(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(Math.min(MAX_MAX_CONTEXT_TOKENS, Math.max(MIN_MAX_CONTEXT_TOKENS, n)));
}

export const DEFAULT_ATTRIBUTES: Record<AttributeName, number> = {
  Quality: 78,
  Throughput: 66,
  Speed: 64,
  Effort: 62,
  Creativity: 54,
  Rigor: 72,
  Conciseness: 62,
  Autonomy: 62,
  "Tool Depth": 64,
  Determinism: 70,
  "Context Breadth": 68,
  Verification: 72,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function normalizeAttributes(input: AttributeInput): Record<AttributeName, number> {
  const out = { ...DEFAULT_ATTRIBUTES };
  if (Array.isArray(input)) {
    ATTRIBUTE_NAMES.forEach((name, i) => {
      const v = (input as readonly number[])[i];
      if (typeof v === "number" && Number.isFinite(v)) out[name] = clamp(v, 0, 100);
    });
  } else if (input && typeof input === "object") {
    for (const name of ATTRIBUTE_NAMES) {
      const v = (input as Record<string, unknown>)[name];
      if (typeof v === "number" && Number.isFinite(v)) out[name] = clamp(v, 0, 100);
    }
  }
  return out;
}

/** FNV-1a 32-bit hash, hex encoded. */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export type TrajectoryStyle = "deliberate" | "steady" | "direct";
export type QualityBar = "draft" | "standard" | "thorough" | "perfectionist";

export type Trajectory = {
  style: TrajectoryStyle;
  /** Verification passes the role card asks for before finishing (0 = ship immediately). */
  verificationPasses: number;
  qualityBar: QualityBar;
  /** Short human description for the live preview. */
  summary: string;
};

const band = (v: number, low: number, high: number) => (v <= low ? "low" : v >= high ? "high" : "mid");

/**
 * Role-card directives. Every attribute contributes at least one behavioral directive in each of
 * its bands, so moving any slider changes the compiled role card, not just a number.
 */
function directivesFor(a: Record<AttributeName, number>, t: Trajectory, limits: { maxTurns: number; maxParallelToolCalls: number }): Directive[] {
  const list: Directive[] = [];
  const add = (id: string, priority: number, text: string) => list.push({ id, priority, text });

  // Speed: trajectory length and pace.
  const speed = band(a.Speed, 35, 70);
  if (speed === "low") {
    add("speed_deliberate", 88, `Pace: deliberate. Take the long, thorough trajectory for this task: plan before acting, inspect surrounding files and state, work through sub-steps one at a time, and do not finish early to save steps. You have a budget of about ${limits.maxTurns} turns; use what thoroughness requires.`);
  } else if (speed === "high") {
    add("speed_direct", 88, `Pace: fast. Take the shortest trajectory that completes this task: act directly, avoid exploratory detours and optional extra passes, and finish as soon as the request is satisfied. Stay within about ${limits.maxTurns} turns.`);
  } else {
    add("speed_steady", 60, `Pace: steady. Balance progress and care; aim to finish within about ${limits.maxTurns} turns.`);
  }

  // Quality: quality bar.
  const quality = band(a.Quality, 35, 75);
  if (quality === "high") {
    add("quality_bar_high", 84, "Quality bar: high. Deliver polished, complete work: handle edge cases, keep style consistent with the surrounding project, and do not leave TODOs or partial implementations.");
  } else if (quality === "low") {
    add("quality_bar_draft", 50, "Quality bar: draft. Produce a working first version quickly; rough edges are acceptable if the core request works.");
  } else {
    add("quality_bar_standard", 50, "Quality bar: standard. Deliver complete, correct work without gold-plating.");
  }

  // Verification: passes before done.
  if (t.verificationPasses >= 3) {
    add("verify_multi_pass", 90, `Before declaring the task done, run ${t.verificationPasses} verification passes: (1) run the relevant tests, build, or lint, (2) re-read every changed file and the outputs, (3) check the result against each part of the request and fix anything that fails.`);
  } else if (t.verificationPasses === 2) {
    add("verify_two_pass", 90, "Before declaring the task done, verify twice: run or exercise the result, then re-read changed files and fix anything that fails.");
  } else if (t.verificationPasses === 1) {
    add("verify_before_done", 80, "Before declaring the task done, do one quick check of the result and fix obvious failures.");
  } else {
    add("verify_skip_optional", 40, "Skip optional verification passes; report the result as soon as the requested action is complete.");
  }

  // Effort: planning depth.
  const effort = band(a.Effort, 30, 70);
  if (effort === "high") add("effort_deep_plan", 70, "Think deeply before acting: outline the approach, anticipate failure modes, and reconsider the plan when evidence contradicts it.");
  else if (effort === "low") add("effort_light_plan", 40, "Keep planning light: choose the obvious workable approach and proceed.");

  // Throughput: batching.
  const thr = band(a.Throughput, 35, 70);
  if (thr === "high") add("throughput_batch", 50, `Maximize throughput: batch independent reads, inspections, and commands together (up to ${limits.maxParallelToolCalls} at once) instead of one at a time.`);
  else if (thr === "low") add("throughput_sequential", 40, "Work sequentially: make one tool call, read its result, then decide the next step.");

  // Tool Depth: breadth of investigation.
  const depth = band(a["Tool Depth"], 35, 70);
  if (depth === "high") add("tool_depth_deep", 48, "Investigate deeply with tools: explore related files, run diagnostics, and use the most informative tool (plugins, shell, browser DOM, vision) before concluding.");
  else if (depth === "low") add("tool_depth_minimal", 42, "Use as few tool calls as possible; only call a tool when the answer cannot be given directly.");

  // Creativity vs strict adherence.
  const creativity = band(a.Creativity, 30, 70);
  if (creativity === "high") add("creative_explore", 46, "Be exploratory: consider several alternative approaches or ideas before committing, and propose creative options when they serve the goal better.");
  else if (creativity === "low") add("creative_strict", 46, "Adhere strictly to the request and established patterns; do not introduce unrequested variations or novel approaches.");

  // Determinism.
  const det = band(a.Determinism, 35, 85);
  if (det === "high") add("determinism_reproducible", 44, "Be consistent and reproducible: prefer conventional, predictable solutions and the same approach for the same situation.");
  else if (det === "low") add("determinism_varied", 30, "Vary your approach freely when alternatives are reasonable.");

  // Rigor.
  if (a.Rigor >= 70) add("strict_evidence", 85, "Base conclusions on observed evidence from commands, files, or the screen; state uncertainty instead of guessing.");
  else if (a.Rigor <= 35) add("rigor_pragmatic", 35, "Use pragmatic judgment; reasonable assumptions are acceptable when checking them would cost extra steps.");
  if (a.Autonomy < 40 || a.Rigor >= 85) add("confirm_mutations", 95, "Confirm before destructive or externally visible actions such as deleting data, force operations, sending, or publishing.");
  if (a.Rigor >= 60 && a.Creativity < 50) add("minimal_diff", 55, "Prefer the smallest change that satisfies the request and avoid unrelated edits.");

  // Autonomy.
  if (a.Autonomy >= 70) add("execute_end_to_end", 60, "Carry the task through end to end without stopping for confirmation on routine steps; make sensible default choices yourself.");
  else if (a.Autonomy <= 35) add("autonomy_check_in", 62, "Check in with the user before significant decisions or changes of direction, and report assumptions.");

  // Conciseness.
  if (a.Conciseness >= 70) add("terse_output", 45, "Keep explanations short and focused on results.");
  else if (a.Conciseness <= 30) add("deep_rationale", 45, "Explain reasoning and trade-offs for important decisions.");

  // Context Breadth.
  const ctx = band(a["Context Breadth"], 35, 70);
  if (ctx === "high") add("context_broad", 32, "Use broad context: consult related files, history, and memory before deciding.");
  else if (ctx === "low") add("context_narrow", 32, "Stay focused on the immediate files and information needed for this task.");

  return list.sort((x, y) => y.priority - x.priority || x.id.localeCompare(y.id));
}

function trajectoryFor(a: Record<AttributeName, number>): Trajectory {
  const style: TrajectoryStyle = a.Speed <= 35 ? "deliberate" : a.Speed >= 70 ? "direct" : "steady";
  const rigorScore = 0.4 * a.Quality + 0.35 * a.Verification + 0.25 * a.Rigor;
  let passes = rigorScore < 35 ? 0 : rigorScore < 55 ? 1 : rigorScore < 80 ? 2 : 3;
  // Fast pace drops optional verification passes; slow pace adds one.
  if (a.Speed >= 85) passes = Math.max(0, passes - 1);
  else if (a.Speed <= 20 && passes < 3) passes += 1;
  const qualityBar: QualityBar = a.Quality < 35 ? "draft" : a.Quality < 65 ? "standard" : a.Quality < 88 ? "thorough" : "perfectionist";
  const summary = `${style} trajectory, ${passes} verification pass${passes === 1 ? "" : "es"}, ${qualityBar} quality bar`;
  return { style, verificationPasses: passes, qualityBar, summary };
}

/**
 * Runs the JIT selector for this compile. Returns null when nothing was supplied so
 * the runtime policy is byte-identical to the pre-JIT compiler for existing callers.
 */
function buildContextPlan(options: CompileOptions): ContextPlan | null {
  if (options.jit?.enabled === false) return null;
  const skills = options.skills ?? [];
  const mcpServers = options.mcpServers ?? [];
  if (!skills.length && !mcpServers.length) return null;
  const selection = selectJitContext({
    prompt: options.prompt,
    files: options.touchedFiles,
    skills,
    mcpServers,
    maxSkills: options.jit?.maxSkills,
    maxMcpServers: options.jit?.maxMcpServers,
    maxToolsPerServer: options.jit?.maxToolsPerServer,
    maxChars: options.jit?.maxChars,
    indexMaxChars: options.jit?.indexMaxChars,
    minScore: options.jit?.minScore,
  });
  const summary = jitSummary(selection);
  const indexedMcp = selection.unmountedMcp.map((m) => m.id);
  // skillRouter indexes unmounted skills; append the same one-line treatment for
  // unmounted MCP servers so the model knows they exist without paying schema cost.
  const mcpIndex = indexedMcp.length
    ? "Other MCP servers on request (not mounted this turn): " + indexedMcp.slice(0, 24).join(", ") + (indexedMcp.length > 24 ? " +" + (indexedMcp.length - 24) + " more" : "")
    : "";
  const text = [selection.text, mcpIndex].filter(Boolean).join("\n");
  return { ...summary, indexedMcp, candidateMcp: mcpServers.map((m) => m.id), text };
}

export function compileAgentConfig(rawAttrs: AttributeInput, options: CompileOptions = {}): CompiledRuntimePlan {
  const a = normalizeAttributes(rawAttrs);
  const n = (name: AttributeName) => a[name] / 100;
  const rotation = normalizeModelRotation(options.rotation);

  // Tier routing
  const speedIndex = 0.55 * a.Speed + 0.45 * a.Throughput;
  const capabilityIndex = 0.4 * a.Quality + 0.35 * a.Effort + 0.25 * a.Rigor;
  const tierScore = capabilityIndex - 0.55 * speedIndex;
  const tier: ModelTier = tierScore < 15 ? "fast" : tierScore < 55 ? "balanced" : "frontier";

  // Sampling: Creativity raises temperature, Determinism lowers it.
  const blend = 0.7 * n("Creativity") + 0.3 * (1 - n("Determinism"));
  const temperature = round(clamp(blend, 0, 1));
  const topP = round(clamp(0.5 + 0.5 * (0.6 * n("Creativity") + 0.4 * (1 - n("Determinism"))), 0.5, 1));
  const seed = a.Determinism >= 95 ? 42 : null;

  // Reasoning: Effort, Quality, Rigor and Verification deepen thinking; Speed shortens it.
  const reasoningScore = 0.3 * a.Effort + 0.2 * a.Quality + 0.1 * a.Rigor + 0.1 * a.Verification + 0.3 * (100 - a.Speed);
  const reasoningEnabled = reasoningScore >= 38 && !(a.Speed >= 90 && a.Effort < 50);
  const rawBudget = 1024 + (reasoningScore / 100) * (32768 - 1024);
  const budgetTokens = reasoningEnabled ? Math.round(clamp(rawBudget, 1024, 32768) / 256) * 256 : 0;
  const effort: ReasoningEffort = reasoningScore < 52 ? "low" : reasoningScore < 70 ? "medium" : "high";

  // Turn budget: Speed is the dominant factor (slow = long trajectory, fast = short).
  const depth = 0.35 * n("Effort") + 0.25 * n("Quality") + 0.2 * n("Tool Depth") + 0.1 * n("Verification") + 0.1 * n("Autonomy");
  const maxTurns = Math.round(clamp(4 + 40 * (1 - n("Speed")) + 16 * depth, 4, 60));
  const maxParallelToolCalls = Math.round(clamp(1 + 4 * n("Tool Depth") + 3 * n("Throughput"), 1, 8));

  // HITL
  const cautionIndex = 0.7 * (100 - a.Autonomy) + 0.3 * a.Rigor;
  const mode: HitlMode = cautionIndex >= 65 ? "strict" : cautionIndex >= 45 ? "guarded" : cautionIndex >= 25 ? "delegated" : "autonomous";
  const approvalRequiredFor: ToolRisk[] = ["destructive_or_external"];
  if (mode === "strict") approvalRequiredFor.unshift("write", "execute");
  else if (mode === "guarded") approvalRequiredFor.unshift("execute");
  const checkpointBeforeWrite = mode === "strict" || mode === "guarded" || a.Verification >= 70 || a.Quality >= 85;

  // Memory
  const window = options.modelWindow && options.modelWindow > 0 ? options.modelWindow : 200_000;
  const wanted = 20_000 + (a["Context Breadth"] / 100) * 157_000;
  const effectiveContextCap = Math.round(Math.min(wanted, window * 0.9));
  const stmTokens = Math.round(effectiveContextCap * 0.25);
  const ltmTokens = Math.round(effectiveContextCap * 0.15);
  const historyTokens = effectiveContextCap - stmTokens - ltmTokens;
  const triggerPct = 0.85;
  const compactionTriggerTokens = Math.round(effectiveContextCap * triggerPct);
  const compactionTargetTokens = Math.round(effectiveContextCap * (triggerPct - 0.25));
  // Every context gets the user's configured max context per turn; without one, the compiled cap.
  const maxContextPerTurn = normalizeMaxContextTokens(options.maxContextTokens) ?? effectiveContextCap;

  const trajectory = trajectoryFor(a);
  const directives = directivesFor(a, trajectory, { maxTurns, maxParallelToolCalls });
  const context = buildContextPlan(options);
  const policyBlocks = [
    directives.length ? "<runtime_policy>\n" + directives.map((d) => "- [" + d.id + "] " + d.text).join("\n") + "\n</runtime_policy>" : "",
    context?.text ?? "",
  ].filter(Boolean);
  const runtimePolicy = policyBlocks.join("\n\n");

  const inspectorSummary = [
    { label: "tier", value: tier },
    { label: "turns", value: String(maxTurns) },
    { label: "thinking", value: reasoningEnabled ? effort + " (" + budgetTokens.toLocaleString("en-US") + ")" : "off" },
    { label: "temp", value: temperature.toFixed(2) },
    { label: "trajectory", value: trajectory.style },
    { label: "verify", value: trajectory.verificationPasses + "x" },
    { label: "parallel", value: String(maxParallelToolCalls) },
    { label: "guard", value: mode },
    { label: "context", value: Math.round(effectiveContextCap / 1000) + "k" },
    ...(rotation.main.length || rotation.sub.length || rotation.style !== "ranked"
      ? [{ label: "rotation", value: rotation.style + " · " + rotation.main.length + "/" + rotation.sub.length }]
      : []),
    ...(context ? [{ label: "jit", value: context.mountedSkills.length + " skill" + (context.mountedSkills.length === 1 ? "" : "s") + " · " + context.tokens.savedPct + "% saved" }] : []),
  ];

  const plan: Omit<CompiledRuntimePlan, "fingerprint"> = {
    version: 1,
    attributes: a,
    tier: { model: tier, tierScore: round(tierScore), speedIndex: round(speedIndex), capabilityIndex: round(capabilityIndex) },
    sampling: { temperature, effectiveTemperature: reasoningEnabled ? 1 : temperature, topP, seed },
    reasoning: { enabled: reasoningEnabled, effort, budgetTokens, score: round(reasoningScore) },
    limits: { maxTurns, maxParallelToolCalls },
    trajectory,
    directives,
    runtimePolicy,
    hitl: { mode, cautionIndex: round(cautionIndex), approvalRequiredFor, checkpointBeforeWrite },
    memory: { effectiveContextCap, maxContextPerTurn, stmTokens, ltmTokens, historyTokens, compactionTriggerTokens, compactionTargetTokens },
    context,
    rotation,
    inspectorSummary,
  };
  return { ...plan, fingerprint: fnv1a(JSON.stringify(plan)) };
}

/* ───────────── tool risk & approval ───────────── */

/** Regexes live in shared/tool-risk.mjs so the daemon and this compiler cannot drift. */
export function classifyToolRisk(name: string, input: Record<string, unknown> = {}): ToolRisk {
  return classifySharedToolRisk(name, input) as ToolRisk;
}

export type ApprovalDecision = { risk: ToolRisk; requiresApproval: boolean; reason: string };

export function evaluateToolApproval(plan: Pick<CompiledRuntimePlan, "hitl">, name: string, input: Record<string, unknown> = {}): ApprovalDecision {
  const risk = classifyToolRisk(name, input);
  const requiresApproval = plan.hitl.approvalRequiredFor.includes(risk);
  return { risk, requiresApproval, reason: requiresApproval ? risk + " requires approval in " + plan.hitl.mode + " mode" : "allowed by " + plan.hitl.mode + " mode" };
}

/* ───────────── genome -> runtime config (Darwin Gödel machine) ───────────── */

/** JSON with sorted keys: identical content always serializes identically. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const obj = value as Record<string, unknown>;
  return "{" + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

/**
 * Phenotype fingerprint: everything that changes behavior (chromosomes + traits), excluding
 * identity/lineage metadata. Two genomes with the same fingerprint are the same agent.
 */
export function genomeFingerprint(genome: AgentGenome): string {
  return fnv1a(stableStringify({ chromosomes: genome.chromosomes, traits: genome.traits }));
}

const QUALITY_BAR_SCORE: Record<string, number> = { draft: 25, standard: 55, thorough: 78, perfectionist: 96 };
const VERIFICATION_GATE_SCORE: Record<string, number> = { none: 10, tests: 55, "tests+lint": 78, "tests+lint+build": 95 };
const RISK_SCORE: Record<string, number> = { "read-only": 20, guarded: 60, full: 95 };

const attributeByName = (raw: string): AttributeName | null => {
  const norm = raw.trim().toLowerCase().replace(/[_\-.]+/g, " ").replace(/\s+/g, " ");
  return ATTRIBUTE_NAMES.find((n) => n.toLowerCase() === norm) ?? null;
};

const toAttributeScale = (value: number, max: number) => (max <= 1 ? value * 100 : value);

/**
 * Maps a genome's chromosomes and trait registry onto the same 12 attributes the
 * TopographicField emits, so a genome flows through the existing compiler unchanged.
 * `attr:<Name>` numeric traits and an `attributes` weighted map are applied last as explicit
 * overrides, which is how the archive seeds genomes at calibrated plane anchors.
 */
export function genomeToAttributes(genome: AgentGenome): Record<AttributeName, number> {
  const c = genome.chromosomes.cognition;
  const t = genome.chromosomes.thinkingBudget;
  const tools = genome.chromosomes.toolPreferences;
  const ctx = genome.chromosomes.contextAndCorpus;
  const ver = genome.chromosomes.verificationPolicy;
  const rec = genome.chromosomes.recoveryAndCircuitBreakers;
  const meta = genome.chromosomes.metaMutation;
  const effortWeight = t.mode === "off" ? 0 : t.effort === "high" ? 1 : t.effort === "medium" ? 0.65 : 0.35;
  const reasoningDepth = clamp(100 * effortWeight * (0.5 + t.budgetTokens / 32768 / 2), 0, 100);
  const qualityScore = QUALITY_BAR_SCORE[ver.qualityBar] ?? 55;
  const gateScore = VERIFICATION_GATE_SCORE[ver.gate] ?? 10;
  const riskScore = RISK_SCORE[tools.riskTolerance] ?? 60;
  const values: Record<AttributeName, number> = {
    Quality: 0.5 * qualityScore + 0.3 * c.selfCritique + 0.2 * ((ver.passes / 3) * 100),
    Throughput: 0.6 * ((tools.parallelCalls / 8) * 100) + 0.4 * tools.breadth,
    Speed:
      100 -
      0.55 * reasoningDepth -
      0.25 * ((c.planningHorizon - 1) / 11) * 100 -
      0.2 * c.exploration +
      (c.reasoningStyle === "reactive" ? 12 : c.reasoningStyle === "deliberate" ? -8 : 0),
    Effort: 0.6 * reasoningDepth + 0.4 * ((c.planningHorizon - 1) / 11) * 100,
    Creativity: 0.6 * c.exploration + 0.25 * (c.temperatureBias + 50) + 0.15 * c.curiosity,
    Rigor: 0.35 * c.selfCritique + 0.3 * (ver.evidenceRequired ? 100 : 30) + 0.25 * gateScore + 0.1 * (100 - c.exploration),
    Conciseness: 0.55 * ctx.compaction + 0.45 * (100 - ctx.breadth),
    Autonomy:
      0.45 * riskScore +
      0.25 * ((rec.retries / 8) * 100) +
      0.2 * (rec.fallback === "any" ? 100 : rec.fallback === "tier" ? 60 : 30) +
      0.1 * (rec.checkpointBeforeMutation ? 0 : 100),
    "Tool Depth": 0.55 * tools.breadth + 0.25 * ((tools.parallelCalls / 8) * 100) + 0.2 * (tools.jitMounting ? 100 : 40),
    Determinism: 0.5 * (100 - c.exploration) + 0.3 * (rec.circuitBreaker ? 90 : 40) + 0.2 * (100 - Math.max(0, c.temperatureBias)),
    "Context Breadth": 0.7 * ctx.breadth + 0.3 * ((ctx.maxContextTokens / 1_000_000) * 100),
    Verification: 0.4 * ((ver.passes / 3) * 100) + 0.3 * gateScore + 0.2 * (ver.evidenceRequired ? 100 : 20) + 0.1 * qualityScore,
  };
  values.Determinism += (0.5 - meta.crossoverRate) * 4;
  for (const [key, allele] of Object.entries(genome.traits)) {
    const match = /^attr[.:](.+)$/i.exec(key);
    if (match && allele.kind === "numeric") {
      const name = attributeByName(match[1]);
      if (name) values[name] = toAttributeScale(allele.value, allele.max);
    } else if ((key === "attributes" || key === "attribute.weights") && allele.kind === "weighted-map") {
      for (const [rawName, weight] of Object.entries(allele.value)) {
        const name = attributeByName(rawName);
        if (name) values[name] = Math.min(100, weight * 100);
      }
    }
  }
  const out = {} as Record<AttributeName, number>;
  for (const name of ATTRIBUTE_NAMES) out[name] = round(clamp(values[name], 0, 100));
  return out;
}

/** Attribute vector in ATTRIBUTE_NAMES order (the shape the TopographicField sliders use). */
export function genomeToAttributeValues(genome: AgentGenome): number[] {
  const a = genomeToAttributes(genome);
  return ATTRIBUTE_NAMES.map((name) => a[name]);
}

const genomeDirectiveId = (key: string) => "genome_" + key.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);

/** Prompt fragments in the trait registry become first-class runtime directives. */
export function genomeDirectives(genome: AgentGenome): Directive[] {
  const out: Directive[] = [];
  for (const [key, allele] of Object.entries(genome.traits)) {
    if (allele.kind !== "prompt-fragment" || !allele.value.trim()) continue;
    out.push({ id: genomeDirectiveId(key), priority: 82, text: allele.value.trim().slice(0, 4000) });
    if (out.length >= 12) break;
  }
  return out.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}

export type GenomeRuntimePlan = CompiledRuntimePlan & {
  genome: {
    schemaVersion: 1;
    id: string;
    name: string;
    generation: number;
    parents: string[];
    fingerprint: string;
    attributes: Record<AttributeName, number>;
    cognition: AgentGenome["chromosomes"]["cognition"];
    thinkingBudget: AgentGenome["chromosomes"]["thinkingBudget"];
    toolPreferences: AgentGenome["chromosomes"]["toolPreferences"];
    contextAndCorpus: AgentGenome["chromosomes"]["contextAndCorpus"];
    verificationPolicy: AgentGenome["chromosomes"]["verificationPolicy"];
    recoveryAndCircuitBreakers: AgentGenome["chromosomes"]["recoveryAndCircuitBreakers"];
    providerRouting: AgentGenome["chromosomes"]["providerRouting"];
    metaMutation: AgentGenome["chromosomes"]["metaMutation"];
    traits: Record<string, GenomeAllele>;
    directives: Directive[];
  };
};

/**
 * Compiles a genome into the full runtime plan: the existing 12-attribute compiler stays the
 * base (same tier, sampling, trajectory and fingerprint for the same attributes), then the
 * genome overlays thinking budget, context-per-turn, guardrails and prompt directives.
 */
export function compileGenomeToRuntimeConfig(genome: AgentGenome, options: CompileOptions = {}): GenomeRuntimePlan {
  const attributes = genomeToAttributes(genome);
  const base = compileAgentConfig(attributes, options);
  const c = genome.chromosomes;
  const fragments = genomeDirectives(genome);
  const directives = [...base.directives, ...fragments].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  const reasoning = { ...base.reasoning };
  if (c.thinkingBudget.mode === "off") {
    reasoning.enabled = false;
    reasoning.budgetTokens = 0;
  } else {
    reasoning.enabled = true;
    reasoning.budgetTokens = Math.round(clamp(c.thinkingBudget.budgetTokens, 1024, 32768) / 256) * 256;
    reasoning.effort = c.thinkingBudget.effort;
  }
  const sampling = { ...base.sampling, effectiveTemperature: reasoning.enabled ? 1 : base.sampling.temperature };

  const memory = { ...base.memory };
  if (!options.maxContextTokens) {
    const window = options.modelWindow && options.modelWindow > 0 ? options.modelWindow : 200_000;
    memory.maxContextPerTurn = Math.round(clamp(c.contextAndCorpus.maxContextTokens, MIN_MAX_CONTEXT_TOKENS, window * 0.9));
  }

  const hitl = { ...base.hitl, approvalRequiredFor: [...base.hitl.approvalRequiredFor] };
  if (c.toolPreferences.riskTolerance === "read-only") {
    hitl.mode = "strict";
    for (const risk of ["write", "execute", "destructive_or_external"] as ToolRisk[]) {
      if (!hitl.approvalRequiredFor.includes(risk)) hitl.approvalRequiredFor.unshift(risk);
    }
  } else if (c.toolPreferences.riskTolerance === "guarded" && hitl.mode === "autonomous") {
    hitl.mode = "delegated";
  }
  if (c.recoveryAndCircuitBreakers.checkpointBeforeMutation) hitl.checkpointBeforeWrite = true;

  const runtimePolicy = [base.runtimePolicy, fragments.length ? "<genome_policy>\n" + fragments.map((d) => "- [" + d.id + "] " + d.text).join("\n") + "\n</genome_policy>" : ""]
    .filter(Boolean)
    .join("\n\n");

  const inspectorSummary = [
    ...base.inspectorSummary,
    { label: "genome", value: genome.id.slice(0, 20) },
    { label: "gen", value: String(genome.generation) },
    { label: "routes", value: String(c.providerRouting.routes.length) },
    { label: "traits", value: String(Object.keys(genome.traits).length) },
  ];

  return {
    ...base,
    sampling,
    reasoning,
    memory,
    hitl,
    directives,
    runtimePolicy,
    inspectorSummary,
    genome: {
      schemaVersion: 1,
      id: genome.id,
      name: genome.name,
      generation: genome.generation,
      parents: [...genome.parents],
      fingerprint: genomeFingerprint(genome),
      attributes,
      cognition: c.cognition,
      thinkingBudget: c.thinkingBudget,
      toolPreferences: c.toolPreferences,
      contextAndCorpus: c.contextAndCorpus,
      verificationPolicy: c.verificationPolicy,
      recoveryAndCircuitBreakers: c.recoveryAndCircuitBreakers,
      providerRouting: c.providerRouting,
      metaMutation: c.metaMutation,
      traits: genome.traits,
      directives: fragments,
    },
  };
}
