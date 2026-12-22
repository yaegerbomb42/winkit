// Saved-work library, deterministic replay steps, artifacts and read-only
// share links over run journals (focus plan lane 6). Pure derivations from
// journal meta/frames plus a small file-backed share-token store; the daemon
// entrypoint owns HTTP + auth, this module owns shapes and redaction.
//
// Share safety contract:
// - a share token is scoped to exactly one run, read-only, expiring, revocable;
// - only the token's SHA-256 is stored on disk, never the token itself;
// - the shared payload is built from an allowlisted summary + derived steps,
//   then deep-redacted, so keys/secrets/credentials in prompts, tool inputs
//   or outputs never leave through a share link.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { replace } from "./storage.mjs";
import { loadRunMeta } from "./journal.mjs";

const RUN_ID_RE = /^[A-Za-z0-9-]{1,80}$/;
const TITLE_MAX = 90;
const DETAIL_MAX = 600;

const str = (v) => (typeof v === "string" && v ? v : null);
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const truncate = (s, max) => (s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…");

/** Readable one-line title from a run prompt (first meaningful line). */
export function runTitle(prompt) {
  const text = String(prompt ?? "");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^[\s>*#\-+`~]+/, "").replace(/`+/g, "").replace(/\s+/g, " ").trim();
    if (line) return truncate(redactString(line), TITLE_MAX);
  }
  return "Untitled run";
}

/**
 * Library summary for one run meta. Allowlisted fields only — pid, cwd and
 * provider fingerprint stay in the meta file and never reach list/share views.
 */
export function summarizeRunMeta(meta, now = Date.now()) {
  if (!meta || !RUN_ID_RE.test(String(meta.runId || ""))) return null;
  const startedMs = Date.parse(meta.startedAt || "") || null;
  const endedMs = Date.parse(meta.endedAt || "") || null;
  const status = str(meta.status) || "error";
  const accounting = meta.accounting && typeof meta.accounting === "object" ? meta.accounting : {};
  return {
    runId: meta.runId,
    title: runTitle(meta.prompt),
    status,
    startedAt: str(meta.startedAt),
    endedAt: str(meta.endedAt),
    durationMs: startedMs != null ? Math.max(0, (endedMs ?? now) - startedMs) : null,
    model: str(meta.model),
    providerKind: str(meta.providerKind),
    // "Context" the run belonged to: workspace + session + isolation label.
    context: {
      workspaceId: str(meta.workspaceId),
      sessionId: str(meta.sessionId),
      label: str(meta.label),
      mode: str(meta.mode),
      isolation: str(meta.isolation),
    },
    detached: !!meta.detached,
    lastSeq: num(meta.lastSeq) ?? 0,
    tokensUsed: num(accounting.tokensUsed),
    costUsd: accounting.costKnown ? num(accounting.costUsd) : null,
  };
}

/**
 * Past runs from journal meta files in `dir`, newest first. `allow(workspaceId)`
 * scopes the listing to the caller's namespace (daemon passes namespaceAllows).
 */
export function listRunLibrary({ dir, limit = 100, allow = null, now = Date.now() } = {}) {
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith(".meta.json")) continue;
    const meta = loadRunMeta(f.slice(0, -".meta.json".length), dir);
    const summary = summarizeRunMeta(meta, now);
    if (!summary) continue;
    if (allow && !allow(summary.context.workspaceId)) continue;
    out.push(summary);
  }
  out.sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")) || b.runId.localeCompare(a.runId));
  return out.slice(0, Math.max(1, Math.min(500, limit)));
}

/* ───────────────────────── replay steps ───────────────────────── */

function blockText(block) {
  if (!block || typeof block !== "object") return "";
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "thinking" && typeof block.thinking === "string") return block.thinking;
  return "";
}

function toolInputSummary(input) {
  if (!input || typeof input !== "object") return "";
  const pick = input.command || input.file_path || input.path || input.pattern || input.query || input.url || input.description;
  if (typeof pick === "string" && pick) return truncate(pick.replace(/\s+/g, " ").trim(), 200);
  try { return truncate(JSON.stringify(input), 200); } catch { return ""; }
}

/**
 * Deterministic step-through of a journal: same frames in → deep-equal steps
 * out, regardless of input order (sorted by seq, first frame wins per seq).
 * No clocks, no randomness — offsets come from frame timestamps only.
 */
