#!/usr/bin/env node
// 99-portal — ONE loopback server unifying the three observability surfaces:
//
//   node scripts/ui/portal.mjs [--port 7819] [--host 127.0.0.1]
//                             [--home ~/.winkit] [--runs-dir ~/.winkit/runs]
//                             [--daemon-url http://127.0.0.1:7777] [--cache-sec 60]
//
//   Stores   GET /api/stores          subprocess 60-stores --json + 68 snapshot
//                                     transform (80's pipeline approach, replicated here)
//   Journals GET /api/journals/stats  subprocess 74-journalstats --json
//            GET /api/journals/runs   fs-only listing (92 semantics: names+meta status)
//            GET /api/journals/tail?run=<id>&fromSeq=<n>   SSE live tail (inlined
//                                     reader below; hello/frame/meta + heartbeat,
//                                     fromSeq is an exclusive resume cursor)
//   Daemon   GET /api/daemon/health   proxy to <daemon-url>/health (2s timeout);
//                                     unreachable/malformed still returns HTTP 200
//                                     with {ok:false,error:…} — the portal page
//                                     renders daemon-DOWN honestly, never crashes.
//   Portal   GET /api/health          {ok, uptimeMs, caches:{stores,journals}, daemonReachable}
//
// Policy parity with sprint/80/92 (intentional, documented): binds loopback ONLY
// (non-loopback --host refused exit 2); Host must be loopback+port else 421;
// Origin absent/same-origin else 403; GET/HEAD only (405); exact-match static
// allowlist with decode+NUL checks and sprint-dir containment (404).
// Caching parity: each stats pipeline has a 60s cache (--cache-sec) with
// in-flight coalescing and ?fresh=1 bust; failures are never cached and surface
// as 502 without serving stale (80 semantics — each surface fails independently,
// so one failing pipeline never blanks the other tabs' APIs). Daemon probes are
// cached 5s (fresh=1 busts). Payloads carry names/counts/statuses only.
//
// Supersedes running 80 (7811) and 92 (7812) side by side: one server, one origin.

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
// Frame parsing/rendering only (shared kernel every surface uses); the tail
// READER below is inlined — the portal never imports sprint/103.
import { parseJournal, humanLine, eventSeq, eventTypeKey } from "../journal.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STORES_SCRIPT_DEFAULT = path.join(HERE, "..", "stores.mjs");
const STATS_SCRIPT = path.join(HERE, "..", "journalstats.mjs");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_BINDS = new Map([["127.0.0.1", "127.0.0.1"], ["localhost", "127.0.0.1"], ["::1", "::1"], ["[::1]", "::1"]]);
const DAEMON_CACHE_SEC = 5;
const DAEMON_TIMEOUT_MS = 2000;

/* ───────────────────────── security policy (parity with 80/92) ───────────────────────── */

export function parseHostHeader(value) {
  const h = String(value || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return null;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return { hostname: m[1], port: m[2] !== undefined ? Number(m[2]) : null };
}

export function checkRequestPolicy(req, port) {
  const headers = req.headers || {};
  const parsed = parseHostHeader(headers.host);
  if (!parsed || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.port !== port) {
    return { ok: false, status: 421, reason: "misdirected host" };
  }
  const origin = headers.origin;
  if (origin !== undefined) {
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]);
    if (!allowed.has(String(origin))) return { ok: false, status: 403, reason: "origin not allowed" };
  }
  return { ok: true };
}

/* ───────────────────────── pipelines: stores (60 + 68 transform) ───────────────────────── */

function runStores(F) {
  return new Promise((resolve, reject) => {
    const script = F.storesScript || STORES_SCRIPT_DEFAULT;
    const args = [script, "--json", "--home", F.homeAbs];
    execFile(process.execPath, args, { maxBuffer: 1 << 26, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`60-stores failed (exit ${err.code}): ${String(stderr || stdout || "").slice(0, 300)}`));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error(`60-stores --json unparseable: ${e.message}`)); }
    });
  });
}

