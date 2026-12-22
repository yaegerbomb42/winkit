/**
 * Hardware tiers, local-model catalog and VM sizing (focus plan lane 1).
 *
 * Pure and dependency-free so every surface can share one answer to
 * "what model and VM size fit this machine?": the helper installer
 * (scripts/lib/helper.mjs), the landing/size-picker UI, and the Ollama
 * lane. Detection (probing the OS) lives in the installer; this module
 * only parses probe output and makes decisions from a hardware profile:
 *
 *   { platform, arch, cpuModel, cores, ramGb, diskFreeGb,
 *     gpu: { vendor, model, vramGb, unified } | null }
 *
 * Model sizes are approximate Q4_K_M download / resident sizes from the
 * Ollama library. Tool-calling reliability is NOT claimed here — that is
 * measured by the Ollama-lane work; catalog entries only note that the
 * family advertises tool support in Ollama.
 */

export const OLLAMA_DEFAULT_HOST = "http://127.0.0.1:11434";

/**
 * ONE catalog source (integration seam): shared/ollama-catalog.mjs owns
 * model identity, params, download size and the RAM/VRAM a model needs.
 * This helper tier table is a DERIVED view — the short list the installer
 * auto-pulls, one pick per RAM tier — never a second set of numbers:
 *   downloadGb = entry.sizeGB, paramsB = entry.paramsB,
 *   minRamGb   = entry.minRamGB + DEFAULT_RESERVE_GB (OS + VM reserve),
 * so "fits 16 GB" means the same thing in the helper, the landing size
 * picker and the Ollama lane. Only label/tier/runtimeGb/note are local:
 * runtimeGb is the resident estimate the VM sizer reserves against.
 * tests/focus-integration.test.mjs pins the derivation.
 */
import { DEFAULT_RESERVE_GB, catalogEntry } from "./ollama-catalog.mjs";

const HELPER_TIERS = [
  { id: "llama3.2:3b", label: "Llama 3.2 3B", tier: "starter", runtimeGb: 2.6, note: "Runs almost anywhere; agent quality is limited at this size." },
  { id: "qwen3:4b", label: "Qwen3 4B", tier: "small", runtimeGb: 3.4, note: "The 12 GB pick: native tool calling with room for a small VM." },
  { id: "qwen3:8b", label: "Qwen3 8B", tier: "standard", runtimeGb: 6.2, note: "The 16 GB default: solid tool calling, leaves room for a medium VM." },
  { id: "qwen3:14b", label: "Qwen3 14B", tier: "large", runtimeGb: 10.6, note: "Noticeably stronger planning on 24 GB machines." },
  { id: "qwen3:32b", label: "Qwen3 32B", tier: "xl", runtimeGb: 22, note: "The 32 GB+ pick. On unified/CPU memory the VM stays small while it runs." },
];

export const MODEL_CATALOG = HELPER_TIERS.map((t) => {
  const e = catalogEntry(t.id);
  if (!e) throw new Error(`helper tier ${t.id} is not in shared/ollama-catalog.mjs`);
  return { ...t, paramsB: e.paramsB, downloadGb: e.sizeGB, minRamGb: e.minRamGB + DEFAULT_RESERVE_GB };
});

export function catalogModel(id) {
  return MODEL_CATALOG.find((m) => m.id === id) || null;
}

/** VM size presets. Mirrors VM_PRESETS in src/lib/settings.ts /
 * public/winkit.mjs (light/recommended/heavy) under the size-picker
 * names small/medium/large; the daemon's clampCompute remains the final
 * authority when the VM actually starts. */
export const VM_SIZES = {
  small: { id: "small", preset: "light", label: "Small", cpus: 2, memGb: 2, diskGb: 10 },
  medium: { id: "medium", preset: "recommended", label: "Medium", cpus: 4, memGb: 4, diskGb: 20 },
  large: { id: "large", preset: "heavy", label: "Large", cpus: 6, memGb: 8, diskGb: 40 },
};
export const VM_SIZE_IDS = Object.keys(VM_SIZES);

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Normalize an untrusted/partial hardware profile into a safe shape. */
export function normalizeHardware(raw = {}) {
  const gpu = raw && typeof raw.gpu === "object" && raw.gpu ? raw.gpu : null;
  return {
    platform: String(raw.platform || "unknown"),
    arch: String(raw.arch || "unknown"),
    cpuModel: String(raw.cpuModel || ""),
    cores: Math.max(1, Math.floor(num(raw.cores)) || 1),
    ramGb: Math.round(num(raw.ramGb) * 10) / 10,
    diskFreeGb: raw.diskFreeGb == null ? null : Math.round(num(raw.diskFreeGb) * 10) / 10,
    gpu: gpu
      ? {
          vendor: String(gpu.vendor || "unknown"),
          model: String(gpu.model || ""),
          vramGb: Math.round(num(gpu.vramGb) * 10) / 10,
          unified: !!gpu.unified,
        }
      : null,
  };
}

