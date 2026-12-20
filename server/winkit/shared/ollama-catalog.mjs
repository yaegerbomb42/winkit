/**
 * Ollama model catalog + hardware recommendation + fallback ladder
 * (focus plan lane 3: Ollama lane hardening).
 *
 * One data-driven contract shared by the landing/setup UI, the helper
 * installer, the daemon and the routing engine, so "which local model fits
 * this machine" can never drift between surfaces.
 *
 * Honesty rules baked into the data:
 * - `sizeGB` is the approximate Q4-class download size Ollama reports for the
 *   tag; `minRamGB` / `minVramGB` are conservative planning estimates
 *   (weights + KV cache at a modest context + runtime), not measurements.
 * - `toolCalling` is the family's known native tool support in Ollama
 *   ("native" | "partial" | "none"). It is NOT a reliability score:
 *   reliability is only ever claimed from a measured harness run
 *   (shared/ollama-tool-harness.mjs), and a model earns the "pro" routing
 *   tier only with measured results — parameter count alone never does.
 * - Parameter count is used as a capability *proxy* for ordering within the
 *   local catalog. It is labelled as such everywhere it surfaces.
 */

export const OLLAMA_CATALOG_VERSION = 1;

/** RAM kept free for the OS + Winkit VM when recommending (GB). */
export const DEFAULT_RESERVE_GB = 4;

/**
 * Hardware/reserve/measured inputs arrive from probes, persisted records and
 * harness results, so they are validated against their documented contract
 * before they can move a recommendation or a routing tier:
 * - a non-finite or non-positive GB figure is unknown hardware (0), never an
 *   infinite machine; absurd finite figures clamp to a workstation ceiling
 *   (estimate: 8TB) so copy never claims more than that;
 * - a negative/NaN reserve is invalid and falls back to the default reserve
 *   (an explicit 0 stays honoured) — it must never make an oversized model
 *   "fit" a small machine;
 * - a measured score outside 0..1 (e.g. a percent-shaped 85) or a non-finite
 *   task count is corrupt data and reads as unmeasured: it can neither earn
 *   "pro" nor demote a model.
 */
const MAX_PLAUSIBLE_GB = 8192;
const saneGb = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_PLAUSIBLE_GB) : 0;
};
const saneReserveGb = (v) => {
  if (v == null || v === "") return DEFAULT_RESERVE_GB;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_PLAUSIBLE_GB) : DEFAULT_RESERVE_GB;
};

/**
 * Catalog entries, smallest first. `minRamGB` = total system RAM at which
 * the model runs comfortably on CPU/unified memory (before the Winkit VM
 * reserve); `minVramGB` = VRAM for full GPU offload. `contextWindow` is the
 * model's native window; Ollama's runtime default may be smaller.
 */