/** 68's snapshot transform (toSnapshot), replicated from sprint/80's documented approach. */
function toSnapshot(inv) {
  const stores = (inv.stores || []).map((s) => ({
    kind: s.kind, path: s.path, bytes: s.bytes, manifests: s.manifestCount, blobs: s.blobs,
    credentialBearing: s.credentialBearing, encrypted: s.encryption === "encrypted-bundle",
    encryption: s.encryption, newestManifestAt: s.newestManifestAt,
  })).sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
  return {
    tool: "68-storehealth", version: 1, takenAt: inv.generatedAt,
    home: inv.home, destRootsSearched: inv.destRootsSearched, extraRootsSearched: inv.extraRootsSearched,
    stores,
    rollup: {
      totalBackupBytes: inv.rollup ? inv.rollup.totalBackupBytes : null,
      riskList: inv.rollup && inv.rollup.unencryptedCredentialBearing
        ? inv.rollup.unencryptedCredentialBearing.map((r) => `${r.kind}:${r.path}`).sort()
        : [],
    },
  };
}

async function buildStoresPayload(F) {
  const inv = await runStores(F);
  return { snapshot: toSnapshot(inv), inventory: inv, storesScanned: (inv.stores || []).length };
}

/* ───────────────────────── pipelines: journals (74 stats + fs listing) ───────────────────────── */

function runJournalStats(F) {
  return new Promise((resolve, reject) => {
    const args = [STATS_SCRIPT, "--json", "--runs-dir", F.runsDirAbs];
    execFile(process.execPath, args, { maxBuffer: 1 << 26, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`74-journalstats failed (exit ${err.code}): ${String(stderr || stdout || "").slice(0, 300)}`));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error(`74-journalstats --json unparseable: ${e.message}`)); }
    });
  });
}

async function listRuns(F) {
  let entries;
  try {
    entries = await fsp.readdir(F.runsDirAbs, { withFileTypes: true });
  } catch (e) {
    return { runsDir: F.runsDirAbs, count: 0, runs: [], error: `cannot read runs dir: ${e.message}` };
  }
  const journals = new Map();
  const metas = new Map();
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith(".ndjson")) journals.set(ent.name.slice(0, -".ndjson".length), ent.name);
    else if (ent.name.endsWith(".meta.json")) metas.set(ent.name.slice(0, -".meta.json".length), ent.name);
  }
  const ids = [...new Set([...journals.keys(), ...metas.keys()])].sort();
  const runs = [];
  for (const runId of ids) {
    let workspaceId = "unknown";
    let status = null;
    let metaMalformed = false;
    if (metas.has(runId)) {
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(F.runsDirAbs, metas.get(runId)), "utf8"));
        if (meta && typeof meta === "object" && !Array.isArray(meta)) {
          if (typeof meta.workspaceId === "string" && meta.workspaceId) workspaceId = meta.workspaceId;
          if (typeof meta.status === "string" && meta.status) status = meta.status;
        } else metaMalformed = true;
      } catch { metaMalformed = true; }
    }
    let journalBytes = null;
    let mtime = null;
    if (journals.has(runId)) {
      try {
        const st = await fsp.stat(path.join(F.runsDirAbs, journals.get(runId)));
        journalBytes = st.size;
        mtime = new Date(st.mtimeMs).toISOString();
      } catch { /* raced deletion */ }
    }
    runs.push({
      runId, shortId: runId.slice(0, 8), workspaceId, status,
      hasMeta: metas.has(runId), metaMalformed, hasJournal: journals.has(runId),
      journalBytes, mtime
    });
  }
  return { runsDir: F.runsDirAbs, count: runs.length, runs };
}

/* ───────────────────────── daemon health proxy ───────────────────────── */

