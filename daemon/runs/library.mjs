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
import { redactString as sharedRedactString, redactValue as sharedRedactValue } from "../../shared/redact.mjs";
import { loadRunMeta } from "./journal.mjs";
import { roleForStep, summarizeRoleLanes } from "./role-events.mjs";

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


/* Task contract (spec #629 §2): bounded, journal-persisted agreement.
   Mirrors assets/task-contract.js shape; daemon is authority on bounds. */
export const CONTRACT_FIELDS = ["goal", "deliverable", "doneWhen", "boundaries", "approvals", "deadline", "budget"];
const CONTRACT_CAPS = { goal: 1000, deliverable: 600, doneWhen: 1000, boundaries: 1000, approvals: 600, deadline: 120, budget: 120 };
const cleanContract = (v, cap) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, cap);
export function normalizeTaskContract(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { version: 1, amendments: [] };
  let any = false;
  for (const f of CONTRACT_FIELDS) { out[f] = cleanContract(raw[f], CONTRACT_CAPS[f]); if (out[f]) any = true; }
  if (!any) return null;
  if (Array.isArray(raw.amendments)) out.amendments = raw.amendments.slice(-20).map((a) => ({
    at: Number(a && a.at) || null, note: cleanContract(a && a.note, 500),
    changed: Array.isArray(a && a.changed) ? a.changed.filter((x) => CONTRACT_FIELDS.includes(x)).slice(0, 7) : [],
  })).filter((a) => a.note);
  return out;
}
export function amendTaskContract(current, patch, note, at = Date.now()) {
  const base = normalizeTaskContract(current);
  if (!base) return { ok: false, error: "no contract to amend" };
  const cleanNote = cleanContract(note, 500);
  if (!cleanNote) return { ok: false, error: "a checkpoint note is required to edit the contract after start" };
  const next = { ...base }; const changed = [];
  for (const f of CONTRACT_FIELDS) {
    if (patch && typeof patch[f] === "string" && cleanContract(patch[f], CONTRACT_CAPS[f]) !== base[f]) {
      next[f] = cleanContract(patch[f], CONTRACT_CAPS[f]); changed.push(f);
    }
  }
  if (!changed.length) return { ok: false, error: "amendment changes nothing" };
  next.amendments = [...base.amendments, { at, note: cleanNote, changed }].slice(-20);
  return { ok: true, contract: next, changed };
}
export function contractReceiptChecks(contract, run = {}) {
  const c = normalizeTaskContract(contract);
  if (!c) return [];
  const status = String(run.status || "").toLowerCase();
  const done = ["done", "complete", "completed", "time-up", "step-limit"].includes(status);
  const uncertain = status === "uncertain" || status === "running";
  const hasOutput = !!(run.output && String(run.output).trim());
  return [
    { label: "Goal addressed: " + c.goal.slice(0, 120), state: done && hasOutput ? "pass" : uncertain ? "uncertain" : "fail" },
    { label: "Deliverable produced: " + c.deliverable.slice(0, 120), state: hasOutput ? "pass" : uncertain ? "uncertain" : "fail" },
    { label: "Done when: " + c.doneWhen.slice(0, 160), state: run.verification === "verified" ? "pass" : "uncertain",
      note: run.verification === "verified" ? "verify pass checked output against this contract" : "no verify pass confirmed this; treat as unchecked" },
    { label: "Boundaries kept: " + c.boundaries.slice(0, 120), state: "uncertain", note: "approval gates enforce this; receipt cannot prove a negative" },
    { label: "Deadline/budget: " + c.deadline + " · " + c.budget, state: done ? "pass" : uncertain ? "uncertain" : "fail" },
  ];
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
    // Provider-reported split (input cache-inclusive); null on legacy runs
    // recorded before the split existed — never derived from the total.
    inputTokens: num(accounting.inputTokens),
    outputTokens: num(accounting.outputTokens),
    cacheTokens: num(accounting.cacheTokens),
    tokensUsed: num(accounting.tokensUsed),
    costUsd: accounting.costKnown ? num(accounting.costUsd) : null,
    contract: normalizeTaskContract(meta.contract),
    contractChecks: contractReceiptChecks(meta.contract, { status, verification: meta.verification, output: meta.output }),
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
    const push = (kind, title, detail = "") => {
      const step = { ...base, kind, title: truncate(String(title || kind), 160), detail: truncate(String(detail || ""), DETAIL_MAX) };
      // Role lane from the real frame/step evidence (additive; replay-safe).
      steps.push({ ...step, ...roleForStep({ ...step, role: f.role }) });
    };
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
    } else if (f.type === "winkit" && f.event === "run:finished") {
      continue; // durable terminal anchor for recovery, not a replay step (result frame already renders it)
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
// Step 61: one shared redactor (shared/redact.mjs) — no per-surface copies.
export const redactString = sharedRedactString;
export const redactForShare = sharedRedactValue;

/* ───────────────────────── payloads ───────────────────────── */

/** Owner replay payload: summary + deterministic steps + artifacts. */
export function replayPayload(meta, frames, { now = Date.now(), integrity = null } = {}) {
  const summary = summarizeRunMeta(meta, now);
  if (!summary) return null;
  if (!summary.model) summary.model = modelFromFrames(frames);
  const steps = buildReplaySteps(frames);
  return {
    summary,
    steps,
    lanes: summarizeRoleLanes(steps),
    artifacts: extractArtifacts(frames),
    // No caller verdict = unverified (null), never a fabricated ok:true.
    integrity: integrity || null,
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
  // Public share must not carry identifiers usable against authenticated
  // run routes: runId (stream/stop target) or workspace/session ids.
  if (rest.summary) {
    const { runId, context, ...summary } = rest.summary;
    rest.summary = { ...summary, context: context ? { label: context.label, mode: context.mode, isolation: context.isolation } : context };
  }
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
