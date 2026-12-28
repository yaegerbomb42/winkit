"use client";
import { apiPath, isHosted, HOSTED_DAEMON_BASE } from "./apiBase";
import { computerSetupPath } from "./computerLens";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { pickComputeSettings, type AppliedCompute, type ComputeCapabilities, type RecommendedCompute, type Settings } from "./settings";
import type { SkillDef } from "./skills";
import type { RunnerStatus } from "./runner";
import type { AdapterPolicy, AdapterSource, AppAdapter } from "../../shared/app-adapters.mjs";

export type DockerRuntimeStatus = {
  provider: "colima" | "docker-desktop" | "orbstack" | "systemd" | "unknown";
  status: "running" | "starting" | "stopped" | "unavailable";
  autoStart: boolean;
  error?: string;
  log?: string[];
};

export type DaemonState = {
  t: number;
  version: string;
  workspaceId?: string;
  docker: boolean;
  dockerError: string;
  image: boolean;
  vm: "off" | "building" | "starting" | "running" | "paused";
  build: string;
  running: boolean;
  /** Multi-run registry (absent on older daemons): primary run + full list. */
  activeRunId?: string | null;
  runCount?: number;
  runs?: ActiveRunInfo[];
  maxConcurrentRuns?: number;
  screen?: string | null;
  vnc?: { proxy: string; ticketEndpoint: string };
  host: { platform: string; arch: string; model: string; cores: number; cpu: number; memUsed: number; memTotal: number };
  vmStats: { cpu: number; memUsed: number; memLimit: number; netRx: number; netTx: number; diskUsed: number; diskTotal: number; cpus: number };
  compute?: { applied: AppliedCompute | null; capabilities: ComputeCapabilities };
  recommendedCompute?: RecommendedCompute;
  vmPresets?: { id: string; label: string; cpus: number; memGb: number; diskGb: number }[];
  diskQuota?: { diskGb: number; usedBytes?: number; usedPct?: number; exceeded?: boolean; paused?: boolean };
  dockerRuntime?: DockerRuntimeStatus;
  /** Hosted daemon status: admin-only gate + legacy slot usage (absent on older daemons). */
  hosted?: HostedSlotStatus;
  /** Long-session context pressure from the compaction engine (null before the first turn). */
  context?: ContextPressure | null;
  /** Runner-first compute status (absent on older daemons). */
  runner?: RunnerStatus;
  /** Helper-detected hardware/model/VM (daemon reads <prefix>/helper.json; absent without helper install). */
  helper?: { source: string; hardware: Record<string, unknown>; model: string | null; ollamaHost: string | null; vm: unknown; warnings: string[]; error: string | null } | null;
  /** Persistent Mode status view (absent on older daemons). */
  persistent?: Record<string, unknown> | null;
};

export type ContextPressure = {
  budget: number;
  estimatedTokens: number;
  usedPct: number;
  lastInputTokens: number;
  lastOutputTokens: number;
  turns: number;
  compactions: number;
  lastCompactionAt: string | null;
  model: string;
};

export type HostedSlotStatus = {
  hosted: boolean;
  adminOnly?: boolean;
  adminWorkspace?: boolean;
  active: number;
  limit: number;
  full: boolean;
  tenantPreset?: string;
  adminPreset?: string;
  adminCompute?: { cpus: number; memGb: number; diskGb: number };
};

export type VmStartEvent =
  | { type: "log"; line: string }
  | { type: "clamped"; message: string }
  | { type: "fallback"; message: string }
  | { type: "ready"; action?: string; applied?: AppliedCompute | null; gpuBackend?: string }
  | { type: "error"; message: string; status?: number };

export type VmTelemetry = {
  exists: boolean;
  running: boolean;
  paused: boolean;
  oomKilled: boolean;
  configured: { cpus: number; memMb: number; swapMb: number; shmMb: number; gpuBackend: string } | null;
  cgroup: { memoryMaxBytes: number | null; cpus: number | null; pidsMax: number | null } | null;
  gpu: { backend: string; visible?: boolean; devices?: string[] } | null;
};

export type Link = "unpaired" | "offline" | "auth" | "online";

export type History = { cpu: number[]; mem: number[]; rx: number[]; tx: number[]; lat: number[] };
const EMPTY: History = { cpu: [], mem: [], rx: [], tx: [], lat: [] };
const N = 48;
const push = (a: number[], v: number) => [...a.slice(-(N - 1)), v];

/** In VPS mode the same-origin proxy authenticates with the server-side VPS token, so no local pairing token is needed. */
export const daemonHeaders = (s: Settings) => ({ ...(computeRoute === "vps" ? {} : { authorization: `Bearer ${s.daemonToken}` }), "content-type": "application/json", "x-winkit-workspace": s.workspaceId || "default" });
const base = (s: Settings) => s.daemonUrl.replace(/\/+$/, "");

