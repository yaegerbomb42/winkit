// Self-modification safety protocol (Step 71, 2026-12-22).
//
// The agent may PROPOSE changes to its own config / tools / skills, but
// never apply one unapproved: propose -> diff preview + risk class ->
// approval by an actor other than the proposer -> apply (version CAS,
// snapshot taken first) -> rollback restores the snapshot, or refuses
// as a conflict if a later change landed. Every transition is appended
// to a hash-chained audit log. Secret-bearing keys are rejected at
// proposal time (secrets belong in the vault, never in a diff), as are
// prototype-polluting keys. Pending proposals expire; an expired or
// denied proposal can never be approved or applied.
//
// This is the pure in-memory core: persistence (journal/ledger) and UI
// wiring are caller concerns, same split as repo-map/multi-context.
// Honest limit: actor identity is caller-asserted here — the daemon
// route that wires this must authenticate the approver; this module
// only enforces proposer != approver and the state machine.
import crypto from "node:crypto";

export const SELF_MOD_LIMITS = Object.freeze({
  maxPatchBytes: 16_384,
  maxDiffEntries: 64,
  maxDepth: 8,
  maxProposals: 256,
  defaultTtlMs: 24 * 60 * 60 * 1000,
});

const KINDS = new Set(["config", "tool", "skill"]);
const FORBIDDEN_KEY = /^(?:__proto__|constructor|prototype)$|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|private[_-]?key|credential/i;
const HIGH_RISK_PATH = /permission|approval|spend|budget|external|network|egress|shell|exec|delete|payment|billing/i;

function codedError(code, message) {
  const err = new Error(code + (message ? ": " + message : ""));
  err.code = code;
  return err;
}
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

function validatePatch(value, depth = 0) {
  if (depth > SELF_MOD_LIMITS.maxDepth) throw codedError("too_large", "patch nested too deep");
  if (Array.isArray(value)) { for (const v of value) validatePatch(v, depth + 1); return; }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(k)) throw codedError("forbidden_key", k);
      validatePatch(v, depth + 1);
    }
  }
}

/** Deep-merge patch onto base (objects merge, everything else replaces). */
function merged(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return clone(patch);
  const out = base && typeof base === "object" && !Array.isArray(base) ? clone(base) : {};
  for (const [k, v] of Object.entries(patch)) out[k] = merged(out[k], v);
  return out;
}

function diffPaths(before, after, prefix = "", out = []) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const k of keys) {
    const path = prefix ? prefix + "." + k : k;
    const b = before?.[k], a = after?.[k];
    if (b && a && typeof b === "object" && typeof a === "object" && !Array.isArray(b) && !Array.isArray(a)) diffPaths(b, a, path, out);
    else if (JSON.stringify(b) !== JSON.stringify(a)) out.push({ path, before: clone(b), after: clone(a) });
    if (out.length > SELF_MOD_LIMITS.maxDiffEntries) throw codedError("too_large", "diff too wide");
  }
  return out;
}

export class SelfModificationProtocol {
  constructor({ now = Date.now, ttlMs = SELF_MOD_LIMITS.defaultTtlMs, idGen = () => crypto.randomBytes(8).toString("hex") } = {}) {
    this.now = now; this.ttlMs = ttlMs; this.idGen = idGen;
    this.targets = new Map(); this.proposals = new Map(); this.byIdempotency = new Map();
    this.audit = [];
  }

  registerTarget({ id, kind, value } = {}) {
    if (typeof id !== "string" || !id || id.length > 120) throw codedError("invalid_target", "id required");
    if (!KINDS.has(kind)) throw codedError("invalid_target", "kind must be config|tool|skill");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw codedError("invalid_target", "value must be an object");
    validatePatch(value);
    if (this.targets.has(id)) throw codedError("invalid_target", "already registered: " + id);
    const target = { id, kind, value: clone(value), version: 1 };
    this.targets.set(id, target);
    return clone(target);
  }

  getTarget(id) {
    const t = this.targets.get(id);
    return t ? clone(t) : null;
  }