async function probeDaemon(F) {
  const t0 = Date.now();
  const url = F.daemonUrl + "/health";
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), DAEMON_TIMEOUT_MS) : null;
  try {
    const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, headers: { accept: "application/json" } });
    const text = await res.text();
    let daemon = null;
    try { daemon = JSON.parse(text); } catch { /* handled below */ }
    if (!daemon || typeof daemon !== "object" || Array.isArray(daemon)) {
      return { ok: false, error: "daemon health malformed JSON", upstreamStatus: res.status, daemonUrl: F.daemonUrl, latencyMs: Date.now() - t0 };
    }
    // Reachable-but-not-a-health-payload (e.g. the real daemon answering 401
    // {error:"unauthorized"} to unpaired callers) must NOT read as LIVE:
    // require a health-shaped body (status and/or checks). A 503 with a real
    // health payload (status:"not-ready") still counts as reachable.
    const looksLikeHealth = "status" in daemon || "checks" in daemon;
    if (!looksLikeHealth) {
      const detail = typeof daemon.error === "string" ? daemon.error : undefined;
      const error = (res.status === 401 || res.status === 403)
        ? "daemon health unauthorized (HTTP " + res.status + ")"
        : "daemon health HTTP " + res.status + " (no health payload)";
      return { ok: false, error, detail, upstreamStatus: res.status, daemonUrl: F.daemonUrl, latencyMs: Date.now() - t0 };
    }
    return { ok: true, daemon, upstreamStatus: res.status, daemonUrl: F.daemonUrl, latencyMs: Date.now() - t0 };
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    const detail = timedOut ? "timed out after " + DAEMON_TIMEOUT_MS + "ms"
      : String((e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message) || e);
    return { ok: false, error: "daemon unreachable", detail, daemonUrl: F.daemonUrl, latencyMs: Date.now() - t0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ───────────────────────── generic coalescing cache (80 semantics) ───────────────────────── */

function makeCachedPipeline(buildFn, cacheSec) {
  let cache = null; // {atMs, payload}
  let inFlight = null;
  async function get(fresh) {
    const now = Date.now();
    if (!fresh && cache && now - cache.atMs < cacheSec * 1000) {
      return { payload: cache.payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.floor((now - cache.atMs) / 1000), fresh: false } };
    }
    if (!fresh && inFlight) {
      const payload = await inFlight;
      return { payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.max(0, Math.floor((Date.now() - cache.atMs) / 1000)), fresh: false } };
    }
    if (!inFlight) {
      inFlight = buildFn().then((payload) => {
        cache = { atMs: Date.now(), payload };
        return payload;
      }).finally(() => { inFlight = null; });
    }
    const payload = await inFlight;
    return { payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: 0, fresh: true } };
  }
  return {
    get,
    state: () => cache
      ? { at: new Date(cache.atMs).toISOString(), ageSec: Math.floor((Date.now() - cache.atMs) / 1000) }
      : { at: null, ageSec: null }
  };
}

/* ── inline journal tailer (copy-adapted from sprint/103-journaltail.mjs core) ──
 * Per-subscription independent readers: own byte offset, partial-line buffer,
 * seq tracking. Shared poll timer + per-run fs.watch prompt drains; truncation
 * (size < offset) or inode rotation reopens from 0 with a reset meta event;
 * malformed lines are skipped+counted; seq gaps/duplicates report once each
 * (per subscription stream). State is memory-only. */

const TAIL_READ_CHUNK = 64 * 1024;

function tailSafeFileName(runId) {
  if (typeof runId !== "string" || !runId) return null;
  if (runId.includes("/") || runId.includes("\\") || runId.includes("\0")) return null;
  if (runId === "." || runId === "..") return null;
  return runId + ".ndjson";
}