function tierForMemory(gb) {
  let pick = MODEL_CATALOG[0];
  for (const m of MODEL_CATALOG) if (gb >= m.minRamGb) pick = m;
  return pick;
}

/**
 * Pick the recommended model for a hardware profile.
 * Discrete VRAM can raise the tier (the model lives on the GPU and RAM
 * stays free for the VM); unified memory (Apple Silicon) is just RAM.
 * A small discrete GPU does not cap the tier — Ollama offloads what fits
 * and runs the rest on CPU — but the reason says so honestly.
 */
export function recommendModel(rawHw) {
  const hw = normalizeHardware(rawHw);
  const byRam = tierForMemory(hw.ramGb);
  let model = byRam;
  let basis = "ram";
  const vram = hw.gpu && !hw.gpu.unified ? hw.gpu.vramGb : 0;
  if (vram > 0) {
    const byVram = tierForMemory(vram + 8); // VRAM tier table is RAM-based; a GPU-only fit needs less headroom
    if (byVram.runtimeGb + 1 <= vram && byVram.paramsB > byRam.paramsB) model = byVram;
    // Whether VRAM raised the tier or merely hosts it, a model that fits
    // on the GPU does not reserve system RAM (VM sizing depends on this).
    if (model.runtimeGb + 1 <= vram) basis = "vram";
  }
  const warnings = [];
  if (hw.ramGb > 0 && hw.ramGb < 8) warnings.push(`Only ${hw.ramGb} GB RAM: below the 8 GB recommended minimum. The smallest model is picked, but expect slow, limited agent work — or bring your own API key instead.`);
  if (vram > 0 && basis === "ram" && model.runtimeGb > vram) warnings.push(`The model (~${model.runtimeGb} GB resident) is larger than your ${vram} GB VRAM, so part of it will run on CPU. Pick a smaller model with --model for full GPU speed.`);
  if (hw.diskFreeGb != null && hw.diskFreeGb < model.downloadGb + 5) warnings.push(`Only ${hw.diskFreeGb} GB disk free; the model download alone is ~${model.downloadGb} GB. Free up space or pick a smaller model.`);
  const reason =
    basis === "vram"
      ? `${model.label} fits your ${vram} GB VRAM, leaving ${hw.ramGb} GB RAM for the VM and OS.`
      : `${model.label} is the largest catalog model that fits ${hw.ramGb} GB RAM alongside the OS and VM.`;
  return { model, basis, reason, warnings, hardware: hw };
}

/**
 * Fit a VM size to the machine after reserving memory for the OS and,
 * when the model shares system RAM (CPU or unified), for the model.
 * `requested` is "auto" | "small" | "medium" | "large"; a requested size
 * that does not fit is scaled down, never silently honored.
 */
export function fitVmSize(rawHw, { requested = "auto", model = null, modelOnGpu = false } = {}) {
  const hw = normalizeHardware(rawHw);
  const osReserveGb = hw.platform === "darwin" ? 4 : 3;
  const modelReserveGb = model && !modelOnGpu ? num(model.runtimeGb) : 0;
  const memBudget = Math.max(1, Math.floor((hw.ramGb - osReserveGb - modelReserveGb) * 2) / 2);
  const cpuBudget = Math.max(1, hw.cores >= 4 ? hw.cores - 2 : hw.cores);
  const diskBudget = hw.diskFreeGb == null ? Infinity : Math.max(5, Math.floor(hw.diskFreeGb * 0.5));

  const fits = (s) => s.memGb <= memBudget && s.cpus <= cpuBudget && s.diskGb <= diskBudget;
  let chosen;
  if (requested !== "auto" && VM_SIZES[requested]) {
    chosen = VM_SIZES[requested];
  } else {
    chosen = [...VM_SIZE_IDS].reverse().map((id) => VM_SIZES[id]).find(fits) || VM_SIZES.small;
  }
  const scaled = !fits(chosen);
  const size = {
    id: chosen.id,
    preset: chosen.preset,
    label: chosen.label,
    cpus: Math.max(1, Math.min(chosen.cpus, cpuBudget)),
    memGb: Math.max(1, Math.min(chosen.memGb, memBudget)),
    diskGb: Math.max(5, Math.min(chosen.diskGb, diskBudget === Infinity ? chosen.diskGb : diskBudget)),
    scaled,
  };
  const reason = scaled
    ? `${chosen.label} scaled to ${size.cpus} vCPU / ${size.memGb} GB to fit ${hw.ramGb} GB RAM${modelReserveGb ? ` with ~${modelReserveGb} GB reserved for the model` : ""} and the OS.`
    : `${chosen.label}: ${size.cpus} vCPU / ${size.memGb} GB RAM / ${size.diskGb} GB disk fits ${hw.ramGb} GB RAM${modelReserveGb ? ` with ~${modelReserveGb} GB reserved for the model` : ""}.`;
  return { size, reason, memBudgetGb: memBudget, cpuBudget };
}

