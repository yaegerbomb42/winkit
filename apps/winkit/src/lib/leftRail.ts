/**
 * Left rail model: slim collapsible desktop session rail.
 * Recents come only from real persisted sessions (the same store the
 * history drawer reads) — archived excluded, pinned first, newest first,
 * bounded count. Empty in, empty out: the rail renders an honest empty
 * state, never invented entries. Running dots come only from the daemon's
 * real active-run list. Pure and isomorphic for unit tests.
 */

import { relativeTime, SESSION_TITLE_DEFAULT, sortSessions } from "./sessionHistory";
import type { StoredSession } from "./storage";

export const RAIL_KEY = "winkit.leftRail.collapsed.v1";
export const RAIL_OPEN_WIDTH = 232;
export const RAIL_COLLAPSED_WIDTH = 56;
export const RAIL_RECENTS_LIMIT = 12;

export type RailRecent = {
  id: string;
  title: string;
  age: string;
  pinned: boolean;
  current: boolean;
  running: boolean;
};

export function parseRailCollapsed(raw: string | null | undefined): boolean {
  return raw === "1";
}

export function serializeRailCollapsed(collapsed: boolean): string {
  return collapsed ? "1" : "0";
}

/** Bounded widths: the center stage is never displaced beyond the rail. */
export function railWidth(collapsed: boolean): number {
  return collapsed ? RAIL_COLLAPSED_WIDTH : RAIL_OPEN_WIDTH;
}

const TITLE_MAX = 60;

export function buildRailRecents(
  sessions: readonly StoredSession[] | null | undefined,
  opts: {
    currentSessionId?: string | null;
    activeSessionIds?: readonly (string | null | undefined)[];
    limit?: number;
    now?: number;
  } = {},
): RailRecent[] {
  if (!sessions?.length) return [];
  const active = new Set((opts.activeSessionIds ?? []).filter((id): id is string => !!id));
  const limit = Math.max(0, opts.limit ?? RAIL_RECENTS_LIMIT);
  // A draft nobody typed into is not a task: listing it only adds a row that says nothing.
  const blank = (s: StoredSession) => s.runCount === 0 && !s.pinned && !active.has(s.id)
    && ((s.title || "").trim() || SESSION_TITLE_DEFAULT) === SESSION_TITLE_DEFAULT;
  return sortSessions(sessions.filter((s) => !s.archivedAt && !blank(s)))
    .slice(0, limit)
    .map((s) => {
      const raw = (s.title || "").trim() || SESSION_TITLE_DEFAULT;
      return {
        id: s.id,
        title: raw.length > TITLE_MAX ? raw.slice(0, TITLE_MAX) + "…" : raw,
        age: relativeTime(s.updatedAt, opts.now),
        pinned: !!s.pinned,
        current: !!opts.currentSessionId && s.id === opts.currentSessionId,
        running: active.has(s.id),
      };
    });
}
