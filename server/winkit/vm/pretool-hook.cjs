#!/usr/bin/env node
// Claude Code PreToolUse hook (docs/notes/04). Runs inside the VM before every tool call.
// - Denies destructive Bash patterns outright.
// - Pauses high-stakes actions (payments, deletion, transfers, sending, publishing) until the user
//   approves or denies them through Winkit (/run/winkit/approvals/<id>.json).
// - Holds input while the human has taken over (/run/winkit/hitl.lock).
// Approval records live on the per-workspace /run/winkit bind mount shared with the host daemon.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// The embedded fallback copy of this hook may ship without authority.cjs; in that
// case the hook keeps working with the legacy HITL rules below.
let authority = null;
try { authority = require("./authority.cjs"); } catch (e) { authority = null; }

const RUN = process.env.WINKIT_RUN_DIR || "/run/winkit";
const APPROVALS = path.join(RUN, "approvals");
const HITL_LOCK = path.join(RUN, "hitl.lock");
const MODE_FILE = path.join(RUN, "hitl.mode");
const WAIT_MS = Number(process.env.WINKIT_APPROVAL_TIMEOUT_MS || 15 * 60 * 1000);

const DESTRUCTIVE = /\b(mkfs(\.\w+)?|dd\s+if=\S*|shutdown|reboot|git\s+push\s+[^\n]*(--force|-f)\b|git\s+reset\s+--hard|drop\s+(table|database)|truncate\s+table|shred|wipefs)\b|curl[^\n|]*\|\s*(ba)?sh\b/i;
// Recursive rm in any spelling: -rf, -fr, -r -f, --recursive --force, flags after operands.
const RM_RECURSIVE = /\brm\b[^|;&\n]*?(?:\s-[a-z]*r[a-z]*\b|\s--recursive\b)/i;
const FIND_DELETE = /\bfind\b[^|;&\n]*\s-delete\b/i;
const GIT_CLEAN_FORCE = /\bgit\s+clean\b[^|;&\n]*\s-[a-z]*f/i;

function isDestructiveCommand(command) {
  const cmd = String(command || "");
  return DESTRUCTIVE.test(cmd) || RM_RECURSIVE.test(cmd) || FIND_DELETE.test(cmd) || GIT_CLEAN_FORCE.test(cmd);
}
const HIGH_STAKES = /\b(pay|payment|purchase|buy now|checkout|place order|delete account|transfer|send email|send message|publish|wire funds)\b/i;
const INPUT_TOOLS = /^(mcp__computer__|mcp__browser-local__|computer)/i;
// Email/calendar/files sends + deletes always ask (unless HITL mode is "never"): the
// winkit-connectors tools by name, and direct proxy/action-API calls that would bypass them.


