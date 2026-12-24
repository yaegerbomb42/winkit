// Content-addressed artifact bus: a tiny CAS for blobs passed between
// daemon lanes/agents. Content is addressed by its sha256, so identical
// bytes always map to the same short reference and are stored once:
//
//   artifact://sha256/<64 lowercase hex chars>   (82 chars, always < 100)
//
// Passing the reference (not the blob) is the point: a lane can hand a
// <100-char ref through a context/queue and the receiver fetches the bytes
// with get(ref) only if it actually needs them.
//
// Storage:
// - Default is in-memory only (no files, nothing survives a restart).
// - With { dir }, each unique blob is persisted as <dir>/<hash>.bin via
//   the shared atomic write helper (temp file + fsync + rename), so a
//   crash mid-write never leaves a torn blob under a valid hash. On
//   startup the directory is scanned for <hash>.bin files. Only blobs
//   are persisted; refCount restarts at 1 for a reloaded blob.
//
// Rejection model (fail closed on addressing, forgiving on absence):
// - Malformed refs throw TypeError (code ERR_INVALID_ARTIFACT_URI):
//   wrong scheme/host, non-hex/short/long/uppercase hash, extra path
//   segments, query/fragment, percent-encoding, whitespace, traversal
//   ("..", "/", "\\"), and non-string refs. A bare 64-char lowercase
//   hex hash is accepted as shorthand and normalized to the URI form.
// - A well-formed ref that is simply absent: get/stat return null,
//   has returns false.
// - A persisted blob whose bytes no longer hash to its address is
//   corrupt: get throws (code ERR_ARTIFACT_CORRUPT) and evicts the
//   entry, so a later put of the genuine bytes heals the store.
//   The tampered bytes are never served.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomicSync } from "./atomic-files.mjs";

export const ARTIFACT_URI_PREFIX = "artifact://sha256/";
export const DEFAULT_MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;

const HASH_RE = /^[0-9a-f]{64}$/;
const URI_RE = /^artifact:\/\/sha256\/([0-9a-f]{64})$/;
const BLOB_FILE_RE = /^([0-9a-f]{64})\.bin$/;

function coded(code, message, Klass = TypeError) {
  const err = new Klass(message);
  err.code = code;
  return err;
}

function invalidUri(input) {
  const shown = typeof input === "string" ? JSON.stringify(input.slice(0, 80)) : String(input);
  return coded(
    "ERR_INVALID_ARTIFACT_URI",
    `invalid artifact ref ${shown}: expected artifact://sha256/<64 lowercase hex chars>`,
  );
}

/** Copy any supported payload (string | Buffer | Uint8Array/view | ArrayBuffer) to a fresh Buffer. */
function toBuffer(data) {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (data instanceof Uint8Array) return Buffer.from(data); // copies the view's bytes
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  throw coded(
    "ERR_INVALID_ARTIFACT_DATA",
    "artifact data must be a string, Buffer, Uint8Array, or ArrayBuffer",
  );
}

export function sha256Hex(data) {
  return crypto.createHash("sha256").update(toBuffer(data)).digest("hex");
}

/** Format a validated 64-char lowercase hex hash as an artifact URI. */
export function formatRef(hash) {
  if (typeof hash !== "string" || !HASH_RE.test(hash)) throw invalidUri(hash);
  return ARTIFACT_URI_PREFIX + hash;
}

/**
 * Parse + validate a ref (URI form, or a bare hash) to { hash, uri, ref }.
 * Anything else — traversal, extra segments, query/fragment, encoding —
 * throws ERR_INVALID_ARTIFACT_URI. The anchored regexes are the whole
 * traversal defence: a validated hash can only ever name <hash>.bin.
 */
export function parseRef(input) {
  if (typeof input !== "string") throw invalidUri(input);
  let hash = null;
  if (HASH_RE.test(input)) hash = input;
  else {
    const m = URI_RE.exec(input);
    if (m) hash = m[1];
  }
  if (!hash) throw invalidUri(input);
  const uri = ARTIFACT_URI_PREFIX + hash;
  return { hash, uri, ref: uri };
}

