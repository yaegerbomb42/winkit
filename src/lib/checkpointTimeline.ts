/**
 * Shadow-checkpoint timeline model (docs/notes/08): pure helpers behind
 * CheckpointTimeline. The daemon takes a shadow-git snapshot before and
 * after every turn; this module decides which restores are honestly
 * available for a turn and summarizes the list. No I/O — the component
 * authorizes via /api/checkpoints/:id/rollback and materializes via the
 * daemon's rollbackWorkspace. A restore is only offered when its snapshot
 * sha exists on the record; nothing here invents a checkpoint.
 */
import type { CheckpointTurn, RollbackTarget } from "./checkpointSummary";

export const CHECKPOINT_EMPTY_NOTE =
  "No checkpoints yet — a shadow snapshot of the workspace is taken before each turn, so any turn can be rolled back or restored to.";

export type RestoreAction = {
  target: RollbackTarget;
  /** Snapshot sha from the checkpoint record, never from the caller. */
  sha: string;
  label: string;
  confirmLabel: string;
  /** Non-null when the restore exists but cannot run right now. */
  disabledReason: string | null;
};

/**
 * Restores available for one turn, oldest-state first:
 * - "pre" (roll back): only when the turn changed files and a pre-turn
 *   snapshot exists — undoing a no-change turn is not a real action.
 * - "post" (restore this point): whenever a post-turn snapshot exists;
 *   disabled with the reason named when it is already the latest point
 *   or while the agent is running.
 */
export function restoreActions(
  cp: CheckpointTurn,
  opts: { index: number; isLatest: boolean; running: boolean },
): RestoreAction[] {
  const actions: RestoreAction[] = [];
  const runningReason = opts.running ? "Unavailable while the agent is running" : null;
  if (cp.preSha && cp.filesChanged > 0) {
    actions.push({
      target: "pre",
      sha: cp.preSha,
      label: "Roll back",
      confirmLabel: `Confirm rollback to before turn ${opts.index + 1}`,
      disabledReason: runningReason,
    });
  }
  if (cp.postSha) {
    actions.push({
      target: "post",
      sha: cp.postSha,
      label: "Restore this point",
      confirmLabel: `Confirm restore to after turn ${opts.index + 1}`,
      disabledReason: runningReason ?? (opts.isLatest ? "Already the latest checkpoint" : null),
    });
  }
  return actions;
}

export type CheckpointTotals = {
  turns: number;
  changedTurns: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
  latestId: string | null;
};

/** List-level totals for the header strip; turns are oldest-first. */
export function checkpointTotals(turns: readonly CheckpointTurn[]): CheckpointTotals {
  const t: CheckpointTotals = {
    turns: turns.length,
    changedTurns: 0,
    filesChanged: 0,
    insertions: 0,
    deletions: 0,
    latestId: turns.length ? turns[turns.length - 1].id : null,
  };
  for (const cp of turns) {
    if (cp.filesChanged > 0) t.changedTurns++;
    t.filesChanged += cp.filesChanged;
    t.insertions += cp.insertions;
    t.deletions += cp.deletions;
  }
  return t;
}

/** Recorded label when the checkpoint carries one, else its turn number. */
export function checkpointHeadline(cp: CheckpointTurn, index: number): string {
  return cp.label.trim() || `turn ${index + 1}`;
}

/** Relative age ("5m ago") or null when no trustworthy timestamp exists. */
export function checkpointAge(createdAt: string | null, nowMs: number): string | null {
  if (!createdAt) return null;
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return null;
  const secs = Math.max(0, Math.floor((nowMs - then) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
