/**
 * Server-side checkpoint listing + rollback authorization (docs/notes/08).
 *
 * The shadow-git snapshots themselves live in the daemon/VM, so the Next.js
 * server cannot restore /workspace directly. What it can do — and what these
 * functions enforce — is ownership: a checkpoint is only listable, diffable,
 * or rollback-authorized for the owner of its session, and the rollback target
 * sha always comes from the persisted checkpoint record, never the caller.
 * The browser then executes the restore against the daemon with the
 * authorized targetSha (existing /workspace/rollback, which itself refuses
 * while a run is active and snapshots a safety backup first).
 */
import {
  checkpointFromRow,
  mergeCheckpoints,
  parseCheckpointEvent,
  resolveRollbackTarget,
  type CheckpointTurn,
} from "@/lib/checkpointSummary";

export type QueryFn = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** True when the session exists and belongs to the owner (same rule as run APIs). */
export async function sessionOwnedBy(q: QueryFn, owner: string, sessionId: string): Promise<boolean> {
  const r = await q("select id from sessions where id = $1 and owner_id = $2", [sessionId, owner]);
  return !!r.rows[0];
}

/**
 * Lists a session's turn checkpoints, merged from persisted daemon checkpoint
 * events (pre/post sha + diff stats) and checkpoints-table rows. Returns null
 * when the session is not the owner's — callers answer 404, never leaking
 * whether another owner's session exists.
 */
export async function listCheckpoints(
  q: QueryFn,
  owner: string,
  sessionId: string,
  runId?: string | null,
): Promise<CheckpointTurn[] | null> {
  if (!(await sessionOwnedBy(q, owner, sessionId))) return null;
  const [events, rows] = await Promise.all([
    q(
      `select run_id, seq, raw_payload, created_at from run_events
       where run_id in (select id from runs where session_id = $1)
         and raw_payload->>'event' = 'checkpoint'
       order by created_at asc, seq asc`,
      [sessionId],
    ),
    q("select * from checkpoints where session_id = $1 order by created_at asc", [sessionId]),
  ]);
  const turns: CheckpointTurn[] = [];
  for (const e of events.rows) {
    const cp = parseCheckpointEvent(e.raw_payload, {
      sessionId,
      runId: typeof e.run_id === "string" ? e.run_id : null,
      seq: typeof e.seq === "number" ? e.seq : null,
      createdAt: e.created_at ? new Date(e.created_at as string).toISOString() : null,
    });
    if (cp) turns.push(cp);
  }
  for (const r of rows.rows) {
    const cp = checkpointFromRow(r, sessionId);
    if (cp) turns.push(cp);
  }
  const merged = mergeCheckpoints(turns);
  return runId ? merged.filter((t) => t.runId === runId) : merged;
}

/** One checkpoint by id (postSha or table id) within an owned session. */
export async function getCheckpoint(
  q: QueryFn,
  owner: string,
  sessionId: string,
  checkpointId: string,
): Promise<CheckpointTurn | null> {
  const all = await listCheckpoints(q, owner, sessionId);
  if (!all) return null;
  return all.find((t) => t.id === checkpointId || t.postSha === checkpointId) ?? null;
}

/**
 * Authorizes a rollback: session ownership, checkpoint existence inside that
 * session, and explicit confirmation are all required. On success returns the
 * target sha from the checkpoint record for the browser to restore via the
 * daemon. Returns { status, error } shaped failures for the route to relay.
 */
export async function authorizeRollback(
  q: QueryFn,
  owner: string,
  sessionId: string,
  checkpointId: string,
  input: { confirm?: unknown; target?: unknown },
): Promise<
  | { ok: true; checkpoint: CheckpointTurn; targetSha: string; target: "pre" | "post" }
  | { ok: false; status: number; error: string }
> {
  const cp = await getCheckpoint(q, owner, sessionId, checkpointId);
  if (!cp) return { ok: false, status: 404, error: "checkpoint not found" };
  const resolved = resolveRollbackTarget(cp, input);
  if ("error" in resolved) return { ok: false, status: resolved.status, error: resolved.error };
  return { ok: true, checkpoint: cp, targetSha: resolved.targetSha, target: resolved.target };
}
