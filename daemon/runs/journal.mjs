// Run journal, ring buffer & replay (extracted from public/winkit.mjs, Astra W02).
// Injected dir/clock seams; no imports from the daemon entrypoint.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { QUEUE_FINAL_STATUS, queueStatus } from "./scheduler.mjs";
import { appendSynced, replace, scan, MAX_BYTES } from "./storage.mjs";

// Hash chain (Astra context rebuild, unioned with daemon-core synced storage):
// each frame commits to runId + full frame incl. seq/t/prev. Tamper-evidence,
// not forgery-proof against a writer who recomputes chain + meta.
const genesis = "0".repeat(64);
const hashFrame = (runId, frame) => crypto.createHash("sha256")
  .update(JSON.stringify(["winkit-journal-v1", runId, frame])).digest("hex");
/** Parse one journal line; null on torn/corrupt/non-object input (never throws). */
function safeJson(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function freezeFrame(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeFrame(child);
    Object.freeze(value);
  }
  return value;
}


export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === "EPERM"; }
}

export const RING_CAPACITY = 512;
/**
 * Byte ceiling for the in-memory replay ring, per run. Count alone did not
 * bound memory: slimRingPayload only shrinks inline images, so 512 large
 * tool_result/file frames held 128 MiB (256 KiB each) to 512 MiB (1 MiB
 * each) per run — a handful of concurrent runs OOMs the daemon. Evicted
 * history is not lost: RingBuffer.since() returns null past the retained
 * window and replay falls back to the full-fidelity NDJSON journal.
 */
export const RING_MAX_BYTES = 8 * 1024 * 1024;
export const RUN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const RUNS_DIR = path.join(path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit")), "runs");
const RUN_ID_RE = /^[A-Za-z0-9-]{1,80}$/;

/** Inline image/base64 payloads larger than this are replaced by a small blob reference in the ring. */
export const RING_IMAGE_MAX_CHARS = 32 * 1024;

const blobRef = (kind, value) => ({
  type: "blob",
  kind,
  bytes: String(value).length,
  sha256: crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16),
});

/**
 * Keeps the replay ring small: huge inline images become { type: "blob", sha256, bytes }
 * references. The append-only NDJSON journal still holds the full frame.
 */
export function slimRingPayload(value, maxChars = RING_IMAGE_MAX_CHARS) {
  if (Array.isArray(value)) return value.map((v) => slimRingPayload(v, maxChars));
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = slimRingPayload(v, maxChars);
  if (out.type === "image" && out.source && typeof out.source === "object") {
    const s = out.source;
    if (s.type === "base64" && typeof s.data === "string" && s.data.length > maxChars) out.source = { ...blobRef("image", s.data), mediaType: s.media_type || "image/png" };
    else if (s.type === "url" && typeof s.url === "string" && s.url.length > maxChars) out.source = { ...blobRef("image-url", s.url), mediaType: "image/url" };
  }
  if (out.type === "image_url" && out.image_url && typeof out.image_url.url === "string" && out.image_url.url.length > maxChars) {
    const ref = blobRef("image-url", out.image_url.url);
    out.image_url = { ...out.image_url, ...ref, url: "blob:" + ref.sha256 };
  }
  if (out.inlineData && typeof out.inlineData.data === "string" && out.inlineData.data.length > maxChars) {
    const ref = blobRef("inline-image", out.inlineData.data);
    out.inlineData = { ...out.inlineData, ...ref, data: "blob:" + ref.sha256 };
  }
  return out;
}

export class RingBuffer {
  constructor(capacity = RING_CAPACITY, maxBytes = RING_MAX_BYTES) {
    this.capacity = Math.max(1, capacity);
    // An invalid cap must never mean unbounded.
    this.maxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : RING_MAX_BYTES;
    this.items = [];
    this.sizes = []; // serialized byte length per item, parallel to items
    this.bytes = 0;
  }
  push(item) {
    let size;
    try { size = Buffer.byteLength(JSON.stringify(item) ?? ""); }
    catch { size = this.maxBytes; } // unserializable counts as huge: evicts everything older
    this.items.push(item);
    this.sizes.push(size);
    this.bytes += size;
    // Evict oldest until both caps hold; the newest frame is never evicted
    // (a single oversized frame stays, bounded by the journal line cap).
    let drop = 0;
    while (this.items.length - drop > 1 &&
           (this.items.length - drop > this.capacity || this.bytes > this.maxBytes)) {
      this.bytes -= this.sizes[drop];
      drop++;
    }
    if (drop) { this.items.splice(0, drop); this.sizes.splice(0, drop); }
  }
  /** Items with seq > after, or null when the buffer no longer holds after+1 (caller falls back to disk). */
  since(after) {
    if (!this.items.length) return after >= 0 ? [] : [];
    const first = this.items[0].seq;
    if (after + 1 < first) return null;
    return this.items.filter((x) => x.seq > after);
  }
  get lastSeq() {
    return this.items.length ? this.items[this.items.length - 1].seq : 0;
  }
}

/**
 * Last complete frame seq via a tail seek instead of a whole-file scan.
 *
 * A journal is append-only, one newline-terminated JSON line per frame, and
 * `seq` is monotonic within the file, so the newest line that parses with a
 * numeric seq IS the last complete seq the full scan used to re-derive. The
 * tail reader parses at most a handful of lines: cost is bounded by the largest
 * tail line, not the file (a 37 MB journal: ~58 ms full scan -> sub-ms), which
 * is what every UI open of a finished run pays through journalFor().
 *
 * Equivalence with readDiskDetailed(Number.MAX_SAFE_INTEGER).lastSeq, per line:
 *  - blank lines are skipped, not frames;
 *  - invalid JSON / non-object / seq that is not a positive safe integer
 *    (the scan's exact rule in storage.mjs: float, negative, zero and
 *    1e999/Infinity seqs are corrupt, not frames) -> step back one line
 *    (covers a torn tail from a crash mid-append);
 *  - a decreasing/duplicate tail (corrupt or hand-edited file) keeps
 *    stepping back until seqs decrease below the best seen, matching the
 *    scan's max for that tail; a monotonic file confirms itself with one
 *    extra line, so the fast path still parses at most a handful of lines.
 *    (A larger seq hidden before a dip, e.g. 5,1,4, is indistinguishable
 *    from monotonic appends without a full scan — appends never write it.)
 *  - no valid line anywhere -> 0 (missing file, empty file, garbage file).
 */
