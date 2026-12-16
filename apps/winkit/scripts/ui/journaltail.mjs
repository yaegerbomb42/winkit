/*
 * 103-journaltail.mjs — JournalTailer core: multi-subscriber live tailing of
 * winkit run journals (pure Node builtins; parsing via sprint/22-journal.mjs).
 *
 * Design notes (vs sprint/47-journal-tail.mjs): 47 is a single-consumer CLI
 * loop that prints rendered strings; SSE needs structured frames delivered to
 * many independent subscribers, each with its own replay cursor. So this is a
 * fresh core reusing 47's proven mechanics — partial-line buffering,
 * truncation/rotation reopen, malformed skip+count, gap-once reporting —
 * behind a subscribe() API. Each subscription owns an independent reader
 * (own byte offset/buffer/seq tracking), which makes replay-fromSeq and
 * live continuation race-free by construction; the cost is re-reading the
 * file per subscriber, acceptable for a local loopback tool.
 *
 * subscribe(runIdOrLatest, {fromSeq, onFrame, onMeta}) -> Promise<Subscription>
 *   - runIdOrLatest: '<runId>' or 'latest' (newest .ndjson by mtime)
 *   - fromSeq: exclusive lower bound — frames with seq > fromSeq are emitted
 *     (seq-less frames always emit). Default 0 = replay everything.
 *   - onFrame({seq, type, human, raw, lineNo}) for every emitted frame, in
 *     file order: replay of [0..EOF-at-subscribe] first, then live appends.
 *   - onMeta({kind:'gap'|'duplicate'|'malformed'|'reset', …}) for diagnostics.
 * Subscription: {runId, filePath, unsubscribe(), closed}
 * Tailer: subscriberCount(runId?), watcherCount(), getState(runId), close().
 * State is memory-only; nothing is written to the runs dir.
 */
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseJournal, humanLine, eventSeq, eventTypeKey } from '../journal.mjs';

const DEFAULT_POLL_MS = 250;
const READ_CHUNK_BYTES = 64 * 1024;

function safeRunFileName(runId) {
  // A runId is a single path segment: no separators, no NUL, no dotfiles tricks.
  if (typeof runId !== 'string' || !runId) return null;
  if (runId.includes('/') || runId.includes('\\') || runId.includes('\0')) return null;
  if (runId === '.' || runId === '..') return null;
  return runId + '.ndjson';
}

class SubscriptionReader {
  constructor(tailer, sub) {
    this.tailer = tailer;
    this.sub = sub; // {runId, filePath, fromSeq, onFrame, onMeta, closed}
    this.offset = 0;
    this.ino = null;
    this.buffer = '';
    this.decoder = null; // StringDecoder created lazily per generation
    this.lineNo = 0;
    this.lastSeq = null;
    this.dupReported = new Set();
    this.malformed = 0;
    this.warnings = 0;
    this.gaps = [];
    this.draining = false;
    this.started = false;
    this._subErrLogged = 0;
    this._drainErrMsg = null;
  }

  _logSubscriberError(where, e) {
    if (this._subErrLogged >= 3) return;
    this._subErrLogged++;
    console.error('[journaltail] subscriber ' + where + ' callback failed (run ' + this.sub.runId + '): ' + (e && e.message ? e.message : String(e)));
  }

  meta(kind, extra) {
    if (this.sub.onMeta) {
      try { this.sub.onMeta({ kind, runId: this.sub.runId, ...(extra || {}) }); } catch (e) { this._logSubscriberError('meta', e); }
    }
  }

  resetGeneration(reason, newIno) {
    this.buffer = '';
    this.decoder = null;
    this.lineNo = 0;
    this.lastSeq = null;
    this.dupReported.clear();
    this.offset = 0;
    this.ino = newIno;
    this.meta('reset', { reason });
  }

  trackSeq(seq) {
    if (seq === null) return;
    if (this.lastSeq !== null && seq > this.lastSeq + 1) {
      const gap = { from: this.lastSeq + 1, to: seq - 1, count: seq - this.lastSeq - 1 };
      this.gaps.push(gap);
      this.meta('gap', { from: gap.from, to: gap.to, count: gap.count });
    } else if (this.lastSeq !== null && seq <= this.lastSeq && !this.dupReported.has(seq)) {
      this.dupReported.add(seq);
      this.meta('duplicate', { seq, lastSeq: this.lastSeq });
    }
    if (this.lastSeq === null || seq > this.lastSeq) this.lastSeq = seq;
  }

