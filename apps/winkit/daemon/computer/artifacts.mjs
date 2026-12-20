// Retained desktop frame artifacts (Astra Worker 04).
//
// Visual evidence is stored separately from the run journal: content-addressed,
// workspace-scoped blobs, deduplicated by hash, metadata-only by default.
// Retention is bounded (100 MiB per run, seven days maximum) and expiry never
// removes journal events — replay shows an honest placeholder instead.
// Frames are never recorded during human control or from sensitive scenes;
// callers enforce that, this store enforces scope, caps and expiry.
//
// The index is on-disk state and can be torn, hand-edited, or left behind by a
// crashed writer, so it is never trusted as-is: malformed entries are dropped
// on load (their blobs become orphans for prune), a dedup hit is only honoured
// when the blob is actually present at the recorded size, and reads verify
// size + sha256 against the content address before serving evidence.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

export const ARTIFACT_RUN_CAP_BYTES = 100 * 1024 * 1024;
export const ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9-]{1,80}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const BLOB_RE = /^([0-9a-f]{64})\.bin$/;

export class FrameArtifactStore {
  /**
   * @param {{dir: string, now?: () => number, runCapBytes?: number, retentionMs?: number}} opts
   * Layout: <dir>/<workspaceId>/<runId>/<sha256>.bin + index.json per run.
   */
  constructor({ dir, now = Date.now, runCapBytes = ARTIFACT_RUN_CAP_BYTES, retentionMs = ARTIFACT_RETENTION_MS } = {}) {
    if (!dir) throw new Error("FrameArtifactStore needs a dir");
    this.dir = dir;
    this.now = now;
    this.runCapBytes = runCapBytes;
    this.retentionMs = Math.min(retentionMs, ARTIFACT_RETENTION_MS);
  }