const CONNECTOR_APPROVAL = /(email_send|email_delete|calendar_delete|drive_delete|send_email|send_message|publish_post|post_message|issue_create|issue_comment|pr_create|pr_merge|repo_create)\b|connectors\/action[^\n]*(email\.send|email\.delete|calendar\.delete|drive\.delete|issue\.create|issue\.comment|pr\.create|pr\.merge|repo\.create)|\/(gmail|gcal|gdrive)\/[^\s"']*(messages\/send|drafts\/send|\/trash\b|batchDelete)|\/repos\/[^\s"']*(issues|pulls|\/merge|\/forks)/i;


// Whole-word external-action classification, mirroring shared/tool-risk.mjs.
// This hook ships standalone inside the VM (no ESM import of shared/), so the
// word lists are inlined here; tests/pretool-approval.test.mjs pins parity.
// Underscore/camelCase MCP names (email_send, pr_merge, sendEmail) must ask:
// the space-separated HIGH_STAKES phrases alone let them auto-allow. Safe
// verbs (email_read, email_draft, postgres_query) stay allowed unless a
// strong verb is also present.
const APPROVAL_STRONG_WORDS = new Set(["send", "publish", "post", "deploy", "delete", "remove", "trash", "merge", "pay", "payment", "purchase", "charge", "transfer", "wire", "refund", "submit", "upload", "invite", "share", "revoke", "wipe"]);
const APPROVAL_SAFE_WORDS = new Set(["draft", "read", "search", "list", "get", "fetch", "describe", "query"]);
const APPROVAL_ACTIONS = new Set(["send", "publish", "post", "deploy", "schedule", "share", "invite", "transfer", "pay", "delete", "remove", "trash", "restore", "reset", "wipe", "revoke", "kill", "merge", "submit", "upload", "charge", "refund"]);

function toolNeedsApproval(tool, input) {
  if (input && input.submit === true) return true;
  const action = input && typeof input.action === "string" ? input.action.trim().toLowerCase() : "";
  if (action && APPROVAL_ACTIONS.has(action)) return true;
  const words = String(tool || "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const strong = words.some((w) => APPROVAL_STRONG_WORDS.has(w));
  if (words.some((w) => APPROVAL_SAFE_WORDS.has(w)) && !strong) return false;
  return strong || words.includes("email");
}

const HITL_STALE_MS = 10 * 60 * 1000;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

/** Mirrors vm/winkit_daemon.py hitl_locked(): clears a lock older than 10 minutes whose owner is gone. */
function hitlLocked() {
  if (!fs.existsSync(HITL_LOCK)) return false;
  let lock = {};
  try { lock = JSON.parse(fs.readFileSync(HITL_LOCK, "utf8") || "{}") || {}; } catch (e) { lock = {}; }
  let ts = typeof lock.ts === "number" ? lock.ts : NaN;
  if (!Number.isFinite(ts)) {
    try { ts = fs.statSync(HITL_LOCK).mtimeMs; } catch (e) { return false; }
  }
  if (Date.now() - ts <= HITL_STALE_MS) return true;
  const pid = Number.isInteger(lock.pid) ? lock.pid : null;
  let stale = false;
  if (lock.pidNs === "host") {
    try { stale = Date.now() - fs.statSync(path.join(RUN, "host.alive")).mtimeMs > HITL_STALE_MS; } catch (e) { stale = false; }
  } else {
    stale = pid !== null && !pidAlive(pid);
  }
  if (!stale) return true;
  try { fs.unlinkSync(HITL_LOCK); } catch (e) {}
  return false;
}

function mode() {
  try { return fs.readFileSync(MODE_FILE, "utf8").trim() || "high_stakes"; } catch (e) { return "high_stakes"; }
}

/** True when a VM Authority Profile is configured; otherwise legacy HITL rules apply. */
function authorityEnabled() {
  return Boolean(authority && String(process.env.WINKIT_AUTHORITY_PROFILE || "").trim());
}

/** Runtime context shared by the profile evaluator, kill switch and audit logger. */
function authorityContext(extra) {
  return Object.assign({
    runDir: process.env.WINKIT_RUN_DIR || RUN,
    workspaceRoot: process.env.WINKIT_WORKSPACE || "/workspace",
    env: process.env,
  }, extra || {});
}

/** Appends one redacted audit record. Auditing never breaks the hook. */
function auditAuthority(result, input, ctx, tool) {
  if (!authority) return;
  try {
    const context = ctx || authorityContext();
    // Do not create the runtime directory just to audit; only write where it exists
    // or where an explicit audit path was configured.
    if (!process.env.WINKIT_AUTHORITY_AUDIT && !fs.existsSync(context.runDir || RUN)) return;
    authority.createAuditLogger({ ctx: context }).log({
      profile: result.profile,
      tool,
      decision: result.decision,
      ruleId: result.ruleId,
      reason: result.reason,
      args: input,
    });
  } catch (e) {}
}

/** Evaluates a tool call through the configured authority profile and audits it. */
function evaluateAuthority(tool, input, ctx) {
  if (!authority) return { decision: "ask", reason: "authority module unavailable", profile: null, ruleId: "authority.unavailable" };
  const context = ctx || authorityContext();
  const profile = authority.selectProfile(process.env);
  const result = authority.evaluateToolCall(profile, tool, input, context);
  auditAuthority(result, input, context, tool);
  return result;
}

function classify(tool, input) {
  // The kill switch overrides every mode, including the legacy HITL rules.
  if (authority && authority.killSwitchActive(authorityContext())) return { decision: "deny", reason: "authority kill switch is engaged", ruleId: "kill-switch.engaged", profile: null };
  if (authorityEnabled()) {
    const r = evaluateAuthority(tool, input);
    return { decision: r.decision, reason: r.reason, ruleId: r.ruleId, profile: r.profile };
  }
  const text = JSON.stringify(input || {});
  // Any tool carrying a shell command (Bash, MCP exec tools) gets the destructive check.
  if (input && typeof input.command === "string" && isDestructiveCommand(input.command)) return { decision: "deny", reason: "destructive shell command blocked by Winkit policy" };
  const m = mode();
  if (m === "never") return { decision: "allow" };
  if (CONNECTOR_APPROVAL.test(tool) || CONNECTOR_APPROVAL.test(text)) return { decision: "ask", reason: "connector send/delete needs approval" };
  // A calendar create that emails guests is an outbound send, unlike a plain event write.
  // The serialized input escapes quotes (Bash curl payloads), so match on unescaped text too.
  const plainText = text.replace(/\\"/g, '"');
  const notifiesGuests = Boolean(input && input.notifyGuests === true) || /"notifyGuests"\s*:\s*true/i.test(plainText);
  if (notifiesGuests && /(calendar_create|calendar\.create|connectors\/action)/i.test(tool + " " + plainText)) return { decision: "ask", reason: "connector calendar invite emails guests and needs approval" };
  if (toolNeedsApproval(tool, input)) return { decision: "ask", reason: "external/destructive tool action" };
  if (HIGH_STAKES.test(text) || HIGH_STAKES.test(tool)) return { decision: "ask", reason: "high-stakes action" };
  if (m === "all_writes" && /^(Write|Edit|MultiEdit|Bash)$/i.test(tool)) return { decision: "ask", reason: "write action" };
  return { decision: "allow" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SECRET_KEY = /(token|api[_-]?key|apikey|secret|password|passwd|credential|authorization|cookie|session)/i;
const BEARER = /\b((?:bearer|basic|token)\s+)[A-Za-z0-9._~+\/=-]{8,}/gi;
const TOKENISH = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[abps]-[A-Za-z0-9-]{10,})\b/g;

/**
 * Removes credentials from an approval/journal payload before it is written to /run/winkit.
 * Redacts by key name, by `Bearer <value>` shape, and by well-known token prefixes.
 */
function redact(value, depth = 0) {
  if (depth > 8) return "[redacted]";
  if (typeof value === "string") return value.replace(BEARER, "$1[redacted]").replace(TOKENISH, "[redacted]");
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

async function waitForHuman() {
  const start = Date.now();
  while (hitlLocked()) {
    if (Date.now() - start > WAIT_MS) return false;
    await sleep(250);
  }
  return true;
}

const APPROVAL_INPUT_DISPLAY_CAP = 2000;
const APPROVAL_INPUT_FULL_CAP = 262144;

/** Capped structured summary of a redacted approval payload: identity fields
 * stay whole, long strings show head+tail with their true length. */
function summarizeApprovalValue(value, depth = 0) {
  if (typeof value === "string") {
    if (value.length <= 240) return value;
    return value.slice(0, 160) + " …[" + value.length + " chars total]… " + value.slice(-60);
  }
  if (Array.isArray(value)) {
    const out = value.slice(0, 10).map((v) => summarizeApprovalValue(v, depth + 1));
    if (value.length > 10) out.push("…[" + value.length + " items total]");
    return out;
  }
  if (value && typeof value === "object") {
    if (depth >= 3) return "[nested object]";
    const out = {};
    const entries = Object.entries(value);
    for (const [k, v] of entries.slice(0, 24)) out[k] = summarizeApprovalValue(v, depth + 1);
    if (entries.length > 24) out["…"] = entries.length + " fields total";
    return out;
  }
  return value;
}

/**
 * Approval-record input fields. Never slice serialized JSON (that produced
 * invalid JSON the human could not fully see and the daemon could not mint
 * a grant from): small payloads stay verbatim; large ones carry a structured
 * capped summary for display, truncated:true + byte count + SHA-256 of the
 * full redacted payload, and the bounded full payload itself so the daemon
 * mints the grant from the same canonical form dispatch verifies. Payloads
 * beyond the full cap carry no inputFull and mint no grant (fail closed).
 */
function approvalRecordInput(input) {
  const full = JSON.stringify(redact(input || {}));
  const inputSha256 = crypto.createHash("sha256").update(full).digest("hex");
  const inputBytes = Buffer.byteLength(full, "utf8");
  if (full.length <= APPROVAL_INPUT_DISPLAY_CAP) {
    return { input: full, truncated: false, inputBytes, inputSha256 };
  }
  const summary = summarizeApprovalValue(JSON.parse(full));
  const out = { input: JSON.stringify(summary), summary, truncated: true, inputBytes, inputSha256 };
  if (full.length <= APPROVAL_INPUT_FULL_CAP) out.inputFull = full;
  else out.payloadTooLarge = true;
  return out;
}

async function requestApproval(tool, input, reason) {
  fs.mkdirSync(APPROVALS, { recursive: true });
  const id = crypto.randomBytes(8).toString("hex");
  const file = path.join(APPROVALS, id + ".json");
  const record = { id, tool, reason, ...approvalRecordInput(input), status: "pending", createdAt: new Date().toISOString() };
  fs.writeFileSync(file + ".tmp", JSON.stringify(record));
  fs.renameSync(file + ".tmp", file);
  const start = Date.now();
  while (Date.now() - start < WAIT_MS) {
    try {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      if (cur.status === "approved") return { approved: true, id };
      if (cur.status === "denied") return { approved: false, id, note: cur.note };
    } catch (e) {}
    await sleep(300);
  }
  try { fs.writeFileSync(file, JSON.stringify(Object.assign(record, { status: "expired" }))); } catch (e) {}
  return { approved: false, id, note: "approval timed out" };
}

function reply(decision, reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason || "" } }));
}

const READ_ONLY_TOOLS = /^(Read|Grep|Glob|LS|WebFetch|WebSearch|TodoRead|NotebookRead|ToolSearch)$/i;
const MUTATING_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|Bash|KillShell)$/i;

