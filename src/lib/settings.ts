"use client";

import { useSyncExternalStore } from "react";
import { VM_PERSISTENCE_DEFAULT, type VmPersistence } from "./vmPersistence";

export type ProviderId = "anthropic" | "openai" | "openrouter" | "gemini" | "xai" | "custom";

export type Provider = {
  id: ProviderId;
  label: string;
  kind: "anthropic" | "openai";
  baseUrl: string;
  model: string;
  models: string[];
};

export const PROVIDERS: Provider[] = [
  { id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: "", model: "claude-sonnet-4-5", models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"] },
  { id: "openai", label: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1", models: ["gpt-4.1", "gpt-5", "gpt-4o", "o4-mini"] },
  { id: "openrouter", label: "OpenRouter", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-pro", models: ["openrouter/free", "google/gemini-2.5-pro", "deepseek/deepseek-chat-v3.1", "qwen/qwen3-coder", "moonshotai/kimi-k2"] },
  { id: "gemini", label: "Gemini", kind: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-pro", models: ["gemini-2.5-pro", "gemini-2.5-flash"] },
  { id: "xai", label: "xAI", kind: "openai", baseUrl: "https://api.x.ai/v1", model: "grok-4", models: ["grok-4", "grok-code-fast-1"] },
  { id: "custom", label: "Custom", kind: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder", models: [] },
];

export const providerOf = (id: ProviderId) => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];

export type Settings = {
  provider: ProviderId;
  apiKey: string;
  savedKeys: Record<string, string>;
  baseUrl: string;
  model: string;
  maxTokens: number;
  daemonUrl: string;
  daemonToken: string;
  cpus: number;
  memGb: number;
  /** Workspace disk cap in GB (preset: Light 10, Recommended 20, Heavy 40). */
  diskGb: number;
  /** Last chosen one-click VM size preset. */
  vmPreset: VmPresetId;
  /** Auto (Fit to my machine): let the daemon pick host-fitted vCPU/memory. Default on. */
  computeAuto: boolean;
  swapGb: number;
  shmMb: number | null;
  gpuMode: GpuMode;
  gpuDeviceIds: string[];
  gpuStrict: boolean;
  computeBackend: ComputeBackend;
  hostSidecarUrl: string;
  sidecarMemReserveGb: number;
  thermalPolicy: ThermalPolicy;
  allowUnsafeLimits: boolean;
  workspaceId: string;
  browserUseKey: string;
  connectors: Record<string, string>;
  mcpEnabled: string[];
  mcpCustom: string;
  uiMode: "full" | "simple";
  /**
   * Leave-and-return run notifications (browser Notification + tab badge +
   * in-app history when a long run finishes/fails/needs approval while the
   * tab is backgrounded). Default off; browser permission is requested only
   * when the user flips this on. See lib/runNotify.ts.
   */
  runNotifications: boolean;
  /** Keep the VM (and /workspace) between tasks, or discard it after every task. */
  vmPersistence: VmPersistence;
  /**
   * Max context per turn (tokens) granted to every workspace context, e.g. 32000, 64000, 128000,
   * 200000 or a custom value. null = follow the compiled runtime plan's context cap.
   */
  maxContextTokens: number | null;
};

export const DEFAULTS: Settings = {
  provider: "anthropic",
  apiKey: "",
  savedKeys: {},
  baseUrl: "",
  model: "claude-sonnet-4-5",
  maxTokens: 16384,
  daemonUrl: "http://127.0.0.1:7777",
  daemonToken: "",
  cpus: 4,
  memGb: 4,
  diskGb: 20,
  vmPreset: "recommended",
  computeAuto: true,
  swapGb: 0,
  shmMb: null,
  gpuMode: "auto",
  gpuDeviceIds: [],
  gpuStrict: false,
  computeBackend: "docker",
  hostSidecarUrl: "",
  sidecarMemReserveGb: 0,
  thermalPolicy: "auto",
  allowUnsafeLimits: false,
  workspaceId: "default",
  browserUseKey: "",
  connectors: {},
  mcpEnabled: [],
  mcpCustom: "",
  uiMode: "full",
  runNotifications: false,
  vmPersistence: VM_PERSISTENCE_DEFAULT,
  maxContextTokens: null,
};

const KEY = "winkit.settings.v1";
let cache: Settings = DEFAULTS;
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) cache = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {}
}

export function getSettings(): Settings {
  load();
  return cache;
}

/**
 * Provider credentials are migrated to the host SecretVault. Anything that touches
 * localStorage must go through this so a migrated key can never be written back in plaintext.
 */
export function stripLegacySecrets<T extends { apiKey?: string; savedKeys?: Record<string, string> }>(s: T): T {
  return { ...s, apiKey: "", savedKeys: {} };
}

export function updateSettings(patch: Partial<Settings>) {
  load();
  cache = { ...cache, ...patch };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(stripLegacySecrets(cache)));
  } catch {}
  listeners.forEach((l) => l());
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings, () => DEFAULTS);
}