export async function* ndjson(res: Response): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) {
        try {
          yield JSON.parse(line);
        } catch {}
      }
    }
  }
  if (buf.trim()) {
    try {
      yield JSON.parse(buf.trim());
    } catch {}
  }
}

/**
 * A 404 from /auth/pair only means "something answered" — a wrong service, a
 * stale address, or a static host 404s the same way. Before treating the
 * value as a legacy operator token, prove the address is a Winkit daemon
 * (health shape) and that the value actually authenticates against it.
 */
async function verifyLegacyDaemon(base: string, value: string): Promise<boolean> {
  try {
    const h = await fetch(`${base}/health`, { credentials: "include", cache: "no-store" });
    if (!h.ok) return false;
    let hj: { ok?: unknown; version?: unknown; mode?: unknown } | null;
    try {
      hj = (await h.json()) as { ok?: unknown; version?: unknown; mode?: unknown };
    } catch {
      return false;
    }
    if (!hj || hj.ok !== true || typeof hj.version !== "string" || typeof hj.mode !== "string") return false;
    const s = await fetch(`${base}/state`, {
      headers: { authorization: `Bearer ${value}` },
      credentials: "include",
      cache: "no-store",
    });
    return s.ok;
  } catch {
    return false;
  }
}

/**
 * Exchanges a one-time pairing code (from the daemon's /#pair= link) for a scoped session token.
 * Falls back to treating the value as a token only when the daemon is reachable,
 * predates /auth/pair (HTTP 404), and verifyLegacyDaemon proves both the daemon
 * identity and the token. An unreachable or unverified address is an error,
 * never a silent "token = code" (which stored a pairing code as if it were a
 * session token and reported "paired" for a non-daemon).
 */
