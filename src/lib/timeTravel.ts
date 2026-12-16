/**
 * Time-travel scrubber logic: pure shaping/clamping/marker math for
 * TimeTravelBar, kept out of the component so it is unit-testable
 * (tests/time-travel.test.mjs). Talks to /api/timeline/* per contract;
 * every field is tolerated missing/null — older sessions and partial
 * frames render quietly instead of breaking the bar. When the API is
 * unavailable (IndexedDB local mode), TimeTravelBar instead maps a locally
 * built SessionTimeline through timelineFromSessionTimeline.
 */

import type { SessionTimeline, TimelineFrame as SessionFrame } from "./timeline";

export type TimelineFrame = {
  stepIndex: number;
  timestamp: string | null;
  actionType: string;
  provider: string | null;
  model: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  checkpointRef: string | null;
  filesTouched: string[];
  status: string;
};

export type TimelineStats = {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalLatencyMs: number;
  stepCount: number;
};

export type TimelineLineage = {
  parentSessionId: string | null;
  forkedFromStep: number | null;
  children: { sessionId: string; forkedFromStep: number | null }[];
};

export type Timeline = { frames: TimelineFrame[]; stats: TimelineStats; lineage: TimelineLineage };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Normalize one raw frame; returns null for entries without a usable step. */
export function shapeFrame(raw: unknown, fallbackIndex: number): TimelineFrame | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const stepIndex = num(r.stepIndex) ?? fallbackIndex;
  return {
    stepIndex,
    timestamp: str(r.timestamp) ?? (num(r.timestamp) !== null ? new Date(num(r.timestamp) as number).toISOString() : null),
    actionType: str(r.actionType) ?? str(r.action) ?? str(r.type) ?? "step",
    provider: str(r.provider),
    model: str(r.model) ?? str(r.modelId),
    latencyMs: num(r.latencyMs),
    inputTokens: num(r.inputTokens),
    outputTokens: num(r.outputTokens),
    checkpointRef: str(r.checkpointRef) ?? str(r.checkpoint) ?? str(r.shadowGitRef),
    filesTouched: Array.isArray(r.filesTouched) ? r.filesTouched.filter((f): f is string => typeof f === "string") : [],
    status: str(r.status) ?? "ok",
  };
}

/** Normalize a whole /api/timeline/[sessionId] payload, frames sorted by step. */
export function shapeTimeline(raw: unknown): Timeline {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const frames = (Array.isArray(r.frames) ? r.frames : [])
    .map((f, i) => shapeFrame(f, i))
    .filter((f): f is TimelineFrame => f !== null)
    .sort((a, b) => a.stepIndex - b.stepIndex);
  const s = (r.stats && typeof r.stats === "object" ? r.stats : {}) as Record<string, unknown>;
  const sum = (pick: (f: TimelineFrame) => number | null) => frames.reduce((acc, f) => acc + (pick(f) ?? 0), 0);
  const lin = (r.lineage && typeof r.lineage === "object" ? r.lineage : {}) as Record<string, unknown>;
  return {
    frames,
    stats: {
      totalInputTokens: num(s.totalInputTokens) ?? sum((f) => f.inputTokens),
      totalOutputTokens: num(s.totalOutputTokens) ?? sum((f) => f.outputTokens),
      totalLatencyMs: num(s.totalLatencyMs) ?? sum((f) => f.latencyMs),
      stepCount: num(s.stepCount) ?? frames.length,
    },
    lineage: {
      parentSessionId: str(lin.parentSessionId),
      forkedFromStep: num(lin.forkedFromStep),
      children: (Array.isArray(lin.children) ? lin.children : [])
        .map((c) => {
          const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
          const sessionId = str(o.sessionId) ?? str(o.id);
          return sessionId ? { sessionId, forkedFromStep: num(o.forkedFromStep) } : null;
        })
        .filter((c): c is { sessionId: string; forkedFromStep: number | null } => c !== null),
    },
  };
}

/**
 * Maps a locally built SessionTimeline (src/lib/timeline.ts, fed from the
 * IndexedDB store) onto the bar's Timeline shape, so the local mode renders
 * through exactly the same code path as the API payload. Fields the local
 * store never recorded (event timestamps, latency, token counts) stay null.
 */
export function timelineFromSessionTimeline(st: SessionTimeline): Timeline {
  const parent = st.lineage.ancestors.length ? st.lineage.ancestors[st.lineage.ancestors.length - 1] : null;
  return {
    frames: st.frames.map((f: SessionFrame) => ({
      stepIndex: f.stepIndex,
      timestamp: f.at,
      actionType: f.action,
      provider: f.provider,
      model: f.model,
      latencyMs: f.latencyMs,
      inputTokens: f.inputTokens,
      outputTokens: f.outputTokens,
      checkpointRef: f.checkpointRef,
      filesTouched: f.filesTouched,
      status: f.status,
    })),
    stats: {
      totalInputTokens: st.stats.inputTokens,
      totalOutputTokens: st.stats.outputTokens,
      totalLatencyMs: st.stats.latencyMs ?? 0,
      stepCount: st.stats.steps,
    },
    lineage: {
      parentSessionId: parent ? parent.parentSessionId : null,
      forkedFromStep: parent ? parent.forkedFromStep : null,
      children: st.lineage.tree.children.map((c) => ({ sessionId: c.sessionId, forkedFromStep: c.forkedFromStep })),
    },
  };
}