  #log(event, proposal, actor) {
    const prevHash = this.audit.length ? this.audit[this.audit.length - 1].hash : "genesis";
    const entry = { seq: this.audit.length + 1, at: this.now(), event, proposalId: proposal.id, targetId: proposal.targetId, actor, risk: proposal.risk, prevHash };
    entry.hash = hash(JSON.stringify(entry));
    this.audit.push(entry);
  }

  auditLog() { return clone(this.audit); }

  verifyAudit(log = this.audit) {
    let prevHash = "genesis";
    for (const [i, e] of log.entries()) {
      if (e.seq !== i + 1 || e.prevHash !== prevHash) return false;
      const { hash: h, ...rest } = e;
      if (hash(JSON.stringify(rest)) !== h) return false;
      prevHash = h;
    }
    return true;
  }

  #expireIfStale(p) {
    if (p.status === "pending" && this.now() > p.expiresAt) {
      p.status = "expired"; this.#log("expired", p, "system");
    }
    return p;
  }

  propose({ targetId, actor, rationale, idempotencyKey, patch } = {}) {
    const target = this.targets.get(targetId);
    if (!target) throw codedError("unknown_target", String(targetId));
    if (typeof actor !== "string" || !actor) throw codedError("invalid_actor", "actor required");
    if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200) throw codedError("invalid_idempotency_key", "idempotencyKey required");
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw codedError("invalid_patch", "patch must be an object");
    if (JSON.stringify(patch).length > SELF_MOD_LIMITS.maxPatchBytes) throw codedError("too_large", "patch exceeds " + SELF_MOD_LIMITS.maxPatchBytes + " bytes");
    validatePatch(patch);
    const fingerprint = hash(JSON.stringify({ targetId, actor, patch }));
    const seen = this.byIdempotency.get(idempotencyKey);
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw codedError("idempotency_conflict", idempotencyKey);
      return clone(this.#expireIfStale(this.proposals.get(seen.id)));
    }
    if (this.proposals.size >= SELF_MOD_LIMITS.maxProposals) throw codedError("too_many_proposals", "resolve existing proposals first");
    const next = merged(target.value, patch);
    const diff = diffPaths(target.value, next);
    if (!diff.length) throw codedError("no_op", "patch changes nothing");
    const risk = diff.some((d) => HIGH_RISK_PATH.test(d.path)) ? "high" : target.kind === "config" ? "low" : "medium";
    const proposal = {
      id: this.idGen(), targetId, kind: target.kind, actor,
      rationale: String(rationale ?? "").slice(0, 500), patch: clone(patch), diff, risk,
      baseVersion: target.version, status: "pending",
      createdAt: this.now(), expiresAt: this.now() + this.ttlMs,
      approvedBy: null, appliedVersion: null, snapshot: null,
    };
    this.proposals.set(proposal.id, proposal);
    this.byIdempotency.set(idempotencyKey, { id: proposal.id, fingerprint });
    this.#log("proposed", proposal, actor);
    return clone(proposal);
  }

  getProposal(id) {
    const p = this.proposals.get(id);
    return p ? clone(this.#expireIfStale(p)) : null;
  }

  #must(id) {
    const p = this.proposals.get(id);
    if (!p) throw codedError("unknown_proposal", String(id));
    return this.#expireIfStale(p);
  }

  approve(id, { actor } = {}) {
    const p = this.#must(id);
    if (p.status === "expired") throw codedError("expired", id);
    if (p.status !== "pending") throw codedError("not_pending", p.status);
    if (!actor || actor === p.actor) throw codedError("self_approval", "approver must differ from proposer");
    p.status = "approved"; p.approvedBy = actor;
    this.#log("approved", p, actor);
    return clone(p);
  }

  deny(id, { actor } = {}) {
    const p = this.#must(id);
    if (p.status === "expired") throw codedError("expired", id);
    if (p.status !== "pending") throw codedError("not_pending", p.status);
    if (!actor || actor === p.actor) throw codedError("self_approval", "denier must differ from proposer");
    p.status = "denied";
    this.#log("denied", p, actor);
    return clone(p);
  }

  apply(id) {
    const p = this.#must(id);
    if (p.status !== "approved") throw codedError("not_approved", p.status);
    const target = this.targets.get(p.targetId);
    if (target.version !== p.baseVersion) {
      p.status = "conflict"; this.#log("conflict", p, p.approvedBy);
      throw codedError("version_conflict", "target at v" + target.version + ", proposal based on v" + p.baseVersion);
    }
    p.snapshot = clone(target.value);
    target.value = merged(target.value, p.patch);
    target.version += 1;
    p.appliedVersion = target.version;
    p.status = "applied";
    this.#log("applied", p, p.approvedBy);
    return clone(p);
  }

  rollback(id, { actor } = {}) {
    const p = this.#must(id);
    if (p.status !== "applied") throw codedError("not_applied", p.status);
    const target = this.targets.get(p.targetId);
    if (target.version !== p.appliedVersion) {
      this.#log("rollback_conflict", p, actor || "unknown");
      throw codedError("version_conflict", "later change landed at v" + target.version + "; refusing to clobber");
    }
    target.value = clone(p.snapshot);
    target.version += 1;
    p.status = "rolled_back";
    this.#log("rolled_back", p, actor || "unknown");
    return clone(p);
  }
}
