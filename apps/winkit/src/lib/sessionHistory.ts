/**
 * Session history helpers (docs/notes/05): title derivation, relative time, search
 * matching and checkpoint branching. Pure and isomorphic so the browser UI, the
 * IndexedDB fallback and the unit tests share one implementation.
 */

import type { SessionBundle, StoredCheckpoint, StoredContext, StoredEvent, StoredRun, StoredSession } from "./storage";

export const SESSION_TITLE_DEFAULT = "New session";
export const SESSION_TITLE_MAX = 72;

/** Strips light markdown/prefix noise so a prompt becomes a readable session title. */
function cleanTitleLine(line: string): string {
  return line
    .replace(/^[\s>*#\-+`~]+/, "")
    .replace(/`+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Clean truncated title from the first user prompt. Returns SESSION_TITLE_DEFAULT
 * for empty/whitespace input so callers can skip the update.
 */
export function autoTitle(prompt: string, max = SESSION_TITLE_MAX): string {
  const text = String(prompt ?? "");
  // Prefer the first non-empty, non-fenced line; fall back to the raw text.
  let line = "";
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^```/.test(l)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const cleaned = cleanTitleLine(l);
    if (cleaned) {
      line = cleaned;
      break;
    }
  }
  if (!line) line = cleanTitleLine(text.split(/\r?\n/).find((l) => l.trim()) ?? "");
  if (!line) return SESSION_TITLE_DEFAULT;
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.5 ? cut.slice(0, at) : cut).trimEnd() + "…";
}

/** Human relative timestamp for the session list ("just now", "5m ago", "3d ago", date). */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const d = Math.max(0, now - t);
  if (d < 45_000) return "just now";
  const m = Math.round(d / 60_000);
  if (m < 60) return m + "m ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + "h ago";
  const days = Math.round(h / 24);
  if (days < 7) return days + "d ago";
  return new Date(t).toISOString().slice(0, 10);
}