/** Clamp a scrubber position into [0, frameCount-1]; empty timeline → 0. */
export function clampStep(step: number, frameCount: number): number {
  if (frameCount <= 0 || !Number.isFinite(step)) return 0;
  return Math.min(frameCount - 1, Math.max(0, Math.round(step)));
}

/** Next play position; `done` when playback reached the final frame. */
export function advanceStep(step: number, frameCount: number): { step: number; done: boolean } {
  const cur = clampStep(step, frameCount);
  if (frameCount <= 1 || cur >= frameCount - 1) return { step: cur, done: true };
  return { step: cur + 1, done: cur + 1 >= frameCount - 1 };
}

export type StepMarker = { index: number; kind: "checkpoint" | "error"; leftPct: number };

/** Subtle track markers: checkpoints (teal) and errors (red), positioned by index. */
export function deriveMarkers(frames: TimelineFrame[]): StepMarker[] {
  if (frames.length <= 1) {
    return frames.flatMap((f, i): StepMarker[] =>
      f.status === "error" || f.status === "failed"
        ? [{ index: i, kind: "error", leftPct: 0 }]
        : f.checkpointRef
          ? [{ index: i, kind: "checkpoint", leftPct: 0 }]
          : [],
    );
  }
  const out: StepMarker[] = [];
  frames.forEach((f, i) => {
    const leftPct = (i / (frames.length - 1)) * 100;
    if (f.status === "error" || f.status === "failed") out.push({ index: i, kind: "error", leftPct });
    else if (f.checkpointRef) out.push({ index: i, kind: "checkpoint", leftPct });
  });
  return out;
}

/** Diff range for the drawer: previous step → current (step 0 diffs against itself). */
export function diffRange(frames: TimelineFrame[], index: number): { from: number; to: number } | null {
  if (!frames.length) return null;
  const i = clampStep(index, frames.length);
  return { from: frames[Math.max(0, i - 1)].stepIndex, to: frames[i].stepIndex };
}

export type ForkRequest = { stepIndex: number; newPrompt?: string; providerOverride?: string; modelOverride?: string };

/** POST /fork body: only defined, non-empty overrides ride along. */
export function forkPayload(frame: TimelineFrame, opts: { newPrompt?: string; providerOverride?: string; modelOverride?: string } = {}): ForkRequest {
  const body: ForkRequest = { stepIndex: frame.stepIndex };
  for (const key of ["newPrompt", "providerOverride", "modelOverride"] as const) {
    const v = opts[key]?.trim();
    if (v) body[key] = v;
  }
  return body;
}

/** New session id out of a fork response, tolerating common shapes. */
export function forkedSessionId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const session = (r.session && typeof r.session === "object" ? r.session : {}) as Record<string, unknown>;
  return str(r.sessionId) ?? str(r.id) ?? str(session.id) ?? str(session.sessionId);
}

export type DiffFile = { path: string; status: string; insertions: number | null; deletions: number | null };
export type DiffSummary = {
  filesChanged: number;
  added: number | null;
  modified: number | null;
  deleted: number | null;
  insertions: number;
  deletions: number;
};
export type StepDiff = { files: DiffFile[]; unified: string; summary: DiffSummary | null };

/** Normalize a /diff payload (structured files and/or unified text, plus an optional recorded summary). */
export function shapeDiff(raw: unknown): StepDiff {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const files = (Array.isArray(r.files) ? r.files : [])
    .map((f) => {
      const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
      const path = str(o.path) ?? str(o.file);
      return path
        ? { path, status: str(o.status) ?? "M", insertions: num(o.insertions) ?? num(o.additions), deletions: num(o.deletions) }
        : null;
    })
    .filter((f): f is DiffFile => f !== null);
  // Recorded checkpoint summary (local mode has no shadow repo to diff against;
  // this is exactly what the daemon recorded — nothing more is invented).
  const sm = (r.summary && typeof r.summary === "object" ? r.summary : {}) as Record<string, unknown>;
  const summary: DiffSummary | null =
    sm.filesChanged === undefined
      ? null
      : {
          filesChanged: num(sm.filesChanged) ?? 0,
          added: num(sm.added),
          modified: num(sm.modified),
          deleted: num(sm.deleted),
          insertions: num(sm.insertions) ?? 0,
          deletions: num(sm.deletions) ?? 0,
        };
  return { files, unified: str(r.unified) ?? str(r.diff) ?? str(r.patch) ?? "", summary };
}

/** Compact fork badge for SessionHistory; null when the session is not a fork. */
export function forkBadge(session: { parentSessionId?: unknown; forkedFromStep?: unknown }): string | null {
  const parent = str(session.parentSessionId);
  if (!parent) return null;
  const step = num(session.forkedFromStep);
  return step !== null ? `forked · step ${step}` : "forked";
}

export const fmtTokens = (n: number | null): string =>
  n === null ? "—" : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n);

export const fmtLatency = (ms: number | null): string =>
  ms === null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s` : `${Math.round(ms)}ms`;
