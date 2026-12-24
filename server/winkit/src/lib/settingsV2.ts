"use client";
import { apiPath } from "./apiBase";

import { useSyncExternalStore } from "react";
import { DEFAULT_ROUTING, EMPTY_SETTINGS_V2, routeKey, type ModelRef, type ModelRoute, type ProviderProfile, type RoutingConfig, type RoutingHealth, type RoutingStrategy, type SettingsV2 } from "./providers/router";
import { stripLegacySecrets } from "./settings";

/**
 * Browser-side SettingsV2 (docs/notes/03). Holds only profile metadata returned by the host;
 * credentials stay in the host SecretVault. Legacy v1 keys are migrated once via
 * POST /api/providers/migrate-secrets and then stripped from localStorage.
 */

const KEY = "winkit.settings.v2";
const LEGACY_KEY = "winkit.settings.v1";

let cache: SettingsV2 = EMPTY_SETTINGS_V2;
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) cache = { ...EMPTY_SETTINGS_V2, ...JSON.parse(raw), version: 2 };
  } catch {}
}

function persist() {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {}
  listeners.forEach((l) => l());
}

export function getSettingsV2(): SettingsV2 {
  load();
  return cache;
}

export function updateSettingsV2(patch: Partial<SettingsV2>) {
  load();
  cache = { ...cache, ...patch, version: 2 };
  persist();
}

export function setPresetRoute(presetId: string, route: ModelRoute | null) {
  const cur = getSettingsV2();
  const presetRoutes = { ...cur.presetRoutes };
  if (route) presetRoutes[presetId] = route;
  else delete presetRoutes[presetId];
  updateSettingsV2({ presetRoutes });
}

/* ───────────── model selector + router ───────────── */

export function routingConfig(): RoutingConfig {
  return { ...DEFAULT_ROUTING, ...(getSettingsV2().routing ?? {}) };
}

export function updateRouting(patch: Partial<RoutingConfig>) {
  updateSettingsV2({ routing: { ...routingConfig(), ...patch } });
}

export function setRoutingStrategy(strategy: RoutingStrategy) {
  updateRouting({ strategy });
}

/** Adds/removes a model from the priority ranking (order is the ranking). */
export function togglePriority(ref: ModelRef) {
  const cur = routingConfig();
  const key = routeKey(ref);
  const exists = cur.priority.some((r) => routeKey(r) === key);
  updateRouting({ priority: exists ? cur.priority.filter((r) => routeKey(r) !== key) : [...cur.priority, ref] });
}

export function movePriority(index: number, delta: number) {
  const list = [...routingConfig().priority];
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return;
  [list[index], list[to]] = [list[to], list[index]];
  updateRouting({ priority: list });
}

export function toggleFallback(ref: ModelRef) {
  const cur = routingConfig();
  const key = routeKey(ref);
  const exists = cur.fallback.some((r) => routeKey(r) === key);
  updateRouting({ fallback: exists ? cur.fallback.filter((r) => routeKey(r) !== key) : [...cur.fallback, ref] });
}

export function recordHealth(health: RoutingHealth) {
  updateSettingsV2({ health });
}

export async function setProfileEnabled(id: string, enabled: boolean): Promise<boolean> {
  const r = await saveProfile({ id, enabled });
  return !r.error;
}

export async function setModelActive(profileId: string, model: string, active: boolean): Promise<boolean> {
  const p = getSettingsV2().profiles[profileId];
  if (!p) return false;
  const r = await saveProfile({ id: profileId, modelStates: { ...(p.modelStates ?? {}), [model]: active } });
  return !r.error;
}

export type SavedProbeResult = { ok: boolean; baseUrl: string; protocol: string; models: { id: string; ok: boolean; checked?: boolean; latencyMs: number; status?: number; error?: string }[]; best?: string; latencyMs: number; error?: string };