export function buildReplaySteps(frames) {
  const bySeq = new Map();
  for (const f of Array.isArray(frames) ? frames : []) {
    if (!f || typeof f !== "object" || !Number.isSafeInteger(f.seq) || f.seq < 1) continue;
    if (!bySeq.has(f.seq)) bySeq.set(f.seq, f);
  }
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const t0 = ordered.find((f) => Number.isFinite(f.t))?.t ?? 0;
  const steps = [];
  for (const f of ordered) {
    const base = { seq: f.seq, t: Number.isFinite(f.t) ? f.t : null, offsetMs: Number.isFinite(f.t) ? Math.max(0, f.t - t0) : null };
    const push = (kind, title, detail = "") =>
      steps.push({ ...base, kind, title: truncate(String(title || kind), 160), detail: truncate(String(detail || ""), DETAIL_MAX) });
    if (f.type === "system" && f.subtype === "init") {
      push("system", "Session started" + (f.model ? " · " + f.model : ""), Array.isArray(f.tools) ? f.tools.length + " tools available" : "");
    } else if (f.type === "assistant" && f.message && Array.isArray(f.message.content)) {
      for (const block of f.message.content) {
        if (block?.type === "tool_use") push("tool", block.name || "tool", toolInputSummary(block.input));
        else if (block?.type === "thinking") push("thinking", "Thinking", blockText(block));
        else if (block?.type === "text" && blockText(block).trim()) push("assistant", "Assistant", blockText(block));
      }
      if (!f.message.content.length) push("assistant", "Assistant");
    } else if (f.type === "user" && f.message && Array.isArray(f.message.content)) {
      for (const block of f.message.content) {
        if (block?.type === "tool_result") {
          const text = typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content) ? block.content.map(blockText).filter(Boolean).join("\n") : "";
          push(block.is_error ? "tool-error" : "tool-result", block.is_error ? "Tool error" : "Tool result", text);
        } else if (block?.type === "text" && blockText(block).trim()) push("user", "Prompt", blockText(block));
      }
    } else if (f.type === "result") {
      const bits = [];
      if (Number.isFinite(Number(f.duration_ms))) bits.push(Math.round(Number(f.duration_ms) / 100) / 10 + "s");
      if (Number.isFinite(Number(f.num_turns))) bits.push(f.num_turns + " turns");
      if (f.total_cost_usd != null && Number.isFinite(Number(f.total_cost_usd))) bits.push("$" + Number(f.total_cost_usd).toFixed(4));
      push(f.is_error ? "error" : "result", f.is_error ? "Run failed" : "Run finished", [bits.join(" · "), str(f.result) || ""].filter(Boolean).join("\n"));
    } else if (f.type === "winkit") {
      push("event", str(f.event) || "event", str(f.text) || str(f.message) || "");
    } else if (f.type === "stream_event") {
      continue; // partial-message deltas add noise, not steps
    } else {
      push(str(f.type) || "frame", str(f.subtype) || str(f.type) || "frame", str(f.text) || str(f.message) || "");
    }
  }
  return steps;
}

/** Model actually seen in the frames (old journals predate meta.model). */
export function modelFromFrames(frames) {
  for (const f of Array.isArray(frames) ? frames : []) {
    if (f?.type === "system" && f.subtype === "init" && str(f.model)) return f.model;
    if (f?.type === "assistant" && str(f.message?.model)) return f.message.model;
  }
  return null;
}

/* ───────────────────────── saved-work artifacts ───────────────────────── */

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "Create"]);

/**
 * Files/outputs a run produced, derived from its journal: write-tool targets
 * (deduped by path, edit count kept) plus the final result text as an output.
 */
export function extractArtifacts(frames) {
  const files = new Map();
  let output = null;
  // Same seq-dedupe as buildReplaySteps (first frame wins): a re-appended
  // journal frame must not inflate edit counts in the replay view.
  const bySeq = new Map();
  for (const f of Array.isArray(frames) ? frames : []) {
    if (!f || !Number.isSafeInteger(f.seq)) continue;
    if (!bySeq.has(f.seq)) bySeq.set(f.seq, f);
  }
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  for (const f of ordered) {
    if (f.type === "assistant" && Array.isArray(f.message?.content)) {
      for (const block of f.message.content) {
        if (block?.type !== "tool_use" || !WRITE_TOOLS.has(block.name)) continue;
        const p = str(block.input?.file_path) || str(block.input?.notebook_path) || str(block.input?.path);
        if (!p) continue;
        const prev = files.get(p);
        files.set(p, {
          kind: "file",
          path: p,
          tool: block.name,
          firstSeq: prev ? prev.firstSeq : f.seq,
          lastSeq: f.seq,
          edits: (prev ? prev.edits : 0) + 1,
        });
      }
    } else if (f.type === "result" && str(f.result)) {
      output = { kind: "output", path: null, tool: null, firstSeq: f.seq, lastSeq: f.seq, edits: 1, text: truncate(f.result, 4000) };
    }
  }
  const out = [...files.values()].sort((a, b) => a.firstSeq - b.firstSeq || a.path.localeCompare(b.path));
  if (output) out.push(output);
  return out;
}

