// Step 72 — migration backend services: chunked, resumable import
// intake with content-hash dedupe, redaction scan, and provenance.
//
// Gap this closes (measured on origin/main): the only importer was the
// browser parser (assets/migration.js) — whole-file, hard-rejecting
// anything over 2MB, deduping on kind|title|url (same title with
// different content silently dropped; same content under a new title
// duplicated), with a narrow local redactor and no per-item
// provenance, resume, or integrity check. Real ChatGPT/Claude exports
// routinely exceed 2MB, so the flagship "bring your life over" path
// failed on exactly the files it exists for.
//
// This service is the daemon-side intake core. The wire format is
// canonical NDJSON (one JSON item per line): client-side parsers for
// ChatGPT/Claude/etc. convert exports to NDJSON items, declare the
// import (source, exact totalBytes, exact sha256 — both required,
// fail closed), stream it in bounded sequenced chunks, can disconnect
// and resume from the ack point (duplicate chunks are idempotent,
// conflicting replays refused), then finish. finish() takes NO items
// from the caller: it verifies receivedBytes === totalBytes and
// sha256(payload) === expectedSha256, then parses the items out of
// the assembled payload itself, so accepted items are bound to the
// uploaded bytes and cannot be forged independently of them. A
// payload that is not clean NDJSON (any malformed/oversized line)
// fails finish honestly with counts and no side effects.
//
// The source is self-declared by the client and is NOT verified
// against the payload; provenance therefore labels it declaredSource
// everywhere (item, session, ledger), never a verified origin.
//
// Items are redacted through the one shared redactor (step 61) before
// acceptance — every retained field (kind, title, detail, name, url)
// is scanned, kind is allowlist-normalized, and redactions are
// counted across all fields. Dedupe is by structured content hash
// (kind, title, detail, url, name) scoped per declaredSource, staged
// during finish and committed only after the whole finish succeeds,
// so a failed finish never poisons the dedupe set. Every lifecycle
// event lands in a hash-chained ledger that never contains tokens or
// item content.
//
// Honest limits: sessions and the dedupe set are in-memory (a daemon
// restart drops in-flight imports; clients re-begin). Not yet wired
// to HTTP routes or a store; that wiring is the follow-up slice.
// Memory is bounded on every axis: per-session bytes/chunks, global
// retained bytes across sessions, open-session count, terminal
// sessions retained (count + retention window, then evicted),
// ledger entries (ring with hash anchor), and dedupe entries (FIFO).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { redactString, SECRET_PATTERNS } from "../../shared/redact.mjs";

export const IMPORT_LIMITS = Object.freeze({
  maxSessions: 16,
  maxSessionBytes: 64 * 1024 * 1024,
  maxChunkBytes: 1024 * 1024,
  maxChunksPerSession: 8192,
  maxRetainedBytes: 128 * 1024 * 1024,
  maxItemsPerImport: 5000,
  maxItemChars: 20000,
  maxLedgerEntries: 10000,
  maxSeenContent: 50000,
  maxTerminalSessions: 64,
  terminalRetentionMs: 5 * 60 * 1000,
  ttlMs: 60 * 60 * 1000,
});

