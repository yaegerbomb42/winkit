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
 *
 * Step 59 audit invariants (resume exactly-once): a checkpoint file is only
 * valid when its filename seq equals its content seq, it is a regular file
 * (never a planted symlink) within the size bound, journalSeq never regresses
 * across ascending checkpointSeq, and terminal is absorbing — anything after
 * a terminal checkpoint is corrupt evidence, never a resurrection. Publishing
 * is exclusive (hard-link), so concurrent same-seq writers get exactly one
 * winner instead of a silent overwrite.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CHECKPOINT_VERSION = 1;
export const CHECKPOINT_STATUSES = Object.freeze(["active", "paused", "terminal"]);
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_STATE_BYTES = 64 * 1024;
const MAX_BUDGET_BYTES = 64 * 1024;
const MAX_JOURNAL_HEAD_CHARS = 256;
// state + budget caps plus envelope overhead; anything larger on disk was
// not written by writeCheckpoint and is not parsed into memory as valid.
const MAX_CHECKPOINT_BYTES = 256 * 1024;

export function validateCheckpoint(cp) {
  if (!cp || typeof cp !== "object" || Array.isArray(cp)) return "checkpoint must be an object";
  if (cp.version !== CHECKPOINT_VERSION) return "unsupported checkpoint version";
  if (!RUN_ID_RE.test(cp.runId ?? "")) return "invalid runId";
  if (cp.parentRunId != null && !RUN_ID_RE.test(cp.parentRunId)) return "invalid parentRunId";
  if (cp.parentRunId === cp.runId) return "checkpoint cannot be its own parent";
  if (!Number.isSafeInteger(cp.checkpointSeq) || cp.checkpointSeq < 1) return "checkpointSeq must be a positive safe integer";
  if (!Number.isSafeInteger(cp.journalSeq) || cp.journalSeq < 0) return "journalSeq must be a non-negative safe integer";
  if (cp.journalHead != null && (typeof cp.journalHead !== "string" || cp.journalHead.length > MAX_JOURNAL_HEAD_CHARS)) {
    return `journalHead must be a string of at most ${MAX_JOURNAL_HEAD_CHARS} chars or null`;
  }
  if (!CHECKPOINT_STATUSES.includes(cp.status)) return "invalid checkpoint status";
  if (!Number.isFinite(cp.takenAt) || cp.takenAt < 0) return "takenAt must be a non-negative timestamp";
  if (cp.budget != null) {
    if (typeof cp.budget !== "object" || Array.isArray(cp.budget)) return "budget must be an object or null";
    let budgetBytes;
    try { budgetBytes = Buffer.byteLength(JSON.stringify(cp.budget), "utf8"); }
    catch { return "budget is not JSON-serializable"; }
    if (budgetBytes > MAX_BUDGET_BYTES) return `budget exceeds ${MAX_BUDGET_BYTES} bytes`;
  }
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
  try {
    const st = fs.lstatSync(file);
    // A planted symlink/non-regular file at the checkpoint path is a
    // conflict, never read through or silently replaced.
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`checkpoint already exists (conflict): ${cp.runId} seq ${cp.checkpointSeq}`);
    }
    existing = fs.readFileSync(file, "utf8");
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (existing !== null) {
    let same = false;
    try { same = canonicalEqual(JSON.parse(existing), cp); } catch { same = false; }
    if (same) return file;
    throw new Error(`checkpoint already exists (conflict): ${cp.runId} seq ${cp.checkpointSeq}`);
  }
  // Ordering invariants vs the existing valid lineage: terminal is
  // absorbing and journalSeq is monotonic in checkpointSeq, so a stale or
  // post-terminal snapshot can never become (or corrupt) the resume point.
  const { checkpoints: lineage } = listCheckpoints(dir, cp.runId);
  if (lineage.some((c) => c.status === "terminal")) {
    throw new Error(`checkpoint after terminal refused: ${cp.runId} seq ${cp.checkpointSeq}`);
  }
  if (lineage.some((c) => (c.checkpointSeq < cp.checkpointSeq && c.journalSeq > cp.journalSeq) ||
                           (c.checkpointSeq > cp.checkpointSeq && c.journalSeq < cp.journalSeq))) {
    throw new Error(`checkpoint journalSeq regression refused (monotonic): ${cp.runId} seq ${cp.checkpointSeq}`);
  }
  publishExclusiveSync(dir, file, data, cp);
  return file;
}

/**
 * Publish via temp file + hard-link: link(2) fails with EEXIST if the
 * destination appeared since the existence check, so two concurrent writers
 * at the same seq cannot both succeed with a silent overwrite (rename would
 * allow exactly that). An identical snapshot winning the race is still an
 * idempotent success; a different one is a conflict.
 */
function publishExclusiveSync(dir, file, data, cp) {
  let tmp = null, fd = null;
  try {
    for (let attempt = 0; attempt < 8 && fd === null; attempt++) {
      tmp = path.join(dir, ".tmp-ckpt-" + process.pid + "-" + crypto.randomBytes(6).toString("hex"));
      try { fd = fs.openSync(tmp, "wx", 0o600); }
      catch (e) { if (e.code !== "EEXIST") throw e; }
    }
    if (fd === null) throw new Error("could not allocate checkpoint temp file");
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); fd = null; }
    try { fs.chmodSync(tmp, 0o600); } catch {}
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let same = false;
      try {
        const st = fs.lstatSync(file);
        if (st.isFile() && !st.isSymbolicLink()) {
          same = canonicalEqual(JSON.parse(fs.readFileSync(file, "utf8")), cp);
        }
      } catch { same = false; }
      if (!same) throw new Error(`checkpoint already exists (conflict): ${cp.runId} seq ${cp.checkpointSeq}`);
    }
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
  }
}

function canonicalEqual(a, b) {
  const canonical = (v) => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort((x, y) => x.localeCompare(y)).map((k) => [k, canonical(v[k])]));
    }
    return v;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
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
      // Filename seq is part of the record: canonical decimal, and it must
      // equal the content seq — a renamed/planted file cannot impersonate a
      // later (or earlier) resume point.
      const seqText = name.slice(prefix.length, -".json".length);
      const fileSeq = /^\d+$/.test(seqText) ? Number(seqText) : NaN;
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (!Number.isSafeInteger(fileSeq) || String(fileSeq) !== seqText ||
          st.isSymbolicLink() || !st.isFile() || st.size > MAX_CHECKPOINT_BYTES) {
        corrupt.push(name); continue;
      }
      const cp = JSON.parse(fs.readFileSync(full, "utf8"));
      if (validateCheckpoint(cp) || cp.runId !== runId || cp.checkpointSeq !== fileSeq) corrupt.push(name);
      else checkpoints.push(cp);
    } catch { corrupt.push(name); }
  }
  checkpoints.sort((a, b) => a.checkpointSeq - b.checkpointSeq);
  // Ordering invariants: journalSeq monotonic in checkpointSeq and terminal
  // absorbing. Violators are corrupt evidence, excluded from the lineage so
  // resume falls back to the last honest checkpoint (or stays terminal).
  const deduped = [];
  let maxJournalSeq = -1, terminalSeen = false;
  for (const cp of checkpoints) {
    if (terminalSeen || cp.journalSeq < maxJournalSeq) {
      corrupt.push(`${runId}.checkpoint-${cp.checkpointSeq}.json`);
      continue;
    }
    maxJournalSeq = cp.journalSeq;
    if (cp.status === "terminal") terminalSeen = true;
    deduped.push(cp);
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
