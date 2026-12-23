/**
 * Persistent Mode daemon client (integration seam 3): wires the props-driven
 * PersistentModePanel to the engine API —
 *   GET  /persistent          status view (state/usage/budget/governor)
 *   POST /persistent/start    { objective, budget }
 *   POST /persistent/pause|resume|stop
 * Mapping from the engine status view to panel shapes lives in
 * persistentMode.ts (parsePersistentRun / parsePersistentReport).
 */
import { daemonBase, daemonHeaders } from "./daemon";
import type { Settings } from "./settings";
import {
  parsePersistentReport,
  parsePersistentRun,
  type PersistentBudget,
  type PersistentReport,
  type PersistentRun,
} from "./persistentMode";

export type PersistentStatus = Record<string, unknown> & {
  enabled?: boolean;
  state?: string;
  objective?: string;
  reason?: string | null;
  handoff?: { summary?: string; artifacts?: string[] } | null;
};

async function call(s: Settings, path: string, body?: unknown): Promise<PersistentStatus> {
  let r: Response;
  try {
    r = await fetch(daemonBase(s) + path, {
      method: body === undefined ? "GET" : "POST",
      headers: daemonHeaders(s),
      credentials: "include",
      cache: "no-store",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (cause) {
    throw new Error("Daemon unreachable — pair this machine first, then Persistent Mode can start.", { cause });
  }
  let j: (PersistentStatus & { error?: string }) | null = null;
  try {
    j = (await r.json()) as (PersistentStatus & { error?: string }) | null;
  } catch {
    j = null; // non-JSON body: fall through to the status-based error below
  }
  if (!r.ok) throw new Error(j?.error || `Persistent Mode request failed (${r.status}).`);
  return j ?? {};
}

export const fetchPersistentStatus = (s: Settings) => call(s, "/persistent");
export const startPersistent = (s: Settings, objective: string, budget: PersistentBudget, alwaysOn = false) =>
  call(s, "/persistent/start", { objective, budget, alwaysOn });
export const pausePersistent = (s: Settings) => call(s, "/persistent/pause", {});
export const resumePersistent = (s: Settings) => call(s, "/persistent/resume", {});
export const stopPersistent = (s: Settings) => call(s, "/persistent/stop", {});

/** Panel run shape, or null when idle/never started. */
export function runFromStatus(status: PersistentStatus | null): PersistentRun | null {
  if (!status || !status.state || status.state === "idle") return null;
  return parsePersistentRun(status);
}

/** Final report for terminal states; null while live. Never invents verification. */
export function reportFromStatus(status: PersistentStatus | null): PersistentReport | null {
  if (!status || !["done", "budget-exhausted", "stopped", "error"].includes(String(status.state))) return null;
  const artifacts = Array.isArray(status.handoff?.artifacts) ? status.handoff.artifacts : [];
  return parsePersistentReport({
    outcome: status.handoff?.summary || status.reason || `Persistent run ${status.state}`,
    verified: null,
    evidence: artifacts,
    budget: status.budget,
    consumed: status.usage,
    stopReason: status.reason ?? status.state,
  });
}
