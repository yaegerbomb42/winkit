/**
 * Workspace cursor: the single selection identity shared by the trajectory
 * log, the live/replay work surface, and the context inspector (Astra W08).
 *
 * Identity is the daemon event identity (runId, seq, blockIndex) scoped to a
 * session — never a filtered-list index. Filtering, grouping, or live frames
 * arriving during replay must not change which historical moment is selected.
 * Pure functions only; React owns the state, this module owns the semantics.
 */

export type CursorMode = "live" | "replay";

export type WorkspaceCursor = {
  sessionId: string | null;
  runId: string | null;
  seq: number | null;
  blockIndex: number;
  mode: CursorMode;
};

export const liveCursor = (sessionId: string | null = null): WorkspaceCursor => ({
  sessionId,
  runId: null,
  seq: null,
  blockIndex: 0,
  mode: "live",
});

export type CursorEntryLike = {
  id: number;
  runId?: string;
  seq?: number;
  blockIndex?: number;
};

/** Select an entry by identity. Entries without daemon identity keep seq null (presentation id only). */
export function selectEntry(cursor: WorkspaceCursor, sessionId: string | null, entry: CursorEntryLike): WorkspaceCursor {
  return {
    sessionId,
    runId: entry.runId ?? cursor.runId,
    seq: typeof entry.seq === "number" ? entry.seq : null,
    blockIndex: entry.blockIndex ?? 0,
    mode: cursor.mode,
  };
}

export const enterReplay = (cursor: WorkspaceCursor, sessionId: string | null, entry?: CursorEntryLike): WorkspaceCursor =>
  entry ? { ...selectEntry(cursor, sessionId, entry), mode: "replay" } : { ...cursor, sessionId, mode: "replay" };

/** Return to live: identity cleared, mode live. Replay never sends input to the VM. */
export const returnToLive = (cursor: WorkspaceCursor): WorkspaceCursor => ({
  sessionId: cursor.sessionId,
  runId: null,
  seq: null,
  blockIndex: 0,
  mode: "live",
});

/** Session switch resets selection: a cursor from another session is meaningless. */
export function switchSession(cursor: WorkspaceCursor, sessionId: string | null): WorkspaceCursor {
  return cursor.sessionId === sessionId ? cursor : liveCursor(sessionId);
}

const sameIdentity = (cursor: WorkspaceCursor, e: CursorEntryLike): boolean =>
  cursor.seq !== null && e.seq === cursor.seq && (e.blockIndex ?? 0) === cursor.blockIndex &&
  (cursor.runId === null || e.runId === undefined || e.runId === cursor.runId);

/**
 * Index of the selected entry within any list (filtered or full), or -1.
 * Filtering changes visibility, not identity: the same cursor resolves in
 * both lists, and resolves to -1 (hidden, not moved) when filtered out.
 */
export function cursorIndex<T extends CursorEntryLike>(cursor: WorkspaceCursor, entries: readonly T[]): number {
  if (cursor.seq === null) return -1;
  return entries.findIndex((e) => sameIdentity(cursor, e));
}

/** Step replay selection by delta within the full entry list, clamped. No-op in live mode. */
export function stepReplay<T extends CursorEntryLike>(
  cursor: WorkspaceCursor,
  entries: readonly T[],
  delta: number,
): WorkspaceCursor {
  if (cursor.mode !== "replay" || entries.length === 0) return cursor;
  const idx = cursorIndex(cursor, entries);
  const from = idx === -1 ? (delta >= 0 ? -1 : entries.length) : idx;
  const next = Math.min(entries.length - 1, Math.max(0, from + delta));
  return { ...selectEntry(cursor, cursor.sessionId, entries[next]), mode: "replay" };
}

/** Entries visible in replay: the prefix up to and including the selected identity. */
export function replayPrefix<T extends CursorEntryLike>(cursor: WorkspaceCursor, entries: readonly T[]): readonly T[] {
  if (cursor.mode !== "replay") return entries;
  const idx = cursorIndex(cursor, entries);
  return idx === -1 ? entries : entries.slice(0, idx + 1);
}

/* ── live-view signals: four separate truths, never conflated ── */

export type LiveSignals = {
  runnerReachable: boolean;
  vmRunning: boolean;
  viewerConnected: boolean;
  controlAvailable: boolean;
};

export type LivePhase = "replay" | "human-control" | "live" | "connecting" | "disconnected" | "headless";

export function livePhase(s: LiveSignals & { mode: CursorMode; humanControl: boolean; viewerExpected: boolean }): LivePhase {
  if (s.mode === "replay") return "replay";
  if (s.humanControl) return "human-control";
  if (!s.runnerReachable) return "disconnected";
  if (!s.vmRunning) return "headless";
  if (s.viewerConnected) return "live";
  return s.viewerExpected ? "connecting" : "disconnected";
}

export const LIVE_PHASE_LABEL: Record<LivePhase, string> = {
  replay: "Replay — historical evidence, not the live desktop",
  "human-control": "Human control",
  live: "Live",
  connecting: "Connecting…",
  disconnected: "Disconnected",
  headless: "Headless — no VM attached",
};

/** Bounded viewer reconnect: at most MAX attempts, then honest failure. */
export const MAX_VIEWER_RECONNECTS = 5;
export const shouldReconnectViewer = (attempts: number): boolean => attempts < MAX_VIEWER_RECONNECTS;

/**
 * A viewer postMessage is trusted only from the expected iframe instance.
 * Origin alone is insufficient (daemon origin may serve other frames).
 */
export function isViewerMessage(
  event: { source: unknown; origin: string },
  frameWindow: unknown,
  expectedOrigin: string | null,
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  if (expectedOrigin && event.origin !== expectedOrigin) return false;
  return true;
}

/* ── evidence honesty ── */

export type EvidenceState = "retained" | "expired" | "never-recorded" | "human-control";

export const EVIDENCE_PLACEHOLDER: Record<Exclude<EvidenceState, "retained">, string> = {
  expired: "Screenshot expired — trajectory record retained",
  "never-recorded": "No screenshot retained for this step",
  "human-control": "Not recorded — human control interval",
};

/* ── mobile surfaces ── */

export type MobileSurface = "conversation" | "work" | "context";
export const MOBILE_SURFACES: { id: MobileSurface; label: string }[] = [
  { id: "conversation", label: "Conversation" },
  { id: "work", label: "Work" },
  { id: "context", label: "Context" },
];

/** Attention (approval/takeover) forces the work surface on mobile so controls are reachable. */
export function mobileSurfaceFor(current: MobileSurface, attention: boolean): MobileSurface {
  return attention ? "work" : current;
}
