/**
 * Universal model capability descriptor (Astra Worker 05, docs/notes/10).
 *
 * One contract shared by daemon gateway, browser router and profile storage so
 * vision/tool/context decisions can never drift between surfaces.
 *
 * Precedence per field: verified metadata > provider-reported metadata >
 * versioned known-model registry > conservative fallback (text-only, no native
 * computer-use, no assumed tool calling). An explicit `false` in verified or
 * reported metadata always wins over a registry guess — a provider saying
 * "no vision" must never receive an image because the name looked vision-y.
 */

export const CAPABILITY_SOURCES = ["verified", "reported", "registry", "unknown"];

/** Families that accept image input (registry hints; metadata overrides). */
export const VISION_HINTS = [/gemini/i, /gemma-3/i, /gpt-4o/i, /gpt-4\.1/i, /gpt-4-turbo/i, /gpt-5/i, /gpt-6/i, /(^|\/)o[34]/i, /claude/i, /vision/i, /llava/i, /pixtral/i, /qwen.*vl/i, /grok-(2|4)/i, /grok.*vision/i, /mistral-small-(3|latest)/i, /mistral-(medium|large)-(3|latest)/i, /molmo/i, /internvl/i, /nano-banana/i];
/** Families that never accept image input, even when a vision hint matches. */
export const TEXT_ONLY_HINTS = [/mercury/i, /deepseek(?!.*vl)/i, /qwen(?!.*vl)/i, /codestral/i, /devstral/i, /gpt-oss/i, /whisper/i, /orpheus/i, /prompt-guard/i, /embed/i, /transcribe/i, /(^|\/)llama-3\.[0-3]/i, /llama-3\.3/i, /command-(r|a)(?!.*vision)/i, /grok-code/i, /grok-3(?!.*vision)/i];
/** Models with native computer-use action training (registry only). */
const NATIVE_CU_HINTS = [/claude-(opus|sonnet)-4/i, /claude-3-7/i, /computer-use/i, /gpt-5/i, /(^|\/)o[34]/i];
/** Families with reliable function calling (registry only; unknown stays false). */
const TOOL_HINTS = [/claude/i, /gpt-/i, /(^|\/)o[134]/i, /gemini/i, /gemma-3/i, /qwen/i, /deepseek/i, /mistral/i, /llama-[34]/i, /grok/i, /command/i, /mercury/i];
/** Conservative known context windows by family (tokens). */
const CONTEXT_WINDOWS = [
  [/claude/i, 200_000], [/gemini/i, 1_000_000], [/gpt-5/i, 400_000],
  [/(^|\/)o[134](-|$)/i, 200_000], [/gpt-4o|gpt-4\.1/i, 128_000],
  [/deepseek/i, 128_000], [/qwen/i, 128_000], [/mistral|mixtral|codestral|devstral/i, 128_000],
  [/grok-4/i, 256_000], [/grok/i, 128_000], [/llama-4/i, 1_000_000], [/llama-3/i, 128_000],
];

export function registryVision(model) {
  const m = String(model || "");
  if (!m) return false;
  if (TEXT_ONLY_HINTS.some((re) => re.test(m)) && !/vision|\bvl\b|-vl/i.test(m)) return false;
  return VISION_HINTS.some((re) => re.test(m));
}

/** True when the registry knows this family at all (vision or text-only). */
function registryKnows(model) {
  const m = String(model || "");
  return !!m && (VISION_HINTS.some((re) => re.test(m)) || TEXT_ONLY_HINTS.some((re) => re.test(m)) || TOOL_HINTS.some((re) => re.test(m)));
}

export function registryContextWindow(model) {
  const m = String(model || "");
  if (!m) return null;
  for (const [re, tokens] of CONTEXT_WINDOWS) if (re.test(m)) return tokens;
  return null;
}

const boolOrNull = (v) => (typeof v === "boolean" ? v : null);
const windowOrNull = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

/** Sanitizes untrusted capability metadata; returns null when nothing usable. */
export function normalizeCapabilityMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  for (const k of ["vision", "nativeComputerUse", "toolCalling", "structuredOutput"]) {
    const v = boolOrNull(raw[k]);
    if (v !== null) out[k] = v;
  }
  const win = windowOrNull(raw.contextWindow);
  if (win !== null) out.contextWindow = win;
  return Object.keys(out).length ? out : null;
}

/**
 * Resolves the descriptor for the FINAL normalized model id.
 * `verified`/`reported` are capability metadata objects (any subset of fields).
 * Source = highest-precedence layer that contributed any field.
 */
