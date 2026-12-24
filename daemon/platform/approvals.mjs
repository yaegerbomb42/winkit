// Approval queue for external actions: exactly-once dispatch, duplicate
// refusal, UNCERTAIN never auto-resent.
//
// Lifecycle: pending → approved | denied → (dispatch) → succeeded | failed | uncertain
// - enqueue refuses duplicate idempotency keys per user (returns the original).
// - resolve only acts on pending; a second decision is refused.
// - dispatch runs only on approved entries, persists a "dispatching" marker
//   BEFORE the external call (so a crash is recoverable as UNCERTAIN), and
//   never runs twice for succeeded/failed entries.
// - uncertain is terminal: auto-dispatch is refused, even after reload.
//   Only an explicit human re-authorization (confirm: true) returns it to
//   approved for one more dispatch attempt.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import { redactTelemetryString, redactTelemetryValue } from "../../shared/telemetry-events.mjs";

export const APPROVAL_RETENTION_DEFAULT_MS = 30 * 24 * 60 * 60 * 1000;
export const APPROVAL_ACTIONS_MAX = 80;
const ID_RE = /^[0-9a-f]{16}$/;
const USER_MAX = 200;
const UNCERTAIN_CODES = new Set([
  "ECONNRESET", "ETIMEDOUT", "ECONNABORTED", "EPIPE", "EAI_AGAIN", "ESOCKETTIMEDOUT",
  "DOCKER_UNCERTAIN", "UNCERTAIN", "TRANSPORT_LOST", "LEDGER_UNCERTAIN",
]);

// Canonical payload fingerprint: an idempotency key dedupes only the
// SAME action+connector+args (as stored/redacted). Same key, different
// payload is a conflict — silently returning the original as success
// drops the intended action while the caller believes it queued.
function payloadFingerprint(action, connector, args) {
  const canonical = (v) => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.keys(v).sort((a, b) => a.localeCompare(b)).map((k) => [k, canonical(v[k])]));
    return v;
  };
  return crypto.createHash("sha256")
    .update(JSON.stringify(canonical({ action, connector: connector ?? null, args: args ?? {} })))
    .digest("hex");
}

/** True when stored payload still matches its enqueue-time fingerprint. */
function payloadIntact(entry) {
  if (!entry || typeof entry.payloadFingerprint !== "string") return false;
  return payloadFingerprint(entry.action, entry.connector ?? null, entry.args ?? {}) === entry.payloadFingerprint;
}

const userKey = (userId) => crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);

function codedError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function isUncertain(err) {
  if (!err) return false;
  if (err.uncertain === true || err.code === "UNCERTAIN" || UNCERTAIN_CODES.has(String(err.code || ""))) return true;
  const msg = String(err.message || err);
  return /\b(?:5\d\d|408|429)\b/.test(msg) || /timed?\s*out|timeout|socket hang up|network|connection reset|econnreset/i.test(msg);
}

// Fail closed on a corrupt queue file: it may hold pending/approved/
// UNCERTAIN records and idempotency keys, so silently resetting to empty
// would erase exactly-once evidence and let the same external action be
// re-enqueued and dispatched twice. Only a missing file is an empty queue;
// corrupt evidence is never overwritten (operator restores/archives it).
const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
function loadJson(file) {
  let raw;
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_QUEUE_BYTES) {
      throw codedError("queue_corrupt", "approval queue file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
    }
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { v: 1, entries: [] };
    if (e.code === "queue_corrupt") throw e;
    throw codedError("queue_corrupt", "approval queue file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    throw codedError("queue_corrupt", "approval queue file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 1 ||
      !Array.isArray(parsed.entries) || parsed.entries.some((e) => !e || typeof e !== "object" || Array.isArray(e))) {
    throw codedError("queue_corrupt", "approval queue file is corrupt or unreadable; refusing to reset it (restore or archive it manually)");
  }
  return parsed;
}

export class ApprovalQueue {
  constructor({ dir, now = Date.now, retentionMs = APPROVAL_RETENTION_DEFAULT_MS, randomBytes = crypto.randomBytes } = {}) {
    if (!dir) throw new Error("ApprovalQueue requires a dir");
    this.dir = dir;
    this.now = now;
    this.retentionMs = retentionMs;
    this.randomBytes = randomBytes;
    this.inFlight = new Set();
  }