export function switchProvider(next: ProviderId) {
  const cur = getSettings();
  const p = providerOf(next);
  updateSettings({
    provider: next,
    savedKeys: { ...cur.savedKeys, [cur.provider]: cur.apiKey },
    apiKey: cur.savedKeys[next] ?? "",
    baseUrl: p.baseUrl,
    model: p.model,
  });
}

/** Effective model config for the daemon. */
export function providerConfig(s: Settings) {
  const p = providerOf(s.provider);
  return {
    kind: p.kind,
    baseUrl: s.baseUrl || p.baseUrl,
    apiKey: s.apiKey,
    model: s.model || p.model,
    maxTokens: s.maxTokens,
  };
}

/* ───────────────────────── Phase A: compute settings (docs/notes/01) ───────────────────────── */

export type GpuMode = "auto" | "off" | "nvidia" | "dri" | "sidecar";
export type ComputeBackend = "docker" | "krunkit";
export type ThermalPolicy = "auto" | "off";

export type ComputeSettings = {
  /** When true the daemon substitutes recommendedCompute for cpus/memGb. */
  auto: boolean;
  cpus: number;
  memGb: number;
  diskGb: number;
  swapGb: number;
  /** null = automatic (25% of VM memory, 512–2048 MiB). */
  shmMb: number | null;
  gpuMode: GpuMode;
  gpuDeviceIds: string[];
  gpuStrict: boolean;
  computeBackend: ComputeBackend;
  hostSidecarUrl: string;
  sidecarMemReserveGb: number;
  thermalPolicy: ThermalPolicy;
  allowUnsafeLimits: boolean;
  /** Session compute policy: keep the VM between tasks or reset it after each one. */
  vmPersistence: VmPersistence;
};

export const COMPUTE_DEFAULTS: ComputeSettings = {
  auto: true,
  cpus: 4,
  memGb: 4,
  diskGb: 20,
  swapGb: 0,
  shmMb: null,
  gpuMode: "auto",
  gpuDeviceIds: [],
  gpuStrict: false,
  computeBackend: "docker",
  hostSidecarUrl: "",
  sidecarMemReserveGb: 0,
  thermalPolicy: "auto",
  allowUnsafeLimits: false,
  vmPersistence: VM_PERSISTENCE_DEFAULT,
};

export function pickComputeSettings(s: Settings): ComputeSettings {
  return {
    auto: s.computeAuto ?? true,
    cpus: s.cpus,
    memGb: s.memGb,
    diskGb: s.diskGb ?? 20,
    swapGb: s.swapGb ?? COMPUTE_DEFAULTS.swapGb,
    shmMb: s.shmMb ?? null,
    gpuMode: s.gpuMode ?? COMPUTE_DEFAULTS.gpuMode,
    gpuDeviceIds: Array.isArray(s.gpuDeviceIds) ? s.gpuDeviceIds : [],
    gpuStrict: !!s.gpuStrict,
    computeBackend: s.computeBackend ?? "docker",
    hostSidecarUrl: s.hostSidecarUrl ?? "",
    sidecarMemReserveGb: s.sidecarMemReserveGb ?? 0,
    thermalPolicy: s.thermalPolicy ?? "auto",
    allowUnsafeLimits: !!s.allowUnsafeLimits,
    vmPersistence: s.vmPersistence ?? VM_PERSISTENCE_DEFAULT,
  };
}

export type AppliedCompute = { cpus: number; memGb: number; swapGb: number; shmMb: number; gpuBackend: string; gpuFallback?: { requested: string; backend: string; reason?: string } | null; immutableHash: string };

export type ComputeCapabilities = {
  platform: string;
  wsl: boolean;
  hostCores: number;
  hostMemGb: number;
  engineNcpu: number;
  engineMemGb: number;
  vmBacked: boolean;
  swapLimit: boolean;
  cpuReserve: number;
  ramReserveGb: number;
  safeCpus: number;
  safeMemGb: number;
  maxCpus: number;
  maxMemGb: number;
  gpu: { nvidia: boolean; dri: boolean; kfd: boolean; dxg: boolean; sidecarUrl: string; planned: string };
};

/**
 * Compares the requested compute settings with what the VM currently runs.
 * Mutable limits (cpus, memory, swap) can be applied live; shm and GPU backend changes need a recreate.
 */
export function computeDiffMode(s: ComputeSettings, applied: AppliedCompute | null, caps: ComputeCapabilities | null): "clean" | "hot-update" | "recreate-required" {
  if (!applied) return "clean";
  const wantedGpu = wantedGpuBackend(s, caps);
  // A recorded GPU->CPU fallback means the VM already runs the best backend available: no recreate.
  const fallbackRecorded = !!applied.gpuFallback && applied.gpuFallback.requested === wantedGpu;
  const gpuChanged = wantedGpu !== null && wantedGpu !== applied.gpuBackend && !(applied.gpuBackend === "cpu" && wantedGpu === "cpu") && !fallbackRecorded;
  const shmChanged = s.shmMb !== null && s.shmMb !== applied.shmMb;
  if (gpuChanged || shmChanged) return "recreate-required";
  const eps = 1e-6;
  if (Math.abs(s.cpus - applied.cpus) > eps || Math.abs(s.memGb - applied.memGb) > eps || Math.abs(s.swapGb - applied.swapGb) > eps) return "hot-update";
  return "clean";
}