/** Every whitespace-separated token must match (case-insensitive) somewhere in the text. */
export function matchesQuery(query: string, texts: (string | null | undefined)[]): boolean {
  const tokens = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = texts.filter(Boolean).join("\n").toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export type SessionSearchHit = { session: StoredSession; snippet: string; runCount: number };

/**
 * Local (IndexedDB) full-text search mirroring the server query: a session matches
 * when its title, a run prompt, or an activity event's text/detail contains the query.
 * The snippet is the first matching prompt or event line.
 */
export function searchBundle(bundle: Pick<SessionBundle, "session" | "runs" | "events">, query: string): SessionSearchHit | null {
  const q = String(query ?? "").trim();
  if (!q) return { session: bundle.session, snippet: "", runCount: bundle.runs.length };
  const prompt = bundle.runs.find((r) => matchesQuery(q, [r.prompt]));
  let snippet = prompt ? prompt.prompt : "";
  if (!prompt) {
    for (const e of bundle.events) {
      const payload = (e.payload ?? {}) as Record<string, unknown>;
      const text = typeof payload.text === "string" ? payload.text : typeof payload.detail === "string" ? payload.detail : "";
      if (text && matchesQuery(q, [text])) {
        snippet = text;
        break;
      }
    }
  }
  const matched = matchesQuery(q, [bundle.session.title]) || !!prompt || !!snippet;
  return matched ? { session: bundle.session, snippet: snippet.replace(/\s+/g, " ").slice(0, 160), runCount: bundle.runs.length } : null;
}

/** Pinned sessions first, then most recently updated. */
export function sortSessions<T extends Pick<StoredSession, "pinned" | "updatedAt">>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export const branchTitle = (title: string): string => ("↳ " + (title || SESSION_TITLE_DEFAULT)).slice(0, 200);

export type BranchPlan = {
  title: string;
  workspaceId: string;
  providerProfileId: string | null;
  run: { id: string; prompt: string };
  events: StoredEvent[];
  contexts: Omit<StoredContext, "id" | "sessionId">[];
  checkpoints: { label: string; gitRef: string | null; seq: number | null }[];
  /** Events kept out of the branch (after the cut). */
  dropped: number;
};

/**
 * Plans a fork of a session from a checkpoint/turn.
 *
 * The branch copies the visible history up to the cut (inclusive) into a single
 * synthetic run, plus the session's contexts and the checkpoint rows of the
 * included runs. It starts a fresh Claude session (claudeSessionId is not
 * copied): Claude Code cannot fork an existing conversation server-side, so the
 * agent gets a clean context while the log keeps the prior turns for reference.
 */
export function branchPlan(
  bundle: Pick<SessionBundle, "session" | "runs" | "events" | "contexts" | "checkpoints">,
  opts: { newRunId: string; fromRunId?: string | null; fromSeq?: number | null },
): BranchPlan {
  const runsByTime = [...bundle.runs].sort(
    (a, b) => String(a.startedAt ?? "").localeCompare(String(b.startedAt ?? "")) || a.id.localeCompare(b.id),
  );
  const runOrder = new Map(runsByTime.map((r, i) => [r.id, i]));
  const seenIdentity = new Set<string>();
  const ordered = [...bundle.events]
    .sort((a, b) => (runOrder.get(a.runId) ?? Number.MAX_SAFE_INTEGER) - (runOrder.get(b.runId) ?? Number.MAX_SAFE_INTEGER) || a.seq - b.seq)
    .filter((e) => {
      const key = e.runId + "\u0000" + e.seq;
      if (seenIdentity.has(key)) return false;
      seenIdentity.add(key);
      return true;
    });
  let cut = -1;
  if (opts.fromRunId) {
    const runEvents = ordered.filter((e) => e.runId === opts.fromRunId);
    const seq = typeof opts.fromSeq === "number" ? opts.fromSeq : runEvents.reduce((m, e) => Math.max(m, e.seq), 0);
    for (let i = 0; i < ordered.length; i++) if (ordered[i].runId === opts.fromRunId && ordered[i].seq <= seq) cut = i;
  } else {
    cut = ordered.length - 1;
  }
  const kept = cut >= 0 ? ordered.slice(0, cut + 1) : [];
  const keptRunIds = new Set(kept.map((e) => e.runId));
  // Renumber monotonically into the synthetic run (per-run seqs would collide
  // in the (runId, seq) store); original identity rides along as provenance.
  const newSeqByOrigin = new Map(kept.map((e, i) => [e.runId + "\u0000" + e.seq, i + 1]));
  const cutRun = bundle.runs.find((r) => r.id === opts.fromRunId);
  const checkpoints: BranchPlan["checkpoints"] = bundle.checkpoints
    .filter(
      (c: StoredCheckpoint) =>
        !c.runId ||
        (keptRunIds.has(c.runId) &&
          (typeof c.seq !== "number" || newSeqByOrigin.has(c.runId + "\u0000" + c.seq))),
    )
    .map((c) => ({
      label: c.label,
      gitRef: c.gitRef,
      seq: c.runId && typeof c.seq === "number" ? (newSeqByOrigin.get(c.runId + "\u0000" + c.seq) ?? null) : null,
    }));
  return {
    title: branchTitle(bundle.session.title),
    workspaceId: bundle.session.workspaceId,
    providerProfileId: bundle.session.providerProfileId,
    run: {
      id: opts.newRunId,
      prompt: "Branched from " + (bundle.session.title || SESSION_TITLE_DEFAULT) + (cutRun ? " · " + (cutRun.prompt || cutRun.id).slice(0, 80) : " · latest turn"),
    },
    events: kept.map((e, i) => ({
      ...e,
      runId: opts.newRunId,
      seq: i + 1,
      origin: e.origin ?? { runId: e.runId, seq: e.seq },
    })),
    contexts: bundle.contexts.map((c) => ({ kind: c.kind, label: c.label, source: c.source })),
    checkpoints,
    dropped: ordered.length - kept.length,
  };
}

/** Confirms a destructive action: the second call within `windowMs` is the real one. */
export function confirmTwice(state: { id: string | null; at: number }, id: string, now = Date.now(), windowMs = 5000): { confirmed: boolean; next: { id: string | null; at: number } } {
  if (state.id === id && now - state.at <= windowMs) return { confirmed: true, next: { id: null, at: 0 } };
  return { confirmed: false, next: { id, at: now } };
}

/** Aggregate status label for a listed session. */
export function sessionStatus(s: Pick<StoredSession, "archivedAt">, activeRun?: Pick<StoredRun, "status"> | null): "active" | "running" | "archived" {
  if (activeRun && (activeRun.status === "running" || activeRun.status === "paused")) return "running";
  if (s.archivedAt) return "archived";
  return "active";
}