class TailReader {
  constructor(sub) {
    this.sub = sub;
    this.offset = 0;
    this.ino = null;
    this.buffer = "";
    this.decoder = null;
    this.lineNo = 0;
    this.lastSeq = null;
    this.dupReported = new Set();
    this.malformed = 0;
    this.warnings = 0;
    this.gaps = [];
    this.draining = false;
    this._subErrLogged = 0;
    this._drainErrMsg = null;
  }
  _logSubscriberError(where, e) {
    if (this._subErrLogged >= 3) return;
    this._subErrLogged++;
    console.error('[portal-tail] subscriber ' + where + ' callback failed (run ' + this.sub.runId + '): ' + (e && e.message ? e.message : String(e)));
  }
  meta(kind, extra) {
    if (this.sub.onMeta) {
      try { this.sub.onMeta({ kind, runId: this.sub.runId, ...(extra || {}) }); } catch (e) { this._logSubscriberError('meta', e); }
    }
  }
  resetGeneration(reason, newIno) {
    this.buffer = "";
    this.decoder = null;
    this.lineNo = 0;
    this.lastSeq = null;
    this.dupReported.clear();
    this.offset = 0;
    this.ino = newIno;
    this.meta("reset", { reason });
  }
  trackSeq(seq) {
    if (seq === null) return;
    if (this.lastSeq !== null && seq > this.lastSeq + 1) {
      const gap = { from: this.lastSeq + 1, to: seq - 1, count: seq - this.lastSeq - 1 };
      this.gaps.push(gap);
      this.meta("gap", { from: gap.from, to: gap.to, count: gap.count });
    } else if (this.lastSeq !== null && seq <= this.lastSeq && !this.dupReported.has(seq)) {
      this.dupReported.add(seq);
      this.meta("duplicate", { seq, lastSeq: this.lastSeq });
    }
    if (this.lastSeq === null || seq > this.lastSeq) this.lastSeq = seq;
  }
  processLine(rawLine) {
    this.lineNo++;
    if (!rawLine.trim()) return;
    const { events, problems } = parseJournal(rawLine);
    let bad = false;
    for (const p of problems) {
      if (p.level === "error") { bad = true; this.malformed++; this.meta("malformed", { line: this.lineNo, reason: p.reason }); }
      else this.warnings++;
    }
    if (bad || !events.length) return;
    const e = events[0];
    const seq = eventSeq(e);
    this.trackSeq(seq);
    if (seq !== null && seq <= this.sub.fromSeq) return;
    let human = "";
    try { human = humanLine(e); } catch { human = eventTypeKey(e); }
    if (this.sub.onFrame) {
      try { this.sub.onFrame({ seq, type: eventTypeKey(e), human, raw: rawLine, lineNo: this.lineNo }); } catch (e) { this._logSubscriberError('frame', e); }
    }
  }
  async drain() {
    if (this.draining || this.sub.closed) return;
    this.draining = true;
    try {
      if (!this.decoder) this.decoder = new StringDecoder("utf8");
      let st;
      try { st = await fsp.stat(this.sub.filePath); } catch { return; }
      if (this.ino === null) this.ino = st.ino;
      if (st.ino !== this.ino) {
        this.resetGeneration("rotated (inode changed)", st.ino);
        this.decoder = new StringDecoder("utf8");
      } else if (st.size < this.offset) {
        this.resetGeneration("truncated (size " + this.offset + " -> " + st.size + ")", st.ino);
        this.decoder = new StringDecoder("utf8");
      }
      if (st.size <= this.offset) return;
      const fh = await fsp.open(this.sub.filePath, "r");
      try {
        let pos = this.offset;
        while (pos < st.size && !this.sub.closed) {
          const want = Math.min(TAIL_READ_CHUNK, st.size - pos);
          const buf = Buffer.alloc(want);
          const { bytesRead } = await fh.read(buf, 0, want, pos);
          if (bytesRead === 0) break;
          pos += bytesRead;
          this.buffer += this.decoder.write(buf.subarray(0, bytesRead));
          const parts = this.buffer.split("\n");
          this.buffer = parts.pop();
          for (const l of parts) this.processLine(l);
        }
        this.offset = pos;
      } finally { await fh.close(); }
    } catch (e) {
      // Transient raced-rotation errors retry next tick; log once per distinct
      // message so a PERSISTENT failure is visible instead of silently stalling.
      const msg = 'read error: ' + (e && e.message ? e.message : String(e));
      if (this._drainErrMsg !== msg) { this._drainErrMsg = msg; console.error('[portal-tail] ' + msg + ' (will retry)'); }
    }
    finally { this.draining = false; }
  }
}