  fileFor(userId) {
    if (typeof userId !== "string" || !userId || userId.length > USER_MAX) throw codedError("invalid_user", "userId is required");
    return path.join(this.dir, userKey(userId) + ".json");
  }

  /**
   * Read a user's queue. Any entry left in "dispatching" by a dead process is
   * finalized as UNCERTAIN (the external side effect may or may not have
   * happened; it is never auto-retried). A dispatch that is still in flight in
   * THIS process is not recovered — it resolves normally when it settles.
   */
  readUser(userId) {
    const file = this.fileFor(userId);
    const data = loadJson(file);
    const now = this.now();
    let changed = false;
    const entries = data.entries.map((entry) => {
      if (entry?.status === "approved" && entry.dispatch?.status === "dispatching" && !this.inFlight.has(userKey(userId) + ":" + entry.id)) {
        changed = true;
        return {
          ...entry,
          status: "uncertain",
          updatedAt: now,
          dispatch: { ...entry.dispatch, status: "uncertain", completedAt: now, error: "interrupted mid-dispatch (daemon restarted)" },
        };
      }
      return entry;
    });
    if (changed) this.writeUser(userId, entries);
    return entries;
  }

  writeUser(userId, entries) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.fileFor(userId), JSON.stringify({ v: 1, entries }));
  }

  list(userId) {
    return this.readUser(userId);
  }

  get(userId, id) {
    if (!ID_RE.test(String(id))) return null;
    return this.readUser(userId).find((e) => e.id === id) || null;
  }

  enqueue(userId, input = {}) {
    const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
    if (!key || key.length > 200) throw codedError("invalid_idempotency_key", "idempotencyKey is required");
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!action || action.length > 120) throw codedError("invalid_action", "action is required");
    const entries = this.readUser(userId);
    const connector = typeof input.connector === "string" ? input.connector.slice(0, 60) : null;
    const args = redactTelemetryValue(input.args && typeof input.args === "object" ? input.args : {});
    const fingerprint = payloadFingerprint(action, connector, args);
    const existing = entries.find((e) => e.idempotencyKey === key);
    if (existing) {
      const existingFingerprint = existing.payloadFingerprint ||
        payloadFingerprint(existing.action, existing.connector ?? null, existing.args ?? {});
      if (existingFingerprint !== fingerprint)
        throw codedError("idempotency_conflict", "idempotencyKey already used for a different action/args; refusing to silently substitute the original");
      return { duplicate: true, entry: existing };
    }
    // Bound the live queue: pending/approved/uncertain entries are never
    // pruned, so without a cap one user can grow the file without limit.
    const active = entries.filter((e) => ["pending", "approved", "uncertain"].includes(e?.status)).length;
    if (active >= APPROVAL_ACTIONS_MAX) throw codedError("queue_full", "approval queue is full (" + APPROVAL_ACTIONS_MAX + " active); resolve or re-authorize existing approvals first");
    const now = this.now();
    const entry = {
      id: this.randomBytes(8).toString("hex"),
      idempotencyKey: key,
      action,
      connector,
      risk: ["read", "write", "approval", "unknown"].includes(input.risk) ? input.risk : (typeof input.connector === "string" && input.connector ? "unknown" : null),
      title: redactTelemetryString(String(input.title || action)).slice(0, 160),
      detail: redactTelemetryString(String(input.detail || "")).slice(0, 600),
      args,
      payloadFingerprint: fingerprint,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      approvedBy: null,
      resolutionNote: null,
      dispatch: null,
    };
    this.writeUser(userId, [...entries, entry]);
    return { duplicate: false, entry };
  }

  resolve(userId, id, decision, { actor = null, note = "" } = {}) {
    if (decision !== "approve" && decision !== "deny") throw codedError("invalid_decision", "decision must be approve or deny");
    if (!ID_RE.test(String(id))) throw codedError("not_found", "approval not found");
    const entries = this.readUser(userId);
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw codedError("not_found", "approval not found");
    const current = entries[idx];
    if (current.status !== "pending") throw codedError("already_resolved", "approval already " + current.status);
    if (decision === "approve" && !payloadIntact(current))
      throw codedError("payload_mismatch", "approval payload does not match its fingerprint; refusing to approve a substituted action");
    const now = this.now();
    const next = {
      ...current,
      approvedPayloadFingerprint: decision === "approve" ? current.payloadFingerprint : null,
      status: decision === "approve" ? "approved" : "denied",
      resolvedAt: now,
      updatedAt: now,
      approvedBy: decision === "approve" ? String(actor || userId) : null,
      resolutionNote: redactTelemetryString(String(note || "")).slice(0, 1000),
    };
    this.writeUser(userId, entries.map((e) => (e.id === id ? next : e)));
    return next;
  }

  async dispatch(userId, id, executor) {
    if (typeof executor !== "function") throw new TypeError("executor must be a function");
    if (!ID_RE.test(String(id))) throw codedError("not_found", "approval not found");
    const flightKey = userKey(userId) + ":" + id;
    if (this.inFlight.has(flightKey)) throw codedError("dispatch_in_flight", "dispatch already in flight");
    const entries = this.readUser(userId);
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw codedError("not_found", "approval not found");
    const current = entries[idx];
    const dispatchStatus = current.dispatch?.status;
    if (dispatchStatus === "succeeded" || dispatchStatus === "failed") throw codedError("already_dispatched", "approval already dispatched (" + dispatchStatus + ")");
    if (current.status === "uncertain") throw codedError("uncertain_no_auto_resend", "outcome was UNCERTAIN and is never auto-resent; re-authorize explicitly");
    if (current.status !== "approved") throw codedError("not_approved", "approval is " + current.status);
    if (dispatchStatus === "dispatching") throw codedError("already_dispatched", "approval dispatch is in progress");
    if (!payloadIntact(current) || (current.approvedPayloadFingerprint && current.approvedPayloadFingerprint !== current.payloadFingerprint)) {
      const deniedAt = this.now();
      this.writeUser(userId, entries.map((e) => (e.id === id ? {
        ...current, status: "denied", updatedAt: deniedAt,
        resolutionNote: "payload mismatch at dispatch: substituted action denied, never executed",
      } : e)));
      throw codedError("payload_mismatch", "approval payload does not match the approved fingerprint; substituted action denied");
    }
    this.inFlight.add(flightKey);

    const now = this.now();
    const attempts = (Number(current.dispatch?.attempts) || 0) + 1;
    const previousDispatch = current.dispatch && typeof current.dispatch === "object" ? current.dispatch : null;
    // Persist the in-flight marker BEFORE the external call: a crash from here
    // on is indistinguishable from a sent-but-unacknowledged action → UNCERTAIN.
    const dispatching = {
      ...current,
      updatedAt: now,
      dispatch: { status: "dispatching", attempts, startedAt: now, completedAt: null, result: null, error: null, history: previousDispatch ? [...(previousDispatch.history || []), summarizeAttempt(previousDispatch)] : [] },
    };
    try {
      this.writeUser(userId, entries.map((e) => (e.id === id ? dispatching : e)));
    } catch (err) {
      // Marker never persisted and executor never ran: release the flight
      // lock or every later dispatch in this process is refused forever.
      this.inFlight.delete(flightKey);
      throw err;
    }

    let finalEntry;
    try {
      let result;
      try {
        result = await executor({ id: current.id, action: current.action, connector: current.connector, args: current.args, idempotencyKey: current.idempotencyKey, attempts });
      } catch (err) {
        const doneAt = this.now();
        const uncertain = isUncertain(err);
        finalEntry = {
          ...dispatching,
          status: uncertain ? "uncertain" : "failed",
          updatedAt: doneAt,
          dispatch: {
            ...dispatching.dispatch,
            status: uncertain ? "uncertain" : "failed",
            completedAt: doneAt,
            error: redactTelemetryString(String(err?.message || err || "dispatch failed")).slice(0, 400),
          },
        };
        this.persistTerminal(userId, id, finalEntry);
        return finalEntry;
      }
      const doneAt = this.now();
      finalEntry = {
        ...dispatching,
        status: "succeeded",
        updatedAt: doneAt,
        dispatch: { ...dispatching.dispatch, status: "succeeded", completedAt: doneAt, result: redactTelemetryValue(result ?? null), error: null },
      };
      // If this persist throws, the on-disk entry stays "dispatching" and is
      // recovered as UNCERTAIN on next read — never rewritten as "failed"
      // (the action DID run; a failed record invites a duplicate resend).
      this.persistTerminal(userId, id, finalEntry);
    } finally {
      this.inFlight.delete(flightKey);
    }
    return finalEntry;
  }

  persistTerminal(userId, id, finalEntry) {
    const entries = this.readUser(userId);
    this.writeUser(userId, entries.map((e) => (e.id === id ? finalEntry : e)));
  }

  /** Explicit human re-authorization of an UNCERTAIN action (one more attempt). */
  reauthorizeUncertain(userId, id, { confirm = false, actor = null, note = "" } = {}) {
    if (!ID_RE.test(String(id))) throw codedError("not_found", "approval not found");
    const entries = this.readUser(userId);
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw codedError("not_found", "approval not found");
    const current = entries[idx];
    if (current.status !== "uncertain") throw codedError("not_uncertain", "approval is " + current.status + ", not uncertain");
    if (confirm !== true) throw codedError("confirm_required", "re-authorizing an UNCERTAIN action requires confirm: true");
    if (!payloadIntact(current))
      throw codedError("payload_mismatch", "approval payload does not match its fingerprint; refusing to re-authorize a substituted action");
    const now = this.now();
    const next = {
      ...current,
      status: "approved",
      updatedAt: now,
      resolvedAt: now,
      approvedBy: String(actor || userId),
      resolutionNote: redactTelemetryString(String(note || "")).slice(0, 1000),
      approvedPayloadFingerprint: current.payloadFingerprint,
      reauthorizedAt: now,
      dispatch: current.dispatch ? { ...current.dispatch, status: "reauthorized", reauthorizedAt: now } : null,
    };
    this.writeUser(userId, entries.map((e) => (e.id === id ? next : e)));
    return next;
  }

  /** Drop old terminal entries (never pending/approved/uncertain-by-default? uncertain is terminal). */
  prune() {
    const cutoff = this.now() - this.retentionMs;
    let pruned = 0, corrupt = 0;
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => /^[0-9a-f]{32}\.json$/.test(f));
    } catch {
      return { pruned: 0, corrupt: 0 };
    }
    for (const name of files) {
      const file = path.join(this.dir, name);
      let data;
      try { data = loadJson(file); } catch { corrupt++; continue; } // never overwrite corrupt evidence
      const terminal = new Set(["succeeded", "failed", "denied"]);
      const kept = data.entries.filter((e) => !terminal.has(e?.status) || Number(e.updatedAt || e.createdAt || 0) >= cutoff);
      pruned += data.entries.length - kept.length;
      if (kept.length !== data.entries.length) {
        try {
          writeFileAtomicSync(file, JSON.stringify({ v: 1, entries: kept }));
        } catch {
          /* retried next prune */
        }
      }
    }
    return { pruned, corrupt };
  }
}

