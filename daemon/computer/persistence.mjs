// Per-user persistence for the as-needed computer (VM/container).
//
// One user = one persistent workspace + one durable journal + checkpoints,
// independent of any ephemeral session/container. The workspace is the ONLY
// directory mounted into the container (and the cwd Claude Code runs in), so
// files survive suspend/resume, container recreation and daemon restarts.
// Journal/checkpoints live in a sibling state dir that is NEVER mounted:
// code running inside the computer cannot rewrite its own history.
//
// Journal: append-only NDJSON, monotonic seq, sha256 hash chain
// (hash = sha256(prevHash + canonical record)). Reads verify the chain and
// fail closed: the first corrupt/tampered record and everything after it is
// reported, never silently trusted. Intent records are appended BEFORE a
// lifecycle effect and outcome records after it, so a crash in between is
// visible on reconcile as UNCERTAIN — never assumed done or not-done.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeCheckpoint, resumeCandidate, nextCheckpointSeq } from "../runs/checkpoints.mjs";

export const JOURNAL_VERSION = 1;
const GENESIS = "0".repeat(64);

/** Filesystem-safe, collision-resistant per-user key (sanitize + hash). */
export function userKey(userId) {
  const raw = String(userId ?? "");
  if (!raw) throw new Error("userId required");
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "user";
  const hash = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 10);
  return `${safe}-${hash}`;
}