export async function pairDaemon(daemonUrl: string, code: string): Promise<string> {
  const value = typeof code === "string" ? code.trim() : "";
  if (!value) throw new Error("pairing code is required");
  const base = daemonUrl.replace(/\/+$/, "");
  const r = await fetch(`${base}/auth/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ code: value }),
  }).catch(() => null);
  // An unreachable daemon is not a legacy daemon: never treat the pairing code
  // as a token, or the UI reports "paired" and every later call fails as auth.
  if (!r) throw new Error(`daemon unreachable at ${base} — check the URL and that winkit is running, then pair again`);
  if (r.status === 404) {
    if (await verifyLegacyDaemon(base, value)) return value;
    throw new Error(`that address answered but is not a Winkit daemon (no pairing endpoint at ${base}) — check the address and port, then pair again`);
  }
  const j = (await r.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!r.ok || !j.token) {
    if (r.ok) throw new Error("daemon returned no session token");
    const retryAfter = r.headers?.get?.("retry-after");
    const retry = r.status === 429 && retryAfter ? `; retry in ${retryAfter}s` : "";
    throw new Error((j.error || `pairing failed (${r.status})`) + retry);
  }
  return j.token;
}

export async function fetchState(s: Settings): Promise<{ state: DaemonState; rtt: number }> {
  const t0 = performance.now();
  const r = await fetch(`${daemonBase(s)}/state`, { headers: daemonHeaders(s), cache: "no-store" });
  if (r.status === 401) throw new Error("auth");
  if (!r.ok) throw new Error("bad");
  const state = (await r.json()) as DaemonState;
  return { state, rtt: performance.now() - t0 };
}

async function streamLifecycle(r: Response, onEvent?: (ev: VmStartEvent) => void): Promise<string | null> {
  if (!r.ok && !(r.headers.get("content-type") || "").includes("ndjson")) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    return j.error || `request failed (${r.status})`;
  }
  let err: string | null = null;
  for await (const ev of ndjson(r)) {
    onEvent?.(ev as unknown as VmStartEvent);
    if (ev.type === "error") err = String(ev.message);
  }
  return err;
}

export async function startVm(s: Settings, onLog: (line: string) => void, onEvent?: (ev: VmStartEvent) => void): Promise<string | null> {
  const r = await fetch(`${daemonBase(s)}/vm/start`, {
    method: "POST",
    headers: daemonHeaders(s),
    credentials: "include",
    body: JSON.stringify({ compute: pickComputeSettings(s) }),
  });
  return streamLifecycle(r, (ev) => {
    if (ev.type === "log") onLog(ev.line);
    onEvent?.(ev);
  });
}

/** Applies compute settings to an existing VM (live update or recreate, decided by the daemon). */
export async function updateVmResources(s: Settings, onEvent?: (ev: VmStartEvent) => void): Promise<string | null> {
  const r = await fetch(`${daemonBase(s)}/vm/resources`, {
    method: "POST",
    headers: daemonHeaders(s),
    credentials: "include",
    body: JSON.stringify({ compute: pickComputeSettings(s) }),
  });
  return streamLifecycle(r, onEvent);
}

/** Asks the daemon to start the Docker runtime (Colima / Docker Desktop / OrbStack / systemd) in the background. */
export async function startDockerRuntime(s: Settings, opts: { cpus?: number; memGb?: number } = {}): Promise<{ ok: boolean; error?: string; dockerRuntime?: DockerRuntimeStatus; log?: string[] }> {
  const r = await fetch(`${daemonBase(s)}/docker/start`, { method: "POST", headers: daemonHeaders(s), credentials: "include", body: JSON.stringify(opts) }).catch(() => null);
  if (!r) return { ok: false, error: "daemon unreachable" };
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; dockerRuntime?: DockerRuntimeStatus; log?: string[] };
  return { ok: r.ok && !!j.ok, error: j.error, dockerRuntime: j.dockerRuntime, log: j.log };
}

export async function fetchTelemetry(s: Settings): Promise<VmTelemetry> {
  const r = await fetch(`${daemonBase(s)}/telemetry`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  if (!r.ok) throw new Error("telemetry unavailable");
  return (await r.json()) as VmTelemetry;
}

/** Requests a single-use VNC ticket and returns the proxied viewer URL for the iframe. */
export async function vncViewerUrl(s: Settings, workspaceId = s.workspaceId || "default"): Promise<string> {
  const r = await fetch(`${daemonBase(s)}/workspaces/${encodeURIComponent(workspaceId)}/vnc/ticket`, { method: "POST", headers: daemonHeaders(s), credentials: "include", body: "{}" });
  if (!r.ok) throw new Error("could not get a display ticket");
  const j = (await r.json()) as { url: string };
  return `${daemonBase(s)}${j.url}`;
}

/* ───────────── checkpoints (docs/notes/08) ───────────── */

export type DiffLine = { type: " " | "+" | "-"; text: string };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type DiffFile = { path: string; status: "A" | "M" | "D"; isBinary: boolean; insertions: number; deletions: number; hunks: DiffHunk[]; truncated: boolean };
export type WorkspaceDiff = { from: string; to: string; stats: { filesChanged: number; insertions: number; deletions: number }; files: DiffFile[] };
export type RollbackResult = { type: "winkit"; event: "rollback"; targetSha: string; backupSha: string | null; headSha: string; filesRestored: number; filesDeleted: number };

export async function fetchWorkspaceDiff(s: Settings, from: string, to: string, path?: string): Promise<WorkspaceDiff> {
  const q = new URLSearchParams({ from, to });
  if (path) q.set("path", path);
  const r = await fetch(`${daemonBase(s)}/workspace/diff?${q}`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  const j = (await r.json().catch(() => ({}))) as WorkspaceDiff & { error?: string };
  if (!r.ok) throw new Error(j.error || `diff failed (${r.status})`);
  return j;
}

export async function rollbackWorkspace(s: Settings, targetSha: string): Promise<RollbackResult> {
  const r = await fetch(`${daemonBase(s)}/workspace/rollback`, { method: "POST", headers: daemonHeaders(s), credentials: "include", body: JSON.stringify({ targetSha }) });
  const j = (await r.json().catch(() => ({}))) as RollbackResult & { error?: string };
  if (!r.ok) throw new Error(j.error || `rollback failed (${r.status})`);
  return j;
}

export type WorkspaceFile = { path: string; name: string; size: number; modifiedAt: string; kind: "image" | "markdown" | "text" | "code" | "other" };
export type WorkspaceFiles = { files: WorkspaceFile[]; truncated: boolean };

export async function fetchWorkspaceFiles(s: Settings): Promise<WorkspaceFiles> {
  const r = await fetch(`${daemonBase(s)}/workspace/files`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  const j = (await r.json().catch(() => ({}))) as WorkspaceFiles & { error?: string };
  if (!r.ok) throw new Error(j.error || `files failed (${r.status})`);
  return j;
}

/** Fetches one workspace file as a Blob (preview = inline-safe rendering; download = attachment). */
export async function fetchWorkspaceFileBlob(s: Settings, path: string, preview = false): Promise<Blob> {
  const q = new URLSearchParams({ path });
  if (preview) q.set("preview", "1");
  const r = await fetch(`${daemonBase(s)}/workspace/files/download?${q}`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new Error(j.error || `download failed (${r.status})`);
  }
  return r.blob();
}

/* ───────────── right-pane lenses (docs/workspace-contracts.md §1/§5) ─────────────
 * Lens fetchers never throw: they return the HTTP status so the pane can
 * render the honest state (401 sign-in, 403 denied, 404 older daemon /
 * service off, 0 unreachable) instead of a fabricated "live" surface. */

export type LensFetch<T> = { status: number; data: T | null; error: string };

export type ComputerStateView = {
  ok?: boolean;
  enabled?: boolean;
  mode?: string | null;
  adminOnly?: boolean;
  persistent?: boolean;
  label?: string;
  access?: string;
  feasibility?: { verdict?: string; isolation?: string | null; reasons?: string[] };
  stats?: { slots?: number; active?: number; queued?: number; byState?: Record<string, number> };
  egress?: { policy?: string; allowlist?: string[] };
  quota?: { limitBytes?: number | null };
  adapters?: unknown[];
  session?: {
    id?: string;
    state?: string;
    quota?: { bytes?: number; limitBytes?: number; over?: boolean; complete?: boolean; reason?: string };
    evidence?: { claimed?: string; container?: string; verified?: boolean; degraded?: boolean; detail?: string };
    screen?: { novncPath?: string; error?: string; detail?: string } | null;
  } | null;
  setup?: ComputerSetupView | null;
  durable?: { phase?: string; journalSeq?: number; journalCorruptAt?: string | null; checkpoint?: string | null } | null;
  error?: string;
  detail?: string | null;
};

export type BrowserStatusView = {
  available?: boolean;
  reason?: string | null;
  profilePersisted?: boolean;
  session?: { id?: string; url?: string | null; title?: string | null; startedAt?: string } | null;
  lastUrl?: string | null;
  lastTitle?: string | null;
  hitl?: boolean;
  error?: string;
};

export type DeliverableItem = {
  id: string;
  kind: string;
  title: string;
  fileName: string;
  bytes: number;
  sha256?: string;
  runId?: string | null;
  createdAt: string;
  downloadUrl: string;
};

async function lensGet<T>(s: Settings, path: string): Promise<LensFetch<T>> {
  try {
    const r = await fetch(`${daemonBase(s)}${path}`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) return { status: r.status, data: null, error: j.error || `${path} failed (${r.status})` };
    return { status: r.status, data: j, error: "" };
  } catch (e) {
    return { status: 0, data: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/** GET /computer/state (persistent-admin computer; contract §1). */
export const fetchComputerState = (s: Settings): Promise<LensFetch<ComputerStateView>> => lensGet<ComputerStateView>(s, "/computer/state");

export type ComputerSetupView = {
  kind?: string; state?: string; headline?: string; label?: string;
  install?: { command?: string | null; label?: string; permissions?: string[]; limits?: string[] } | null;
  bothAvailable?: boolean; selected?: string; active?: string | null; choiceNote?: string | null;
  choices?: unknown[];
};

/**
 * GET /computer/setup (BYOC card contract; admin=both computers selectable,
 * user=local-byoc only). The persisted admin preference rides back as
 * `selected`; the daemon validates it (invalid -> vps-persistent).
 */
export const fetchComputerSetup = (s: Settings, selected?: unknown): Promise<LensFetch<{ setup: ComputerSetupView }>> =>
  lensGet<{ setup: ComputerSetupView }>(s, computerSetupPath(selected));

/** POST computer control (ensure/kill/pause/resume); never throws, status carries honesty. */
export async function computerAction(s: Settings, action: "ensure" | "kill" | "pause" | "resume", sessionId?: string): Promise<LensFetch<ComputerStateView>> {
  const path = action === "ensure" ? "/computer/ensure"
    : action === "kill" ? "/computer/kill"
    : `/computer/sessions/${encodeURIComponent(sessionId ?? "")}/${action}`;
  try {
    const r = await fetch(`${daemonBase(s)}${path}`, { method: "POST", headers: daemonHeaders(s), credentials: "include", body: "{}" });
    const j = (await r.json().catch(() => ({}))) as ComputerStateView;
    return { status: r.status, data: r.ok ? j : null, error: r.ok ? "" : j.error || `${path} failed (${r.status})` };
  } catch (e) {
    return { status: 0, data: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/** GET /browser/status (signed-in browser operator; contract §5 rank 1). */
export const fetchBrowserStatus = (s: Settings): Promise<LensFetch<BrowserStatusView>> => lensGet<BrowserStatusView>(s, "/browser/status");

/** GET /deliverables (generated briefs/docs/decks with download links). */
export async function fetchDeliverables(s: Settings): Promise<LensFetch<{ deliverables: DeliverableItem[] }>> {
  const r = await lensGet<{ deliverables: DeliverableItem[] }>(s, "/deliverables");
  if (!r.data) return r;
  return { ...r, data: { deliverables: Array.isArray(r.data.deliverables) ? r.data.deliverables : [] } };
}

/** Downloads one deliverable as a Blob (daemon-relative downloadUrl, auth headers). */
export async function fetchDeliverableBlob(s: Settings, d: DeliverableItem): Promise<Blob> {
  const r = await fetch(`${daemonBase(s)}${d.downloadUrl}`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new Error(j.error || `deliverable download failed (${r.status})`);
  }
  return r.blob();
}

export const post = (s: Settings, path: string, body: unknown = {}) =>
  fetch(`${daemonBase(s)}${path}`, { method: "POST", headers: daemonHeaders(s), body: JSON.stringify(body) }).catch(() => null);
export function runRequest(s: Settings, body: unknown, signal: AbortSignal) {
  return fetch(`${daemonBase(s)}/run`, { method: "POST", headers: daemonHeaders(s), body: JSON.stringify(body), signal });
}


/* ───────────── compute routing: local daemon vs hosted VPS (via same-origin proxy) ───────────── */

let computeRoute: "local" | "vps" = "local";
const routeListeners = new Set<() => void>();

export function setComputeRoute(mode: "local" | "vps") {
  if (computeRoute === mode) return;
  computeRoute = mode;
  routeListeners.forEach((l) => l());
}
export const getComputeRoute = () => computeRoute;
export function useComputeRoute(): "local" | "vps" {
  return useSyncExternalStore(
    (cb) => {
      routeListeners.add(cb);
      return () => {
        routeListeners.delete(cb);
      };
    },
    getComputeRoute,
    () => "local" as const,
  );
}

export const VPS_PROXY_PATH = "/api/compute/vps";

/** Pure routing rule: local mode talks to the user's daemon URL; VPS mode talks to the same-origin proxy. */
export function computeBaseUrl(mode: "local" | "vps", daemonUrl: string, origin: string): string {
  if (mode === "vps") { const hosted = !/\/\/(localhost|127\.|\[::1\])/.test(origin); return origin.replace(/\/+$/, "") + (hosted ? "/winkit" : VPS_PROXY_PATH); }
  return daemonUrl.replace(/\/+$/, "");
}

/**
 * Base URL for daemon calls. In VPS mode requests go to the same-origin Next.js proxy, which
 * checks the admin session and injects the server-side VPS token.
 */
export function daemonBase(s: Settings): string {
  if (computeRoute === "vps" && typeof window !== "undefined") return computeBaseUrl("vps", s.daemonUrl, window.location.origin);
  // Hosted dashboard: never probe a loopback daemon the user did not pair.
  if (isHosted() && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(s.daemonUrl)) return HOSTED_DAEMON_BASE;
  return base(s);
}

export type LocalPairResult = { available: boolean; token?: string; reason?: string; signInRequired?: boolean };

/**
 * Asks the same-origin Next.js server to pair this browser with the local daemon using the daemon's
 * host-only secret. Only succeeds when the app is served from this machine in local dev.
 */
export async function requestLocalAutoPair(): Promise<LocalPairResult> {
  if (isHosted()) return { available: false, reason: "hosted dashboard uses the server daemon; local pairing is opt-in" };
  const r = await fetch(apiPath("/api/daemon/local-pair"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}", cache: "no-store" }).catch(() => null);
  if (!r) return { available: false, reason: "app server unreachable" };
  const j = (await r.json().catch(() => ({}))) as LocalPairResult;
  if (!r.ok || !j.available || !j.token) {
    const signInRequired = r.status === 401 || !!j.signInRequired;
    const reason = j.reason || (signInRequired ? "sign in to pair with the local daemon" : `local auto-pair unavailable (${r.status})`);
    return { available: false, reason, signInRequired };
  }
  return { available: true, token: j.token };
}

export type ComputeModeInfo = { mode: "local" | "vps"; preferred: "local" | "vps"; adminOnly?: boolean; vpsAllowed: boolean; vpsConfigured: boolean; vpsHost: string; reason?: string; hostedSlots?: HostedSlotStatus };

export async function fetchComputeMode(): Promise<ComputeModeInfo | null> {
  const r = await fetch(apiPath("/api/compute/mode"), { credentials: "same-origin", cache: "no-store" }).catch(() => null);
  if (!r || !r.ok) return null;
  return (await r.json()) as ComputeModeInfo;
}

export async function chooseComputeMode(mode: "local" | "vps", workspaceId?: string): Promise<ComputeModeInfo & { error?: string }> {
  const r = await fetch(apiPath("/api/compute/mode"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode, workspaceId }) });
  const j = (await r.json().catch(() => ({}))) as ComputeModeInfo & { error?: string };
  if (!r.ok) return { ...j, error: j.error || "could not change compute mode" };
  setComputeRoute(j.mode);
  return j;
}

/* ───────────── detached runs & replay (docs/notes/05) ───────────── */

export async function startDetachedRun(s: Settings, body: unknown, signal?: AbortSignal): Promise<{ ok: boolean; status: number; runId?: string; error?: string; code?: string }> {
  try {
    const r = await fetch(daemonBase(s) + "/runs", { method: "POST", headers: daemonHeaders(s), credentials: "include", body: JSON.stringify(body), signal });
    const j = (await r.json().catch(() => ({}))) as { runId?: string; error?: string; code?: string };
    return { ok: r.ok, status: r.status, runId: j.runId, error: j.error, code: j.code };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { ok: false, status: 0, error: "daemon unreachable" };
  }
}

// Journal meta statuses include queue spellings (done/failed/cancelled)
// alongside completed/error/stopped; the wire type must admit all of them
// or callers silently misclassify terminal runs as unknown.
export type RunStatusInfo = { runId: string; status: "running" | "paused" | "completed" | "done" | "error" | "failed" | "stopped" | "cancelled"; lastSeq: number; isolation?: "workspace" | "worktree"; cwd?: string };

export type ActiveRunInfo = {
  runId: string;
  turnId: string;
  startedAt: string;
  detached: boolean;
  stopRequested: boolean;
  isolation: "workspace" | "worktree";
  cwd: string;
  label: string;
  sessionId: string | null;
};

/**
 * Isolation scope for a run request. Workspace runs (default) are exclusive;
 * worktree runs (swarm lanes) may run concurrently in distinct cwds under
 * /workspace, sharing one provider/model config per workspace.
 */
export type RunIsolation = { kind: "workspace" } | { kind: "worktree"; cwd: string; label?: string };
export const worktreeIsolation = (cwd: string, label?: string): RunIsolation => ({ kind: "worktree", cwd, label });

/** "2 runs" badge text when several runs are active; null for 0/1 (legacy UI). */
export function concurrentRunsLabel(state: Pick<DaemonState, "runCount" | "runs"> | null | undefined): string | null {
  const n = state?.runCount ?? state?.runs?.length ?? 0;
  return n > 1 ? `${n} runs` : null;
}

export async function daemonRunStatus(s: Settings, runId: string): Promise<RunStatusInfo | null> {
  const r = await fetch(daemonBase(s) + "/runs/" + encodeURIComponent(runId) + "/status", { headers: daemonHeaders(s), credentials: "include", cache: "no-store" }).catch(() => null);
  if (!r || !r.ok) return null;
  return (await r.json()) as RunStatusInfo;
}

export type SseFrame = { event: string; data: string };

/**
 * Incremental SSE parser: tolerates CRLF, chunk boundaries anywhere
 * (including inside a line or between CR and LF), comments/heartbeats and
 * multi-line data. Feed chunks; complete frames come back. `flush()` emits a
 * trailing frame when the stream ends without a blank line.
 */
export class SseParser {
  private buf = "";
  push(chunk: string): SseFrame[] {
    this.buf += chunk;
    const frames: SseFrame[] = [];
    for (;;) {
      const m = this.buf.match(/\r\n\r\n|\n\n|\r\r/);
      if (!m || m.index === undefined) break;
      const block = this.buf.slice(0, m.index);
      this.buf = this.buf.slice(m.index + m[0].length);
      const frame = SseParser.parseBlock(block);
      if (frame) frames.push(frame);
    }
    return frames;
  }
  flush(): SseFrame[] {
    const block = this.buf;
    this.buf = "";
    const frame = block.trim() ? SseParser.parseBlock(block) : null;
    return frame ? [frame] : [];
  }
  private static parseBlock(block: string): SseFrame | null {
    let event = "message";
    const data: string[] = [];
    for (const rawLine of block.split(/\r\n|\n|\r/)) {
      if (!rawLine || rawLine.startsWith(":")) continue; // heartbeat/comment
      const colon = rawLine.indexOf(":");
      const field = colon >= 0 ? rawLine.slice(0, colon) : rawLine;
      let value = colon >= 0 ? rawLine.slice(colon + 1) : "";
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value.trim() || "message";
      else if (field === "data") data.push(value);
    }
    if (!data.length && event === "message") return null;
    return { event, data: data.join("\n") };
  }
}

/** Streams a run from the given seq via SSE replay-to-tail. Resolves when the run ends; throws on transport errors. */
export async function* followRun(s: Settings, runId: string, after: number, signal?: AbortSignal): AsyncGenerator<Record<string, unknown>> {
  const r = await fetch(daemonBase(s) + "/runs/" + encodeURIComponent(runId) + "/stream?after=" + after, { headers: { ...daemonHeaders(s), accept: "text/event-stream" }, credentials: "include", signal });
  if (r.status === 404) throw new Error("not-found");
  if (!r.ok || !r.body) throw new Error("stream failed (" + r.status + ")");
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const parser = new SseParser();
  let ended = false;
  const emit = function* (frames: SseFrame[]): Generator<Record<string, unknown>> {
    for (const f of frames) {
      if (f.event === "end") { ended = true; continue; }
      if (!f.data) continue;
      try { yield JSON.parse(f.data) as Record<string, unknown>; } catch {}
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    yield* emit(parser.push(dec.decode(value, { stream: true })));
  }
  yield* emit(parser.push(dec.decode()));
  yield* emit(parser.flush());
  if (!ended) throw new Error("stream closed before end");
}

export function useDaemon(s: Settings) {
  const [polledState, setState] = useState<DaemonState | null>(null);
  const [polledLink, setLink] = useState<Link>("unpaired");
  const [hist, setHist] = useState<History>(EMPTY);
  const [rate, setRate] = useState({ rx: 0, tx: 0 });
  const prev = useRef<{ rx: number; tx: number; at: number } | null>(null);
  const rateRef = useRef({ rx: 0, tx: 0 });
  const sRef = useRef(s);
  useEffect(() => {
    sRef.current = s;
  }, [s]);
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const route = useComputeRoute();

  useEffect(() => {
    // Hosted VPS mode is authenticated by the server-side proxy; local mode needs a pairing token.
    if (route !== "vps" && !s.daemonToken) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { state: st, rtt } = await fetchState(sRef.current);
        if (!alive) return;
        setState(st);
        setLink("online");
        const v = st.vmStats;
        const now = performance.now();
        if (v.netRx || v.netTx) {
          const p = prev.current;
          if (!p) prev.current = { rx: v.netRx, tx: v.netTx, at: now };
          else if (p.rx !== v.netRx || p.tx !== v.netTx) {
            const dt = Math.max(0.5, (now - p.at) / 1000);
            rateRef.current = { rx: Math.max(0, (v.netRx - p.rx) / dt), tx: Math.max(0, (v.netTx - p.tx) / dt) };
            prev.current = { rx: v.netRx, tx: v.netTx, at: now };
          } else if (now - p.at > 6000) {
            rateRef.current = { rx: 0, tx: 0 };
          }
        } else {
          rateRef.current = { rx: 0, tx: 0 };
        }
        setRate(rateRef.current);
        const on = st.vm === "running";
        setHist((h) => ({
          cpu: push(h.cpu, on ? v.cpu : 0),
          mem: push(h.mem, on && v.memLimit ? (v.memUsed / v.memLimit) * 100 : 0),
          rx: push(h.rx, rateRef.current.rx),
          tx: push(h.tx, rateRef.current.tx),
          lat: push(h.lat, rtt),
        }));
      } catch (e) {
        if (!alive) return;
        setState(null);
        setLink((e as Error).message === "auth" ? "auth" : "offline");
      }
      if (alive) timer = setTimeout(poll, 1800);
    };
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [s.daemonToken, s.daemonUrl, nonce, route]);

  const paired = route === "vps" || !!s.daemonToken;
  return { state: paired ? polledState : null, link: paired ? polledLink : "unpaired", hist, rate, refresh, route };
}

/* ───────────── Phase D: HITL takeover, approvals, contexts, plugins ───────────── */

export type ApprovalRecord = { id: string; tool: string; reason: string; input: string; status: "pending" | "approved" | "denied" | "expired"; createdAt: string; note?: string };
export type HumanDelta = { type: "human_takeover_completed"; startedAt: string | null; endedAt: string; durationMs: number; note: string };
export type HitlStatus = { locked: boolean; lock: { since: string | null; by: string } | null; mode: string; approvals: ApprovalRecord[]; delta: HumanDelta | null; loopGuard: { strikes: number } };
export type ContextPlane = { id: string; label: string; budget: number; tokens: number; pct: number };
export type ContextStats = { runId: string | null; events: number; budget: number; total: number; usedPct: number; planes: ContextPlane[]; masked: number; dropped: number; images: { kept: number; archived: number }; lastCompaction: { at: string } | null };

export async function daemonJson<T>(s: Settings, pathname: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(`${daemonBase(s)}${pathname}`, {
    method: init?.method ?? "GET",
    headers: daemonHeaders(s),
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || `daemon ${r.status}`);
  return j;
}

export const fetchHitl = (s: Settings) => daemonJson<HitlStatus>(s, "/hitl");
export const takeOverVm = (s: Settings) => daemonJson<HitlStatus>(s, "/hitl/takeover", { method: "POST", body: {} });
export const resumeAgent = (s: Settings, note = "") => daemonJson<HitlStatus & { delta: HumanDelta }>(s, "/hitl/resume", { method: "POST", body: { note } });
export const resolveApproval = (s: Settings, id: string, decision: "approve" | "deny") => daemonJson<ApprovalRecord>(s, "/approvals/resolve", { method: "POST", body: { id, decision } });
export const fetchContexts = (s: Settings) => daemonJson<ContextStats>(s, "/contexts");
export const compactContexts = (s: Settings) => daemonJson<ContextStats>(s, "/contexts/compact", { method: "POST", body: {} });

/* ── app adapters: registry provenance + surface policy (shared/app-adapters.mjs) ── */

export type { AdapterPolicy, AppAdapter };

/** GET /plugins payload: merged registry (pin > company > workspace > builtin), shadowed losers, fail-closed load errors, surface policy. */
export type AdapterRegistryState = {
  plugins: AppAdapter[];
  shadowed: { id: string; source: AdapterSource; shadowedBy: AdapterSource }[];
  errors: string[];
  policy: AdapterPolicy | null;
};

/** Installed app adapters with provenance and the workspace surface policy. Older daemons may omit shadowed/policy. */
export async function fetchAdapters(s: Settings): Promise<AdapterRegistryState> {
  const j = await daemonJson<Partial<AdapterRegistryState>>(s, "/plugins");
  return {
    plugins: Array.isArray(j.plugins) ? j.plugins : [],
    shadowed: Array.isArray(j.shadowed) ? j.shadowed : [],
    errors: Array.isArray(j.errors) ? j.errors : [],
    policy: j.policy ?? null,
  };
}

export type AdapterAuditEvent = {
  t?: string; event?: string; adapterId?: string; action?: string; surface?: string;
  surfaceSource?: string; riskTier?: string; outcome?: string; durationMs?: number;
  scope?: { decision?: string; reasons?: string[] };
  approval?: { tier?: string; action?: string; decidedBy?: string };
  provenance?: { source?: string; trust?: string };
  reason?: string;
};
/** GET /plugins/audit: tail of .winkit/adapter-audit.jsonl, newest first. Empty on older daemons. */
export async function fetchAdapterAudit(s: Settings, limit = 50): Promise<AdapterAuditEvent[]> {
  try {
    const j = await daemonJson<{ events?: AdapterAuditEvent[] }>(s, `/plugins/audit?limit=${limit}`);
    return Array.isArray(j.events) ? j.events : [];
  } catch { return []; }
}

/* ── context state: pin/prune the workspace contexts (shared/contexts.mjs contract) ── */

export type ContextState = "pinned" | "auto" | "pruned";
export type ContextStateEntry = { id: string; name: string; kind: string; state: ContextState };
export type ContextStateResponse = {
  version: number;
  maxContextTokens: number;
  contexts: ContextStateEntry[];
  states: Record<string, Exclude<ContextState, "auto">>;
};

/** Current pin/prune state of every workspace context. */
/** Desktop control methods and who holds the computer (daemon/computer/desk.mjs). */
export type DeskStatus = { ok: boolean; human: boolean; window: string; methods: { id: "ax" | "browser" | "vision"; enabled: boolean; ready: boolean }[] };
export const fetchDesk = (s: Settings) => daemonJson<DeskStatus>(s, "/computer/control/status");
export const configureDesk = (s: Settings, methods: Record<string, boolean>) => daemonJson<DeskStatus>(s, "/computer/control/configure", { method: "POST", body: { methods } });
export const holdDesk = (s: Settings, on: boolean) => daemonJson<{ ok: boolean; human: boolean }>(s, "/computer/control/human", { method: "POST", body: { on } });

/** Live rails for a run: what is left and what was spent. */
export type RunRails = { live: boolean; capUsd?: number; spentUsd?: number; remainingMs?: number };
export const fetchRails = (s: Settings, runId: string) => daemonJson<RunRails>(s, "/loop/status?runId=" + encodeURIComponent(runId));

export const fetchContextState = (s: Settings) => daemonJson<ContextStateResponse>(s, "/contexts/state");
/** Pin, prune or reset one context; resolves to the updated state payload. */
export const setContextState = (s: Settings, id: string, state: ContextState) =>
  daemonJson<ContextStateResponse>(s, "/contexts/state", { method: "POST", body: { id, state } });


/* ───────────── live brain: installed skills/library for JIT selection ───────────── */

export type LibraryItem = { id: string; kind: "tool" | "connector" | "mcp" | "skill"; name: string; description?: string; server?: string };
export type LibraryState = { generatedAt: string | null; items: LibraryItem[]; pinned: string[]; activeForTask: string[] };

/** Daemon library catalog (installed skills/MCPs/connectors + pins). Null when unreachable. */
export async function fetchLibraryState(s: Settings): Promise<LibraryState | null> {
  try {
    const r = await fetch(`${daemonBase(s)}/library`, { headers: daemonHeaders(s), credentials: "include", cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as LibraryState;
    return { generatedAt: j.generatedAt ?? null, items: Array.isArray(j.items) ? j.items : [], pinned: Array.isArray(j.pinned) ? j.pinned : [], activeForTask: Array.isArray(j.activeForTask) ? j.activeForTask : [] };
  } catch {
    return null;
  }
}

/** Custom (installed) skills with bodies, for JIT skill injection. Empty on any failure. */
export async function fetchCustomSkills(s: Settings): Promise<SkillDef[]> {
  try {
    const r = await fetch(apiPath(`/api/skills?workspaceId=${encodeURIComponent(s.workspaceId || "default")}`), { credentials: "include", cache: "no-store" });
    if (!r.ok) return [];
    const j = (await r.json()) as { custom?: SkillDef[] };
    return Array.isArray(j.custom) ? j.custom : [];
  } catch {
    return [];
  }
}