export const OLLAMA_CATALOG = [
  { id: "llama3.2:1b", family: "llama", paramsB: 1.2, sizeGB: 1.3, minRamGB: 4, minVramGB: 2, contextWindow: 131072, toolCalling: "native", vision: false, note: "Last-resort fallback; too weak for real agent work." },
  { id: "qwen2.5-coder:3b", family: "qwen-coder", paramsB: 3.1, sizeGB: 1.9, minRamGB: 5, minVramGB: 4, contextWindow: 32768, toolCalling: "native", vision: false, note: "Small coder model for low-RAM machines." },
  { id: "llama3.2:3b", family: "llama", paramsB: 3.2, sizeGB: 2.0, minRamGB: 5, minVramGB: 4, contextWindow: 131072, toolCalling: "native", vision: false, note: "General small model, long context." },
  { id: "qwen3:4b", family: "qwen", paramsB: 4.0, sizeGB: 2.5, minRamGB: 6, minVramGB: 5, contextWindow: 262144, toolCalling: "native", vision: false, note: "Strong small model; grunt/compactor work." },
  { id: "gemma3:4b", family: "gemma", paramsB: 4.3, sizeGB: 3.3, minRamGB: 7, minVramGB: 6, contextWindow: 131072, toolCalling: "none", vision: true, note: "Vision, but no native tool calling — not an agent driver." },
  { id: "qwen2.5-coder:7b", family: "qwen-coder", paramsB: 7.6, sizeGB: 4.7, minRamGB: 12, minVramGB: 8, contextWindow: 32768, toolCalling: "native", vision: false, note: "The 16GB-machine coder pick." },
  { id: "llama3.1:8b", family: "llama", paramsB: 8.0, sizeGB: 4.9, minRamGB: 12, minVramGB: 8, contextWindow: 131072, toolCalling: "native", vision: false, note: "General 8B-class agent model." },
  { id: "qwen3:8b", family: "qwen", paramsB: 8.2, sizeGB: 5.2, minRamGB: 12, minVramGB: 8, contextWindow: 262144, toolCalling: "native", vision: false, note: "8B-class with a very long context window." },
  { id: "mistral-nemo:12b", family: "mistral", paramsB: 12.2, sizeGB: 7.1, minRamGB: 16, minVramGB: 10, contextWindow: 131072, toolCalling: "native", vision: false, note: "Step up from 8B when RAM allows." },
  { id: "qwen2.5-coder:14b", family: "qwen-coder", paramsB: 14.8, sizeGB: 9.0, minRamGB: 20, minVramGB: 12, contextWindow: 32768, toolCalling: "native", vision: false, note: "Serious local coding model for 24GB+ machines." },
  { id: "qwen3:14b", family: "qwen", paramsB: 14.8, sizeGB: 9.3, minRamGB: 20, minVramGB: 12, contextWindow: 262144, toolCalling: "native", vision: false, note: "14B general model, long context." },
  { id: "gpt-oss:20b", family: "gpt-oss", paramsB: 20.9, sizeGB: 14, minRamGB: 20, minVramGB: 16, contextWindow: 131072, toolCalling: "native", vision: false, note: "MoE (3.6B active); fast for its size, MXFP4 weights." },
  { id: "devstral:24b", family: "devstral", paramsB: 23.6, sizeGB: 14, minRamGB: 24, minVramGB: 18, contextWindow: 131072, toolCalling: "native", vision: false, note: "Agentic coding specialist (Mistral)." },
  { id: "qwen3-coder:30b", family: "qwen-coder", paramsB: 30.5, sizeGB: 19, minRamGB: 28, minVramGB: 24, contextWindow: 262144, toolCalling: "native", vision: false, note: "MoE coder (3.3B active); 32GB-class pick for code." },
  { id: "qwen2.5-coder:32b", family: "qwen-coder", paramsB: 32.5, sizeGB: 19, minRamGB: 28, minVramGB: 24, contextWindow: 32768, toolCalling: "native", vision: false, note: "Dense 32B coder; the 32GB-machine class." },
  { id: "qwen3:32b", family: "qwen", paramsB: 32.8, sizeGB: 20, minRamGB: 28, minVramGB: 24, contextWindow: 262144, toolCalling: "native", vision: false, note: "Dense 32B general model, long context." },
  { id: "deepseek-r1:32b", family: "deepseek", paramsB: 32.8, sizeGB: 19, minRamGB: 28, minVramGB: 24, contextWindow: 131072, toolCalling: "partial", vision: false, note: "Reasoning distill; tool calls are inconsistent — verify with the harness." },
  { id: "llama3.3:70b", family: "llama", paramsB: 70.6, sizeGB: 43, minRamGB: 56, minVramGB: 48, contextWindow: 131072, toolCalling: "native", vision: false, note: "64GB+ machines; strongest dense local generalist here." },
  { id: "gpt-oss:120b", family: "gpt-oss", paramsB: 116.8, sizeGB: 65, minRamGB: 80, minVramGB: 80, contextWindow: 131072, toolCalling: "native", vision: false, note: "Workstation-class MoE; needs ~80GB." },
];