function tailLastSeq(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return 0; }
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return 0;
    let window = Math.min(size, 64 * 1024);
    for (;;) {
      const buf = Buffer.alloc(window);
      const start = size - window;
      fs.readSync(fd, buf, 0, window, start);
      // File offsets where complete lines begin (just past each newline), ascending.
      const starts = [];
      for (let i = 0; i < window; i++) if (buf[i] === 0x0a) starts.push(start + i + 1);
      if (!starts.length) {
        if (start === 0) starts.push(0); // one line spans the whole file
        else { window = Math.min(size, window * 2); continue; } // newest line wider than the window
      } else if (start === 0 && starts[0] !== 0) {
        starts.unshift(0); // first line of the file starts at offset 0, not past a newline
      }
      let best = 0;
      let confirmed = false; // a valid seq below best proves the tail is monotonic there
      for (let k = starts.length - 1; k >= 0; k--) {
        const from = starts[k] - start;
        const to = k + 1 < starts.length ? starts[k + 1] - 1 - start : window;
        const line = buf.toString("utf8", from, to);
        if (!line.trim()) continue;
        const f = safeJson(line);
        if (!f || !Number.isSafeInteger(f.seq) || f.seq <= 0) continue;
        if (f.seq < best) { confirmed = true; break; }
        best = f.seq;
      }
      if (best && (confirmed || start === 0)) return best;
      if (start === 0) return best; // walked to the beginning: nothing (more) parseable
      window = Math.min(size, window * 2); // widen and keep stepping back
    }
  } finally { try { fs.closeSync(fd); } catch {} }
}

/**
 * Last parseable frame via a tail seek (bounded window, widening only when
 * the newest line is wider). A run:finished frame is always the last frame
 * (append refuses terminal journals), so recovery/prune can find the
 * terminal anchor without scanning a large journal. Null when no line
 * parses with a positive safe-integer seq.
 */
function tailLastFrame(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (!size) return null;
    let window = Math.min(size, 64 * 1024);
    for (;;) {
      const buf = Buffer.alloc(window);
      const start = size - window;
      fs.readSync(fd, buf, 0, window, start);
      const lines = buf.toString("utf8").split("\n");
      // First line may be a partial line when the window starts mid-file.
      for (let k = lines.length - 1; k >= (start === 0 ? 0 : 1); k--) {
        if (!lines[k].trim()) continue;
        const f = safeJson(lines[k]);
        if (f && Number.isSafeInteger(f.seq) && f.seq > 0) return f;
        // Torn/corrupt newest line: step back one, like tailLastSeq.
      }
      if (start === 0) return null;
      window = Math.min(size, window * 2);
    }
  } finally { try { fs.closeSync(fd); } catch {} }
}

/** Validated terminal status from a run:finished frame, or null. */
function finishedStatus(frame) {
  if (!frame || frame.type !== "winkit" || frame.event !== "run:finished") return null;
  return QUEUE_FINAL_STATUS.includes(queueStatus(frame.status)) ? frame.status : null;
}