/** Best-effort prediction of the backend the daemon will pick; null when it cannot be predicted client-side. */
function wantedGpuBackend(s: ComputeSettings, caps: ComputeCapabilities | null): string | null {
  if (s.gpuMode === "off") return "cpu";
  if (!caps) return null;
  if (s.gpuMode === "auto") return caps.gpu.planned;
  if (caps.platform === "darwin") return s.gpuMode === "sidecar" && (s.hostSidecarUrl || caps.gpu.sidecarUrl) ? "metal-sidecar" : "cpu";
  if (s.gpuMode === "nvidia") return caps.gpu.nvidia ? (caps.wsl ? "wsl-nvidia" : "nvidia") : "cpu";
  if (s.gpuMode === "dri") return caps.wsl ? (caps.gpu.dxg ? "wsl-d3d12" : "cpu") : caps.gpu.dri ? "dri" : "cpu";
  if (s.gpuMode === "sidecar") return "cpu";
  return null;
}

/* ───────────── host-fitted compute defaults (mirrors computeRecommendedResources in public/winkit.mjs) ───────────── */

export type RecommendedCompute = { cpus: number; memGb: number; diskGb?: number; hostCores: number; hostMemGb: number; reason: string };

export type VmPresetId = "light" | "recommended" | "heavy";
export type VmPreset = { id: VmPresetId; label: string; cpus: number; memGb: number; diskGb: number };

/** VM size presets for the one-click Local VM launcher (mirrors VM_PRESETS in public/winkit.mjs). */
export const VM_PRESETS: Record<VmPresetId, VmPreset> = {
  light: { id: "light", label: "Light", cpus: 2, memGb: 2, diskGb: 10 },
  recommended: { id: "recommended", label: "Recommended", cpus: 4, memGb: 4, diskGb: 20 },
  heavy: { id: "heavy", label: "Heavy", cpus: 6, memGb: 8, diskGb: 40 },
};

/** Clamps a preset to what the host can spare (mirrors fitVmPreset in public/winkit.mjs). */
export function fitVmPreset(presetId: VmPresetId, { platform, hostCores, hostMemGb, hostDiskGb }: { platform: string; hostCores: number; hostMemGb: number; hostDiskGb?: number }): VmPreset {
  const preset = VM_PRESETS[presetId] ?? VM_PRESETS.recommended;
  const cores = Math.max(1, Math.floor(hostCores) || 1);
  const mem = Math.max(1, hostMemGb || 1);
  const mac = platform === "darwin";
  const cpuCeiling = cores >= 4 ? Math.max(2, cores - 2) : cores;
  const reserveGb = mac ? Math.max(2, Math.min(4, mem * 0.25)) : mem > 16 ? 4 : Math.min(2, mem / 2);
  const memCeiling = Math.max(1, Math.floor((mem - reserveGb) * 2) / 2);
  let diskGb = preset.diskGb;
  if (hostDiskGb && hostDiskGb > 0) diskGb = Math.max(5, Math.min(diskGb, Math.floor(hostDiskGb * 0.5)));
  return {
    id: preset.id,
    label: preset.label,
    cpus: Math.max(1, Math.min(preset.cpus, cpuCeiling, cores)),
    memGb: Math.max(1, Math.min(preset.memGb, memCeiling)),
    diskGb,
  };
}

export function vmPresetChoices(host: { platform: string; hostCores: number; hostMemGb: number; hostDiskGb?: number }): VmPreset[] {
  return (["light", "recommended", "heavy"] as VmPresetId[]).map((id) => fitVmPreset(id, host));
}

export function computeRecommendedResources({ platform, hostCores, hostMemGb, hostDiskGb }: { platform: string; hostCores: number; hostMemGb: number; hostDiskGb?: number }): RecommendedCompute {
  const cores = Math.max(1, Math.floor(hostCores) || 1);
  const mem = Math.max(1, hostMemGb || 1);
  const fit = fitVmPreset("recommended", { platform, hostCores, hostMemGb, hostDiskGb });
  const { cpus, memGb, diskGb } = fit;
  const hostName = platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "host";
  const scaled = cpus < 4 || memGb < 4 || diskGb < 20 ? ", scaled down to fit" : "";
  const reason = cpus + " vCPU / " + memGb + " GiB / " + diskGb + " GB disk recommended for your " + hostName + " (" + cores + " cores, " + Math.round(mem) + " GiB)" + scaled;
  return { cpus, memGb, diskGb, hostCores: cores, hostMemGb: Math.round(mem * 10) / 10, reason };
}
