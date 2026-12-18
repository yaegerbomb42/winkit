// Run journal, ring buffer & replay (extracted from public/winkit.mjs, Astra W02).
// Injected dir/clock seams; no imports from the daemon entrypoint.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

const safeJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === "EPERM"; }
}

export const RING_CAPACITY = 512;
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
  constructor(capacity = RING_CAPACITY) {
    this.capacity = Math.max(1, capacity);
    this.items = [];
  }
  push(item) {
    this.items.push(item);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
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
 *  - invalid JSON / non-object / non-numeric seq -> step back one line
 *    (covers a torn tail from a crash mid-append);
 *  - no valid line anywhere -> 0 (missing file, empty file, garbage file).
 * The only divergence would be a non-monotonic (hand-edited) file, where the
 * scan returned the max and this returns the last — impossible for appends,
 * which are the sole writers of this format.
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
      for (let k = starts.length - 1; k >= 0; k--) {
        const from = starts[k] - start;
        const to = k + 1 < starts.length ? starts[k + 1] - 1 - start : window;
        const line = buf.toString("utf8", from, to);
        if (!line.trim()) continue;
        const f = safeJson(line);
        if (f && typeof f.seq === "number") return f.seq;
      }
      if (start === 0) return 0; // walked to the beginning: nothing parseable
      window = Math.min(size, window * 2); // widen and keep stepping back
    }
  } finally { try { fs.closeSync(fd); } catch {} }
}

/** Monotonic per-run sequence + 512-frame ring + append-only NDJSON journal. */
export class RunJournal {
  constructor(runId, { dir = RUNS_DIR, capacity = RING_CAPACITY, meta = {}, now = Date.now } = {}) {
    if (!RUN_ID_RE.test(runId)) throw new Error("invalid run id");
    this.runId = runId;
    this.dir = dir;
    this.ring = new RingBuffer(capacity);
    this.seq = 0;
    this.listeners = new Set();
    this.now = now;
    this.recordingDegraded = false;
    this.meta = { runId, status: "running", startedAt: new Date(now()).toISOString(), endedAt: null, lastSeq: 0, ...meta };
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { this.recordingDegraded = true; }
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
      writeFileAtomicSync(this.metaFile, JSON.stringify({ ...this.meta, recordingDegraded: this.recordingDegraded || undefined }), { mode: 0o600 });
      return true;
    } catch {
      this.recordingDegraded = true;
      return false;
    }
  }
  append(event) {
    const frame = { ...event, seq: ++this.seq, t: this.now() };
    // The ring is for live replay only: keep it bounded by stripping oversized image payloads.
    this.ring.push(slimRingPayload(frame));
    try {
      fs.appendFileSync(this.file, JSON.stringify(frame) + "\n", { mode: 0o600 });
    } catch {
      // Durability failure is surfaced, never silently claimed as recorded.
      if (!this.recordingDegraded) { this.recordingDegraded = true; this.meta.recordingDegraded = true; }
    }
    this.meta.lastSeq = this.seq;
    for (const fn of this.listeners) {
      try { fn(frame); } catch {}
    }
    return frame;
  }
  finish(status, extra = {}) {
    if (this.meta.status !== "running" && this.meta.status !== "paused") return;
    this.meta = { ...this.meta, ...extra, status, endedAt: new Date(this.now()).toISOString(), lastSeq: this.seq };
    this.writeMeta();
    for (const fn of this.listeners) {
      try { fn(null); } catch {}
    }
  }
  /**
   * Bounded incremental disk scan: 64KiB chunks, never whole-file. An incomplete
   * terminal fragment (crash mid-append) is ignored and reported, not fatal.
   * Returns frames seq>after plus gap ranges and the last complete seq on disk.
   */
  readDiskDetailed(after = 0) {
    const frames = [];
    let lastSeq = 0, prevSeq = 0, truncatedTail = false;
    const gaps = [];
    let fd;
    try { fd = fs.openSync(this.file, "r"); } catch { return { frames, gaps, lastSeq, truncatedTail, missing: true }; }
    try {
      const chunk = Buffer.alloc(64 * 1024);
      let carry = "";
      let n;
      const handle = (line) => {
        if (!line.trim()) return;
        const f = safeJson(line);
        if (!f || typeof f.seq !== "number") return;
        if (prevSeq && f.seq > prevSeq + 1) gaps.push({ from: prevSeq + 1, to: f.seq - 1 });
        prevSeq = Math.max(prevSeq, f.seq);
        lastSeq = Math.max(lastSeq, f.seq);
        if (f.seq > after) frames.push(f);
      };
      while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
        carry += chunk.toString("utf8", 0, n);
        let idx;
        while ((idx = carry.indexOf("\n")) >= 0) { handle(carry.slice(0, idx)); carry = carry.slice(idx + 1); }
        if (carry.length > 16 * 1024 * 1024) { truncatedTail = true; carry = ""; } // oversized frame guard
      }
      if (carry.trim()) {
        const f = safeJson(carry);
        if (f && typeof f.seq === "number") handle(carry);
        else truncatedTail = true;
      }
    } finally { try { fs.closeSync(fd); } catch {} }
    return { frames, gaps, lastSeq, truncatedTail, missing: false };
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
    const buffered = [];
    let replaying = true;
    let lastSent = after;
    let ended = false;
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
      }
    };
    this.listeners.add(listener);
    let history = this.ring.since(after);
    let disk = null;
    if (history === null || (after < this.seq && history.length === 0 && this.ring.lastSeq === 0)) { disk = this.readDiskDetailed(after); history = disk.frames; }
    if (history.length === 0 && after < this.seq) { disk = this.readDiskDetailed(after); history = disk.frames; }
    if (disk && (disk.gaps.length || disk.truncatedTail)) {
      emit({ type: "winkit", event: "journal-gap", runId: this.runId, seq: after, t: this.now(), gaps: disk.gaps, truncatedTail: disk.truncatedTail });
    }
    for (const f of history) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      }
    }
    replaying = false;
    buffered.sort((a, b) => a.seq - b.seq);
    for (const f of buffered) {
      if (f.seq > lastSent) {
        lastSent = f.seq;
        emit(f);
      }
    }
    const done = this.meta.status !== "running" && this.meta.status !== "paused";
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
    journals.delete(id);
    released++;
  }
  return released;
}

