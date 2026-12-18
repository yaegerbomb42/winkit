/**
 * Run scheduler & queue client.
 *
 * The daemon owns the durable store (`~/.winkit/scheduler.json`): recurring
 * schedules (interval or daily) enqueue secret-free run requests, and the next
 * queued run starts automatically when the workspace is idle. This module is
 * the typed browser API for that store plus small pure display helpers.
 *
 * Provider credentials never travel through the scheduler: a queued run names
 * a vault profile id, or falls back to the active profile.
 */

import { daemonBase, getComputeRoute } from "./daemon";
import type { Settings } from "./settings";

export type ScheduleStatus = "done" | "error" | "stopped" | "cancelled";
export type QueueStatus = "queued" | "running" | "paused" | ScheduleStatus;

export type RoutingTier = "pro" | "standard" | "grunt" | "compactor";

export type ScheduleHistoryEntry = {
  queueId: string | null;
  runId: string | null;
  status: ScheduleStatus;
  trigger: string;
  tokensUsed: number;
  costUsd: number;
  finishedAt: number | null;
  trajectory: string | null;
};

export type RunSchedule = {
  id: string;
  workspaceId: string;
  name: string;
  prompt: string;
  profileId: string | null;
  model: string;
  tier: RoutingTier;
  tokenCap: number;
  spendCapUsd: number;
  everyMinutes: number | null;
  dailyAt: string | null;
  cron: string | null;
  runAt: number | null;
  timeZone?: string | null;
  history: ScheduleHistoryEntry[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunId: string | null;
  lastStatus: ScheduleStatus | null;
};

export type QueueItem = {
  id: string;
  workspaceId: string;
  scheduleId: string | null;
  watcherId: string | null;
  trigger: "schedule" | "manual" | "watcher" | "brief" | "follow-through";
  name: string;
  reason: string;
  tier: RoutingTier | null;
  tokenCap: number;
  spendCapUsd: number;
  prompt: string;
  profileId: string | null;
  model: string;
  kind?: string;
  priority?: number;
  mode?: "runner" | "vm" | null;
  isolation?: { kind: "worktree"; cwd: string; label: string } | null;
  repeatSafe?: boolean;
  reconciliationRequired?: boolean;
  dedupeKey?: string | null;
  cacheTokens?: number;
  costKnown?: boolean;
  status: QueueStatus;
  runId: string | null;
  attempts: number;
  error: string | null;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export type SchedulerSnapshot = {
  now: number;
  tickMs: number;
  schedules: RunSchedule[];
  queue: QueueItem[];
};

export type ScheduleInput = {
  prompt: string;
  kind?: "run" | "one-off" | "autonomous" | "swarm-lane";
  priority?: number;
  mode?: "runner" | "vm";
  isolation?: { kind: "worktree"; cwd: string; label?: string };
  repeatSafe?: boolean;
  dedupeKey?: string;
  name?: string;
  profileId?: string | null;
  model?: string;
  tier?: RoutingTier;
  tokenCap?: number;
  spendCapUsd?: number;
  everyMinutes?: number;
  dailyAt?: string;
  cron?: string;
  runAt?: number;
  timeZone?: string;
  enabled?: boolean;
  runtimePlan?: unknown;
};

export type QueueInput = {
  prompt: string;
  profileId?: string | null;
  model?: string;
  kind?: "run" | "one-off" | "autonomous" | "swarm-lane";
  priority?: number;
  mode?: "runner" | "vm";
  isolation?: { kind: "worktree"; cwd: string; label?: string };
  repeatSafe?: boolean;
  dedupeKey?: string;
  runtimePlan?: unknown;
};

function headers(s: Settings): Record<string, string> {
  return {
    // Hosted VPS mode is authenticated by the same-origin proxy; local mode needs the pairing token.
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
  if (!r.ok) throw new Error(j.error || `scheduler request failed (${r.status})`);
  return j;
}

export const fetchScheduler = (s: Settings) => call<SchedulerSnapshot>(s, "/scheduler");

export const createSchedule = (s: Settings, input: ScheduleInput) =>
  call<RunSchedule>(s, "/schedules", { method: "POST", body: input });

export const updateSchedule = (s: Settings, id: string, patch: Partial<ScheduleInput>) =>
  call<RunSchedule>(s, `/schedules/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });

export const deleteSchedule = (s: Settings, id: string) =>
  call<RunSchedule>(s, `/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });

export const runScheduleNow = (s: Settings, id: string) =>
  call<{ enqueued: boolean; item: QueueItem | null; active: QueueItem | null }>(s, `/schedules/${encodeURIComponent(id)}/run`, { method: "POST", body: {} });

export const enqueueRun = (s: Settings, input: QueueInput) =>
  call<QueueItem>(s, "/queue", { method: "POST", body: input });

export const cancelQueuedRun = (s: Settings, id: string) =>
  call<QueueItem>(s, `/queue/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Human timing label, e.g. "every 15m" or "daily 09:00". */
export function describeSchedule(schedule: Pick<RunSchedule, "everyMinutes" | "dailyAt" | "cron" | "runAt">): string {
  if (schedule.cron) return `cron ${schedule.cron}`;
  if (schedule.runAt) return `once ${new Date(schedule.runAt).toLocaleString()}`;
  if (schedule.dailyAt) return `daily ${schedule.dailyAt}`;
  const m = Number(schedule.everyMinutes) || 0;
  if (m >= 1440 && m % 1440 === 0) return `every ${m / 1440}d`;
  if (m >= 60 && m % 60 === 0) return `every ${m / 60}h`;
  return `every ${m}m`;
}

/** Short relative label ("in 4m", "now", "2h ago") for a timestamp. */
export function relativeTime(at: number | null, now = Date.now()): string {
  if (!at) return "never";
  const delta = at - now;
  const abs = Math.abs(delta);
  const unit = abs < 60_000 ? `${Math.round(abs / 1000)}s` : abs < 3_600_000 ? `${Math.round(abs / 60_000)}m` : abs < 86_400_000 ? `${Math.round(abs / 3_600_000)}h` : `${Math.round(abs / 86_400_000)}d`;
  return delta >= 0 ? `in ${unit}` : `${unit} ago`;
}
