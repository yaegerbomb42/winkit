/**
 * Runner-first compute client.
 *
 * A runner is a headless daemon (no Docker desktop) that keeps agent activity
 * going 24/7: autonomous cycles, scheduled one-offs, swarm lanes. The VM is
 * an optional tool a runner attaches locally for computer-use + live view.
 * This module is the typed browser API for the daemon's /runner + /jobs
 * routes; credentials never travel through it (vault/proxy only).
 */

import { daemonBase, getComputeRoute } from "./daemon";
import type { Settings } from "./settings";

export type RunnerCapabilities = {
  mode: "runner" | "vm";
  headless: boolean;
  shell: boolean;
  files: boolean;
  browserViaProxy: boolean;
  computerUse: boolean;
  liveView: boolean;
  vmAttached: boolean;
};

export type RunnerStatus = {
  mode: "runner" | "vm";
  runnerEnabled: boolean;
  vmAttach: boolean;
  capabilities: RunnerCapabilities;
  pausedAll: boolean;
  queueDepth: number;
  byStatus: Record<string, number>;
  activeJobs: {
    id: string;
    kind: string;
    priority: number;
    runId: string | null;
    startedAt: number | null;
    trajectory: string | null;
  }[];
  caps: { maxConcurrentJobs: number; dailyTokenCap: number; dailySpendCapUsd: number; budgetTimezone?: string | null };
  admission?: { activeJobs: number; maxConcurrentJobs: number; blockReason: string | null };
  usageToday: { tokens: number; costUsd: number; cacheTokens?: number; unknownCostJobs?: number };
  capsExceeded: string | null;
};

export type JobKind = "run" | "one-off" | "autonomous" | "swarm-lane";
export type JobStatus = "queued" | "running" | "paused" | "done" | "error" | "stopped" | "cancelled";

export type Job = {
  id: string;
  workspaceId: string;
  scheduleId: string | null;
  trigger: "schedule" | "manual";
  kind: JobKind;
  priority: number;
  prompt: string;
  profileId: string | null;
  model: string;
  mode: "runner" | "vm" | null;
  isolation: { kind: "worktree"; cwd: string; label: string } | null;
  status: JobStatus;
  runId: string | null;
  attempts: number;
  error: string | null;
  tokensUsed: number;
  costUsd: number;
  cacheTokens?: number;
  costKnown?: boolean;
  repeatSafe?: boolean;
  reconciliationRequired?: boolean;
  dedupeKey?: string | null;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export type JobInput = {
  prompt: string;
  kind?: JobKind;
  priority?: number;
  profileId?: string | null;
  model?: string;
  mode?: "runner" | "vm";
  isolation?: { kind: "worktree"; cwd: string; label?: string };
  repeatSafe?: boolean;
  dedupeKey?: string;
  runtimePlan?: unknown;
};

function headers(s: Settings): Record<string, string> {
  return {
    ...(getComputeRoute() === "vps" ? {} : { authorization: `Bearer ${s.daemonToken}` }),
    "content-type": "application/json",
    "x-winkit-workspace": s.workspaceId || "default",
  };
}

async function call<T>(s: Settings, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`${daemonBase(s)}${path}`, {
    method: init.method ?? "GET",
    headers: headers(s),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error || `runner request failed (${r.status})`);
  return j;
}

export const fetchRunnerStatus = (s: Settings) => call<RunnerStatus>(s, "/runner");
export const fetchJobs = (s: Settings) =>
  call<{ jobs: Job[]; pausedAll: boolean; runner: RunnerStatus }>(s, "/jobs");
export const enqueueJob = (s: Settings, input: JobInput) =>
  call<Job>(s, "/jobs", { method: "POST", body: input });
export const cancelJob = (s: Settings, id: string) =>
  call<Job>(s, `/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} });
export const pauseJob = (s: Settings, id: string) =>
  call<Job>(s, `/jobs/${encodeURIComponent(id)}/pause`, { method: "POST", body: {} });
export const resumeJob = (s: Settings, id: string) =>
  call<Job>(s, `/jobs/${encodeURIComponent(id)}/resume`, { method: "POST", body: {} });
export const pauseAllJobs = (s: Settings) =>
  call<{ pausedAll: boolean }>(s, "/runner/pause-all", { method: "POST", body: {} });
export const resumeAllJobs = (s: Settings) =>
  call<{ pausedAll: boolean }>(s, "/runner/resume-all", { method: "POST", body: {} });

/**
 * Cancel contract shared with the daemon handler (`cancelQueuedRun`):
 * queued and paused become cancelled; running is stopped; finished jobs are not cancellable.
 */
export function cancelDisposition(status: JobStatus): "cancelled" | "stopped" | null {
  if (status === "queued" || status === "paused") return "cancelled";
  if (status === "running") return "stopped";
  return null;
}

/** One-line capability summary for the VM pane / runner panel. */
export function capabilityLine(c: RunnerCapabilities | null | undefined): string {
  if (!c) return "compute capabilities unknown";
  if (c.mode === "vm") return "VM compute · computer-use + live view";
  return c.vmAttached
    ? "runner (headless) · VM attached for computer-use + live view"
    : "runner (headless) · shell/files/browser-via-proxy · no desktop attached";
}