export function loadRunMeta(runId, dir = RUNS_DIR) {
  if (!RUN_ID_RE.test(String(runId))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, runId + ".meta.json"), "utf8"));
  } catch {
    return null;
  }
}

export function journalFor(runId, dir = RUNS_DIR) {
  if (journals.has(runId)) return journals.get(runId);
  if (!RUN_ID_RE.test(String(runId))) return null;
  let meta = loadRunMeta(runId, dir);
  const probe = Object.create(RunJournal.prototype);
  Object.assign(probe, { runId, dir, ring: new RingBuffer(), seq: 0, listeners: new Set(), now: Date.now, recordingDegraded: false, meta: meta || { runId } });
  const diskSeq = probe.recoverLastSeq();
  if (!meta && !diskSeq) return null;
  if (!meta) meta = { runId, status: "error", startedAt: null, endedAt: null, note: "journal recovered from disk without metadata" };
  // Crash recovery: disk is authoritative over stale meta.lastSeq.
  const seq = Math.max(meta.lastSeq || 0, diskSeq);
  probe.seq = seq;
  probe.meta = meta.status === "running"
    ? { ...meta, status: "error", endedAt: meta.endedAt || new Date().toISOString(), lastSeq: seq }
    : { ...meta, lastSeq: seq };
  return probe;
}

/** A "running" journal with no live process is stale after this long even without a recorded PID. */
export const RUN_STALE_MS = 24 * 60 * 60 * 1000;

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
      try { writeFileAtomicSync(path.join(dir, id + ".meta.json"), JSON.stringify(meta), { mode: 0o600 }); } catch {}
      journals.delete(id);
    }
    const ended = Date.parse(meta.endedAt || meta.startedAt || "") || 0;
    if (now - ended < retentionMs) continue;
    for (const x of [id + ".meta.json", id + ".ndjson"]) {
      try { fs.unlinkSync(path.join(dir, x)); } catch {}
    }
    journals.delete(id);
    removed++;
  }
  return removed;
}