/** One-call setup recommendation shared by installer and size picker. */
export function recommendSetup(rawHw, { vmSize = "auto", modelId = null } = {}) {
  const hw = normalizeHardware(rawHw);
  const rec = recommendModel(hw);
  // An explicit --model outside the catalog is honored as a custom model
  // (unknown size/runtime) instead of silently falling back to the pick.
  const model = (modelId && catalogModel(modelId))
    || (modelId ? { id: String(modelId), label: String(modelId), tier: "custom", runtimeGb: 0, downloadGb: null, paramsB: null, minRamGb: 0 } : rec.model);
  const custom = !!modelId && model.id !== rec.model.id;
  const modelOnGpu = !custom && rec.basis === "vram";
  const vm = vmSize === "none" ? null : fitVmSize(hw, { requested: vmSize, model, modelOnGpu });
  return {
    hardware: hw,
    model,
    modelBasis: custom ? "custom" : rec.basis,
    modelReason: custom ? `${model.label} chosen explicitly (--model).` : rec.reason,
    warnings: rec.warnings,
    vm: vm ? vm.size : null,
    vmReason: vm ? vm.reason : "VM skipped (--no-vm); the agent runs headless until you start one from the web app.",
  };
}

/* ───────────── probe-output parsers (fixtures in tests) ───────────── */

/** `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` */
export function parseNvidiaSmi(text) {
  const line = String(text || "").split("\n").map((s) => s.trim()).filter(Boolean)[0];
  if (!line) return null;
  const m = line.match(/^(.+?),\s*(\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  return { vendor: "nvidia", model: m[1].trim(), vramGb: Math.round((Number(m[2]) / 1024) * 10) / 10, unified: false };
}

/** `system_profiler SPDisplaysDataType -json` (macOS). Apple Silicon GPUs
 * share system RAM: vramGb is reported as 0 with unified=true and the
 * caller fills in RAM. Discrete Mac GPUs report spdisplays_vram. */
export function parseSystemProfilerDisplays(jsonText) {
  let data;
  try { data = typeof jsonText === "string" ? JSON.parse(jsonText) : jsonText; } catch { return null; }
  const entries = data && Array.isArray(data.SPDisplaysDataType) ? data.SPDisplaysDataType : [];
  if (!entries.length) return null;
  const e = entries[0];
  const model = String(e.sppci_model || e._name || "");
  const vramRaw = String(e.spdisplays_vram || e.spdisplays_vram_shared || "");
  const vramMatch = vramRaw.match(/([\d.]+)\s*(GB|MB)/i);
  const isApple = /apple/i.test(model) || String(e.sppci_vendor || "").includes("Apple");
  if (isApple && !e.spdisplays_vram) return { vendor: "apple", model, vramGb: 0, unified: true };
  const vramGb = vramMatch ? Number(vramMatch[1]) * (/mb/i.test(vramMatch[2]) ? 1 / 1024 : 1) : 0;
  const vendor = /amd|radeon/i.test(model) ? "amd" : /nvidia|geforce/i.test(model) ? "nvidia" : /intel/i.test(model) ? "intel" : "unknown";
  return { vendor, model, vramGb: Math.round(vramGb * 10) / 10, unified: false };
}

/** `lspci` lines (Linux fallback when nvidia-smi/ROCm probes miss). */
export function parseLspciGpu(text) {
  for (const line of String(text || "").split("\n")) {
    if (!/VGA compatible controller|3D controller|Display controller/i.test(line)) continue;
    const model = line.replace(/^[^:]*:\s*/, "").replace(/^(VGA compatible controller|3D controller|Display controller):\s*/i, "").trim();
    const vendor = /nvidia/i.test(model) ? "nvidia" : /amd|ati|radeon/i.test(model) ? "amd" : /intel/i.test(model) ? "intel" : "unknown";
    return { vendor, model, vramGb: 0, unified: false };
  }
  return null;
}

/** `/proc/meminfo` MemTotal (kB) → GB. */
export function parseMeminfoGb(text) {
  const m = String(text || "").match(/^MemTotal:\s*(\d+)\s*kB/m);
  return m ? Math.round((Number(m[1]) / 1024 / 1024) * 10) / 10 : 0;
}