/** Monotonic per-run sequence + 512-frame ring + append-only NDJSON journal. */
export class RunJournal {
  constructor(runId, { dir = RUNS_DIR, capacity = RING_CAPACITY, meta = {}, maxBytes = MAX_BYTES, now = Date.now } = {}) {
    if (!RUN_ID_RE.test(runId)) throw new Error("invalid run id");
    this.runId = runId;
    this.dir = dir;
    this.maxBytes = maxBytes;
    this.ring = new RingBuffer(capacity);
    this.seq = 0;
    this.listeners = new Set();
    this.now = now;
    this.recordingDegraded = false;
    this.metaDirty = false;
    this.droppedAppends = 0;
    this.meta = { runId, status: "running", startedAt: new Date(now()).toISOString(), endedAt: null, lastSeq: 0, ...meta };
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { this.recordingDegraded = true; }
    this.writer = true;
    this.queue = [];
    this.meta.chainVersion = 1;
    this.meta.head = genesis;
    try { fs.closeSync(fs.openSync(this.file, "wx", 0o600)); }
    catch (e) { if (e.code === "EEXIST") throw e; this.recordingDegraded = true; }
    this.writeMeta();
  }
  get file() {
    return path.join(this.dir, this.runId + ".ndjson");
  }
  get metaFile() {
    return path.join(this.dir, this.runId + ".meta.json");
  }
  writeMeta() {
    try {
      replace(this.metaFile, JSON.stringify({ ...this.meta, recordingDegraded: this.recordingDegraded || undefined }));
      this.metaDirty = false;
      return true;
    } catch {
      this.recordingDegraded = true;
      // The in-memory status is ahead of disk until a retry lands. Without
      // this flag a transient failure at finish/pause was irreversible:
      // the status check blocked every retry, disk kept saying "running",
      // and crash recovery resurrected a completed/paused run as
      // interrupted (re-queue/re-act). flushMeta()/idempotent retries and
      // the next durable append all re-attempt the persist.
      this.metaDirty = true;
      return false;
    }
  }
  /** Re-attempt a failed meta persist; true when disk meta is current. */
  flushMeta() {
    return this.metaDirty ? this.writeMeta() : true;
  }
  notify(frame) {
    this.queue.push(frame);
    if (this.notifying) return;
    this.notifying = true;
    try {
      for (const pending of this.queue) {
        for (const fn of [...this.listeners]) { try { fn(pending); } catch {} }
      }
    } finally { this.queue.length = 0; this.notifying = false; }
  }
  append(event) {
    // Recovered probes (journalFor after restart) are writer-less snapshots.
    // Two probes appending at the same seq both reported success and the
    // second frame landed as duplicate-seq corruption — exactly-once resume
    // requires probes to never write; redispatch creates a new run.
    if (!["running", "paused"].includes(this.meta.status)) throw new Error("journal already finished");
    if (!this.writer) throw new Error("journal is a recovered read-only probe, not a writer");
    const payload = JSON.parse(JSON.stringify(event));
    delete payload.journalHash;
    const frame = { ...payload, seq: this.seq + 1, t: this.now(), journalPrev: this.meta.head || genesis };
    frame.journalHash = hashFrame(this.runId, frame);
    freezeFrame(frame);
    // seq/head advance ONLY after a durable append. Advancing first meant one
    // failed append poisoned the chain: every later frame linked to a hash
    // that never reached disk, so replay voided the whole journal.
    let durable = frame;
    try {
      appendSynced(this.file, frame, this.maxBytes);
    } catch {
      // Durability failure is surfaced, never silently claimed as recorded.
      this.recordingDegraded = this.meta.recordingDegraded = true;
      this.droppedAppends = (this.droppedAppends || 0) + 1;
      // Chained tombstone at the same seq: the drop stays explicit in the
      // journal and the chain continues from a hash that IS on disk.
      const tombstone = {
        type: "winkit", event: "journal-gap", runId: this.runId, reason: "append-failed",
        droppedSeq: frame.seq, droppedHash: frame.journalHash,
        droppedType: typeof frame.type === "string" ? frame.type : null,
        // Same shape replay synthesizes and deriveResumeState reads:
        // without gaps/recordingDegraded the tombstone was invisible to
        // resume derivation, so a lost tool_use resumed as if no side
        // effect could have happened (no UNCERTAIN).
        gaps: [{ from: frame.seq, to: frame.seq }], recordingDegraded: true,
        seq: frame.seq, t: this.now(), journalPrev: frame.journalPrev,
      };
      tombstone.journalHash = hashFrame(this.runId, tombstone);
      freezeFrame(tombstone);
      try {
        appendSynced(this.file, tombstone, this.maxBytes);
        durable = tombstone;
      } catch {
        durable = null;
      }
      if (!durable) {
        // Nothing durable at this seq: do not advance seq/head, do not ring
        // or deliver the lost frame as recorded. The next append reuses the
        // slot and links to the last durable head. Live listeners get an
        // explicit gap at the last durable seq (never a future seq, so a
        // reconnect replaying after it still receives the reused slot).
        this.writeMeta();
        this.notify({
          type: "winkit", event: "journal-gap", runId: this.runId, seq: this.seq, t: frame.t,
          gaps: [], corrupt: 0, truncatedTail: false, invalidAt: null,
          recordingDegraded: true, droppedSeq: frame.seq,
        });
        return frame;
      }
    }
    this.seq = durable.seq;
    this.meta.head = durable.journalHash;
    this.meta.chainVersion = 1;
    if (durable === frame && event.type === "result") {
      const u = event.usage || {};
      // Result-event usage is upstream-reported: negative/absurd counts
      // (and negative cost) must not persist into run accounting.
      // Cap estimate matches adapters.ts MAX_USAGE_TOKENS.
      const tok = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 100_000_000 ? Math.floor(n) : 0; };
      const cacheTokens = tok(u.cache_read_input_tokens) + tok(u.cache_creation_input_tokens);
      // Input split is provider-reported and cache-inclusive (same total
      // trajectory/agent surfaces use): without it an input-token budget
      // (tiny-proof <1k) is unmeasurable from replay/status after the run.
      const inputTokens = tok(u.input_tokens) + cacheTokens;
      const outputTokens = tok(u.output_tokens);
      const tokensUsed = inputTokens + outputTokens;
      const costKnown = event.total_cost_usd != null && Number.isFinite(Number(event.total_cost_usd)) && Number(event.total_cost_usd) >= 0;
      this.meta.accounting = { inputTokens, outputTokens, cacheTokens, tokensUsed, costKnown, costUsd: costKnown ? Number(event.total_cost_usd) : 0 };
    }
    if (durable !== frame) this.writeMeta(); // persist recordingDegraded + tombstone head
    const slim = slimRingPayload(durable);
    if (JSON.stringify(slim) !== JSON.stringify(durable)) this.lastSlimSeq = durable.seq;
    this.ring.push(freezeFrame(slim));
    this.meta.lastSeq = this.seq;
    if (this.metaDirty) this.flushMeta(); // transient meta failure heals on next durable append
    this.notify(durable);
    return frame;
  }
  /** Clean pause (machine sleep / heartbeat loss): journaled, status flips to paused, replay stays open. Idempotent. */
  pause({ reason = "machine-heartbeat-lost", checkpointSha = null, checkpointError = null } = {}) {
    if (!this.writer) return false; // recovered probe: never write (see append)
    // Idempotent retry: paused in memory + frame durable, but meta never
    // landed — re-attempt the persist instead of no-oping forever.
    if (this.meta.status === "paused") return this.metaDirty ? this.flushMeta() : false;
    if (this.meta.status !== "running") return false;
    // Durable-first, symmetric with resume(): flip to paused only once the
    // run:paused frame is on disk. Flipping on a lost frame claimed a
    // checkpointed pause that replay/resume could never see, and the
    // caller SIGSTOPped a proc the journal still called running.
    const droppedBefore = this.droppedAppends || 0;
    this.append({ type: "winkit", event: "run:paused", runId: this.runId, reason, checkpointSha, checkpointError });
    if ((this.droppedAppends || 0) !== droppedBefore) return false; // frame lost (tombstone or nothing); stay running, retryable
    this.meta = { ...this.meta, status: "paused", pausedAt: new Date(this.now()).toISOString(), pauseReason: reason, lastSeq: this.seq };
    // Frame durable = pause happened (caller may SIGSTOP). A failed meta
    // write leaves metaDirty + recordingDegraded set, is retryable via
    // pause()/flushMeta()/next append, and crash recovery derives paused
    // from the run:paused frame — never report the pause itself as lost.
    if (!this.writeMeta()) this.writeMeta();
    return true;
  }
  /** Resume a paused run in place; the trajectory continues at the next seq. Idempotent. */
  resume({ reason = "machine-returned" } = {}) {
    if (!this.writer) return false; // recovered probe: never write (see append)
    // Idempotent retry: running in memory + frame durable, meta unlanded.
    if (this.meta.status === "running") return this.metaDirty ? this.flushMeta() : false;
    if (this.meta.status !== "paused") return false;
    // Durable-first (append allows paused): flip to running only once the
    // run:resumed frame is on disk. Flipping first meant a failed append
    // persisted phantom-"running" meta, which crash recovery reads as a
    // dead run (error) instead of a resumable paused one.
    const droppedBefore = this.droppedAppends || 0;
    this.append({ type: "winkit", event: "run:resumed", runId: this.runId, reason });
    if ((this.droppedAppends || 0) !== droppedBefore) return false; // frame lost (tombstone or nothing); stay paused
    this.meta = { ...this.meta, status: "running", pausedAt: null, pauseReason: null, lastSeq: this.seq };
    if (!this.writeMeta()) this.writeMeta(); // frame durable = resume happened; meta retryable, see pause()
    return true;
  }
  finish(status, extra = {}) {
    // A writer-less probe must not finish a running/paused run (double-finish
    // at the same seq). The terminal metaDirty retry below stays allowed:
    // finish() itself flips writer=false before persisting.
    if (!this.writer && (this.meta.status === "running" || this.meta.status === "paused")) return false;
    if (this.meta.status !== "running" && this.meta.status !== "paused") {
      // Terminal in memory but meta never landed: retry the persist (first
      // terminal status wins) instead of stranding disk at "running".
      if (!this.metaDirty) return false;
      let persisted = this.writeMeta();
      if (!persisted) persisted = this.writeMeta();
      return persisted;
    }
    if (!QUEUE_FINAL_STATUS.includes(queueStatus(status))) throw new Error("invalid terminal run state");
    // Durable-first, symmetric with pause()/resume(): journal the terminal
    // transition before flipping meta. Terminal state used to live only in
    // meta, so a meta-persist failure at finish + daemon restart before any
    // retry left disk meta "running" — recovery resurrected a completed/
    // stopped run as error/interrupted and the scheduler could re-queue
    // (re-act) it. The run:finished frame is the anchor recovery and prune
    // derive from when meta lags. A lost frame (tombstone/gap) does not
    // block finish — the run is over; meta + metaDirty retry remain.
    const frameExtra = {};
    if (Number.isSafeInteger(extra.exitCode)) frameExtra.exitCode = extra.exitCode;
    if (typeof extra.supersededBy === "string" && extra.supersededBy) frameExtra.supersededBy = extra.supersededBy.slice(0, 80);
    try { this.append({ type: "winkit", event: "run:finished", runId: this.runId, status, ...frameExtra }); } catch {}
    this.writer = false;
    this.meta = { ...this.meta, ...extra, head: this.meta.head, chainVersion: 1, status, endedAt: new Date(this.now()).toISOString(), lastSeq: this.seq };
    // Terminal meta is the durable anchor: surface a failed write (retry
    // once) instead of silently claiming a finished run that crash
    // recovery would resurrect as running/error and could re-execute.
    let persisted = this.writeMeta();
    if (!persisted) persisted = this.writeMeta();
    this.notify(null);
    return persisted;
  }
  /**
   * Exactly-once supersede of a recovered (writer-less) paused journal by
   * its continuation run. finish() rightly refuses probes (double-finish
   * at the same seq), but resume used to call it anyway and ignore the
   * false: meta stayed "paused" forever and every later resume re-acted
   * the whole task. This is the validated takeover: under an exclusive
   * lockfile, re-scan disk and require the verified chain head/lastSeq to
   * still match this probe, then append the run:finished frame chained
   * onto that head and persist terminal meta. Any mismatch (chain break,
   * another writer advanced the journal, already superseded) returns
   * false with the journal untouched, so the caller can abort the
   * continuation instead of double-acting. A durable frame with a failed
   * meta write still counts: recovery derives terminal from the frame.
   */
  supersedeRecovered(supersededBy) {
    if (this.writer || this.meta.status !== "paused") return false;
    if (typeof supersededBy !== "string" || !supersededBy) return false;
    const lockFile = path.join(this.dir, this.runId + ".supersede.lock");
    // Owner token: release removes only our own lock, never a successor's
    // (a hold that outlived the stale window may have been stolen).
    const lockToken = crypto.randomUUID();
    let lockFd;
    const takeLock = () => {
      lockFd = fs.openSync(lockFile, "wx", 0o600);
      fs.writeSync(lockFd, lockToken);
    };
    try {
      takeLock();
    } catch (e) {
      if (e.code !== "EEXIST") return false;
      // Stale lock from a crashed supersede: steal only when old enough
      // that no live supersede (one scan + one append) can still hold it.
      // Steal by atomic rename, never unlink+create: two stealers that
      // both statted the stale lock would otherwise unlink each other's
      // FRESH lock and both proceed. Rename has exactly one winner; if
      // the grabbed lock turns out fresh (a competitor stole first and
      // recreated), restore it untouched and refuse.
      const stolenFile = lockFile + ".stolen-" + lockToken;
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs < 30_000) return false;
        fs.renameSync(lockFile, stolenFile);
        if (Date.now() - fs.statSync(stolenFile).mtimeMs < 30_000) {
          try { fs.linkSync(stolenFile, lockFile); } catch { /* recreated meanwhile; competitor holds it */ }
          try { fs.unlinkSync(stolenFile); } catch {}
          return false;
        }
        try { fs.unlinkSync(stolenFile); } catch {}
        takeLock();
      } catch { return false; }
    }
    try {
      const disk = this.readDiskDetailed(0);
      if (disk.invalidAt != null || disk.lastSeq !== this.seq) return false;
      const head = disk.chained ? disk.head : (this.meta.head || genesis);
      if (disk.chained && this.meta.head && disk.head !== this.meta.head) return false;
      const frame = {
        type: "winkit", event: "run:finished", runId: this.runId, status: "stopped",
        supersededBy: supersededBy.slice(0, 80), note: "resumed as continuation run",
        seq: this.seq + 1, t: this.now(), journalPrev: head,
      };
      frame.journalHash = hashFrame(this.runId, frame);
      freezeFrame(frame);
      try { appendSynced(this.file, frame, this.maxBytes || MAX_BYTES); }
      catch { return false; } // nothing durable: journal untouched, retryable
      this.seq = frame.seq;
      this.meta = { ...this.meta, status: "stopped", supersededBy: frame.supersededBy,
        note: frame.note, endedAt: new Date(this.now()).toISOString(),
        lastSeq: this.seq, head: frame.journalHash, chainVersion: 1 };
      if (!this.writeMeta()) this.writeMeta();
      this.notify(null);
      return true;
    } finally {
      try { fs.closeSync(lockFd); } catch {}
      try {
        if (fs.readFileSync(lockFile, "utf8") === lockToken) fs.unlinkSync(lockFile);
      } catch {}
    }
  }
  /**
   * Bounded incremental disk scan: 64KiB chunks, never whole-file. An incomplete
   * terminal fragment (crash mid-append) is ignored and reported, not fatal.
   * Returns frames seq>after plus gap ranges and the last complete seq on disk.
   */
  readDiskDetailed(after = 0) {
    const disk = scan(this.file, 0);
    const meta = this.meta ?? {}; // meta-less reader (recovery probe): chain state comes from frames alone
    let head = genesis, chained = meta.chainVersion === 1, invalidAt = null, prevSeq = 0;
    // Verified prefix: frames up to (not past) the first chain break, in
    // original order — never reordered, never silently extended past a gap.
    // A break voids only the unverified tail; exportVerified still fails.
    const verified = [];
    for (const f of disk.frames) {
      if (f.journalHash != null || f.journalPrev != null) chained = true;
      if (chained) {
        const { journalHash, ...unsigned } = f;
        // Compacted prefix (first seq > 1): anchor on its journalPrev, gap is
        // reported separately; internal consistency still verified. The
        // anchor itself must be a sha256 hex digest — a missing/garbage
        // anchor is a break, not a free pass for a forged suffix.
        if (prevSeq === 0 && f.seq > 1) {
          if (!/^[0-9a-f]{64}$/.test(f.journalPrev || "")) { invalidAt ??= f.seq; break; }
          head = f.journalPrev;
        }
        if (f.seq !== prevSeq + 1 && prevSeq !== 0 || f.journalPrev !== head || journalHash !== hashFrame(this.runId, unsigned)) {
          invalidAt ??= f.seq;
          break;
        }
        head = journalHash;
      }
      verified.push(f);
      prevSeq = f.seq;
    }
    // Anchor-check ONLY terminal meta: unfinished meta head/lastSeq lag disk
    // by design (not rewritten per append), so checking it would void crash
    // recovery replay. Terminal meta is the durable anchor.
    // Corrupt lines alone do not void the prefix: the hash chain decides
    // what is verified, corrupt/gaps report the damage, export still fails.
    const terminal = meta.status != null && !["running", "paused"].includes(meta.status);
    if (chained && terminal && meta.head && meta.lastSeq > 0 &&
        (disk.lastSeq !== meta.lastSeq || head !== meta.head)) invalidAt ??= disk.lastSeq + 1;
    const gaps = disk.gaps.map((g) => ({ ...g }));
    if (invalidAt != null && !gaps.some((g) => g.from <= invalidAt && invalidAt <= g.to)) {
      // Explicit unverified range, so replay consumers see the hole's extent.
      gaps.push({ from: invalidAt, to: Math.max(disk.lastSeq, terminal ? meta.lastSeq || 0 : 0, invalidAt) });
      gaps.sort((a, b) => a.from - b.from);
    }
    return { ...disk, gaps, frames: verified.filter((f) => f.seq > after),
      invalidAt, chained, head };
  }
  exportVerified() {
    const disk = this.readDiskDetailed();
    if (!disk.chained || disk.invalidAt || disk.truncatedTail || disk.gaps.length || disk.corrupt ||
        disk.lastSeq !== this.seq || disk.head !== this.meta.head ||
        this.recordingDegraded || this.meta.recordingDegraded) {
      throw new Error("journal integrity check failed");
    }
    return { runId: this.runId, lastSeq: disk.lastSeq, head: disk.head, frames: disk.frames };
  }
  /** Reads frames with seq > after from the disk journal. */
  readDisk(after) {
    return this.readDiskDetailed(after).frames;
  }
  /** Last complete seq actually on disk (crash recovery; ignores stale meta). */
  recoverLastSeq() {
    return tailLastSeq(this.file);
  }
  /**
   * Zero-gap replay-to-tail: subscribe first, replay (ring or disk), buffer live frames meanwhile,
   * then drain buffered frames with seq > lastSentSeq.
   */
  replay(after, emit, onEnd) {
    after = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
    const buffered = [];
    let replaying = true;
    let lastSent = after;
    // Cursor ahead of the journal head (stale client state, reused seq
    // after a dropped append, wrong run): the client's UI state cannot be
    // reconstructed from this journal. Say so explicitly and reset the
    // live cursor to the head, or every future frame seq <= after would
    // be silently swallowed and the UI would freeze forever.
    const cursorAhead = after > this.seq;
    let ended = false;
    // Synthetic live gap for a dropped append: anchored at the last durable
    // seq (== lastSent for a caught-up subscriber), carries droppedSeq and
    // no journalHash (a durable tombstone gap is a real frame, seq-advancing,
    // and dedupes by seq). The seq>lastSent guard must not swallow it, or
    // the normal live SSE subscriber never learns a frame was lost.
    const isLiveGap = (f) => f.event === "journal-gap" && f.droppedSeq != null && !f.journalHash;
    const listener = (frame) => {
      if (frame === null) {
        if (replaying) ended = true;
        else onEnd && onEnd();
        return;
      }
      if (replaying) buffered.push(frame);
      else if (frame.seq > lastSent) {
        lastSent = frame.seq;
        emit(frame);
      } else if (isLiveGap(frame) && frame.seq === lastSent) {
        emit(frame); // explicit loss signal; cursor does not advance
      }
    };
    this.listeners.add(listener);
    let history = this.lastSlimSeq > after ? null : this.ring.since(after);
    let disk = null;
    if (this.recovered || history === null || (after < this.seq && !history.length && !this.ring.lastSeq)) {
      disk = after === 0 && this.initialScan ? this.initialScan : this.readDiskDetailed(after);
      this.initialScan = null;
      history = disk.frames;
    }
    if (disk && this.seq > Math.max(after, disk.lastSeq)) disk.gaps.push({ from: Math.max(after, disk.lastSeq) + 1, to: this.seq });
    const recordingDegraded = !!(this.recordingDegraded || this.meta?.recordingDegraded);
    if (cursorAhead) {
      emit({ type: "winkit", event: "journal-gap", runId: this.runId, seq: after, t: 0, gaps: [{ from: this.seq + 1, to: after }], corrupt: 0, truncatedTail: false, invalidAt: null, recordingDegraded, cursorAhead: true, headSeq: this.seq });
      history = [];
      lastSent = this.seq;
    } else if (disk && (disk.gaps.length || disk.truncatedTail || disk.corrupt || disk.invalidAt)) {
      emit({ type: "winkit", event: "journal-gap", runId: this.runId, seq: after, t: disk.frames[0]?.t ?? 0, gaps: disk.gaps, corrupt: disk.corrupt, truncatedTail: disk.truncatedTail, invalidAt: disk.invalidAt, recordingDegraded });
    } else if (recordingDegraded) {
      // Dropped appends left no seq hole (tombstone / reused slot), but the
      // recording loss itself must stay explicit on every replay.
      emit({ type: "winkit", event: "journal-gap", runId: this.runId, seq: after, t: history[0]?.t ?? 0, gaps: [], corrupt: 0, truncatedTail: false, invalidAt: null, recordingDegraded: true });
    }
    for (const f of history) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      }
    }
    buffered.sort((a, b) => a.seq - b.seq);
    for (const f of buffered) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      } else if (isLiveGap(f) && f.seq === lastSent) {
        emit(f);
      }
    }
    replaying = false;
    // A recovered (writer-less) paused journal ends the stream with status
    // "paused" so clients can offer resume; a live paused journal stays open.
    const done = (this.meta.status !== "running" && this.meta.status !== "paused") ||
      (this.recovered && this.meta.status === "paused");
    if (done || ended) {
      this.listeners.delete(listener);
      onEnd && onEnd();
      return () => {};
    }
    return () => this.listeners.delete(listener);
  }
}