/* ───────────────────────── redaction ───────────────────────── */

const DROP_KEY_RE = /^(journalHash|journalPrev|fingerprint|pid|cwd|apiKey|anthropic|openai)$/i;

/**
 * Credential-bearing key names, camelCase included (accessToken, clientSecret,
 * dbPassword): split the key into words first so "monkey"/"keyboard" stay
 * innocuous and accounting keys (maxTokens, tokenCount, tokensUsed — plural
 * or count-suffixed) survive. A key is secret when a word is a credential
 * noun, when api/private/access precedes "key", or when it ends in "token".
 */
function isSecretKey(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return false;
  if (words.length === 1 && ["token", "auth", "vault", "apikey"].includes(words[0])) return true;
  const nouns = new Set(["secret", "secrets", "password", "passwd", "authorization", "cookie", "credential", "credentials", "bearer"]);
  if (words.some((w) => nouns.has(w))) return true;
  if (words[words.length - 1] === "token") return true;
  for (let i = 0; i + 1 < words.length; i++) {
    if (words[i + 1] === "key" && ["api", "private", "access"].includes(words[i])) return true;
  }
  return false;
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bwks_[A-Za-z0-9_-]{16,}/g,
  // Winkit's other live credentials: relay bearer + platform share token.
  // Keep this list in sync with shared/telemetry-events.mjs SECRET_PATTERNS.
  /\bwkr_[A-Za-z0-9_-]{16,}/g,
  /\bwkt_[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  // Telegram bot tokens: <bot-id>:<35-char secret>.
  /(?:\b|bot)\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  // Webhook URLs are bearer credentials in URL form.
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
  /https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[A-Za-z0-9/_-]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
  /(\bAuthorization\s*:\s*(?:Basic|Bearer|Token)\s+)[A-Za-z0-9._~+/-]+=*/gi,
  // URL userinfo (clone URLs, DATABASE_URL): keep scheme + host shape, drop credentials.
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?(@)/gi,
  /([?&](?:api[_-]?key|key|token|secret|password|auth)=)[^&\s"']+/gi,
  // Assignments in env dumps / JSON-ish text: KEY=value, "password": "value".
  /((?:^|[\s{,;"'])(?:[A-Za-z0-9_-]*?(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|token|auth|cookie|session[_-]?id))["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
];

export function redactString(s) {
  let out = String(s);
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m, prefix, at) => (prefix ? prefix + "[redacted]" + (at === "@" ? "@" : "") : "[redacted]"));
  // Host home paths leak the owner's username; keep the shape, drop the name.
  out = out.replace(/\/(?:home|Users)\/[^/\s"']+/g, "~");
  out = out.replace(/\/root(?=\/|$)/g, "~");
  out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "~");
  return out;
}

/** Deep-redact any JSON-shaped value for sharing. Returns a fresh structure. */
export function redactForShare(value, depth = 0) {
  if (typeof value === "string") return redactString(value);
  if (!value || typeof value !== "object") return value;
  // Past the depth cap, drop the subtree rather than returning it raw:
  // an unredacted nested object would leak whatever it contains.
  if (depth > 12) return "[redacted]";
  if (Array.isArray(value)) return value.map((v) => redactForShare(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP_KEY_RE.test(k)) continue;
    out[k] = isSecretKey(k) ? "[redacted]" : redactForShare(v, depth + 1);
  }
  return out;
}

/* ───────────────────────── payloads ───────────────────────── */

/** Owner replay payload: summary + deterministic steps + artifacts. */
export function replayPayload(meta, frames, { now = Date.now(), integrity = null } = {}) {
  const summary = summarizeRunMeta(meta, now);
  if (!summary) return null;
  if (!summary.model) summary.model = modelFromFrames(frames);
  return {
    summary,
    steps: buildReplaySteps(frames),
    artifacts: extractArtifacts(frames),
    integrity: integrity || { ok: true, gaps: [], corrupt: 0, truncatedTail: false, invalidAt: null },
  };
}

/**
 * Read-only shared payload. Built only from the allowlisted summary and
 * derived steps/artifacts (never raw frames), then deep-redacted. The prompt
 * itself is not included beyond its derived title.
 */
// Public share payload bounds (estimates): a 50k-frame run otherwise
// serializes to ~33MB through the unauthenticated share route. Totals stay
// honest so a truncated share never pretends to be the whole trajectory.
export const SHARED_STEPS_MAX = 2000;
export const SHARED_ARTIFACTS_MAX = 500;

export function sharedRunPayload(meta, frames, { now = Date.now() } = {}) {
  const payload = replayPayload(meta, frames, { now });
  if (!payload) return null;
  const { integrity, steps, artifacts, ...rest } = payload;
  return redactForShare({
    ...rest,
    steps: steps.slice(0, SHARED_STEPS_MAX),
    stepsTotal: steps.length,
    artifacts: artifacts.slice(0, SHARED_ARTIFACTS_MAX),
    artifactsTotal: artifacts.length,
    truncated: steps.length > SHARED_STEPS_MAX || artifacts.length > SHARED_ARTIFACTS_MAX,
    shared: true,
    readOnly: true,
  });
}

/* ───────────────────────── share tokens ───────────────────────── */

export const SHARE_TTL_DEFAULT_MS = 7 * 24 * 60 * 60 * 1000;
export const SHARE_TTL_MIN_MS = 60 * 60 * 1000;
export const SHARE_TTL_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const SHARE_TOKEN_RE = /^wks_[A-Za-z0-9_-]{32,}$/;

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

/**
 * File-backed share store (<runsDir>/shares.json, atomic replace, 0600 dir
 * semantics inherited from the runs dir). Records hold only the token hash,
 * the single run they scope to, and expiry/revocation state.
 */
export const SHARE_MAX_PER_RUN = 50; // estimate: live links per run

export class ShareStore {
  constructor({ dir, now = Date.now, randomBytes = crypto.randomBytes, maxSharesPerRun = SHARE_MAX_PER_RUN } = {}) {
    if (!dir) throw new Error("ShareStore requires a dir");
    this.dir = dir;
    this.file = path.join(dir, "shares.json");
    this.now = now;
    this.randomBytes = randomBytes;
    const cap = Math.floor(Number(maxSharesPerRun));
    this.maxSharesPerRun = Number.isFinite(cap) && cap >= 1 ? Math.min(1000, cap) : SHARE_MAX_PER_RUN;
  }
  read() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(data?.shares) ? data.shares.filter((s) => s && typeof s === "object") : [];
    } catch {
      return [];
    }
  }
  write(shares) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    replace(this.file, JSON.stringify({ v: 1, shares }));
  }
  /** Live (unexpired, unrevoked) records; expired ones are pruned on write. */
  live(shares = this.read()) {
    const t = this.now();
    return shares.filter((s) => !s.revokedAt && Number(s.expiresAt) > t);
  }
  create(runId, { ttlMs = SHARE_TTL_DEFAULT_MS } = {}) {
    if (!RUN_ID_RE.test(String(runId))) throw new Error("invalid run id");
    const ttl = Math.max(SHARE_TTL_MIN_MS, Math.min(SHARE_TTL_MAX_MS, Number(ttlMs) || SHARE_TTL_DEFAULT_MS));
    const token = "wks_" + this.randomBytes(32).toString("base64url");
    const record = {
      id: this.randomBytes(9).toString("base64url"),
      runId,
      tokenHash: hashToken(token),
      createdAt: this.now(),
      expiresAt: this.now() + ttl,
      revokedAt: null,
    };
    // Bound live links per run (oldest evicted first; other runs untouched):
    // create() rewrites the whole store, so unbounded links are quadratic
    // write/parse cost plus unbounded disk. Evicted tokens resolve null,
    // exactly like revoked/expired ones.
    const live = this.live();
    const mine = live.filter((s) => s.runId === runId)
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    const evict = new Set(mine.slice(0, Math.max(0, mine.length + 1 - this.maxSharesPerRun)).map((s) => s.id));
    this.write([...live.filter((s) => !evict.has(s.id)), record]);
    return { id: record.id, token, runId, createdAt: record.createdAt, expiresAt: record.expiresAt };
  }
  /** Public listing for one run — ids and dates only, never token material. */
  list(runId) {
    return this.live()
      .filter((s) => s.runId === runId)
      .map((s) => ({ id: s.id, runId: s.runId, createdAt: s.createdAt, expiresAt: s.expiresAt }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  revoke(id, runId) {
    const shares = this.read();
    let hit = false;
    const next = shares.map((s) => {
      if (s.id === id && s.runId === runId && !s.revokedAt) {
        hit = true;
        return { ...s, revokedAt: this.now() };
      }
      return s;
    });
    if (hit) this.write(this.live(next));
    return hit;
  }
  /** Resolve a presented token to its single scoped run, or null. */
  resolve(token) {
    if (!SHARE_TOKEN_RE.test(String(token || ""))) return null;
    const presented = Buffer.from(hashToken(token), "hex");
    for (const s of this.live()) {
      const stored = Buffer.from(String(s.tokenHash || ""), "hex");
      if (stored.length === presented.length && crypto.timingSafeEqual(stored, presented)) {
        return { id: s.id, runId: s.runId, expiresAt: s.expiresAt };
      }
    }
    return null;
  }
}