export class InlineJournalTailer {
  constructor({ runsDir, pollMs = 250 } = {}) {
    this.runsDir = path.resolve(runsDir);
    this.pollMs = Math.max(25, Math.floor(pollMs) || 250);
    this.readers = new Set();
    this.watchers = new Map();
    this.pollTimer = null;
    this._closed = false;
  }
  async resolveLatest() {
    let entries;
    try { entries = await fsp.readdir(this.runsDir, { withFileTypes: true }); } catch { return null; }
    let best = null;
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".ndjson")) continue;
      let st;
      try { st = await fsp.stat(path.join(this.runsDir, ent.name)); } catch { continue; }
      if (!best || st.mtimeMs > best.mtimeMs || (st.mtimeMs === best.mtimeMs && ent.name > best.name)) {
        best = { name: ent.name, mtimeMs: st.mtimeMs };
      }
    }
    return best ? best.name.slice(0, -".ndjson".length) : null;
  }
  _ensurePollTimer() {
    if (this.pollTimer || this._closed) return;
    this.pollTimer = setInterval(() => { for (const r of this.readers) void r.drain(); }, this.pollMs);
  }
  _ensureWatcher(runId, filePath) {
    if (this.watchers.has(runId)) return;
    try {
      const w = fs.watch(filePath, { persistent: false }, () => {
        for (const r of this.readers) if (r.sub.runId === runId) void r.drain();
      });
      w.on("error", () => { /* poll remains authoritative */ });
      this.watchers.set(runId, w);
    } catch { console.error('[portal-tail] fs.watch unavailable for run ' + runId + ' — poll fallback active'); }
  }
  async subscribe(runIdOrLatest, opts = {}) {
    if (this._closed) throw new Error("tailer is closed");
    let runId = runIdOrLatest;
    if (runId === "latest") {
      runId = await this.resolveLatest();
      if (!runId) throw Object.assign(new Error("no .ndjson journals in " + this.runsDir), { code: "ENOENT_RUN" });
    }
    const fileName = tailSafeFileName(runId);
    if (!fileName) throw Object.assign(new Error("invalid run id: " + String(runIdOrLatest)), { code: "BAD_RUN_ID" });
    const filePath = path.join(this.runsDir, fileName);
    try { await fsp.stat(filePath); } catch { throw Object.assign(new Error("run not found: " + runId), { code: "ENOENT_RUN" }); }
    const fromSeq = (typeof opts.fromSeq === "number" && Number.isFinite(opts.fromSeq) && opts.fromSeq >= 0) ? Math.floor(opts.fromSeq) : 0;
    const sub = {
      runId, filePath, fromSeq,
      onFrame: typeof opts.onFrame === "function" ? opts.onFrame : null,
      onMeta: typeof opts.onMeta === "function" ? opts.onMeta : null,
      closed: false
    };
    const reader = new TailReader(sub);
    this.readers.add(reader);
    this._ensureWatcher(runId, filePath);
    this._ensurePollTimer();
    queueMicrotask(() => { void reader.drain(); });
    const unsubscribe = () => {
      if (sub.closed) return;
      sub.closed = true;
      this.readers.delete(reader);
      const anyLeft = [...this.readers].some((r) => r.sub.runId === runId);
      if (!anyLeft) {
        const w = this.watchers.get(runId);
        if (w) { try { w.close(); } catch { /* gone */ } this.watchers.delete(runId); }
      }
      if (this.readers.size === 0 && this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    };
    return { runId, filePath, unsubscribe, get closed() { return sub.closed; } };
  }
  subscriberCount(runId) {
    let n = 0;
    for (const r of this.readers) if (!runId || r.sub.runId === runId) n++;
    return n;
  }
  watcherCount() { return this.watchers.size; }
  async close() {
    this._closed = true;
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    for (const w of this.watchers.values()) { try { w.close(); } catch { /* gone */ } }
    this.watchers.clear();
    for (const r of [...this.readers]) r.sub.closed = true;
    this.readers.clear();
  }
}

/* ───────────────────────── server ───────────────────────── */

const STATIC_ROUTES = new Map([
  ["/", ["portal.html", "text/html; charset=utf-8"]],
  ["/portal.html", ["portal.html", "text/html; charset=utf-8"]],
  ["/portal.js", ["portal.js", "text/javascript; charset=utf-8"]],
  ["/reportview.mjs", ["reportview.mjs", "text/javascript; charset=utf-8"]],
  ["/statsview.mjs", ["statsview.mjs", "text/javascript; charset=utf-8"]],
  ["/03-design.css", ["03-design.css", "text/css; charset=utf-8"]],
]);

function withinSprint(abs) {
  const root = path.resolve(HERE);
  return abs === root || abs.startsWith(root + path.sep);
}