  processLine(rawLine) {
    this.lineNo++;
    if (!rawLine.trim()) return;
    const { events, problems } = parseJournal(rawLine);
    let bad = false;
    for (const p of problems) {
      if (p.level === 'error') {
        bad = true;
        this.malformed++;
        this.meta('malformed', { line: this.lineNo, reason: p.reason });
      } else {
        this.warnings++;
      }
    }
    if (bad || !events.length) return;
    const e = events[0];
    const seq = eventSeq(e);
    this.trackSeq(seq);
    if (seq !== null && seq <= this.sub.fromSeq) return;
    let human = '';
    try { human = humanLine(e); } catch { human = eventTypeKey(e); }
    const frame = { seq, type: eventTypeKey(e), human, raw: rawLine, lineNo: this.lineNo };
    if (this.sub.onFrame) {
      try { this.sub.onFrame(frame); } catch (e) { this._logSubscriberError('frame', e); }
    }
  }

  async drain() {
    if (this.draining || this.sub.closed) return;
    this.draining = true;
    try {
      if (!this.decoder) this.decoder = new StringDecoder('utf8');
      let st;
      try { st = await fs.promises.stat(this.sub.filePath); } catch { return; } // rotated away: next tick retries
      if (this.ino === null) this.ino = st.ino;
      if (st.ino !== this.ino) {
        this.resetGeneration('rotated (inode changed)', st.ino);
        this.decoder = new StringDecoder('utf8');
      } else if (st.size < this.offset) {
        this.resetGeneration('truncated (size ' + this.offset + ' -> ' + st.size + ')', st.ino);
        this.decoder = new StringDecoder('utf8');
      }
      if (st.size <= this.offset) return;
      const fh = await fs.promises.open(this.sub.filePath, 'r');
      try {
        let pos = this.offset;
        while (pos < st.size && !this.sub.closed) {
          const want = Math.min(READ_CHUNK_BYTES, st.size - pos);
          const buf = Buffer.alloc(want);
          const { bytesRead } = await fh.read(buf, 0, want, pos);
          if (bytesRead === 0) break;
          pos += bytesRead;
          this.buffer += this.decoder.write(buf.subarray(0, bytesRead));
          const parts = this.buffer.split('\n');
          this.buffer = parts.pop();
          for (const l of parts) this.processLine(l);
        }
        this.offset = pos;
      } finally {
        await fh.close();
      }
    } catch (e) {
      // Read errors (raced rotation/deletion) are transient: next tick retries.
      // Log once per distinct message so a PERSISTENT failure is visible.
      const msg = 'read error: ' + (e && e.message ? e.message : String(e));
      if (this._drainErrMsg !== msg) { this._drainErrMsg = msg; console.error('[journaltail] ' + msg + ' (will retry)'); }
    } finally {
      this.draining = false;
    }
  }
}

export class JournalTailer {
  constructor({ runsDir, pollMs = DEFAULT_POLL_MS } = {}) {
    if (!runsDir) throw new Error('JournalTailer requires {runsDir}');
    this.runsDir = path.resolve(runsDir);
    this.pollMs = Math.max(25, Math.floor(pollMs) || DEFAULT_POLL_MS);
    this.readers = new Set();       // SubscriptionReader per subscription
    this.watchers = new Map();      // runId -> fs watcher (shared per run)
    this.pollTimer = null;
    this._closed = false;
  }