export function resolveModelCapabilities({ model = "", verified = null, reported = null } = {}) {
  const v = normalizeCapabilityMeta(verified);
  const r = normalizeCapabilityMeta(reported);
  const m = String(model || "");
  const registry = m ? {
    vision: registryVision(m),
    nativeComputerUse: NATIVE_CU_HINTS.some((re) => re.test(m)) && registryVision(m),
    toolCalling: TOOL_HINTS.some((re) => re.test(m)),
    structuredOutput: TOOL_HINTS.some((re) => re.test(m)),
    contextWindow: registryContextWindow(m),
  } : null;
  const known = registryKnows(m);
  const pick = (field, fallback) => {
    if (v && field in v) return { value: v[field], source: "verified" };
    if (r && field in r) return { value: r[field], source: "reported" };
    if (registry && known && registry[field] !== null && registry[field] !== undefined) return { value: registry[field], source: "registry" };
    return { value: fallback, source: "unknown" };
  };
  const fields = {
    vision: pick("vision", false),
    nativeComputerUse: pick("nativeComputerUse", false),
    toolCalling: pick("toolCalling", false),
    structuredOutput: pick("structuredOutput", false),
    contextWindow: pick("contextWindow", null),
  };
  // Native computer-use without vision is incoherent; vision denial cascades.
  if (!fields.vision.value) fields.nativeComputerUse = { value: false, source: fields.nativeComputerUse.source };
  const rank = { verified: 0, reported: 1, registry: 2, unknown: 3 };
  const source = Object.values(fields).map((f) => f.source).sort((a, b) => rank[a] - rank[b])[0];
  return {
    vision: fields.vision.value,
    nativeComputerUse: fields.nativeComputerUse.value,
    toolCalling: fields.toolCalling.value,
    structuredOutput: fields.structuredOutput.value,
    contextWindow: fields.contextWindow.value,
    source,
  };
}

/** Perception tier for the verified computer-use runtime (W03/W04 machinery). */
export function perceptionTier(caps) {
  if (caps && caps.nativeComputerUse && caps.vision) return "vision-native";
  if (caps && caps.vision) return "vision-general";
  return "text-only";
}

/* ───────────── constrained desktop decision adapter (non-function-calling) ───────────── */

export const DESKTOP_DECISION_KINDS = ["observe", "verified_action", "ask_human", "finish"];

/**
 * Parses exactly one JSON decision object. Prose is never an action: anything
 * that is not a single JSON object with a known kind is rejected so the caller
 * can spend its one correction attempt, then report explicit unsupported.
 */
export function parseDesktopDecision(text) {
  const raw = String(text || "").trim();
  if (!raw.startsWith("{") || !raw.endsWith("}")) return { ok: false, error: "decision must be exactly one JSON object" };
  let j;
  try { j = JSON.parse(raw); } catch { return { ok: false, error: "decision is not valid JSON" }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false, error: "decision must be an object" };
  if (!DESKTOP_DECISION_KINDS.includes(j.kind)) return { ok: false, error: "unknown decision kind: " + String(j.kind) };
  if (j.kind === "verified_action") {
    if (!j.step || typeof j.step !== "object") return { ok: false, error: "verified_action requires a step object" };
    if (j.step.version !== 1 || !j.step.action || typeof j.step.action !== "object") return { ok: false, error: "step must be a version:1 verified step with an action" };
    if (!Array.isArray(j.step.expect)) return { ok: false, error: "step.expect must be an array" };
  }
  if (j.kind === "ask_human" && typeof j.question !== "string") return { ok: false, error: "ask_human requires a question string" };
  if (j.kind === "finish" && j.summary !== undefined && typeof j.summary !== "string") return { ok: false, error: "finish.summary must be a string" };
  return { ok: true, decision: j };
}

/** Translates a validated decision into the existing tool-call lifecycle shape. */
export function decisionToToolCall(decision, id) {
  const toolUseId = id || "toolu_decision";
  switch (decision.kind) {
    case "observe": return { type: "tool_use", id: toolUseId, name: "computer_observe", input: { include_image: false } };
    case "verified_action": return { type: "tool_use", id: toolUseId, name: "computer_act", input: { ...decision.step } };
    case "ask_human": return { type: "tool_use", id: toolUseId, name: "ask_human", input: { question: decision.question } };
    case "finish": return { type: "text", text: decision.summary || "Done." };
    default: return null;
  }
}

/**
 * Runs the constrained adapter: one model turn, at most one correction turn.
 * `ask(prompt)` returns model text. Never executes prose; second malformed
 * output yields an explicit unsupported outcome.
 */
export async function runDesktopDecisionAdapter({ ask, sceneText = "", goal = "" }) {
  const contract = "Reply with exactly one JSON object, no prose: {\"kind\":\"observe\"} | {\"kind\":\"verified_action\",\"step\":{...}} | {\"kind\":\"ask_human\",\"question\":\"...\"} | {\"kind\":\"finish\",\"summary\":\"...\"}.";
  const first = parseDesktopDecision(await ask([goal, sceneText, contract].filter(Boolean).join("\n\n")));
  if (first.ok) return { ok: true, decision: first.decision, corrections: 0 };
  const second = parseDesktopDecision(await ask("Your previous reply was invalid (" + first.error + "). " + contract));
  if (second.ok) return { ok: true, decision: second.decision, corrections: 1 };
  return { ok: false, unsupported: true, error: second.error, corrections: 1 };
}