const journals = new Map();

/** Test/ops seam: the in-memory journal table. */
export const runJournals = journals;

/** Drops finished journals from memory; replay falls back to the NDJSON/meta on disk. */
export function releaseFinishedJournals() {
  let released = 0;
  for (const [id, j] of journals) {
    if (j.meta.status === "running" || j.meta.status === "paused") continue;
    // Never drop the only writer that can still persist terminal meta:
    // releasing a metaDirty journal strands disk at "running" for recovery.
    if (j.metaDirty && !j.flushMeta()) continue;
    journals.delete(id);
    released++;
  }
  return released;
}

export function loadRunMeta(runId, dir = RUNS_DIR) {
  if (!RUN_ID_RE.test(String(runId))) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, runId + ".meta.json"), "utf8"));
    // Corrupt-shaped meta ({}, [], 123) is corrupt, not a dateless run:
    // returning it made prune treat ended as epoch 0 and delete a fresh
    // journal immediately, and defeated the orphan sweep's corrupt check.
    if (!meta || typeof meta !== "object" || Array.isArray(meta) || typeof meta.status !== "string") return null;
    return meta;
  } catch {
    return null;
  }
}

export function journalFor(runId, dir = RUNS_DIR) {
  if (journals.has(runId)) return journals.get(runId);
  if (!RUN_ID_RE.test(String(runId))) return null;
  let meta = loadRunMeta(runId, dir);
  const probe = Object.create(RunJournal.prototype);
  Object.assign(probe, { runId, dir, ring: new RingBuffer(), seq: 0, listeners: new Set(), now: Date.now, recordingDegraded: false, writer: false, queue: [], meta: meta || { runId } });
  // These probes are terminal, never live writers. Reuse small validated snapshots
  // once, but do not materialize a large legacy file just to recover its cursor.
  probe.recovered = true;
  const size = fs.statSync(probe.file, { throwIfNoEntry: false })?.size ?? 0;
  const scanned = probe.readDiskDetailed(size <= 4 * 1024 * 1024 ? 0 : Number.MAX_SAFE_INTEGER);
  if (!meta && scanned.missing) return null;
  if (size <= 4 * 1024 * 1024) probe.initialScan = scanned;
  const metaMissing = !meta;
  if (metaMissing) meta = { runId, status: "error", startedAt: null, endedAt: null, note: "journal recovered from disk without metadata" };
  // Crash recovery: disk is authoritative over stale meta.lastSeq.
  const seq = scanned.lastSeq;
  probe.seq = seq;
  // A paused run survives a daemon restart as paused (resumable from the
  // journal); only a "running" run with no live writer is an error.
  // Meta can lag the journal when its persist failed at pause/resume
  // (metaDirty): the last verified lifecycle frame is then authoritative —
  // running meta + run:paused frame is a clean pause, paused meta +
  // run:resumed frame was running at crash (error, not cleanly paused).
  let lifecycle = null;
  // Missing/corrupt meta is the extreme case of meta lag: the verified
  // lifecycle frame is the only status evidence, so scan for it too.
  // Gating on running/paused meta resurrected a finished run as "error".
  if (metaMissing || meta.status === "running" || meta.status === "paused") {
    for (const f of scanned.frames) {
      if (f.type === "winkit" && (f.event === "run:paused" || f.event === "run:resumed" || f.event === "run:finished")) lifecycle = f;
    }
    if (!lifecycle && !scanned.frames.length && !scanned.invalidAt) {
      // Large journal: frames were not materialized. The finish frame is
      // the last frame; trust the tail only when it is bound to the
      // verified chain head/lastSeq from the full scan.
      const tail = tailLastFrame(probe.file);
      if (tail && tail.seq === scanned.lastSeq && tail.journalHash === scanned.head &&
          tail.type === "winkit" && tail.event === "run:finished") lifecycle = tail;
    }
  }
  if (lifecycle?.event === "run:finished" && finishedStatus(lifecycle)) {
    // Terminal meta never landed (persist failure + restart): the durable
    // finish frame is authoritative — never resurrect as error/interrupted.
    probe.meta = { ...meta, status: lifecycle.status,
      endedAt: lifecycle.t ? new Date(lifecycle.t).toISOString() : meta.endedAt || null,
      ...(Number.isSafeInteger(lifecycle.exitCode) ? { exitCode: lifecycle.exitCode } : {}),
      ...(typeof lifecycle.supersededBy === "string" ? { supersededBy: lifecycle.supersededBy } : {}),
      lastSeq: seq, head: scanned.chained && !scanned.invalidAt ? scanned.head : meta.head };
  } else if ((metaMissing || meta.status === "running") && lifecycle?.event === "run:paused") {
    probe.meta = { ...meta, status: "paused", pausedAt: lifecycle.t ? new Date(lifecycle.t).toISOString() : meta.pausedAt || null,
      pauseReason: lifecycle.reason || meta.pauseReason || null, lastSeq: seq,
      head: scanned.chained && !scanned.invalidAt ? scanned.head : meta.head };
  } else if (meta.status === "running" || (meta.status === "paused" && lifecycle?.event === "run:resumed")) {
    probe.meta = { ...meta, status: "error", endedAt: meta.endedAt || null, lastSeq: seq, head: scanned.head || meta.head };
  } else {
    // Paused/terminal meta head lags appends made after the last meta write
    // (e.g. while paused); disk chain head is authoritative when verified.
    probe.meta = { ...meta, lastSeq: seq, head: scanned.chained && !scanned.invalidAt ? scanned.head : meta.head };
  }
  return probe;
}