// Merge caller limits over defaults, fail closed: any value that is
// not a finite number in range falls back to the default cap, so a
// partial or hostile limits object can never widen a bound to
// undefined/NaN/Infinity (comparisons against those fail open).
function sanitizeLimits(overrides) {
  const out = { ...IMPORT_LIMITS };
  if (overrides && typeof overrides === "object") {
    try {
      for (const key of Object.keys(IMPORT_LIMITS)) {
        const v = overrides[key];
        if (v === undefined) continue;
        const min = key === "terminalRetentionMs" ? 0 : 1;
        if (typeof v === "number" && Number.isFinite(v) && v >= min) out[key] = Math.floor(v);
      }
    } catch { /* hostile limits object: keep defaults gathered so far */ }
  }
  return out;
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const SOURCE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

function tokenEq(a, b) {
  const ba = Buffer.from(String(a ?? "")), bb = Buffer.from(String(b ?? ""));
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

/** Count credential-shape matches without ever returning the match. */
function scanShapes(text) {
  let n = 0;
  for (const re of SECRET_PATTERNS) {
    const m = String(text).match(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"));
    if (m) n += m.length;
  }
  return n;
}

/**
 * Streaming NDJSON item parser for large exports: one JSON item per
 * line, bounded line length, malformed/oversized lines counted and
 * skipped — never thrown, never silently swallowed. Partial limits
 * objects are merged over the defaults and validated (see
 * sanitizeLimits), so omitted/invalid caps still bind.
 */
export function parseNdjsonItems(text, limits) {
  const lim = sanitizeLimits(limits);
  const items = [];
  let malformed = 0, oversized = 0;
  let body;
  try { body = String(text ?? ""); } catch { return { items, malformed: 1, oversized }; }
  for (const line of body.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    if (s.length > lim.maxItemChars) { oversized++; continue; }
    if (items.length >= lim.maxItemsPerImport) { oversized++; continue; }
    try {
      const v = JSON.parse(s);
      if (!v || typeof v !== "object" || Array.isArray(v)) { malformed++; continue; }
      items.push(v);
    } catch { malformed++; }
  }
  return { items, malformed, oversized };
}

export function createImportService({ now = Date.now, limits: overrides = {} } = {}) {
  const limits = sanitizeLimits(overrides);
  const sessions = new Map(); // id -> session (open + retained terminal)
  const seenContent = new Map(); // "source\0contentHash" -> true, FIFO-capped
  const ledger = [];
  let ledgerTip = "0".repeat(64);
  let ledgerAnchor = "0".repeat(64); // hash of last ring-evicted entry
  let ledgerSeq = 0;
  let retainedBytes = 0; // chunk bytes held across all open sessions

  function record(type, session, extra = {}) {
    const entry = {
      seq: ledgerSeq, type, at: now(),
      sessionId: session?.id ?? null, declaredSource: session?.source ?? null,
      ...extra, prev: ledgerTip,
    };
    entry.hash = sha256(JSON.stringify({ ...entry, hash: undefined }));
    ledger.push(entry);
    ledgerTip = entry.hash;
    ledgerSeq++;
    while (ledger.length > limits.maxLedgerEntries) ledgerAnchor = ledger.shift().hash;
    return entry;
  }

  function releaseBytes(s) {
    if (s.bytesCounted) { retainedBytes -= s.receivedBytes; s.bytesCounted = false; }
    s.chunks = []; s.chunkHashes = [];
  }

  function sweep() {
    const t = now();
    // Evict terminal sessions past their retention window — actually
    // delete, so finished/aborted/expired sessions cannot accumulate.
    for (const s of [...sessions.values()]) {
      if (s.state !== "open" && t - s.terminalAt > limits.terminalRetentionMs) sessions.delete(s.id);
    }
    for (const s of sessions.values()) {
      if (s.state === "open" && t - s.updatedAt > limits.ttlMs) {
        s.state = "expired"; s.terminalAt = t; releaseBytes(s);
        record("expire", s, { receivedBytes: s.receivedBytes });
      }
    }
    // Hard cap on retained terminal sessions, oldest first, even
    // inside the retention window.
    const terminal = [...sessions.values()]
      .filter((s) => s.state !== "open")
      .sort((a, b) => a.terminalAt - b.terminalAt);
    while (terminal.length > limits.maxTerminalSessions) sessions.delete(terminal.shift().id);
  }

  function live(id, token) {
    sweep();
    const s = sessions.get(String(id ?? ""));
    if (!s) return { error: "not_found" };
    if (!tokenEq(token, s.token)) return { error: "bad_token" };
    if (s.state === "expired") return { error: "expired" };
    if (s.state !== "open") return { error: "closed" };
    return { session: s };
  }

  function begin(input) {
    sweep();
    if (!input || typeof input !== "object") return fail("invalid");
    const source = String(input.source ?? "");
    // Source is retained in provenance/ledger, so a credential-shaped
    // "source" (which the allowlist regex alone would pass, e.g.
    // sk-ant-…) is refused rather than stored.
    if (!SOURCE_RE.test(source) || scanShapes(source) > 0) return fail("invalid_source");
    // totalBytes and expectedSha256 are required: without both, finish
    // cannot bind accepted items to a declared, verified payload.
    if (input.totalBytes === undefined || input.totalBytes === null) return fail("missing_total_bytes");
    if (!Number.isSafeInteger(input.totalBytes) || input.totalBytes <= 0) return fail("invalid_total");
    if (input.totalBytes > limits.maxSessionBytes || input.totalBytes > limits.maxRetainedBytes)
      return fail("too_large", { maxSessionBytes: limits.maxSessionBytes, maxRetainedBytes: limits.maxRetainedBytes });
    if (input.expectedSha256 === undefined || input.expectedSha256 === null) return fail("missing_expected_sha256");
    if (!SHA_RE.test(String(input.expectedSha256))) return fail("invalid_sha256");
    const open = [...sessions.values()].filter((s) => s.state === "open").length;
    if (open >= limits.maxSessions) return fail("too_many_sessions");
    const s = {
      id: randomBytes(12).toString("hex"),
      token: randomBytes(24).toString("hex"),
      source,
      name: redactString(String(input.name ?? "")).slice(0, 200),
      totalBytes: input.totalBytes, expectedSha256: String(input.expectedSha256),
      chunks: [], chunkHashes: [], receivedBytes: 0, bytesCounted: true,
      state: "open", startedAt: now(), updatedAt: now(), terminalAt: null,
    };
    record("begin", s, { totalBytes: s.totalBytes });
    sessions.set(s.id, s);
    return { ok: true, id: s.id, resumeToken: s.token, nextSeq: 0, receivedBytes: 0, maxChunkBytes: limits.maxChunkBytes };
  }

  function append(id, token, seq, chunk) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    if (!Number.isSafeInteger(seq) || seq < 0) return fail("invalid_seq");
    const buf = typeof chunk === "string" ? Buffer.from(chunk)
      : chunk instanceof Uint8Array ? Buffer.from(chunk) : null;
    if (!buf) return fail("invalid_chunk");
    if (buf.length === 0) return fail("empty_chunk");
    if (buf.length > limits.maxChunkBytes) return fail("chunk_too_large", { maxChunkBytes: limits.maxChunkBytes });
    const hash = sha256(buf);
    if (seq < s.chunks.length) {
      // Resume replay: identical bytes ack idempotently; different
      // bytes for an acked seq mean the client is streaming a
      // different file into this session — refuse, keep state.
      if (s.chunkHashes[seq] === hash)
        return { ok: true, duplicate: true, nextSeq: s.chunks.length, receivedBytes: s.receivedBytes };
      return fail("chunk_conflict", { nextSeq: s.chunks.length });
    }
    if (seq > s.chunks.length) return fail("out_of_order", { nextSeq: s.chunks.length });
    if (s.chunks.length >= limits.maxChunksPerSession)
      return fail("too_many_chunks", { maxChunksPerSession: limits.maxChunksPerSession });
    const next = s.receivedBytes + buf.length;
    if (next > limits.maxSessionBytes) return fail("too_large", { maxSessionBytes: limits.maxSessionBytes });
    if (next > s.totalBytes) return fail("exceeds_declared_total", { totalBytes: s.totalBytes });
    if (retainedBytes + buf.length > limits.maxRetainedBytes)
      return fail("retained_budget_exceeded", { maxRetainedBytes: limits.maxRetainedBytes });
    s.chunks.push(buf); s.chunkHashes.push(hash);
    s.receivedBytes = next; s.updatedAt = now();
    retainedBytes += buf.length;
    return { ok: true, duplicate: false, nextSeq: s.chunks.length, receivedBytes: s.receivedBytes };
  }

  function status(id, token) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    return {
      ok: true, state: s.state, nextSeq: s.chunks.length,
      receivedBytes: s.receivedBytes, totalBytes: s.totalBytes,
      provenance: { declaredSource: s.source, name: s.name, startedAt: s.startedAt },
    };
  }

  const textField = (v) =>
    typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

  function finish(id, token, ...rest) {
    // Items come from the payload, never the caller. A legacy
    // rawItems argument is refused without being read (no getters
    // invoked, no side effects), so the caller can retry correctly.
    if (rest.length > 0) return fail("raw_items_not_accepted");
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    if (s.receivedBytes !== s.totalBytes)
      return fail("incomplete", { receivedBytes: s.receivedBytes, totalBytes: s.totalBytes, nextSeq: s.chunks.length });
    const payload = Buffer.concat(s.chunks);
    const digest = sha256(payload);
    if (!tokenEq(digest, s.expectedSha256)) return fail("hash_mismatch");
    const parsed = parseNdjsonItems(payload.toString("utf8"), limits);
    if (parsed.malformed > 0 || parsed.oversized > 0 || parsed.items.length === 0)
      return fail("invalid_payload", { parse: { malformed: parsed.malformed, oversized: parsed.oversized } });

    // Stage everything; seenContent is committed only after the
    // entire finish (including the ledger record) succeeds, so any
    // failure mid-finish leaves dedupe and the session untouched.
    const accepted = [], rejected = [], stagedKeys = [];
    const staged = new Set();
    let duplicates = 0, redactedItems = 0, shapesFound = 0;
    const importedAt = now();
    parsed.items.forEach((raw, index) => {
      try {
        const rawKind = textField(raw.kind);
        const rawTitle = textField(raw.title), rawDetail = textField(raw.detail);
        const rawName = textField(raw.name);
        const rawUrl = typeof raw.url === "string" ? raw.url : "";
        if (rawKind.length + rawTitle.length + rawDetail.length + rawName.length + rawUrl.length > limits.maxItemChars) {
          rejected.push({ index, reason: "item_too_large" }); return;
        }
        // Scan every retained field, including kind and url, and
        // count all of it. kind is allowlist-normalized; a
        // credential-shaped kind (which can match the allowlist
        // charset) is replaced, never retained.
        const shapes = scanShapes(rawKind) + scanShapes(rawTitle) + scanShapes(rawDetail)
          + scanShapes(rawName) + scanShapes(rawUrl);
        if (shapes > 0) { redactedItems++; shapesFound += shapes; }
        const kindNorm = rawKind.trim().toLowerCase();
        const kind = KIND_RE.test(kindNorm) && scanShapes(rawKind) === 0 ? kindNorm : "note";
        const title = redactString(rawTitle).replace(/\s+/g, " ").trim().slice(0, 300) || kind;
        const detail = redactString(rawDetail).trim();
        const name = redactString(rawName).replace(/\s+/g, " ").trim().slice(0, 200);
        if (title === kind && !rawTitle.trim() && !detail && !name) {
          rejected.push({ index, reason: "empty" }); return;
        }
        const url = /^https:\/\//i.test(rawUrl) && !/[\s\u0000-\u001f\u007f]/.test(rawUrl)
          ? redactString(rawUrl).slice(0, 500) : undefined;
        // Structured identity: JSON array encoding is unambiguous
        // (no separator-collision pairs) and includes the title, so
        // title-only items differing by title are distinct.
        const contentHash = sha256(JSON.stringify([kind, title, detail, url ?? "", name]));
        // Dedupe scoped per declaredSource: one source's import can
        // never suppress another source's identical content.
        const key = `${s.source}\0${contentHash}`;
        if (seenContent.has(key) || staged.has(key)) { duplicates++; return; }
        staged.add(key); stagedKeys.push(key);
        accepted.push({
          kind, title, detail, ...(name ? { name } : {}), ...(url ? { url } : {}),
          provenance: { declaredSource: s.source, sessionId: s.id, importedAt, contentHash },
        });
      } catch {
        rejected.push({ index, reason: "invalid_item" });
      }
    });

    record("finish", s, { receivedBytes: s.receivedBytes, sha256: digest, accepted: accepted.length, duplicates, rejected: rejected.length });
    // Commit point: ledger recorded, now dedupe + terminal state.
    for (const key of stagedKeys) {
      while (seenContent.size >= limits.maxSeenContent) seenContent.delete(seenContent.keys().next().value);
      seenContent.set(key, true);
    }
    s.state = "finished"; s.terminalAt = importedAt; releaseBytes(s);
    return {
      ok: true, sha256: digest, receivedBytes: s.receivedBytes,
      accepted, duplicates, rejected,
      parse: { malformed: 0, oversized: 0 },
      redaction: { redactedItems, shapesFound },
      provenance: { declaredSource: s.source, name: s.name, startedAt: s.startedAt, finishedAt: importedAt },
    };
  }

  function abort(id, token) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    record("abort", s, { receivedBytes: s.receivedBytes });
    s.state = "aborted"; s.terminalAt = now(); releaseBytes(s);
    return { ok: true };
  }

  function verifyLedger() {
    let prev = ledgerAnchor;
    for (const e of ledger) {
      if (e.prev !== prev) return fail("ledger_broken", { seq: e.seq });
      if (sha256(JSON.stringify({ ...e, hash: undefined })) !== e.hash) return fail("ledger_broken", { seq: e.seq });
      prev = e.hash;
    }
    return { ok: true, entries: ledger.length };
  }

  // Public surface never throws on hostile input (throwing getters,
  // exotic coercions): failures are values, with no side effects
  // beyond what the failing call already committed atomically.
  const guard = (fn) => (...args) => { try { return fn(...args); } catch { return fail("invalid"); } };
  return {
    begin: guard(begin), append: guard(append), status: guard(status),
    finish: guard(finish), abort: guard(abort), verifyLedger: guard(verifyLedger),
    ledger: () => ledger.map((e) => ({ ...e })),
    limits,
  };
}
