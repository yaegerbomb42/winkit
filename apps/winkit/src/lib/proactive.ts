/**
 * Proactive layer client: watchers, briefs (feed items), follow-through and
 * quiet-hours settings. The daemon owns the durable store and the tick; this
 * module is the typed browser API. Credentials never travel through it —
 * proactive runs name a vault profile id or fall back to the active profile,
 * default to the grunt router tier, and are capped + kill-switchable.
 */

import { daemonBase, getComputeRoute } from "./daemon";
import type { Settings } from "./settings";
import type { RoutingTier } from "./scheduler";

export type { RoutingTier };

export type ProactiveSettings = {
  enabled: boolean;
  morningBriefAt: string | null;
  eveningBriefAt: string | null;
  briefsEnabled: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  followThroughEnabled: boolean;
  followThroughQuietMinutes: number;
  defaultTier: RoutingTier;
  dailyTokenCap: number;
  dailySpendCapUsd: number;
};

export type WatcherKind = "file" | "url" | "job" | "scoreboard";

export type Watcher = {
  id: string;
  workspaceId: string;
  kind: WatcherKind;
  target: string;
  name: string;
  prompt: string;
  enabled: boolean;
  checkEveryMinutes: number;
  cooldownMinutes: number;
  thresholdPct: number;
  tier: RoutingTier;
  tokenCap: number;
  spendCapUsd: number;
  profileId: string | null;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number | null;
  lastFiredAt: number | null;
  lastError: string | null;
  fireCount: number;
};

export type WatcherInput = {
  kind: WatcherKind;
  target: string;
  prompt: string;
  name?: string;
  enabled?: boolean;
  checkEveryMinutes?: number;
  cooldownMinutes?: number;
  thresholdPct?: number;
  tier?: RoutingTier;
  tokenCap?: number;
  spendCapUsd?: number;
};

export type BriefItem = {
  kind: string;
  text: string;
  runId: string | null;
  trajectory: string | null;
};

export type Brief = {
  id: string;
  workspaceId: string;
  kind: "morning" | "evening" | "manual";
  title: string;
  body: string;
  items: BriefItem[];
  createdAt: number;
  readAt: number | null;
};

export type ProactiveSnapshot = {
  now: number;
  pausedAll: boolean;
  settings: ProactiveSettings;
  quietNow: boolean;
  watchers: Watcher[];
  briefs: Brief[];
  unreadBriefs: number;
  activity: {
    lastRunAt: number | null;
    lastRunId: string | null;
    lastStatus: string | null;
    lastBriefAt: number | null;
  } | null;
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
  if (!r.ok) throw new Error(j.error || `proactive request failed (${r.status})`);
  return j;
}

export const fetchProactive = (s: Settings) => call<ProactiveSnapshot>(s, "/proactive");

export const updateProactiveSettings = (s: Settings, patch: Partial<ProactiveSettings>) =>
  call<{ settings: ProactiveSettings }>(s, "/proactive/settings", { method: "PATCH", body: patch });

export const generateBrief = (s: Settings) => call<Brief>(s, "/proactive/brief", { method: "POST", body: {} });

export const ackBrief = (s: Settings, id: string) =>
  call<Brief>(s, `/proactive/briefs/${encodeURIComponent(id)}/ack`, { method: "POST", body: {} });

export const createWatcher = (s: Settings, input: WatcherInput) =>
  call<Watcher>(s, "/watchers", { method: "POST", body: input });

export const updateWatcher = (s: Settings, id: string, patch: Partial<WatcherInput>) =>
  call<Watcher>(s, `/watchers/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });

export const deleteWatcher = (s: Settings, id: string) =>
  call<Watcher>(s, `/watchers/${encodeURIComponent(id)}`, { method: "DELETE" });

/** Absolute trajectory stream URL for a run, or null. */
export function trajectoryUrl(s: Settings, runId: string | null | undefined): string | null {
  return runId ? `${daemonBase(s)}/runs/${encodeURIComponent(runId)}/stream` : null;
}
