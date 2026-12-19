/**
 * Watcher schedule derivation for the Proactive panel.
 *
 * The daemon owns the tick: it checks a watcher when
 * `now - lastCheckedAt >= checkEveryMinutes` and fires only on change,
 * subject to `cooldownMinutes` since `lastFiredAt` (public/winkit.mjs).
 * Everything here is derived from those recorded fields — "next check" is
 * the earliest the daemon may look again, never a promise to fire.
 */

import type { Watcher } from "./proactive";

/** Daemon clamp bounds (public/winkit.mjs watcher normalization). */
export const CHECK_MIN_MINUTES = 1;
export const CHECK_MAX_MINUTES = 1440;
export const COOLDOWN_MIN_MINUTES = 0;
export const COOLDOWN_MAX_MINUTES = 10_080;
export const CHECK_DEFAULT_MINUTES = 15;
export const COOLDOWN_DEFAULT_MINUTES = 60;

export const CHECK_PRESETS = [5, 15, 30, 60, 240, 1440] as const;
export const COOLDOWN_PRESETS = [0, 15, 60, 240, 1440] as const;

export function clampCheckEvery(minutes: number): number {
  if (!Number.isFinite(minutes)) return CHECK_DEFAULT_MINUTES;
  return Math.min(CHECK_MAX_MINUTES, Math.max(CHECK_MIN_MINUTES, Math.round(minutes)));
}

export function clampCooldown(minutes: number): number {
  if (!Number.isFinite(minutes)) return COOLDOWN_DEFAULT_MINUTES;
  return Math.min(COOLDOWN_MAX_MINUTES, Math.max(COOLDOWN_MIN_MINUTES, Math.round(minutes)));
}

/** "15m", "4h", "1d", "none" for a minute count. */
export function formatMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "none";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/**
 * Earliest time the daemon may check again, or null when paused.
 * A never-checked watcher is due immediately (returns `now`); an overdue
 * one returns its (past) due time so callers can say "due now".
 */
export function nextCheckAt(w: Pick<Watcher, "enabled" | "lastCheckedAt" | "checkEveryMinutes">, now: number): number | null {
  if (!w.enabled) return null;
  if (!w.lastCheckedAt) return now;
  return w.lastCheckedAt + clampCheckEvery(w.checkEveryMinutes) * 60_000;
}

/** When the cooldown from the last fire lifts, or null if not cooling. */
export function cooldownUntil(
  w: Pick<Watcher, "lastFiredAt" | "cooldownMinutes">,
  now: number,
): number | null {
  if (!w.lastFiredAt || w.cooldownMinutes <= 0) return null;
  const until = w.lastFiredAt + clampCooldown(w.cooldownMinutes) * 60_000;
  return until > now ? until : null;
}

export type WatcherState = "paused" | "error" | "cooling" | "due" | "waiting";

export type WatcherStatus = {
  state: WatcherState;
  label: string;
  /** Earliest next check (null when paused). */
  nextCheckAt: number | null;
  /** Cooldown lift time when cooling, else null. */
  cooldownUntil: number | null;
};

/**
 * One-glance status. Precedence: paused > error > cooling > due > waiting.
 * An errored watcher still gets checked on schedule, so its next-check
 * time is reported alongside the error state.
 */
export function watcherStatus(
  w: Pick<Watcher, "enabled" | "lastCheckedAt" | "checkEveryMinutes" | "lastFiredAt" | "cooldownMinutes" | "lastError">,
  now: number,
): WatcherStatus {
  const next = nextCheckAt(w, now);
  const cooling = cooldownUntil(w, now);
  if (!w.enabled) return { state: "paused", label: "Paused", nextCheckAt: null, cooldownUntil: cooling };
  if (w.lastError) return { state: "error", label: "Check failed", nextCheckAt: next, cooldownUntil: cooling };
  if (cooling) return { state: "cooling", label: "Cooling down", nextCheckAt: next, cooldownUntil: cooling };
  if (next !== null && next <= now) return { state: "due", label: "Due to check", nextCheckAt: next, cooldownUntil: null };
  return { state: "waiting", label: "Watching", nextCheckAt: next, cooldownUntil: null };
}

/** Preset options for a select, always including the current value. */
export function presetOptions(presets: readonly number[], current: number): number[] {
  const set = new Set<number>(presets);
  set.add(current);
  return [...set].sort((a, b) => a - b);
}