/** A "running" journal with no live process is stale after this long even without a recorded PID. */
export const RUN_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * A run:finished tail prune may finalize from. Recovery binds the tail to
 * the verified hash-chain head; prune trusted the raw last parseable line,
 * so a corrupt, cross-run, or agent-appended fake finish frame could
 * terminalize a resumable paused run and start retention deletion. Chained
 * journals (all current runs) must verify end-to-end with the tail as the
 * verified head. Legacy unchained journals have no chain to verify: accept
 * only a hashless tail bound to this runId at the scanned last seq.
 * Full scan runs only when a running/paused meta has a finished-looking
 * tail — the rare meta-lag case, not every prune pass.
 */
function verifiedFinishedTail(id, dir, meta, tail) {
  if (!tail || tail.runId !== id) return false;
  const probe = Object.create(RunJournal.prototype);
  Object.assign(probe, { runId: id, dir, meta });
  let scanned;
  try { scanned = probe.readDiskDetailed(Number.MAX_SAFE_INTEGER); } catch { return false; }
  if (scanned.chained) {
    return !scanned.invalidAt && scanned.lastSeq === tail.seq
      && typeof tail.journalHash === "string" && scanned.head === tail.journalHash;
  }
  return !tail.journalHash && scanned.lastSeq === tail.seq;
}

