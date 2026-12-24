/**
 * Shared checkpoint types + pure helpers (docs/notes/08).
 *
 * The daemon owns the shadow-git snapshots and emits one `checkpoint` event per
 * turn ({ turnId, preSha, postSha, filesChanged, insertions, deletions }). Those
 * events are persisted as run_events payloads; the checkpoints table may also
 * carry rows with a git_ref. This module normalizes both sources into
 * CheckpointTurn records and computes diff summaries. No I/O here so the same
 * code runs on the server, in the browser, and in unit tests.
 */

export type CheckpointTurn = {
  /** Stable id: the post-turn snapshot sha when known, else the table row id. */
  id: string;
  sessionId: string;
  runId: string | null;
  seq: number | null;
  turnId: string | null;
  /** Workspace state before the turn (rollback target that undoes the turn). */
  preSha: string | null;
  /** Workspace state after the turn. */
  postSha: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  label: string;
  createdAt: string | null;
  source: "event" | "table";
};

export type DiffFileLike = { path: string; status: "A" | "M" | "D"; insertions: number; deletions: number };

export type DiffSummary = {
  filesChanged: number;
  added: number;
  modified: number;
  deleted: number;
  insertions: number;
  deletions: number;
};

/** Counts added/modified/deleted files and line totals for a diff file list. */
export function summarizeDiff(files: readonly DiffFileLike[]): DiffSummary {
  const s: DiffSummary = { filesChanged: files.length, added: 0, modified: 0, deleted: 0, insertions: 0, deletions: 0 };
  for (const f of files) {
    if (f.status === "A") s.added++;
    else if (f.status === "D") s.deleted++;
    else s.modified++;
    s.insertions += Number(f.insertions) || 0;
    s.deletions += Number(f.deletions) || 0;
  }
  return s;
}

const shaOrNull = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f]{7,64}$/i.test(v) ? v : null);
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Parses a persisted daemon checkpoint event payload; null when it is not one. */
export function parseCheckpointEvent(
  payload: unknown,
  meta: { sessionId: string; runId?: string | null; seq?: number | null; createdAt?: string | null },
): CheckpointTurn | null {
  if (!payload || typeof payload !== "object") return null;
  const ev = payload as Record<string, unknown>;
  if (ev.type !== "winkit" || ev.event !== "checkpoint") return null;
  const preSha = shaOrNull(ev.preSha);
  const postSha = shaOrNull(ev.postSha);
  if (!preSha && !postSha) return null;
  return {
    id: postSha ?? (preSha as string),
    sessionId: meta.sessionId,
    runId: meta.runId ?? null,
    seq: meta.seq ?? null,
    turnId: typeof ev.turnId === "string" && ev.turnId ? ev.turnId : null,
    preSha,
    postSha,
    filesChanged: num(ev.filesChanged),
    insertions: num(ev.insertions),
    deletions: num(ev.deletions),
    label: "",
    createdAt: meta.createdAt ?? null,
    source: "event",
  };
}

/** Normalizes a checkpoints-table row (git_ref is the post-turn snapshot). */
export function checkpointFromRow(row: Record<string, unknown>, sessionId: string): CheckpointTurn | null {
  const gitRef = shaOrNull(row.git_ref ?? row.gitRef);
  const id = gitRef ?? (typeof row.id === "string" && row.id ? row.id : null);
  if (!id) return null;
  const created = row.created_at ?? row.createdAt;
  return {
    id,
    sessionId,
    runId: typeof row.run_id === "string" ? row.run_id : typeof row.runId === "string" ? row.runId : null,
    seq: typeof row.seq === "number" ? row.seq : null,
    turnId: null,
    preSha: null,
    postSha: gitRef,
    filesChanged: 0,
    insertions: 0,
    deletions: 0,
    label: typeof row.label === "string" ? row.label : "",
    createdAt: created ? new Date(created as string).toISOString() : null,
    source: "table",
  };
}

/**
 * Merges checkpoint turns from multiple sources, deduping by postSha (event
 * records win — they carry preSha and diff stats), oldest first.
 */
export function mergeCheckpoints(turns: readonly CheckpointTurn[]): CheckpointTurn[] {
  const byKey = new Map<string, CheckpointTurn>();
  for (const t of turns) {
    const key = t.postSha ?? t.id;
    const prev = byKey.get(key);
    if (!prev || (prev.source === "table" && t.source === "event")) {
      byKey.set(key, prev && t.source === "event" ? { ...t, label: t.label || prev.label, createdAt: t.createdAt ?? prev.createdAt } : t);
    }
  }
  return [...byKey.values()].sort((a, b) => {
    const ta = a.createdAt ?? "";
    const tb = b.createdAt ?? "";
    if (ta !== tb) return ta < tb ? -1 : 1;
    return (a.seq ?? 0) - (b.seq ?? 0);
  });
}

export type RollbackTarget = "pre" | "post";

/**
 * Validates a rollback request against a known checkpoint. Rollback is
 * destructive, so explicit confirmation is mandatory and the target sha must
 * come from the checkpoint record itself — never from the caller.
 */
export function resolveRollbackTarget(
  cp: CheckpointTurn,
  input: { confirm?: unknown; target?: unknown },
): { targetSha: string; target: RollbackTarget } | { error: string; status: number } {
  if (input.confirm !== true) return { error: "rollback requires explicit confirmation", status: 400 };
  const target: RollbackTarget = input.target === "post" ? "post" : "pre";
  const targetSha = target === "post" ? cp.postSha : cp.preSha;
  if (!targetSha) return { error: `checkpoint has no ${target}-turn snapshot to restore`, status: 409 };
  return { targetSha, target };
}