export function isValidRef(input) {
  try { parseRef(input); return true; } catch { return false; }
}
export const isArtifactRef = isValidRef;
export const parseArtifactRef = parseRef;
export const formatArtifactRef = formatRef;

/**
 * The <100-char ref for a payload or address, without storing anything:
 * - Buffer/Uint8Array/ArrayBuffer/string content -> hash of those bytes
 * - "artifact://sha256/<hash>" or bare "<hash>"    -> normalized URI
 * A string starting with "artifact://" is always treated as an address
 * (and validated), never as content. Strings that are not addresses are
 * hashed as utf8 content.
 */
export function refFor(input) {
  if (typeof input === "string") {
    if (HASH_RE.test(input) || input.startsWith("artifact://")) return parseRef(input).ref;
    return formatRef(sha256Hex(input));
  }
  if (input instanceof Uint8Array || input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return formatRef(sha256Hex(input));
  }
  throw coded(
    "ERR_INVALID_ARTIFACT_DATA",
    "ref() expects artifact bytes, content, a bare sha256 hash, or an artifact URI",
  );
}
export const artifactRefFor = refFor;

export class ArtifactBus {
  #entries = new Map(); // hash -> { hash, size, refCount, data: Buffer|null }
  #dir = null;
  #maxBytes = DEFAULT_MAX_ARTIFACT_BYTES;

  constructor(options = {}) {
    if (typeof options === "string") options = { dir: options };
    if (options == null) options = {};
    if (typeof options !== "object" || Array.isArray(options)) {
      throw coded("ERR_INVALID_ARTIFACT_OPTIONS", "artifact bus options must be an object");
    }
    const dir = options.dir ?? options.directory ?? options.storeDir ?? null;
    const maxBytes = options.maxBytes ?? options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw coded("ERR_INVALID_ARTIFACT_OPTIONS", "maxBytes must be a non-negative safe integer", RangeError);
    }
    this.#maxBytes = maxBytes;
    if (dir !== null) {
      if (typeof dir !== "string" || !dir.trim()) {
        throw coded("ERR_INVALID_ARTIFACT_DIR", "artifact bus dir must be a non-empty string path");
      }
      this.#dir = path.resolve(dir);
      try {
        const st = fs.lstatSync(this.#dir);
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw coded("ERR_INVALID_ARTIFACT_DIR", `artifact bus dir is not a directory: ${this.#dir}`);
        }
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
      this.#loadFromDisk();
    }
  }

