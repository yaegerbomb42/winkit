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
// This service is the daemon-side intake core: a client declares the
// import (source, size, optional sha256), streams it in bounded
// sequenced chunks, can disconnect and resume from the ack point
// (duplicate chunks are idempotent, conflicting replays refused),
// then finishes with parsed items (existing parsers / NDJSON below).
// Items are redacted through the one shared redactor (step 61) before
// acceptance, deduped by content hash within and across imports, and
// stamped with provenance. Every lifecycle event lands in a
// hash-chained ledger that never contains tokens or item content.
//
// Honest limits: sessions and the dedupe set are in-memory (a daemon
// restart drops in-flight imports; clients re-begin — dedupe makes
// re-import a no-op once persistence lands). Not yet wired to HTTP
// routes or a store; that wiring is the follow-up slice. Chunk bytes
// are retained only until finish/abort/expiry, bounded by
// maxSessionBytes per session and maxSessions concurrently.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { redactString, SECRET_PATTERNS } from "../../shared/redact.mjs";

export const IMPORT_LIMITS = Object.freeze({
  maxSessions: 16,
  maxSessionBytes: 64 * 1024 * 1024,
  maxChunkBytes: 1024 * 1024,
  maxItemsPerImport: 5000,
  maxItemChars: 20000,
  ttlMs: 60 * 60 * 1000,
});

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const SOURCE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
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
 * skipped — never thrown, never silently swallowed.
 */
export function parseNdjsonItems(text, limits = IMPORT_LIMITS) {
  const items = [];
  let malformed = 0, oversized = 0;
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s) continue;
    if (s.length > limits.maxItemChars) { oversized++; continue; }
    if (items.length >= limits.maxItemsPerImport) { oversized++; continue; }
    try {
      const v = JSON.parse(s);
      if (!v || typeof v !== "object" || Array.isArray(v)) { malformed++; continue; }
      items.push(v);
    } catch { malformed++; }
  }
  return { items, malformed, oversized };
}

