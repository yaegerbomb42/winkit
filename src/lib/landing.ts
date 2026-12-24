/**
 * Landing → first task (focus plan lane 2): pure logic for the first-run flow.
 *
 * Two model lanes only — local Ollama (recommended) or bring-your-own key.
 * No cloud quota, no paid upsell, no ads. Hardware comes from, in order:
 * a helper-reported profile (daemon state.helper from <prefix>/helper.json,
 * cached to localStorage `winkit.helperProfile.v1` for hosted pages), the
 * paired daemon's own host report, or a manual pick. Nothing here invents a detection result:
 * unknown hardware stays unknown and the copy says so.
 */

import { VM_PRESETS, fitVmPreset, type VmPreset, type VmPresetId } from "./settings";

export const HELPER_PROFILE_KEY = "winkit.helperProfile.v1";

export type ModelLane = "ollama" | "byo-key";

export const EXAMPLE_TASKS: { id: string; label: string; prompt: string }[] = [
  {
    id: "organize-files",
    label: "Organize these files",
    prompt:
      "Organize the files in this workspace into a sensible folder structure. Show me the plan first, then do it, and finish with a short summary of what moved where.",
  },
  {
    id: "landing-page",
    label: "Build me a landing page",
    prompt:
      "Build a polished single-file landing page at site/index.html with inline CSS/JS, serve the workspace, and open it in the live preview so I can see it immediately.",
  },
  {
    id: "research-brief",
    label: "Research a topic and write a brief",
    prompt:
      "Research a topic I care about and write a concise brief with sources to brief.md. Start by asking me nothing — pick a useful default topic from the workspace if one is obvious, otherwise research the current state of local LLMs.",
  },
];

/* ───────────────────────── hardware profile ───────────────────────── */

export type HardwareSource = "helper" | "daemon" | "manual" | "unknown";

export type HardwareProfile = {
  source: HardwareSource;
  platform: string;
  cores: number | null;
  ramGb: number | null;
  diskFreeGb: number | null;
  gpuName: string | null;
  vramGb: number | null;
};