function summarizeAttempt(dispatch) {
  return { status: dispatch.status, attempts: dispatch.attempts, startedAt: dispatch.startedAt, completedAt: dispatch.completedAt, error: dispatch.error || null };
}

const NOTIFY_EVENTS = new Set(["requested", "resolved", "dispatch_failed", "uncertain"]);

/** Pure notification payload for an approval lifecycle event (never sends). */
export function approvalNotification(entry, event) {
  if (!entry || typeof entry !== "object") throw new TypeError("entry is required");
  if (!NOTIFY_EVENTS.has(event)) throw new TypeError("invalid approval notification event: " + JSON.stringify(event));
  const title = redactTelemetryString(String(entry.title || entry.action || "action")).slice(0, 120);
  const copy = {
    requested: { title: "Approval needed", body: title + " is waiting for your decision." },
    resolved: { title: "Approval " + (entry.status === "denied" ? "denied" : "approved"), body: title + " was " + (entry.status === "denied" ? "denied" : "approved") + "." },
    dispatch_failed: { title: "Approval action failed", body: title + " did not complete. Review the error and decide whether to retry." },
    uncertain: { title: "Approval action outcome uncertain", body: title + " may or may not have run. It is not retried automatically; verify, then re-authorize if needed." },
  }[event];
  return {
    idempotencyKey: String(entry.idempotencyKey || entry.id || "") + ":" + event,
    entryId: entry.id || null,
    event,
    ...copy,
    url: "/?view=approvals",
  };
}