export function createImportService({ now = Date.now, limits: overrides = {} } = {}) {
  const limits = { ...IMPORT_LIMITS, ...overrides };
  const sessions = new Map(); // id -> session
  const seenContent = new Set(); // content hashes accepted, across imports
  const ledger = [];
  let ledgerTip = "0".repeat(64);

  function record(type, session, extra = {}) {
    const entry = {
      seq: ledger.length, type, at: now(),
      sessionId: session?.id ?? null, source: session?.source ?? null,
      ...extra, prev: ledgerTip,
    };
    entry.hash = sha256(JSON.stringify({ ...entry, hash: undefined }));
    ledgerTip = entry.hash;
    ledger.push(entry);
    return entry;
  }

  function sweep() {
    const t = now();
    for (const s of sessions.values()) {
      if (s.state === "open" && t - s.updatedAt > limits.ttlMs) {
        s.state = "expired"; s.chunks = []; s.chunkHashes = [];
        record("expire", s, { receivedBytes: s.receivedBytes });
      }
    }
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
    if (!SOURCE_RE.test(source)) return fail("invalid_source");
    let totalBytes = null;
    if (input.totalBytes !== undefined && input.totalBytes !== null) {
      if (!Number.isSafeInteger(input.totalBytes) || input.totalBytes < 0) return fail("invalid_total");
      if (input.totalBytes > limits.maxSessionBytes) return fail("too_large", { maxSessionBytes: limits.maxSessionBytes });
      totalBytes = input.totalBytes;
    }
    let expectedSha256 = null;
    if (input.expectedSha256 !== undefined && input.expectedSha256 !== null) {
      if (!SHA_RE.test(String(input.expectedSha256))) return fail("invalid_sha256");
      expectedSha256 = String(input.expectedSha256);
    }
    const open = [...sessions.values()].filter((s) => s.state === "open").length;
    if (open >= limits.maxSessions) return fail("too_many_sessions");
    const s = {
      id: randomBytes(12).toString("hex"),
      token: randomBytes(24).toString("hex"),
      source,
      name: redactString(String(input.name ?? "")).slice(0, 200),
      totalBytes, expectedSha256,
      chunks: [], chunkHashes: [], receivedBytes: 0,
      state: "open", startedAt: now(), updatedAt: now(),
    };
    sessions.set(s.id, s);
    record("begin", s, { totalBytes });
    return { ok: true, id: s.id, resumeToken: s.token, nextSeq: 0, receivedBytes: 0, maxChunkBytes: limits.maxChunkBytes };
  }

  function append(id, token, seq, chunk) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    if (!Number.isSafeInteger(seq) || seq < 0) return fail("invalid_seq");
    const buf = typeof chunk === "string" ? Buffer.from(chunk)
      : chunk instanceof Uint8Array ? Buffer.from(chunk) : null;
    if (!buf) return fail("invalid_chunk");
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
    const next = s.receivedBytes + buf.length;
    if (next > limits.maxSessionBytes) return fail("too_large", { maxSessionBytes: limits.maxSessionBytes });
    if (s.totalBytes !== null && next > s.totalBytes) return fail("exceeds_declared_total", { totalBytes: s.totalBytes });
    s.chunks.push(buf); s.chunkHashes.push(hash);
    s.receivedBytes = next; s.updatedAt = now();
    return { ok: true, duplicate: false, nextSeq: s.chunks.length, receivedBytes: s.receivedBytes };
  }

  function status(id, token) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    return {
      ok: true, state: s.state, nextSeq: s.chunks.length,
      receivedBytes: s.receivedBytes, totalBytes: s.totalBytes,
      provenance: { source: s.source, name: s.name, startedAt: s.startedAt },
    };
  }

  function finish(id, token, rawItems) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    if (s.totalBytes !== null && s.receivedBytes !== s.totalBytes)
      return fail("incomplete", { receivedBytes: s.receivedBytes, totalBytes: s.totalBytes, nextSeq: s.chunks.length });
    const payload = Buffer.concat(s.chunks);
    const digest = sha256(payload);
    if (s.expectedSha256 && digest !== s.expectedSha256) return fail("hash_mismatch");
    if (!Array.isArray(rawItems)) return fail("invalid_items");
    if (rawItems.length > limits.maxItemsPerImport) return fail("too_many_items", { maxItemsPerImport: limits.maxItemsPerImport });

    const accepted = [], rejected = [];
    let duplicates = 0, redactedItems = 0, shapesFound = 0;
    const importedAt = now();
    rawItems.forEach((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { rejected.push({ index, reason: "not_an_object" }); return; }
      const kind = String(raw.kind ?? "note").slice(0, 40);
      const rawTitle = String(raw.title ?? ""), rawDetail = String(raw.detail ?? "");
      if (rawTitle.length + rawDetail.length > limits.maxItemChars) { rejected.push({ index, reason: "item_too_large" }); return; }
      const title = redactString(rawTitle).replace(/\s+/g, " ").trim().slice(0, 300);
      const detail = redactString(rawDetail).trim();
      if (!title && !detail) { rejected.push({ index, reason: "empty" }); return; }
      const shapes = scanShapes(rawTitle) + scanShapes(rawDetail);
      if (shapes > 0) { redactedItems++; shapesFound += shapes; }
      const url = typeof raw.url === "string" && /^https:\/\//i.test(raw.url)
        ? redactString(raw.url).slice(0, 500) : undefined;
      // Content identity excludes the title label: same content under
      // a renamed title is the same import; same title with different
      // content is not.
      const contentHash = sha256(`${kind}\n${detail}\n${url ?? ""}`);
      if (seenContent.has(contentHash)) { duplicates++; return; }
      seenContent.add(contentHash);
      accepted.push({
        kind, title: title || kind, detail, ...(url ? { url } : {}),
        provenance: { source: s.source, sessionId: s.id, importedAt, contentHash },
      });
    });

    s.state = "finished"; s.chunks = []; s.chunkHashes = [];
    record("finish", s, { receivedBytes: s.receivedBytes, sha256: digest, accepted: accepted.length, duplicates, rejected: rejected.length });
    return {
      ok: true, sha256: digest, receivedBytes: s.receivedBytes,
      accepted, duplicates, rejected,
      redaction: { redactedItems, shapesFound },
      provenance: { source: s.source, name: s.name, startedAt: s.startedAt, finishedAt: importedAt },
    };
  }

  function abort(id, token) {
    const { session: s, error } = live(id, token);
    if (error) return fail(error);
    s.state = "aborted"; s.chunks = []; s.chunkHashes = [];
    record("abort", s, { receivedBytes: s.receivedBytes });
    return { ok: true };
  }

  function verifyLedger() {
    let prev = "0".repeat(64);
    for (const e of ledger) {
      if (e.prev !== prev) return fail("ledger_broken", { seq: e.seq });
      if (sha256(JSON.stringify({ ...e, hash: undefined })) !== e.hash) return fail("ledger_broken", { seq: e.seq });
      prev = e.hash;
    }
    return { ok: true, entries: ledger.length };
  }

  return {
    begin, append, status, finish, abort, verifyLedger,
    ledger: () => ledger.map((e) => ({ ...e })),
    limits,
  };
}