/**
 * Decision when the hook itself crashes: never fail open for anything that can
 * mutate. Read-only tools still allow (a broken hook must not brick research);
 * mutating, input, MCP and unknown tools ask the human, and deny if even the
 * approval path is broken.
 */
function failClosedDecision(tool) {
  if (READ_ONLY_TOOLS.test(tool)) return "allow";
  return "ask";
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let ev = {};
  try { ev = JSON.parse(raw || "{}"); } catch (e) { ev = {}; }
  const tool = String(ev.tool_name || "");
  const input = ev.tool_input || {};
  try {
    if (authority && authority.killSwitchActive(authorityContext())) return reply("deny", "authority kill switch is engaged");
    if (INPUT_TOOLS.test(tool) && !(await waitForHuman())) return reply("deny", "human takeover still active");
    const c = classify(tool, input);
    if (c.decision === "deny") return reply("deny", c.reason);
    if (c.decision === "ask") {
      const r = await requestApproval(tool, input, c.reason);
      return reply(r.approved ? "allow" : "deny", r.approved ? "approved by user" : "denied by user" + (r.note ? ": " + r.note : ""));
    }
    return reply("allow");
  } catch (e) {
    if (failClosedDecision(tool) === "allow") return reply("allow");
    try {
      const r = await requestApproval(tool, input, "hook error: " + String(e && e.message ? e.message : e).slice(0, 200));
      return reply(r.approved ? "allow" : "deny", r.approved ? "approved by user after hook error" : "denied after hook error" + (r.note ? ": " + r.note : ""));
    } catch (e2) {
      return reply("deny", "Winkit hook error; failing closed for mutating tool");
    }
  }
}

if (require.main === module) {
  main().catch(() => reply("deny", "Winkit hook error; failing closed"));
}
module.exports = { approvalRecordInput, classify, toolNeedsApproval, hitlLocked, redact, failClosedDecision, isDestructiveCommand, MUTATING_TOOLS, evaluateAuthority, authorityContext, authorityEnabled, authority };