export const UNKNOWN_HARDWARE: HardwareProfile = {
  source: "unknown",
  platform: "",
  cores: null,
  ramGb: null,
  diskFreeGb: null,
  gpuName: null,
  vramGb: null,
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const pick = (o: Record<string, unknown>, keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

/**
 * Tolerant parse of a helper-reported profile. Accepts the field spellings a
 * helper plausibly emits (flat or nested under `hardware`/`host`); returns
 * null when nothing usable is present rather than guessing.
 */
export function parseHelperProfile(raw: unknown): HardwareProfile | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const root = v as Record<string, unknown>;
  const nested = (root.hardware ?? root.host ?? root.profile) as Record<string, unknown> | undefined;
  const o: Record<string, unknown> = { ...(nested && typeof nested === "object" ? nested : {}), ...root };
  const gpu = (o.gpu && typeof o.gpu === "object" ? (o.gpu as Record<string, unknown>) : {}) as Record<string, unknown>;
  // Byte-valued fields (daemon-style) convert; GB fields pass through.
  const ramBytes = num(pick(o, ["ramBytes", "memTotal", "totalMemBytes", "memoryBytes"]));
  const diskBytes = num(pick(o, ["diskFreeBytes", "freeDiskBytes"]));
  const profile: HardwareProfile = {
    source: "helper",
    platform: str(pick(o, ["platform", "os"])) ?? "",
    cores: num(pick(o, ["cores", "cpuCores", "logicalCores", "cpus"])),
    ramGb: num(pick(o, ["ramGb", "memoryGb", "totalMemGb", "memGb"])) ?? (ramBytes ? ramBytes / 1024 ** 3 : null),
    diskFreeGb: num(pick(o, ["diskFreeGb", "freeDiskGb", "diskGb"])) ?? (diskBytes ? diskBytes / 1024 ** 3 : null),
    gpuName: str(pick(o, ["gpuName"])) ?? str(gpu.name),
    vramGb: num(pick(o, ["vramGb", "gpuVramGb"])) ?? num(gpu.vramGb),
  };
  if (profile.cores === null && profile.ramGb === null) return null;
  return profile;
}

/** Profile from the paired daemon's state report. Helper profile first
 * (integration seam 1: daemon reads <prefix>/helper.json into
 * state.helper — full CPU/RAM/GPU/disk detection), then host cores+RAM. */
export function daemonHardware(state: {
  host?: { platform?: string; cores?: number; memTotal?: number } | null;
  compute?: { capabilities?: { hostCores?: number; hostMemGb?: number; platform?: string } } | null;
  helper?: { hardware?: unknown } | null;
} | null | undefined): HardwareProfile | null {
  if (!state) return null;
  const helper = state.helper?.hardware ? parseHelperProfile(state.helper.hardware) : null;
  if (helper) return helper;
  const caps = state.compute?.capabilities;
  const cores = num(caps?.hostCores) ?? num(state.host?.cores);
  const ramGb = num(caps?.hostMemGb) ?? (num(state.host?.memTotal) ? (state.host!.memTotal as number) / 1024 ** 3 : null);
  if (cores === null && ramGb === null) return null;
  return {
    ...UNKNOWN_HARDWARE,
    source: "daemon",
    platform: caps?.platform ?? state.host?.platform ?? "",
    cores,
    ramGb,
  };
}

/** Manual fallback: the user tells us their RAM tier; cores stay unknown. */
export const MANUAL_RAM_TIERS = [8, 16, 32, 64] as const;
export const manualHardware = (ramGb: number): HardwareProfile => ({
  ...UNKNOWN_HARDWARE,
  source: "manual",
  ramGb,
});

export function hardwareSummary(h: HardwareProfile): string {
  if (h.source === "unknown") return "Hardware not detected yet — pick your RAM below and we'll size to that.";
  const bits: string[] = [];
  if (h.cores) bits.push(`${Math.round(h.cores)} cores`);
  if (h.ramGb) bits.push(`${Math.round(h.ramGb)} GB RAM`);
  if (h.diskFreeGb) bits.push(`${Math.round(h.diskFreeGb)} GB disk free`);
  if (h.gpuName) bits.push(h.vramGb ? `${h.gpuName} (${Math.round(h.vramGb)} GB VRAM)` : h.gpuName);
  const origin = h.source === "helper" ? "Reported by the helper" : h.source === "daemon" ? "Reported by your paired machine" : "As you told us";
  return `${origin}: ${bits.join(" · ") || "no details"}.`;
}

/* ───────────────────────── VM sizes ───────────────────────── */

export type VmSizeId = "small" | "medium" | "large";
export const VM_SIZE_PRESET: Record<VmSizeId, VmPresetId> = { small: "light", medium: "recommended", large: "heavy" };

export type VmSizeChoice = {
  id: VmSizeId;
  label: string;
  blurb: string;
  preset: VmPreset;
  /** Fitted to detected hardware when known; nominal preset otherwise. */
  fitted: boolean;
  fit: "fits" | "tight" | "too-big" | "unknown";
  fitCopy: string;
};

const SIZE_META: { id: VmSizeId; label: string; blurb: string }[] = [
  { id: "small", label: "Small", blurb: "Scripts, documents, light browsing. Leaves the most room for the model." },
  { id: "medium", label: "Medium", blurb: "Everyday coding and building. The right default for most machines." },
  { id: "large", label: "Large", blurb: "Big builds and many tools at once. Wants a machine with RAM to spare." },
];

/**
 * Honest fit: the VM shares RAM with the OS and (on the Ollama lane) the
 * model itself, so we reserve headroom before calling a size a fit.
 */
export function vmSizeChoices(h: HardwareProfile, lane: ModelLane): VmSizeChoice[] {
  return SIZE_META.map((meta) => {
    const nominal = VM_PRESETS[VM_SIZE_PRESET[meta.id]];
    const fitted = h.ramGb !== null || h.cores !== null;
    const preset = fitted
      ? fitVmPreset(nominal.id, {
          platform: h.platform,
          hostCores: h.cores ?? 4,
          hostMemGb: h.ramGb ?? 16,
          hostDiskGb: h.diskFreeGb ?? undefined,
        })
      : nominal;
    let fit: VmSizeChoice["fit"] = "unknown";
    let fitCopy = "Sized once your hardware is known — these are the nominal numbers.";
    if (h.ramGb !== null) {
      const reserve = Math.max(3, h.ramGb * 0.25) + (lane === "ollama" ? modelRamGb(h.ramGb) : 0);
      const headroom = h.ramGb - nominal.memGb - reserve;
      if (headroom >= 2) {
        fit = "fits";
        fitCopy = `Fits your ${Math.round(h.ramGb)} GB with room for ${lane === "ollama" ? "the model and " : ""}your other apps.`;
      } else if (headroom >= 0) {
        fit = "tight";
        fitCopy = `Tight on ${Math.round(h.ramGb)} GB — expect swapping when ${lane === "ollama" ? "the model and VM" : "the VM"} peak together.`;
      } else {
        fit = "too-big";
        fitCopy = `Too big for ${Math.round(h.ramGb)} GB${lane === "ollama" ? " alongside a local model" : ""} — it would be scaled down to ${preset.memGb} GB RAM.`;
      }
      if (h.diskFreeGb !== null && nominal.diskGb > h.diskFreeGb) {
        fit = "too-big";
        fitCopy = `Needs ${nominal.diskGb} GB disk; only ${Math.round(h.diskFreeGb)} GB free — scaled to ${preset.diskGb} GB.`;
      }
    }
    return { ...meta, preset, fitted, fit, fitCopy };
  });
}

/** Default size preselected from detected/reported hardware. */
export function recommendVmSize(h: HardwareProfile): VmSizeId {
  if (h.ramGb === null) return "medium";
  if (h.ramGb >= 32 && (h.cores === null || h.cores >= 8)) return "large";
  if (h.ramGb >= 16) return "medium";
  return "small";
}

/* ───────────────────────── local model guidance ───────────────────────── */

/** Rough RAM a sensible local model for this machine will occupy. */
export const modelRamGb = (ramGb: number): number => (ramGb >= 32 ? 18 : ramGb >= 16 ? 6 : ramGb >= 8 ? 3.5 : 2);

/** Model class guidance by RAM — a class, never a promised specific model. */
export function modelGuidance(h: HardwareProfile): string {
  if (h.ramGb === null) return "Once we know your RAM we'll suggest a model class that fits it.";
  const vram = h.vramGb ? ` Your GPU's ${Math.round(h.vramGb)} GB VRAM helps it run faster.` : "";
  if (h.ramGb >= 32) return `With ${Math.round(h.ramGb)} GB RAM a 32B-class model fits comfortably.${vram}`;
  if (h.ramGb >= 16) return `With ${Math.round(h.ramGb)} GB RAM an 8B-class model is the sweet spot.${vram}`;
  if (h.ramGb >= 8) return `With ${Math.round(h.ramGb)} GB RAM stick to a 3–4B-class model; larger ones will swap.${vram}`;
  return `Under 8 GB RAM a local model will be slow — a small 1–3B-class model, or bring your own key instead.${vram}`;
}

/* ───────────────────────── setup progress ───────────────────────── */

export type OllamaStatus = "unchecked" | "checking" | "online" | "online-no-models" | "offline";
export type ProgressStepId = "detect" | "model" | "vm" | "ready";
export type ProgressStep = { id: ProgressStepId; label: string; status: "done" | "active" | "todo" | "blocked"; detail: string };

export type SetupSignals = {
  lane: ModelLane;
  ollama: OllamaStatus;
  ollamaModel: string | null;
  hasProvider: boolean;
  linkOnline: boolean;
  vm: string;
  vmBusy: boolean;
  runnerReady: boolean;
};

/**
 * Professional progress, derived only from real signals — a step is "done"
 * only when reality says so, and unwired/blocked steps say exactly that.
 */
export function deriveSetupProgress(s: SetupSignals): ProgressStep[] {
  const vmReady = s.linkOnline && (s.vm === "running" || s.runnerReady);
  const vmBooting = s.vmBusy || s.vm === "building" || s.vm === "starting";
  const ready = s.hasProvider && vmReady;

  const detect: ProgressStep =
    s.lane === "byo-key"
      ? { id: "detect", label: "Detect", status: "done", detail: "No local model needed on this lane." }
      : s.ollama === "checking"
        ? { id: "detect", label: "Detect", status: "active", detail: "Looking for Ollama on this machine…" }
        : s.ollama === "online" || s.ollama === "online-no-models"
          ? { id: "detect", label: "Detect", status: "done", detail: "Ollama is running on this machine." }
          : s.ollama === "offline"
            ? { id: "detect", label: "Detect", status: "blocked", detail: "Ollama not reachable from the browser yet — install/start it, or pair the helper." }
            : { id: "detect", label: "Detect", status: "active", detail: "Check for a local Ollama install." };

  const model: ProgressStep = s.hasProvider
    ? { id: "model", label: "Model", status: "done", detail: s.ollamaModel ? `${s.ollamaModel} connected.` : "Model connected." }
    : s.lane === "ollama" && s.ollama === "online-no-models"
      ? { id: "model", label: "Model", status: "blocked", detail: "Ollama is running but has no chat model installed yet." }
      : s.lane === "ollama" && s.ollama === "online"
        ? { id: "model", label: "Model", status: "active", detail: "Pick a model to connect." }
        : { id: "model", label: "Model", status: detect.status === "done" ? "active" : "todo", detail: s.lane === "byo-key" ? "Paste your key to connect." : "Connects once Ollama is detected." };

  const vm: ProgressStep = vmReady
    ? { id: "vm", label: "VM", status: "done", detail: s.runnerReady && s.vm !== "running" ? "Runner ready — no VM boot needed." : "Your VM is running." }
    : !s.linkOnline
      ? { id: "vm", label: "VM", status: "blocked", detail: "No machine paired yet — pairing is what gives the agent a computer." }
      : vmBooting
        ? { id: "vm", label: "VM", status: "active", detail: "Booting your VM — usually under a minute." }
        : { id: "vm", label: "VM", status: "active", detail: "Paired and ready to start." };

  const readyStep: ProgressStep = ready
    ? { id: "ready", label: "Ready", status: "done", detail: "Type a task below — the agent starts immediately." }
    : { id: "ready", label: "Ready", status: "todo", detail: "The input bar goes live as soon as model + machine are ready." };

  return [detect, model, vm, readyStep];
}

export const setupReady = (s: SetupSignals): boolean => deriveSetupProgress(s).every((p) => p.status === "done");
