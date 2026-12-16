// Retained desktop frame artifacts (Astra Worker 04).
//
// Visual evidence is stored separately from the run journal: content-addressed,
// workspace-scoped blobs, deduplicated by hash, metadata-only by default.
// Retention is bounded (100 MiB per run, seven days maximum) and expiry never
// removes journal events — replay shows an honest placeholder instead.
// Frames are never recorded during human control or from sensitive scenes;
// callers enforce that, this store enforces scope, caps and expiry.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

export const ARTIFACT_RUN_CAP_BYTES = 100 * 1024 * 1024;
export const ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9-]{1,80}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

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

  #index(runDir) {
    try { return JSON.parse(fs.readFileSync(path.join(runDir, "index.json"), "utf8")); }
    catch { return { frames: {} }; }
  }

  #saveIndex(runDir, index) {
    writeFileAtomicSync(path.join(runDir, "index.json"), JSON.stringify(index));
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
    if (index.frames[sha]) return { artifactId: sha, bytes: buf.length, deduplicated: true };
    const used = Object.values(index.frames).reduce((n, f) => n + (f.bytes || 0), 0);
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
    try {
      const data = fs.readFileSync(path.join(runDir, artifactId + ".bin"));
      return { data, mimeType: meta.mimeType, bytes: meta.bytes, at: meta.at };
    } catch { return null; }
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
      }
    }
    return removed;
  }

  usage(workspaceId, runId) {
    const runDir = this.#runDir(workspaceId, runId);
    if (!runDir) return { bytes: 0, frames: 0, cap: this.runCapBytes };
    const index = this.#index(runDir);
    const frames = Object.values(index.frames);
    return { bytes: frames.reduce((n, f) => n + (f.bytes || 0), 0), frames: frames.length, cap: this.runCapBytes };
  }
}