/** Probes saved profiles (vault keys stay on the host) and returns live model status + latency. */
export async function probeSavedProfiles(ids?: string[], opts: { listOnly?: boolean; maxModels?: number } = {}): Promise<Record<string, SavedProbeResult>> {
  const r = await api("/api/providers/probe-saved", { method: "POST", body: JSON.stringify({ ids, listOnly: opts.listOnly, maxModels: opts.maxModels }) });
  if (!r.ok) return {};
  await refreshProfiles();
  const results = (r.body.results ?? {}) as Record<string, SavedProbeResult>;
  // Fold the probe into the persisted health map so routing can avoid cooling models.
  const now = Date.now();
  const health: RoutingHealth = { ...(getSettingsV2().health ?? {}) };
  for (const [profileId, probe] of Object.entries(results)) {
    for (const m of probe.models) {
      if (m.checked === false) continue; // listed only, never pinged: no health verdict
      const key = routeKey({ profileId, model: m.id });
      health[key] = m.ok
        ? { status: "ok", latencyMs: m.latencyMs, checkedAt: now, cooldownUntil: 0, failures: 0 }
        : { status: "error", latencyMs: m.latencyMs, checkedAt: now, lastStatus: m.status, failures: 1, cooldownUntil: now + (m.status === 429 ? 15_000 : 5_000) };
    }
  }
  recordHealth(health);
  return results;
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export function useSettingsV2(): SettingsV2 {
  return useSyncExternalStore(subscribe, getSettingsV2, () => EMPTY_SETTINGS_V2);
}

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(apiPath(path), { ...init, credentials: "same-origin", headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, body };
};

/** Pulls profile metadata from the host and merges browser-only routing preferences. */
export async function refreshProfiles(): Promise<SettingsV2> {
  const r = await api("/api/providers/profiles");
  if (!r.ok) return getSettingsV2();
  const list = (r.body.profiles as ProviderProfile[]) ?? [];
  const profiles: Record<string, ProviderProfile> = {};
  for (const p of list) profiles[p.id] = p;
  const cur = getSettingsV2();
  const serverActive = (r.body.activeProfileId as string | null) ?? null;
  const presetRoutes = Object.fromEntries(Object.entries(cur.presetRoutes).filter(([, route]) => profiles[route.profileId]));
  const routing: RoutingConfig = { ...DEFAULT_ROUTING, ...(cur.routing ?? {}) };
  routing.priority = routing.priority.filter((ref) => profiles[ref.profileId]);
  routing.fallback = routing.fallback.filter((ref) => profiles[ref.profileId]);
  if (routing.agentOverride && !profiles[routing.agentOverride.profileId]) routing.agentOverride = null;
  updateSettingsV2({ profiles, activeProfileId: serverActive && profiles[serverActive] ? serverActive : Object.keys(profiles)[0] ?? null, presetRoutes, routing });
  return getSettingsV2();
}

export async function saveProfile(input: Record<string, unknown>): Promise<{ profile?: ProviderProfile; error?: string }> {
  const r = await api("/api/providers/profiles", { method: "POST", body: JSON.stringify(input) });
  if (!r.ok) return { error: String(r.body.error ?? "could not save profile") };
  await refreshProfiles();
  return { profile: r.body.profile as ProviderProfile };
}

export async function activateProfile(id: string): Promise<boolean> {
  const r = await api("/api/providers/profiles", { method: "POST", body: JSON.stringify({ action: "activate", id }) });
  if (r.ok) updateSettingsV2({ activeProfileId: id });
  return r.ok;
}

export async function removeProfile(id: string): Promise<boolean> {
  const r = await api("/api/providers/profiles?id=" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) await refreshProfiles();
  return r.ok;
}

export type ProbeResponse = {
  stageA: { draft: Record<string, unknown>; confidence: "high" | "medium" | "low"; redactedInput: string; notes: string[]; secretRefs: string[] } | null;
  probe: { ok: boolean; protocol: string; authScheme: string; baseUrl: string; models: string[]; method: string; downgraded?: boolean; error?: string; latencyMs: number } | null;
  needsExtraction: boolean;
  hasSecret?: boolean;
  error?: string;
};

export async function probeProviderInput(input: string, overrides: Record<string, unknown> = {}): Promise<ProbeResponse> {
  const r = await api("/api/providers/probe", { method: "POST", body: JSON.stringify({ input, ...overrides }) });
  return { stageA: null, probe: null, needsExtraction: false, ...(r.body as Partial<ProbeResponse>), error: r.ok ? undefined : String(r.body.error ?? "probe failed") } as ProbeResponse;
}

export type ByoConnectResponse = {
  results: {
    providerId: string;
    label: string;
    status: "verified" | "saved-unchecked" | "rejected";
    saved: boolean;
    modelCount: number;
    info: { kind: string; title: string; action: string; verdict: "Verified" | "Invalid" | "Unchecked"; save: boolean };
    profile?: ProviderProfile;
  }[];
  activeProfileId: string | null;
  error: { kind: string; title: string; action: string; verdict: "Verified" | "Invalid" | "Unchecked"; save: boolean } | null;
};

/**
 * BYO-key two-click connect: one request detects the provider from the
 * paste, validates with a cheap probe, and saves vault-first on the host.
 * Rejected (401) / no-credit (402) keys are not saved. The raw key is sent
 * exactly once and never persisted client-side.
 */
export async function connectByoKey(
  input: string,
  opts: { endpoint?: string; model?: string; providerId?: string } = {},
): Promise<ByoConnectResponse> {
  const r = await api("/api/providers/byokey", { method: "POST", body: JSON.stringify({ input, ...opts }) });
  const body = r.body as Partial<ByoConnectResponse>;
  const out: ByoConnectResponse = {
    results: Array.isArray(body.results) ? body.results : [],
    activeProfileId: body.activeProfileId ?? null,
    error: body.error ?? (r.ok ? null : { kind: "provider-error", title: "Couldn't connect that key.", action: "Try again, or add the provider from Settings.", verdict: "Unchecked", save: false }),
  };
  if (out.results.some((x) => x.saved)) await refreshProfiles();
  return out;
}

/**
 * Stage B: when Stage A is not confident, ask the active model to interpret the *redacted* paste.
 * Secrets are rehydrated locally afterwards by the caller.
 */
export async function extractProviderWithLlm(redactedInput: string): Promise<Record<string, unknown> | null> {
  const r = await api("/api/providers/extract", { method: "POST", body: JSON.stringify({ redactedInput }) });
  return r.ok && r.body.draft ? (r.body.draft as Record<string, unknown>) : null;
}

/** One-time migration of legacy v1 plaintext keys to the host vault. */
export async function migrateLegacySecrets(): Promise<{ migrated: number }> {
  if (typeof window === "undefined") return { migrated: 0 };
  let legacy: { provider?: string; apiKey?: string; savedKeys?: Record<string, string>; baseUrl?: string; model?: string } | null = null;
  try {
    const raw = window.localStorage.getItem(LEGACY_KEY);
    if (raw) legacy = JSON.parse(raw);
  } catch {}
  if (!legacy) return { migrated: 0 };
  const keys: Record<string, string> = { ...(legacy.savedKeys ?? {}) };
  if (legacy.provider && legacy.apiKey) keys[legacy.provider] = legacy.apiKey;
  const pending = Object.values(keys).some((k) => typeof k === "string" && k.trim());
  if (!pending) return { migrated: 0 };
  const configs: Record<string, { baseUrl?: string; model?: string }> = {};
  if (legacy.provider) configs[legacy.provider] = { baseUrl: legacy.baseUrl || undefined, model: legacy.model || undefined };
  const r = await api("/api/providers/migrate-secrets", { method: "POST", body: JSON.stringify({ keys, configs, active: legacy.provider }) });
  if (!r.ok || !r.body.stripLocalKeys) return { migrated: 0 };
  try {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(stripLegacySecrets(legacy)));
  } catch {}
  await refreshProfiles();
  const migrated = Array.isArray(r.body.migrated) ? r.body.migrated.length : 0;
  const activeProvider = legacy.provider;
  const match = (r.body.migrated as { providerId: string; profileId: string }[] | undefined)?.find((m) => m.providerId === activeProvider);
  if (match) await activateProfile(match.profileId);
  return { migrated };
}