  #runDir(workspaceId, runId) {
    if (!ID_RE.test(String(workspaceId)) || !ID_RE.test(String(runId))) return null;
    return path.join(this.dir, String(workspaceId), String(runId));
  }

  // Sanitized index: only hash-keyed entries with finite bytes/at survive.
  // Anything else (frames:null, meta:null, at:"x", torn JSON) is dropped
  // rather than crashing put/get/prune/usage or retaining a frame forever
  // (now - NaN is never > retention).
  #index(runDir) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(path.join(runDir, "index.json"), "utf8")); }
    catch { return { frames: {} }; }
    const frames = {};
    const raw = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.frames : null;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [sha, meta] of Object.entries(raw)) {
        if (!HASH_RE.test(sha) || !meta || typeof meta !== "object") continue;
        if (!Number.isFinite(meta.bytes) || meta.bytes < 0) continue;
        if (!Number.isFinite(meta.at)) continue;
        frames[sha] = {
          bytes: meta.bytes,
          mimeType: typeof meta.mimeType === "string" ? meta.mimeType.slice(0, 64) : "image/webp",
          at: meta.at,
        };
      }
    }
    return { frames };
  }

  #saveIndex(runDir, index) {
    writeFileAtomicSync(path.join(runDir, "index.json"), JSON.stringify(index));
  }

  // True only when the blob exists at exactly the recorded size.
  #blobIntact(runDir, sha, bytes) {
    try { return fs.statSync(path.join(runDir, sha + ".bin")).size === bytes; }
    catch { return false; }
  }

  /**
   * Store one frame (Buffer or base64 string). Returns
   * {artifactId, bytes, deduplicated} or {error: "cap"|"scope"} — a full run
   * budget degrades to metadata-only, it never evicts journal evidence.
   */
  put(workspaceId, runId, data, { mimeType = "image/webp" } = {}) {
    const runDir = this.#runDir(workspaceId, runId);
    if (!runDir) return { error: "scope" };
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ""), "base64");
    if (!buf.length) return { error: "empty" };
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    const index = this.#index(runDir);
    const existing = index.frames[sha];
    if (existing && existing.bytes === buf.length && this.#blobIntact(runDir, sha, buf.length)) {
      return { artifactId: sha, bytes: buf.length, deduplicated: true };
    }
    // A stale entry for this sha (blob lost/tampered) is being healed, so its
    // recorded bytes are not charged twice against the cap.
    const used = Object.entries(index.frames)
      .reduce((n, [id, f]) => n + (id === sha ? 0 : f.bytes), 0);
    if (used + buf.length > this.runCapBytes) return { error: "cap", used, cap: this.runCapBytes };
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(path.join(runDir, sha + ".bin"), buf);
    index.frames[sha] = { bytes: buf.length, mimeType: String(mimeType).slice(0, 64), at: this.now() };
    this.#saveIndex(runDir, index);
    return { artifactId: sha, bytes: buf.length, deduplicated: false };
  }

  /** Read a frame back, scoped to its workspace+run. Expired reads return null. */
  get(workspaceId, runId, artifactId) {
    const runDir = this.#runDir(workspaceId, runId);
    if (!runDir || !HASH_RE.test(String(artifactId))) return null;
    const index = this.#index(runDir);
    const meta = index.frames[artifactId];
    if (!meta) return null;
    if (this.now() - meta.at > this.retentionMs) { this.#expire(runDir, index, artifactId); return null; }
    // Content-addressed evidence: refuse (and drop) a blob whose size or hash
    // no longer matches its id instead of serving tampered/truncated bytes.
    if (!this.#blobIntact(runDir, artifactId, meta.bytes)) {
      this.#expire(runDir, index, artifactId);
      return null;
    }
    let data;
    try { data = fs.readFileSync(path.join(runDir, artifactId + ".bin")); }
    catch { return null; }
    if (crypto.createHash("sha256").update(data).digest("hex") !== artifactId) {
      this.#expire(runDir, index, artifactId);
      return null;
    }
    return { data, mimeType: meta.mimeType, bytes: meta.bytes, at: meta.at };
  }

  #expire(runDir, index, sha) {
    try { fs.unlinkSync(path.join(runDir, sha + ".bin")); } catch {}
    delete index.frames[sha];
    try { this.#saveIndex(runDir, index); } catch {}
  }

  /** Drop every frame past retention across all workspaces. Returns count removed. */
  prune() {
    let removed = 0;
    let workspaces = [];
    try { workspaces = fs.readdirSync(this.dir); } catch { return 0; }
    for (const ws of workspaces) {
      let runs = [];
      try { runs = fs.readdirSync(path.join(this.dir, ws)); } catch { continue; }
      for (const run of runs) {
        const runDir = path.join(this.dir, ws, run);
        const index = this.#index(runDir);
        for (const [sha, meta] of Object.entries(index.frames)) {
          if (this.now() - meta.at > this.retentionMs) { this.#expire(runDir, index, sha); removed++; }
        }
        // Orphan blobs (index entry lost/dropped as malformed) would otherwise
        // leak past retention forever; age them by mtime. Fresh orphans are
        // kept — they may be a put whose index write has not landed yet.
        let files = [];
        try { files = fs.readdirSync(runDir); } catch { continue; }
        for (const file of files) {
          const m = BLOB_RE.exec(file);
          if (!m || index.frames[m[1]]) continue;
          const blob = path.join(runDir, file);
          let mtimeMs;
          try { mtimeMs = fs.statSync(blob).mtimeMs; } catch { continue; }
          if (this.now() - mtimeMs > this.retentionMs) {
            try { fs.unlinkSync(blob); removed++; } catch {}
          }
        }
      }
    }
    return removed;
  }

  usage(workspaceId, runId) {
    const runDir = this.#runDir(workspaceId, runId);
    if (!runDir) return { bytes: 0, frames: 0, cap: this.runCapBytes };
    const index = this.#index(runDir);
    const frames = Object.values(index.frames);
    return { bytes: frames.reduce((n, f) => n + f.bytes, 0), frames: frames.length, cap: this.runCapBytes };
  }
}