/** Legacy Claude workspace key (pre-unification sanitize-only scheme). */
export function legacyUserKey(userId) {
  return String(userId ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
}

export function userDir(rootDir, userId) {
  return path.join(rootDir, userKey(userId));
}
/** Persistent workspace: mounted into the container, Claude Code cwd. */
export function userWorkspaceDir(rootDir, userId) {
  return path.join(userDir(rootDir, userId), "work");
}
/** Daemon-only state (journal/checkpoints). Never mounted into the VM. */
export function userStateDir(rootDir, userId) {
  return path.join(userDir(rootDir, userId), "state");
}

/**
 * Resolve the workspace for a user, preferring an existing legacy Claude
 * workspace (HOME/workspaces/<sanitized>/work) over creating a fresh one,
 * so unification does not orphan files a user already has. New users get
 * the hashed layout. `rootDir` is the shared workspaces root for both.
 */
export function resolveUserWorkspace(rootDir, userId, fsImpl = fs) {
  const current = userWorkspaceDir(rootDir, userId);
  if (fsImpl.existsSync(current)) return current;
  const legacy = path.join(rootDir, legacyUserKey(userId), "work");
  if (legacy !== current && fsImpl.existsSync(legacy)) return legacy;
  return current;
}

function recordHash(prevHash, rec) {
  const { hash: _h, ...body } = rec;
  return crypto.createHash("sha256").update(prevHash + "\n" + JSON.stringify(body)).digest("hex");
}

export class UserJournal {
  constructor(rootDir, userId, { now = Date.now } = {}) {
    this.dir = userStateDir(rootDir, userId);
    this.file = path.join(this.dir, "journal.ndjson");
    this.userId = String(userId);
    this.now = now;
    this._head = null; // {seq, hash} cache, loaded lazily from disk
  }

  /** Verified read: {records, corruptAt, headSeq, headHash}. */
  read() {
    let raw = "";
    try { raw = fs.readFileSync(this.file, "utf8"); } catch { return { records: [], corruptAt: null, headSeq: 0, headHash: GENESIS }; }
    const records = [];
    let prevHash = GENESIS, corruptAt = null;
    const lines = raw.split("\n").filter((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { corruptAt = i + 1; break; }
      const expectSeq = records.length + 1;
      if (rec?.v !== JOURNAL_VERSION || rec.seq !== expectSeq || rec.prevHash !== prevHash
        || rec.hash !== recordHash(prevHash, rec)) { corruptAt = expectSeq; break; }
      records.push(rec);
      prevHash = rec.hash;
    }
    return { records, corruptAt, headSeq: records.length, headHash: prevHash };
  }

  #loadHead() {
    // Always re-read from disk: lifecycle ops each hold their own
    // UserJournal for the same user, and a cached head goes stale the
    // moment a concurrent op appends — the next append then writes a
    // duplicate seq with a stale prevHash and corrupts the chain
    // permanently. Append is synchronous, so reload+write is atomic
    // against other in-process writers. Lifecycle journals hold a
    // handful of records per op, so the re-read is cheap.
    const { headSeq, headHash, corruptAt } = this.read();
    this._head = { seq: headSeq, hash: headHash, corruptAt };
    return this._head;
  }

  /**
   * Append one record (fsync before return). Throws if the existing chain
   * is corrupt — appending onto a broken chain would launder tampering.
   */
  append(kind, fields = {}) {
    const head = this.#loadHead();
    if (head.corruptAt != null) {
      throw Object.assign(new Error(`journal corrupt at seq ${head.corruptAt}; refusing to append`), { code: "JOURNAL_CORRUPT", corruptAt: head.corruptAt });
    }
    const rec = { v: JOURNAL_VERSION, seq: head.seq + 1, at: this.now(), kind, ...fields, prevHash: head.hash };
    rec.hash = recordHash(head.hash, rec);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(this.file, "a", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(rec) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    this._head = { seq: rec.seq, hash: rec.hash, corruptAt: null };
    return rec;
  }

  head() { const h = this.#loadHead(); return { seq: h.seq, hash: h.hash, corruptAt: h.corruptAt }; }
}

/**
 * Checkpoint the user's computer state, bound to the journal head it was
 * taken at. Reuses runs/checkpoints.mjs (atomic, corrupt-fallback reads).
 * runId is the stable per-user computer id, so checkpoints chain across
 * sessions/containers/daemon restarts.
 */
export function computerRunId(userId) { return `computer-${userKey(userId)}`; }

export function writeUserCheckpoint(rootDir, userId, { status, state, journal }) {
  const dir = path.join(userStateDir(rootDir, userId), "checkpoints");
  const runId = computerRunId(userId);
  const head = journal.head();
  return writeCheckpoint(dir, {
    version: 1, runId, parentRunId: null,
    checkpointSeq: nextCheckpointSeq(dir, runId),
    journalSeq: head.seq, journalHead: head.hash,
    status, takenAt: Date.now(), budget: null, state,
  });
}

export function readUserCheckpoint(rootDir, userId) {
  const dir = path.join(userStateDir(rootDir, userId), "checkpoints");
  return resumeCandidate(dir, computerRunId(userId));
}

/**
 * Derive durable lifecycle state from journal + checkpoint. A trailing
 * intent without its outcome (crash mid-effect) => phase "uncertain":
 * callers must reconcile against the real container before acting.
 */
export function deriveDurableState(rootDir, userId) {
  const journal = new UserJournal(rootDir, userId);
  const { records, corruptAt, headSeq, headHash } = journal.read();
  const { checkpoint, corrupt } = readUserCheckpoint(rootDir, userId);
  let phase = "absent", sessionId = null, containerName = null, pendingIntent = null, lastOutcomeAt = null;
  for (const r of records) {
    if (r.kind === "lifecycle.intent") { pendingIntent = r; continue; }
    if (r.kind === "lifecycle.outcome") {
      if (pendingIntent && r.intentSeq === pendingIntent.seq) pendingIntent = null;
      phase = r.phase ?? phase;
      sessionId = r.sessionId ?? sessionId;
      containerName = r.containerName ?? containerName;
      lastOutcomeAt = r.at;
    }
  }
  if (pendingIntent) phase = "uncertain";
  return {
    phase, sessionId, containerName, pendingIntent,
    journalSeq: headSeq, journalHead: headHash, journalCorruptAt: corruptAt,
    checkpoint: checkpoint ? { seq: checkpoint.checkpointSeq, status: checkpoint.status, state: checkpoint.state, journalSeq: checkpoint.journalSeq } : null,
    checkpointCorrupt: corrupt, lastOutcomeAt,
    workspaceDir: resolveUserWorkspace(rootDir, userId),
  };
}