export function createPortalServer(F = {}) {
  const cacheSec = Number.isFinite(F.cacheSec) ? F.cacheSec : 60;
  const heartbeatMs = Number.isFinite(F.heartbeatMs) && F.heartbeatMs > 0 ? F.heartbeatMs : 15000;
  const startedAt = Date.now();
  const storesCache = makeCachedPipeline(() => buildStoresPayload(F), cacheSec);
  const journalsCache = makeCachedPipeline(() => runJournalStats(F), cacheSec);
  const tailer = F.tailer || new InlineJournalTailer({ runsDir: F.runsDirAbs, pollMs: F.tailPollMs });
  let daemonCache = null; // {atMs, result}
  let daemonInFlight = null;

  async function getDaemonHealth(fresh) {
    const now = Date.now();
    if (!fresh && daemonCache && now - daemonCache.atMs < DAEMON_CACHE_SEC * 1000) {
      return { ...daemonCache.result, cached: true, cacheAgeSec: Math.floor((now - daemonCache.atMs) / 1000) };
    }
    if (!daemonInFlight) {
      daemonInFlight = probeDaemon(F).then((result) => {
        daemonCache = { atMs: Date.now(), result };
        return result;
      }).finally(() => { daemonInFlight = null; });
    }
    const result = await daemonInFlight;
    return { ...result, cached: false, cacheAgeSec: 0 };
  }

  function sendJson(req, res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  // SSE tail: replay (fromSeq exclusive) then live; frames/metas buffered until
  // headers are sent so replay can never race writeHead (103 lesson).
  async function handleTail(req, res, url) {
    const runId = url.searchParams.get("run");
    if (!runId) return sendJson(req, res, 400, { error: "missing ?run=<id|latest>" });
    const fromRaw = url.searchParams.get("fromSeq");
    let fromSeq = 0;
    if (fromRaw !== null) {
      const n = Number(fromRaw);
      if (!Number.isFinite(n) || n < 0) return sendJson(req, res, 400, { error: "bad fromSeq" });
      fromSeq = Math.floor(n);
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      return res.end();
    }
    let cleaned = false;
    let sub = null;
    let heartbeat = null;
    let headersSent = false;
    const pending = [];
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (heartbeat) clearInterval(heartbeat);
      if (sub) sub.unsubscribe();
    };
    const writeEvent = (eventName, dataObj) => {
      if (cleaned || res.writableEnded || res.destroyed) return;
      if (!headersSent) { pending.push([eventName, dataObj]); return; }
      try { res.write("event: " + eventName + "\ndata: " + JSON.stringify(dataObj) + "\n\n"); } catch { cleanup(); }
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    try {
      sub = await tailer.subscribe(runId, {
        fromSeq,
        onFrame: (frame) => writeEvent("frame", frame),
        onMeta: (meta) => writeEvent("meta", meta)
      });
    } catch (e) {
      cleanup();
      if (e && e.code === "BAD_RUN_ID") return sendJson(req, res, 400, { error: e.message });
      if (e && e.code === "ENOENT_RUN") return sendJson(req, res, 404, { error: e.message });
      return sendJson(req, res, 502, { error: "tail subscribe failed: " + (e && e.message ? e.message : e) });
    }
    if (cleaned) return;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    headersSent = true;
    try { res.write(": hello\n\n"); } catch { cleanup(); return; }
    for (const [eventName, dataObj] of pending.splice(0)) writeEvent(eventName, dataObj);
    heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      try { res.write(": heartbeat\n\n"); } catch { cleanup(); }
    }, heartbeatMs);
  }

  const server = http.createServer(async (req, res) => {
    const port = server.address()?.port;
    const check = checkRequestPolicy(req, port);
    if (!check.ok) return sendJson(req, res, check.status, { error: check.reason });
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "method not allowed" }));
    }
    let url;
    try { url = new URL(req.url || "/", "http://x"); } catch { res.writeHead(400); return res.end("bad path"); }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end("bad path"); }
    if (pathname.includes("\0")) { res.writeHead(400); return res.end("bad path"); }

    if (pathname === "/api/health") {
      const daemon = await getDaemonHealth(false);
      return sendJson(req, res, 200, {
        ok: true,
        uptimeMs: Date.now() - startedAt,
        caches: { stores: storesCache.state(), journals: journalsCache.state() },
        daemonReachable: daemon.ok === true,
        tail: { subscribers: tailer.subscriberCount(), watchers: tailer.watcherCount() }
      });
    }

    if (pathname === "/api/stores") {
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const { payload, meta } = await storesCache.get(fresh);
        return sendJson(req, res, 200, { snapshot: payload.snapshot, inventory: payload.inventory, meta });
      } catch (e) {
        return sendJson(req, res, 502, { error: `stores failed: ${e.message}` });
      }
    }

    if (pathname === "/api/journals/stats") {
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const { payload, meta } = await journalsCache.get(fresh);
        return sendJson(req, res, 200, { stats: payload, meta });
      } catch (e) {
        return sendJson(req, res, 502, { error: `stats failed: ${e.message}` });
      }
    }

    if (pathname === "/api/journals/runs") {
      return sendJson(req, res, 200, await listRuns(F));
    }

    if (pathname === "/api/journals/tail") {
      return handleTail(req, res, url);
    }

    if (pathname === "/api/daemon/health") {
      const fresh = url.searchParams.get("fresh") === "1";
      const result = await getDaemonHealth(fresh);
      return sendJson(req, res, 200, result); // always 200: ok:false carries the honest DOWN state
    }

    const route = STATIC_ROUTES.get(pathname);
    if (!route) return sendJson(req, res, 404, { error: "not found" });
    const abs = path.resolve(HERE, route[0]);
    if (!withinSprint(abs)) return sendJson(req, res, 404, { error: "not found" });
    try {
      const body = await fsp.readFile(abs);
      res.writeHead(200, { "content-type": route[1], "content-length": body.length, "cache-control": "no-store" });
      return res.end(req.method === "HEAD" ? undefined : body);
    } catch { return sendJson(req, res, 404, { error: "not found" }); }
  });
  server.tailer = tailer;
  return server;
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage: node scripts/ui/portal.mjs [--port 7819] [--host 127.0.0.1] [--home ~/.winkit] [--runs-dir ~/.winkit/runs] [--daemon-url http://127.0.0.1:7777] [--cache-sec 60] [--tail-poll-ms 250] [--heartbeat-ms 15000]
Loopback-only. Refuses non-loopback --host values. SIGTERM/SIGINT shut down cleanly (SSE clients force-closed).`;

export function parseArgs(argv) {
  const F = { port: 7819, host: "127.0.0.1", home: null, runsDir: null, daemonUrl: "http://127.0.0.1:7777", cacheSec: 60, tailPollMs: 250, heartbeatMs: 15000, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "--help": case "-h": F.help = true; break;
      case "--port": {
        const n = Number(take());
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("--port needs an integer 0–65535 (0 = ephemeral)");
        F.port = n;
        break;
      }
      case "--host": F.host = take(); break;
      case "--home": F.home = take(); break;
      case "--runs-dir": F.runsDir = take(); break;
      case "--daemon-url": {
        const raw = take();
        let u;
        try { u = new URL(raw); } catch { throw new Error("--daemon-url needs a valid http(s) URL"); }
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("--daemon-url needs an http(s) URL");
        F.daemonUrl = u.origin;
        break;
      }
      case "--cache-sec": {
        const n = Number(take());
        if (!Number.isFinite(n) || n < 0) throw new Error("--cache-sec needs a non-negative number");
        F.cacheSec = n;
        break;
      }
      case "--tail-poll-ms": {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error("--tail-poll-ms needs a number > 0");
        F.tailPollMs = n;
        break;
      }
      case "--heartbeat-ms": {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error("--heartbeat-ms needs a number > 0");
        F.heartbeatMs = n;
        break;
      }
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  const bind = LOOPBACK_BINDS.get(F.host);
  if (!bind) throw Object.assign(new Error(`refusing non-loopback --host "${F.host}" (allowed: 127.0.0.1, localhost, ::1)`), { code: 2 });
  F.bind = bind;
  const homeBase = F.home ? path.resolve(F.home) : (process.env.WINKIT_HOME ? path.resolve(process.env.WINKIT_HOME) : path.join(os.homedir(), ".winkit"));
  F.homeAbs = homeBase;
  F.runsDirAbs = F.runsDir ? path.resolve(F.runsDir) : path.join(homeBase, "runs");
  return F;
}

const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (IS_MAIN) {
  let F;
  try { F = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); process.exit(2); }
  if (F.help) { console.log(USAGE); process.exit(0); }
  const srv = createPortalServer(F);
  srv.listen(F.port, F.bind, () => {
    console.log(`winkit portal: http://127.0.0.1:${srv.address().port}/ (loopback only, cache ${F.cacheSec}s)`);
    console.log(`home: ${F.homeAbs} · runs: ${F.runsDirAbs} · daemon: ${F.daemonUrl} — Ctrl-C / SIGTERM to stop`);
  });
  const stop = () => {
    // Force-close open SSE connections: plain server.close() waits indefinitely
    // on live event streams (sprint/103 lesson, carried over deliberately).
    srv.tailer.close().catch(() => {}).finally(() => {
      try { if (typeof srv.closeAllConnections === "function") srv.closeAllConnections(); } catch { /* gone */ }
      srv.close(() => process.exit(0));
    });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