  get dir() { return this.#dir; }
  get persistent() { return this.#dir !== null; }
  get maxBytes() { return this.#maxBytes; }

  #fileFor(hash) { return path.join(this.#dir, `${hash}.bin`); }

  #loadFromDisk() {
    for (const name of fs.readdirSync(this.#dir)) {
      const m = BLOB_FILE_RE.exec(name);
      if (!m) continue; // ignore temp files, foreign files, anything else
      let st;
      try { st = fs.lstatSync(path.join(this.#dir, name)); } catch { continue; }
      if (st.isSymbolicLink() || !st.isFile()) continue;
      this.#entries.set(m[1], { hash: m[1], size: st.size, refCount: 1, data: null });
    }
  }

  // The live entry for a hash, or null. For a persistent bus this also
  // reconciles with disk: a blob deleted (or replaced by a symlink /
  // non-file) behind our back is evicted, never served.
  #liveEntry(hash) {
    const entry = this.#entries.get(hash);
    if (!entry) return null;
    if (this.#dir === null) return entry;
    let st;
    try { st = fs.lstatSync(this.#fileFor(hash)); } catch (e) {
      if (e.code === "ENOENT") { this.#entries.delete(hash); return null; }
      throw e;
    }
    if (st.isSymbolicLink() || !st.isFile()) { this.#entries.delete(hash); return null; }
    entry.size = st.size;
    return entry;
  }

  #meta(entry, deduplicated) {
    const uri = ARTIFACT_URI_PREFIX + entry.hash;
    const meta = {
      ref: uri,
      uri,
      hash: entry.hash,
      sha256: entry.hash,
      size: entry.size,
      bytes: entry.size,
      refCount: entry.refCount,
      persistent: this.#dir !== null,
    };
    if (deduplicated !== undefined) meta.deduplicated = deduplicated;
    return meta;
  }

  /**
   * Store bytes and return their ref ("artifact://sha256/<hash>").
   * Identical bytes are stored once: a repeat put returns the same ref
   * and bumps refCount instead of writing again (see putEntry/stat).
   */
  put(data) {
    return this.putEntry(data).ref;
  }

  /** Like put(), but returns { ref, uri, hash, sha256, size, bytes, refCount, deduplicated, persistent }. */
  putEntry(data) {
    const buf = toBuffer(data); // a copy: later caller mutation cannot corrupt the store
    if (buf.length > this.#maxBytes) {
      throw coded(
        "ERR_ARTIFACT_TOO_LARGE",
        `artifact of ${buf.length} bytes exceeds maxBytes=${this.#maxBytes}`,
        RangeError,
      );
    }
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    const existing = this.#liveEntry(hash);
    if (existing) {
      existing.refCount += 1;
      return this.#meta(existing, true);
    }
    if (this.#dir !== null) writeFileAtomicSync(this.#fileFor(hash), buf, { mode: 0o600 });
    const entry = { hash, size: buf.length, refCount: 1, data: this.#dir === null ? buf : null };
    this.#entries.set(hash, entry);
    return this.#meta(entry, false);
  }

  /** Bytes for a ref (a fresh Buffer), or null when well-formed but absent. Throws on bad refs / corrupt blobs. */
  get(input) {
    const { hash } = parseRef(input);
    const entry = this.#liveEntry(hash);
    if (!entry) return null;
    if (this.#dir === null) return Buffer.from(entry.data);
    let raw;
    try { raw = fs.readFileSync(this.#fileFor(hash)); } catch (e) {
      if (e.code === "ENOENT") { this.#entries.delete(hash); return null; }
      throw e;
    }
    const actual = crypto.createHash("sha256").update(raw).digest("hex");
    if (actual !== hash) {
      this.#entries.delete(hash);
      throw coded("ERR_ARTIFACT_CORRUPT", `artifact ${ARTIFACT_URI_PREFIX}${hash} failed its sha256 integrity check`);
    }
    return raw;
  }

  /** True when a well-formed ref names a stored blob. Throws on bad refs. */
  has(input) {
    const { hash } = parseRef(input);
    return this.#liveEntry(hash) !== null;
  }

  /** { ref, uri, hash, sha256, size, bytes, refCount, persistent } or null when absent. Throws on bad refs. */
  stat(input) {
    const { hash } = parseRef(input);
    const entry = this.#liveEntry(hash);
    return entry ? this.#meta(entry) : null;
  }

  /** The <100-char ref for bytes/content/an address/hash, without storing. See refFor. */
  ref(input) {
    return refFor(input);
  }

  static ref(input) { return refFor(input); }
  static parseRef(input) { return parseRef(input); }
  static formatRef(hash) { return formatRef(hash); }
  static isValidRef(input) { return isValidRef(input); }

  /** Sorted refs (URI strings) currently live in the store. */
  list() {
    const refs = [];
    for (const hash of [...this.#entries.keys()]) {
      if (this.#liveEntry(hash)) refs.push(ARTIFACT_URI_PREFIX + hash);
    }
    return refs.sort();
  }

  /** Sorted stat() objects for every live entry. */
  entries() {
    return this.list().map((r) => this.stat(r));
  }

  /** Store-wide totals: { count, entries, bytes, totalBytes, persistent, dir }. Bytes count unique blobs once. */
  stats() {
    let bytes = 0;
    let count = 0;
    for (const hash of [...this.#entries.keys()]) {
      const entry = this.#liveEntry(hash);
      if (entry) { count += 1; bytes += entry.size; }
    }
    return { count, entries: count, bytes, totalBytes: bytes, persistent: this.#dir !== null, dir: this.#dir };
  }
}

export function createArtifactBus(options) {
  return new ArtifactBus(options);
}

export default ArtifactBus;