export function pruneRunJournals({ dir = RUNS_DIR, retentionMs = RUN_RETENTION_MS, staleRunningMs = RUN_STALE_MS, now = Date.now(), alive = pidAlive } = {}) {
  let removed = 0;
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return 0; }
  for (const f of files) {
    if (!f.endsWith(".meta.json")) continue;
    const id = f.slice(0, -".meta.json".length);
    let meta = loadRunMeta(id, dir);
    if (!meta) continue;
    if (meta.status === "running" || meta.status === "paused") {
      // A chain-verified run:finished tail frame proves the run ended even when
      // terminal meta never landed (persist failure + restart). Finalize
      // from the frame; marking it interrupted would let the scheduler
      // re-queue and re-act a completed/stopped run.
      const tail = tailLastFrame(path.join(dir, id + ".ndjson"));
      if (finishedStatus(tail) && verifiedFinishedTail(id, dir, meta, tail)) {
        meta = {
          ...meta,
          status: tail.status,
          endedAt: tail.t ? new Date(tail.t).toISOString() : meta.endedAt || new Date(now).toISOString(),
          ...(Number.isSafeInteger(tail.exitCode) ? { exitCode: tail.exitCode } : {}),
          ...(typeof tail.supersededBy === "string" ? { supersededBy: tail.supersededBy } : {}),
          lastSeq: tail.seq,
          ...(typeof tail.journalHash === "string" ? { head: tail.journalHash } : {}),
        };
        delete meta.interrupted;
        try { replace(path.join(dir, id + ".meta.json"), JSON.stringify(meta)); } catch {}
        journals.delete(id);
      }
    }
    // A paused run is resumable checkpoint state, not retention garbage:
    // deleting it on pausedAt age silently destroys a run the operator can
    // still resume (personal 24/7 runs pause across days). It becomes
    // retention-eligible only by finishing/stopping (terminal status, or a
    // durable run:finished tail finalized above).
    if (meta.status === "paused") continue;
    if (meta.status === "running") {
      const started = Date.parse(meta.startedAt || "") || 0;
      // A recorded PID decides immediately; without one, only age can prove the run is stale.
      const aliveNow = meta.pid ? alive(meta.pid) : null;
      const stale = aliveNow === false || (aliveNow === null && now - started >= staleRunningMs);
      if (!stale) continue;
      // Finalize instead of keeping a zombie "running" entry forever; retention then applies.
      // Mark it `interrupted` so the scheduler can tell a crash-cut run (re-queue
      // repeat-safe jobs) apart from a run that genuinely ended in error.
      meta = {
        ...meta,
        status: "error",
        interrupted: true,
        endedAt: new Date(started || now).toISOString(),
        note: aliveNow === false ? "daemon process exited while run was active" : "stale running journal pruned",
      };
      try { replace(path.join(dir, id + ".meta.json"), JSON.stringify(meta)); } catch {}
      journals.delete(id);
    }
    // No parseable date: judge retention from last write, never epoch 0
    // (which deleted dateless journals on the first prune).
    let ended = Date.parse(meta.endedAt || meta.pausedAt || meta.startedAt || "") || 0;
    if (!ended) {
      try { ended = fs.statSync(path.join(dir, id + ".meta.json")).mtimeMs; } catch { ended = now; }
    }
    if (now - ended < retentionMs) continue;
    for (const x of [id + ".meta.json", id + ".ndjson"]) {
      try { fs.unlinkSync(path.join(dir, x)); } catch {}
    }
    journals.delete(id);
    removed++;
  }
  // Orphan sweep: the meta loop above can never see a journal whose meta
  // never landed (crash between first append and meta persist), a corrupt
  // meta (loadRunMeta -> null -> skipped forever), checkpoints of pruned
  // runs, or atomic-write temp leftovers from a crash mid-rename. Left
  // alone each class grows disk without bound. Same retention threshold
  // as meta'd runs, judged by mtime (last write): a fresh orphan may be
  // an in-flight run whose meta write lags, so it is kept. A run still
  // live in this process (running/paused in memory) is never swept, and
  // unknown filenames are never touched.
  const liveInMemory = (id) => {
    const j = journals.get(id);
    return !!j && (j.meta?.status === "running" || j.meta?.status === "paused");
  };
  const staleFile = (f) => {
    try {
      const st = fs.lstatSync(path.join(dir, f));
      return st.isFile() && now - st.mtimeMs >= retentionMs;
    } catch { return false; }
  };
  const drop = (f) => { try { fs.unlinkSync(path.join(dir, f)); return true; } catch { return false; } };
  let remaining = [];
  try { remaining = fs.readdirSync(dir); } catch { return removed; }
  const remainingSet = new Set(remaining);
  const metaIds = new Set(remaining.filter((f) => f.endsWith(".meta.json")).map((f) => f.slice(0, -".meta.json".length)));
  for (const f of remaining) {
    if (f.startsWith(".tmp-") || f.endsWith(".tmp")) {
      if (staleFile(f)) drop(f);
      continue;
    }
    if (f.endsWith(".ndjson")) {
      const id = f.slice(0, -".ndjson".length);
      if (!RUN_ID_RE.test(id) || liveInMemory(id)) continue;
      if (!metaIds.has(id)) {
        if (staleFile(f) && drop(f)) { journals.delete(id); removed++; }
      } else if (!loadRunMeta(id, dir) && staleFile(f) && staleFile(id + ".meta.json")) {
        // Corrupt-meta pair: both files past retention, or neither goes.
        drop(id + ".meta.json");
        if (drop(f)) { journals.delete(id); removed++; }
      }
      continue;
    }
    if (f.endsWith(".meta.json")) {
      const id = f.slice(0, -".meta.json".length);
      if (RUN_ID_RE.test(id) && !liveInMemory(id) && !remainingSet.has(id + ".ndjson") &&
          !loadRunMeta(id, dir) && staleFile(f) && drop(f)) {
        journals.delete(id);
        removed++;
      }
      continue;
    }
    const ck = /^([A-Za-z0-9-]{1,80})\.checkpoint-\d+\.json$/.exec(f);
    if (ck && !metaIds.has(ck[1]) && !liveInMemory(ck[1]) && staleFile(f)) drop(f);
  }
  return removed;
}
