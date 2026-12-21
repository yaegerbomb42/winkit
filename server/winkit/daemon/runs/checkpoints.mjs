/**
 * Journal checkpoints for long-running (Persistent Mode) trajectories.
 *
 * Support layer only: the persistent engine/governor/UI live elsewhere.
 * This module gives the daemon a durable, restart-surviving checkpoint
 * record per run so a chained trajectory can resume after daemon restart,
 * machine sleep, or tab close — state lives on disk, not in a tab.
 *
 * A checkpoint binds: run id, parent run id (chain link), journal seq +
 * head hash it was taken at, wall-clock budget snapshot (opaque to this
 * layer; the governor owns budget math), and a small JSON state blob.
 * Writes are atomic; reads fail closed: a corrupt newest checkpoint falls
 * back to the previous valid one, and a terminal checkpoint never resumes.
 */
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

export const CHECKPOINT_VERSION = 1;
export const CHECKPOINT_STATUSES = Object.freeze(["active", "paused", "terminal"]);
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_STATE_BYTES = 64 * 1024;

export function validateCheckpoint(cp) {
  if (!cp || typeof cp !== "object" || Array.isArray(cp)) return "checkpoint must be an object";
  if (cp.version !== CHECKPOINT_VERSION) return "unsupported checkpoint version";
  if (!RUN_ID_RE.test(cp.runId ?? "")) return "invalid runId";
  if (cp.parentRunId != null && !RUN_ID_RE.test(cp.parentRunId)) return "invalid parentRunId";
  if (cp.parentRunId === cp.runId) return "checkpoint cannot be its own parent";
  if (!Number.isInteger(cp.checkpointSeq) || cp.checkpointSeq < 1) return "checkpointSeq must be a positive integer";
  if (!Number.isInteger(cp.journalSeq) || cp.journalSeq < 0) return "journalSeq must be a non-negative integer";
  if (cp.journalHead != null && typeof cp.journalHead !== "string") return "journalHead must be a string or null";
  if (!CHECKPOINT_STATUSES.includes(cp.status)) return "invalid checkpoint status";
  if (!Number.isFinite(cp.takenAt)) return "takenAt must be a timestamp";
  if (cp.budget != null && (typeof cp.budget !== "object" || Array.isArray(cp.budget))) return "budget must be an object or null";
  if (cp.state != null) {
    let bytes;
    try { bytes = Buffer.byteLength(JSON.stringify(cp.state), "utf8"); }
    catch { return "state is not JSON-serializable"; }
    if (bytes > MAX_STATE_BYTES) return `state exceeds ${MAX_STATE_BYTES} bytes`;
  }
  return null;
}

const fileFor = (dir, runId, seq) => path.join(dir, `${runId}.checkpoint-${seq}.json`);

/**
 * Atomically persist a checkpoint. Throws on invalid input (fail closed).
 * Idempotent under crash-retry: rewriting the identical snapshot at the
 * same seq is a no-op success, but a different snapshot at an existing seq
 * (valid or corrupt) is a conflict — the resume point is never silently
 * replaced and corrupt evidence is never overwritten. Callers allocate
 * fresh seqs via nextCheckpointSeq, which skips corrupt files too.
 */
export function writeCheckpoint(dir, cp) {
  const problem = validateCheckpoint(cp);
  if (problem) throw new Error(`invalid checkpoint: ${problem}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = fileFor(dir, cp.runId, cp.checkpointSeq);
  const data = JSON.stringify(cp);
  let existing = null;
  try { existing = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (existing !== null) {
    const canonical = (v) => {
      if (Array.isArray(v)) return v.map(canonical);
      if (v && typeof v === "object") {
        return Object.fromEntries(Object.keys(v).sort((a, b) => a.localeCompare(b)).map((k) => [k, canonical(v[k])]));
      }
      return v;
    };
    let same = false;
    try { same = JSON.stringify(canonical(JSON.parse(existing))) === JSON.stringify(canonical(cp)); } catch { same = false; }
    if (same) return file;
    throw new Error(`checkpoint already exists (conflict): ${cp.runId} seq ${cp.checkpointSeq}`);
  }
  writeFileAtomicSync(file, data, { mode: 0o600 });
  return file;
}

/** All valid checkpoints for a run, ascending seq. Corrupt files are skipped and reported. */
export function listCheckpoints(dir, runId) {
  if (!RUN_ID_RE.test(runId ?? "")) return { checkpoints: [], corrupt: [] };
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return { checkpoints: [], corrupt: [] }; }
  const prefix = `${runId}.checkpoint-`;
  const checkpoints = [], corrupt = [];
  for (const name of names.filter((n) => n.startsWith(prefix) && n.endsWith(".json")).sort()) {
    try {
      const cp = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      if (validateCheckpoint(cp) || cp.runId !== runId) corrupt.push(name);
      else checkpoints.push(cp);
    } catch { corrupt.push(name); }
  }
  checkpoints.sort((a, b) => a.checkpointSeq - b.checkpointSeq);
  // Duplicate seq on disk is ambiguity: keep first, report the rest corrupt.
  const seen = new Set(), deduped = [];
  for (const cp of checkpoints) {
    if (seen.has(cp.checkpointSeq)) { corrupt.push(`${runId}.checkpoint-${cp.checkpointSeq}.json (duplicate)`); continue; }
    seen.add(cp.checkpointSeq); deduped.push(cp);
  }
  return { checkpoints: deduped, corrupt };
}

/**
 * Resume candidate after a restart: the newest valid checkpoint, unless it
 * is terminal (never resume) or none exist. Corrupt newest files fall back
 * to the previous valid checkpoint and are named in `corrupt`.
 */
export function resumeCandidate(dir, runId) {
  const { checkpoints, corrupt } = listCheckpoints(dir, runId);
  const latest = checkpoints[checkpoints.length - 1] ?? null;
  if (!latest) return { checkpoint: null, reason: "no-checkpoint", corrupt };
  if (latest.status === "terminal") return { checkpoint: null, reason: "terminal", corrupt };
  return { checkpoint: latest, reason: corrupt.length ? "recovered-after-corrupt" : "ok", corrupt };
}

/**
 * Next checkpoint seq for a run (monotonic across restarts). Corrupt files
 * count too: allocating their seq would either overwrite the evidence or
 * collide with writeCheckpoint's conflict refusal, wedging recovery.
 */
export function nextCheckpointSeq(dir, runId) {
  if (!RUN_ID_RE.test(runId ?? "")) return 1;
  const { checkpoints } = listCheckpoints(dir, runId);
  let max = checkpoints.at(-1)?.checkpointSeq ?? 0;
  const prefix = `${runId}.checkpoint-`;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return max + 1; }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const seq = Number(name.slice(prefix.length, -".json".length));
    if (Number.isSafeInteger(seq) && seq > max) max = seq;
  }
  return max + 1;
}
