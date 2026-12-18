/**
 * Ollama model catalog + hardware-matched recommendation (P0 helper installer).
 *
 * ONE source of truth shared by the helper installer (scripts/helper.mjs),
 * the web app (import from shared/, same pattern as model-capabilities.mjs)
 * and the Windows script (which mirrors only the RAM thresholds; a test
 * asserts they cannot drift). If the web size/model picker and the installer
 * ever disagree, this file is the bug.
 *
 * Honesty: sizes are Ollama library download sizes (Q4_K_M class) and the
 * RAM/VRAM floors are conservative planning numbers, NOT measured
 * tool-calling reliability. `toolCalling` is a catalog estimate from the
 * model family's function-calling support; measured per-model reliability
 * is the Ollama-lane hardening task and must replace these estimates.
 */

export const OLLAMA_CATALOG = [
  { id: "qwen2.5-coder:3b", label: "Qwen2.5 Coder 3B", paramsB: 3, downloadGb: 1.9, minRamGb: 6, minVramGb: 4, contextK: 32, toolCalling: "ok", blurb: "Smallest usable agent model; fits almost any machine." },
  { id: "qwen2.5-coder:7b", label: "Qwen2.5 Coder 7B", paramsB: 7, downloadGb: 4.7, minRamGb: 10, minVramGb: 6, contextK: 32, toolCalling: "good", blurb: "Sweet spot for 16GB machines." },
  { id: "llama3.1:8b", label: "Llama 3.1 8B", paramsB: 8, downloadGb: 4.9, minRamGb: 12, minVramGb: 7, contextK: 128, toolCalling: "good", blurb: "General-purpose alternative with a long context window." },
  { id: "qwen2.5-coder:14b", label: "Qwen2.5 Coder 14B", paramsB: 14, downloadGb: 9.0, minRamGb: 18, minVramGb: 11, contextK: 32, toolCalling: "good", blurb: "Noticeably stronger coding agent for 24GB+ machines." },
  { id: "qwen2.5-coder:32b", label: "Qwen2.5 Coder 32B", paramsB: 32, downloadGb: 19.0, minRamGb: 32, minVramGb: 22, contextK: 32, toolCalling: "good", blurb: "Best local coding quality in the catalog; wants 32GB+ RAM or a 24GB GPU." },
  { id: "llama3.3:70b", label: "Llama 3.3 70B", paramsB: 70, downloadGb: 43.0, minRamGb: 64, minVramGb: 44, contextK: 128, toolCalling: "good", blurb: "Workstation-class; only when the hardware truly fits it." },
];

export function catalogModel(id) {
  return OLLAMA_CATALOG.find((m) => m.id === id) || null;
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/**
 * Recommend a model for detected hardware.
 * input: { ramGb, vramGb, unifiedMemory, diskFreeGb }
 * A discrete GPU runs the model from VRAM; unified memory (Apple silicon)
 * and CPU-only machines run it from RAM, where we budget 80% of RAM so the
 * OS, browser and VM keep headroom. Disk must hold the download plus 5GB
 * of working room. Returns the largest fitting model, the next-smaller
 * alternates, and honest warnings when nothing truly fits.
 */
export function recommendModel(input = {}) {
  const ramGb = num(input.ramGb);
  const vramGb = num(input.vramGb);
  const diskFreeGb = num(input.diskFreeGb);
  const unified = !!input.unifiedMemory;
  const onGpu = vramGb > 0 && !unified;
  const budgetGb = onGpu ? vramGb : ramGb * 0.8;
  const warnings = [];
  if (!ramGb && !vramGb) warnings.push("hardware memory could not be detected; recommending the smallest catalog model");

  const fitsMemory = (m) => (onGpu ? m.minVramGb <= budgetGb : m.minRamGb <= Math.max(ramGb, budgetGb));
  const fitsDisk = (m) => !diskFreeGb || m.downloadGb + 5 <= diskFreeGb;
  const sorted = [...OLLAMA_CATALOG].sort((a, b) => b.paramsB - a.paramsB);
  const fitting = sorted.filter((m) => fitsMemory(m) && fitsDisk(m));
  // Largest fitting model wins; the coder family (agent default) only
  // breaks ties within the same size class, never overrides a bigger model.
  const top = fitting[0] || null;
  const pick = top && (fitting.find((m) => m.id.includes("coder") && m.paramsB >= top.paramsB * 0.5) || top);

  if (!pick) {
    const smallest = [...OLLAMA_CATALOG].sort((a, b) => a.paramsB - b.paramsB)[0];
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

/** VM size presets, constrained by detected hardware (plan: honest "what fits"). */
export const VM_PRESETS = [
  { id: "small", label: "Small", cpus: 2, memGb: 4, diskGb: 20 },
  { id: "medium", label: "Medium", cpus: 4, memGb: 8, diskGb: 40 },
  { id: "large", label: "Large", cpus: 6, memGb: 12, diskGb: 60 },
];

/**
 * Largest VM preset that leaves the host usable: at most half the CPUs,
 * at most half of RAM (the model + OS need the rest), disk within half the
 * free space. Falls back to small with fits:false on tiny machines.
 */
export function recommendVmSize(input = {}) {
  const ramGb = num(input.ramGb);
  const cpus = num(input.cpuCores);
  const diskFreeGb = num(input.diskFreeGb);
  const fits = (p) =>
    (!cpus || p.cpus <= Math.max(2, Math.floor(cpus / 2))) &&
    (!ramGb || p.memGb <= Math.max(4, ramGb / 2)) &&
    (!diskFreeGb || p.diskGb <= diskFreeGb / 2);
  const options = VM_PRESETS.map((p) => ({ ...p, fits: fits(p) }));
  const pick = [...options].reverse().find((p) => p.fits) || { ...VM_PRESETS[0], fits: false };
  return { preset: pick, options };
}