  async resolveLatest() {
    let entries;
    try {
      entries = await fs.promises.readdir(this.runsDir, { withFileTypes: true });
    } catch {
      return null;
    }
    let best = null;
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.ndjson')) continue;
      const full = path.join(this.runsDir, ent.name);
      let st;
      try { st = await fs.promises.stat(full); } catch { continue; }
      if (!best || st.mtimeMs > best.mtimeMs ||
          (st.mtimeMs === best.mtimeMs && ent.name > best.name)) {
        best = { name: ent.name, full, mtimeMs: st.mtimeMs };
      }
    }
    return best ? best.name.slice(0, -'.ndjson'.length) : null;
  }

  _ensurePollTimer() {
    if (this.pollTimer || this._closed) return;
    this.pollTimer = setInterval(() => {
      for (const reader of this.readers) void reader.drain();
    }, this.pollMs);
  }

  _ensureWatcher(runId, filePath) {
    if (this.watchers.has(runId)) return;
    try {
      const w = fs.watch(filePath, { persistent: false }, () => {
        for (const reader of this.readers) {
          if (reader.sub.runId === runId) void reader.drain();
        }
      });
      w.on('error', () => { /* poll fallback remains authoritative */ });
      this.watchers.set(runId, w);
    } catch {
      // Poll-only fallback (slightly higher latency, same correctness).
      console.error('[journaltail] fs.watch unavailable for run ' + runId + ' — poll fallback active');
    }
  }

  async subscribe(runIdOrLatest, opts = {}) {
    if (this._closed) throw new Error('tailer is closed');
    let runId = runIdOrLatest;
    if (runId === 'latest') {
      runId = await this.resolveLatest();
      if (!runId) {
        const e = new Error('no .ndjson journals in ' + this.runsDir);
        e.code = 'ENOENT_RUN';
        throw e;
      }
    }
    const fileName = safeRunFileName(runId);
    if (!fileName) {
      const e = new Error('invalid run id: ' + String(runIdOrLatest));
      e.code = 'BAD_RUN_ID';
      throw e;
    }
    const filePath = path.join(this.runsDir, fileName);
    // Fail fast on a missing journal (rotation-delete AFTER subscribe is waited out).
    try {
      await fs.promises.stat(filePath);
    } catch {
      const e = new Error('run not found: ' + runId);
      e.code = 'ENOENT_RUN';
      throw e;
    }
    const fromSeq = (typeof opts.fromSeq === 'number' && Number.isFinite(opts.fromSeq) && opts.fromSeq >= 0)
      ? Math.floor(opts.fromSeq)
      : 0;
    const sub = {
      runId,
      filePath,
      fromSeq,
      onFrame: typeof opts.onFrame === 'function' ? opts.onFrame : null,
      onMeta: typeof opts.onMeta === 'function' ? opts.onMeta : null,
      closed: false
    };
    const reader = new SubscriptionReader(this, sub);
    this.readers.add(reader);
    this._ensureWatcher(runId, filePath);
    this._ensurePollTimer();
    // Kick the replay drain immediately; subsequent drains come from watch/poll.
    queueMicrotask(() => { void reader.drain(); });

    const unsubscribe = () => {
      if (sub.closed) return;
      sub.closed = true;
      this.readers.delete(reader);
      // Last subscriber for this run: release its watcher (leak-free lifecycle).
      const anyLeft = [...this.readers].some((r) => r.sub.runId === runId);
      if (!anyLeft) {
        const w = this.watchers.get(runId);
        if (w) { try { w.close(); } catch { /* gone */ } this.watchers.delete(runId); }
      }
      if (this.readers.size === 0 && this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
    return { runId, filePath, unsubscribe, get closed() { return sub.closed; } };
  }

  subscriberCount(runId) {
    let n = 0;
    for (const r of this.readers) if (!runId || r.sub.runId === runId) n++;
    return n;
  }

  watcherCount() {
    return this.watchers.size;
  }

  getState(runId) {
    const list = [...this.readers].filter((r) => !runId || r.sub.runId === runId);
    if (!list.length) return null;
    const first = list[0];
    return {
      runId: first.sub.runId,
      subscribers: list.length,
      malformed: first.malformed,
      warnings: first.warnings,
      gaps: first.gaps.map((g) => ({ ...g })),
      offset: first.offset,
      lastSeq: first.lastSeq
    };
  }

  async close() {
    this._closed = true;
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    for (const w of this.watchers.values()) { try { w.close(); } catch { /* gone */ } }
    this.watchers.clear();
    for (const reader of [...this.readers]) reader.sub.closed = true;
    this.readers.clear();
  }
}
