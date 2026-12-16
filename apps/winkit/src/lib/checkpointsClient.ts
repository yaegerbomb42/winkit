"use client";

/**
 * Browser client for /api/checkpoints. When Postgres is not configured the
 * routes answer 503 { mode: "offline" } and the timeline falls back to the
 * checkpoint turns already in the live entry stream (local mode parity with
 * the inline restore control). A 401/403 means the user is signed out (or the
 * session expired): that is a normal state in local mode, not an error banner,
 * so it is reported as `auth` for the timeline to show a sign-in hint. Any
 * other non-ok status is a hard error.
 */
import type { CheckpointTurn, RollbackTarget } from "./checkpointSummary";
import { formatErrorForLog } from "@/lib/errorInfo";

export type CheckpointsResult =
  | { kind: "ok"; turns: CheckpointTurn[] }
  /** API offline (no database): keep showing the live entry-stream turns. */
  | { kind: "offline" }
  /** Signed out: show "Sign in to view checkpoints" instead of an error. */
  | { kind: "auth" };

export async function fetchCheckpoints(sessionId: string): Promise<CheckpointsResult> {
  const r = await fetch("/api/checkpoints?sessionId=" + encodeURIComponent(sessionId), {
    credentials: "same-origin",
    cache: "no-store",
  }).catch((e) => { console.warn("[b3:fetchCheckpoints]", formatErrorForLog(e)); return null; });
  if (!r || r.status === 503) return { kind: "offline" };
  if (r.status === 401 || r.status === 403) return { kind: "auth" };
  if (!r.ok) throw new Error(`checkpoints unavailable (${r.status})`);
  const j = (await r.json().catch(() => ({}))) as { checkpoints?: CheckpointTurn[] };
  return { kind: "ok", turns: Array.isArray(j.checkpoints) ? j.checkpoints : [] };
}

export type RollbackAuthorization = { targetSha: string } | { offline: true };

/**
 * Asks the server to authorize rolling back to a checkpoint. The returned
 * targetSha comes from the persisted checkpoint record; the caller restores
 * it via the daemon. Offline mode returns { offline: true } and the caller
 * uses the sha from the live checkpoint event, as the inline control does.
 */
export async function authorizeCheckpointRollback(
  sessionId: string,
  checkpointId: string,
  target: RollbackTarget,
): Promise<RollbackAuthorization> {
  const r = await fetch("/api/checkpoints/" + encodeURIComponent(checkpointId) + "/rollback", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId, confirm: true, target }),
    cache: "no-store",
  }).catch((e) => { console.warn("[b3:authorizeCheckpointRollback]", formatErrorForLog(e)); return null; });
  if (!r) throw new Error("app server unreachable");
  if (r.status === 503) return { offline: true };
  const j = (await r.json().catch(() => ({}))) as { targetSha?: string; error?: string };
  if (!r.ok || !j.targetSha) throw new Error(j.error || `rollback not authorized (${r.status})`);
  return { targetSha: j.targetSha };
}