const byId = new Map(OLLAMA_CATALOG.map((e) => [e.id, e]));

/**
 * Catalog lookup by Ollama-native id. Exact tag first, then the bare family
 * name resolves to its smallest tag (what `ollama pull qwen3` style defaults
 * approximate). Unknown ids return null — never a guess.
 */
export function catalogEntry(modelId) {
  const id = String(modelId || "").trim().toLowerCase().replace(/^ollama\//, "");
  if (!id) return null;
  if (byId.has(id)) return byId.get(id);
  if (!id.includes(":")) {
    const family = OLLAMA_CATALOG.filter((e) => e.id.startsWith(id + ":"));
    if (family.length) return family[0];
  }
  return null;
}

/** Coarse size class for UI copy ("8B-class"). */
export function sizeClass(entry) {
  const p = entry?.paramsB ?? 0;
  if (p < 2) return "1B-class";
  if (p < 6) return "3–4B-class";
  if (p < 10) return "8B-class";
  if (p < 18) return "14B-class";
  if (p < 28) return "24B-class";
  if (p < 50) return "32B-class";
  if (p < 90) return "70B-class";
  return "120B-class";
}

/* ───────────── hardware fit ───────────── */

/**
 * Hardware profile: { ramGB, vramGB?, unifiedMemory? }.
 * Apple-silicon style unified memory: RAM doubles as VRAM.
 * Returns "gpu" (full offload) | "ram" (fits system RAM) |
 * "partial" (fits RAM, GPU can only hold part — slower) | "too-big".
 */
export function fitLevel(entry, hardware, { reserveGB = DEFAULT_RESERVE_GB } = {}) {
  if (!entry || !hardware) return "too-big";
  const ram = saneGb(hardware.ramGB);
  const vram = hardware.unifiedMemory ? ram : saneGb(hardware.vramGB);
  const ramFits = ram >= entry.minRamGB + saneReserveGb(reserveGB);
  if (vram >= entry.minVramGB && (hardware.unifiedMemory ? ramFits : ram >= 8)) return "gpu";
  if (ramFits) return vram > 0 && vram < entry.minVramGB ? "partial" : "ram";
  return "too-big";
}

const TOOL_RANK = { native: 2, partial: 1, none: 0 };

/** Ordering within the catalog: tool support first, then size proxy, then context. */
function catalogRank(a, b) {
  return TOOL_RANK[b.toolCalling] - TOOL_RANK[a.toolCalling]
    || b.paramsB - a.paramsB
    || b.contextWindow - a.contextWindow
    || a.id.localeCompare(b.id);
}

/**
 * Recommend a model for a hardware profile.
 * Picks the largest tool-capable model that fits (full-GPU fit preferred
 * when a GPU is present), keeps `reserveGB` free for OS + the Winkit VM,
 * and says plainly when nothing agent-capable fits.
 * Returns { primary, alternatives, fit, warnings, copy } — primary is a
 * catalog entry or null; copy is honest user-facing text.
 */
export function recommendOllamaModel(hardware, { reserveGB: reserveInput = DEFAULT_RESERVE_GB, requireTools = true, installed = null } = {}) {
  const reserveGB = saneReserveGb(reserveInput);
  const ram = saneGb(hardware?.ramGB);
  const vram = saneGb(hardware?.vramGB);
  const warnings = [];
  const pool = OLLAMA_CATALOG.filter((e) => !requireTools || e.toolCalling !== "none");
  const fitted = pool
    .map((entry) => ({ entry, fit: fitLevel(entry, hardware, { reserveGB }) }))
    .filter((f) => f.fit !== "too-big");
  if (!fitted.length) {
    return {
      primary: null, alternatives: [], fit: "too-big",
      warnings: [`No agent-capable local model fits ${ram || "?"}GB RAM with ${reserveGB}GB kept free for the system and VM.`],
      copy: "This machine is too small for a local agent model. The free cloud quota lane or a bigger machine will work better.",
    };
  }
  const hasGpu = vram > 0 || !!hardware?.unifiedMemory;
  // Rank by size proxy discounted for how it fits: a model that fully
  // offloads to the GPU beats a somewhat larger one spilling to CPU, but a
  // much larger partial-offload model still wins over a tiny full fit.
  const fitFactor = { gpu: 1, ram: 0.9, partial: 0.45, "too-big": 0 };
  const rankScore = (f) => f.entry.paramsB * fitFactor[f.fit] * (f.entry.toolCalling === "partial" ? 0.8 : 1);
  fitted.sort((a, b) => rankScore(b) - rankScore(a) || catalogRank(a.entry, b.entry));
  // When the biggest fitting model only partially offloads and a smaller
  // full fit won, surface the trade-off instead of hiding it.
  const [top, ...rest] = fitted;
  const biggerPartial = fitted.find((f) => f.fit === "partial" && f.entry.paramsB > top.entry.paramsB);
  if (biggerPartial) {
    warnings.push(`${biggerPartial.entry.id} is larger but only partially fits your GPU memory, so it would run slower; ${top.entry.id} fits fully.`);
  }
  if (top.fit === "partial") warnings.push(`${top.entry.id} only partially fits your GPU memory — expect slower responses.`);
  if (top.fit === "ram" && !hasGpu) warnings.push("No GPU detected: the model runs on CPU, so responses will be slower.");
  if (top.entry.paramsB < 6) warnings.push(`${top.entry.id} is a small model: fine for simple tasks, expect it to struggle with multi-step work.`);
  if (Array.isArray(installed) && installed.length && !installed.includes(top.entry.id)) {
    warnings.push(`${top.entry.id} is not installed yet (about ${top.entry.sizeGB}GB to download).`);
  }
  const alternatives = rest.slice(0, 3).map((f) => ({ ...f.entry, fit: f.fit }));
  return {
    primary: top.entry,
    alternatives,
    fit: top.fit,
    warnings,
    copy: `Recommended: ${top.entry.id} (${sizeClass(top.entry)}, ~${top.entry.sizeGB}GB download) for ${ram}GB RAM`
      + (vram ? ` and ${vram}GB VRAM` : "")
      + `. Keeps ${reserveGB}GB free for your system and the Winkit VM.`,
  };
}

/* ───────────── fallback ladder ───────────── */

/**
 * Ordered step-down ladder from a model: every smaller catalog model,
 * largest first, tool-capable before non-tool at similar size. Unknown
 * models ladder from the whole catalog (their size is unknown, so start
 * at the top and let fit checks trim).
 */
export function fallbackLadder(modelId, { hardware = null, reserveGB = DEFAULT_RESERVE_GB, installed = null } = {}) {
  const current = catalogEntry(modelId);
  let rungs = OLLAMA_CATALOG.filter((e) => !current || e.paramsB < current.paramsB);
  if (hardware) rungs = rungs.filter((e) => fitLevel(e, hardware, { reserveGB }) !== "too-big");
  if (Array.isArray(installed) && installed.length) {
    const have = new Set(installed.map((m) => String(m).toLowerCase()));
    const installedRungs = rungs.filter((e) => have.has(e.id));
    // Prefer not downloading mid-failure; only fall back to downloads when
    // nothing installed can take over.
    if (installedRungs.length) rungs = installedRungs;
  }
  return [...rungs].sort(catalogRank);
}

/** Classify an Ollama failure so the ladder (and the user copy) can react. */
export function classifyOllamaFailure(error) {
  const status = Number(error?.status) || 0;
  const msg = String(error?.message ?? error ?? "").toLowerCase();
  if (/out of memory|requires more (system )?memory|not enough memory|oom|cuda.*memory|memory.*allocation/.test(msg)) return "oom";
  if (status === 404 || /model .*not found|not found, try pulling|no such model/.test(msg)) return "not-found";
  if (/timeout|timed out|aborted|deadline/.test(msg)) return "timeout";
  if (/econnrefused|fetch failed|network|socket|unreachable|connection refused/.test(msg)) return "unreachable";
  if (status >= 500) return "server-error";
  return "unknown";
}

const REASON_COPY = {
  oom: "ran out of memory",
  "not-found": "isn't installed",
  timeout: "stopped responding in time",
  unreachable: "couldn't be reached (is Ollama still running?)",
  "server-error": "hit an error inside Ollama",
  "tool-failures": "kept producing tool calls Winkit couldn't use",
  unknown: "failed",
};

/**
 * Decide the next step after a model failure. Pure: the caller executes.
 * Never retries the same model, never loops (tried set), steps down one
 * rung at a time, and gives up honestly at the bottom of the ladder.
 */
export function planOllamaFallback({ current, reason = "unknown", tried = [], hardware = null, installed = null, reserveGB = DEFAULT_RESERVE_GB } = {}) {
  const triedSet = new Set([...tried, current].map((m) => String(m || "").toLowerCase()));
  const why = Object.hasOwn(REASON_COPY, reason) ? REASON_COPY[reason] : REASON_COPY.unknown;
  if (reason === "unreachable") {
    return { action: "give-up", model: null, reason, message: `Ollama ${why}. Start Ollama and try again — switching models won't help while it's unreachable.` };
  }
  const next = fallbackLadder(current, { hardware, reserveGB, installed })
    .find((e) => !triedSet.has(e.id) && e.toolCalling !== "none");
  if (!next) {
    return { action: "give-up", model: null, reason, message: `${current} ${why}, and there's no smaller tool-capable model left to fall back to on this machine. Freeing memory or using the cloud lane are the remaining options.` };
  }
  const needsDownload = Array.isArray(installed) && installed.length > 0 && !installed.map((m) => String(m).toLowerCase()).includes(next.id);
  return {
    action: "retry-model",
    model: next.id,
    reason,
    needsDownload,
    message: `${current} ${why}, so Winkit is switching to the smaller ${next.id} (${sizeClass(next)}). It should fit, but expect simpler reasoning${needsDownload ? `; it needs a ~${next.sizeGB}GB download first` : ""}.`,
  };
}

/* ───────────── measured capability → routing tier ───────────── */

/** Minimum harness tasks before a measured score may move a tier. */
export const MEASURED_MIN_TASKS = 8;

const validMeasured = (measured) =>
  !!measured && !measured.simulated &&
  Number.isFinite(measured.score) && measured.score >= 0 && measured.score <= 1 &&
  Number.isFinite(measured.tasks) && measured.tasks >= MEASURED_MIN_TASKS;

/**
 * Routing tier ("pro" | "standard" | "grunt" | "compactor" | null) for a
 * catalog model. `measured` is a harness result { score: 0..1, tasks: n }
 * or null. Rules, deliberately conservative:
 * - no native/partial tool calling → null (cannot drive an agent; the
 *   caller may still use it as a compactor explicitly).
 * - "pro" requires measured tool-calling reliability ≥ 0.85 over ≥ 8 tasks
 *   AND a 24B+ model. Size alone never earns pro.
 * - measured score can also demote: a big model that fumbles tool calls
 *   routes as grunt/compactor, not standard.
 */
export function routingTierForOllamaModel(modelId, measured = null) {
  const entry = catalogEntry(modelId);
  if (!entry) return null;
  if (entry.toolCalling === "none") return null;
  const hasMeasured = validMeasured(measured);
  if (hasMeasured) {
    const s = measured.score;
    if (s >= 0.85 && entry.paramsB >= 24 && entry.toolCalling === "native") return "pro";
    if (s >= 0.7 && entry.paramsB >= 12) return "standard";
    if (s >= 0.55) return "grunt";
    return "compactor";
  }
  if (entry.paramsB >= 12) return "standard";
  if (entry.paramsB >= 6) return "grunt";
  return "compactor";
}

/**
 * Capability score 0–100 for the routing engine's tier floors, or null when
 * the model is not in the catalog (caller keeps its existing heuristic).
 * Base is a size proxy; a measured harness score (≥8 tasks) can raise it —
 * that is the only way a local model reaches the pro floor (90).
 */
export function ollamaCapabilityScore(modelId, measured = null) {
  const entry = catalogEntry(modelId);
  if (!entry) return null;
  const p = entry.paramsB;
  let base = p >= 90 ? 88 : p >= 50 ? 85 : p >= 28 ? 78 : p >= 18 ? 72 : p >= 10 ? 65 : p >= 6 ? 55 : p >= 3.5 ? 42 : p >= 2 ? 35 : 25;
  if (entry.toolCalling === "none") base -= 10;
  else if (entry.toolCalling === "partial") base -= 5;
  if (validMeasured(measured)) {
    base = Math.max(base, Math.round(measured.score * 95));
    // Same bar as routingTierForOllamaModel's "pro": measured ≥0.85 on a
    // 24B+ native-tool model meets the routing engine's pro floor (90).
    if (measured.score >= 0.85 && p >= 24 && entry.toolCalling === "native") base = Math.max(base, 90);
  }
  return Math.max(0, Math.min(100, base));
}

/* ── Mirror helper-installer API (union seam, mirror sync 2026-12-18) ──
 * The first fleet's helper installer (scripts/helper.mjs) and first-task
 * landing (src/lib/firstTask.ts) shipped their own 6-model catalog with
 * installer thresholds (minRamGb etc.) before the focus-plan Ollama lane
 * above landed its 19-model catalog. Both are preserved: the helper subset
 * keeps its exact entries/thresholds (install.ps1 drift test pins them),
 * while OLLAMA_CATALOG above is the focus-plan catalog. Coordinator: pick
 * one catalog and delete the other subset + firstTask/helper duplicates. */
export const HELPER_OLLAMA_CATALOG = [
  { id: "qwen2.5-coder:3b", label: "Qwen2.5 Coder 3B", paramsB: 3, downloadGb: 1.9, minRamGb: 6, minVramGb: 4, contextK: 32, toolCalling: "ok", blurb: "Smallest usable agent model; fits almost any machine." },
  { id: "qwen2.5-coder:7b", label: "Qwen2.5 Coder 7B", paramsB: 7, downloadGb: 4.7, minRamGb: 10, minVramGb: 6, contextK: 32, toolCalling: "good", blurb: "Sweet spot for 16GB machines." },
  { id: "llama3.1:8b", label: "Llama 3.1 8B", paramsB: 8, downloadGb: 4.9, minRamGb: 12, minVramGb: 7, contextK: 128, toolCalling: "good", blurb: "General-purpose alternative with a long context window." },
  { id: "qwen2.5-coder:14b", label: "Qwen2.5 Coder 14B", paramsB: 14, downloadGb: 9.0, minRamGb: 18, minVramGb: 11, contextK: 32, toolCalling: "good", blurb: "Noticeably stronger coding agent for 24GB+ machines." },
  { id: "qwen2.5-coder:32b", label: "Qwen2.5 Coder 32B", paramsB: 32, downloadGb: 19.0, minRamGb: 32, minVramGb: 22, contextK: 32, toolCalling: "good", blurb: "Best local coding quality in the catalog; wants 32GB+ RAM or a 24GB GPU." },
  { id: "llama3.3:70b", label: "Llama 3.3 70B", paramsB: 70, downloadGb: 43.0, minRamGb: 64, minVramGb: 44, contextK: 128, toolCalling: "good", blurb: "Workstation-class; only when the hardware truly fits it." },
];

export function catalogModel(id) {
  const helper = HELPER_OLLAMA_CATALOG.find((m) => m.id === id);
  if (helper) return helper;
  const entry = catalogEntry(id);
  if (!entry) return null;
  return {
    id: entry.id, label: entry.id, paramsB: entry.paramsB,
    downloadGb: entry.sizeGB, minRamGb: entry.minRamGB, minVramGb: entry.minVramGB,
    contextK: Math.round(entry.contextWindow / 1024),
    toolCalling: entry.toolCalling === "native" ? "good" : entry.toolCalling === "partial" ? "ok" : "weak",
    blurb: entry.note,
  };
}

const numGb = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** Helper-installer recommendation over HELPER_OLLAMA_CATALOG (see seam note). */
export function recommendModel(input = {}) {
  const ramGb = numGb(input.ramGb);
  const vramGb = numGb(input.vramGb);
  const diskFreeGb = numGb(input.diskFreeGb);
  const unified = !!input.unifiedMemory;
  const onGpu = vramGb > 0 && !unified;
  const budgetGb = onGpu ? vramGb : ramGb * 0.8;
  const warnings = [];
  if (!ramGb && !vramGb) warnings.push("hardware memory could not be detected; recommending the smallest catalog model");

  const fitsMemory = (m) => (onGpu ? m.minVramGb <= budgetGb : m.minRamGb <= Math.max(ramGb, budgetGb));
  const fitsDisk = (m) => !diskFreeGb || m.downloadGb + 5 <= diskFreeGb;
  const sorted = [...HELPER_OLLAMA_CATALOG].sort((a, b) => b.paramsB - a.paramsB);
  const fitting = sorted.filter((m) => fitsMemory(m) && fitsDisk(m));
  const top = fitting[0] || null;
  const pick = top && (fitting.find((m) => m.id.includes("coder") && m.paramsB >= top.paramsB * 0.5) || top);

  if (!pick) {
    const smallest = [...HELPER_OLLAMA_CATALOG].sort((a, b) => a.paramsB - b.paramsB)[0];
    if (diskFreeGb && !fitsDisk(smallest)) warnings.push(`only ${diskFreeGb.toFixed(0)}GB disk free; even ${smallest.id} (${smallest.downloadGb}GB) may not fit`);
    if (ramGb && ramGb < smallest.minRamGb) warnings.push(`${ramGb.toFixed(0)}GB RAM is below the ${smallest.minRamGb}GB floor for ${smallest.id}; expect slow or failing runs — bring your own key instead — this machine is below the local-model floor`);
    return { model: smallest, fits: false, alternates: [], budgetGb, onGpu, warnings, reason: "no catalog model fits this hardware; smallest model shown, not recommended" };
  }
  const alternates = fitting.filter((m) => m.id !== pick.id && m.paramsB < pick.paramsB).slice(0, 2);
  const reason = onGpu
    ? `${vramGb.toFixed(0)}GB VRAM fits ${pick.label} (${pick.downloadGb}GB download)`
    : `${ramGb.toFixed(0)}GB RAM${unified ? " (unified)" : ""} fits ${pick.label} (${pick.downloadGb}GB download)`;
  return { model: pick, fits: true, alternates, budgetGb, onGpu, warnings, reason };
}

/** VM size presets, constrained by detected hardware (helper installer). */
export const VM_PRESETS = [
  { id: "small", label: "Small", cpus: 2, memGb: 4, diskGb: 20 },
  { id: "medium", label: "Medium", cpus: 4, memGb: 8, diskGb: 40 },
  { id: "large", label: "Large", cpus: 6, memGb: 12, diskGb: 60 },
];

export function recommendVmSize(input = {}) {
  const ramGb = numGb(input.ramGb);
  const cpus = numGb(input.cpuCores);
  const diskFreeGb = numGb(input.diskFreeGb);
  const fits = (p) =>
    (!cpus || p.cpus <= Math.max(2, Math.floor(cpus / 2))) &&
    (!ramGb || p.memGb <= Math.max(4, ramGb / 2)) &&
    (!diskFreeGb || p.diskGb <= diskFreeGb / 2);
  const options = VM_PRESETS.map((p) => ({ ...p, fits: fits(p) }));
  const pick = [...options].reverse().find((p) => p.fits) || { ...VM_PRESETS[0], fits: false };
  return { preset: pick, options };
}
