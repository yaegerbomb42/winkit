// Self-modification safety protocol (Step 71, 2026-12-22).
//
// The agent may PROPOSE changes to its own config / tools / skills, but
// never apply one unapproved: propose -> diff preview + risk class ->
// approval by an actor other than the proposer -> apply by an actor
// other than the proposer (version CAS, snapshot taken first) ->
// rollback by an actor other than the proposer restores the snapshot,
// or refuses as a conflict if a later change landed. Pending AND
// approved-but-unapplied proposals expire at the TTL. Secret-bearing
// keys/values and prototype-polluting or dotted keys are rejected at
// proposal time (secrets belong in the vault, never in a diff).
//
// This is the pure in-memory core, library-only and not wired to any
// route: persistence (journal/ledger) and UI wiring are caller
// concerns, same split as repo-map/multi-context. Honest limits:
//  - Actor identity is caller-asserted here — the daemon route that
//    wires this must authenticate approver/applier/rollback actor;
//    this module only enforces non-empty actor != proposer (trim +
//    case-normalized) and the state machine. Failed actor checks are
//    deliberately not audit-logged (unauthenticated spam must not be
//    able to grow the log); they mutate nothing.
//  - The secret denylist is best-effort pattern matching, not a
//    guarantee: an obfuscated secret can evade it. Approval by a
//    distinct actor is the real control; the denylist only keeps
//    obvious secrets out of diffs.
//  - The audit hash chain detects naive edits only. Anyone who can
//    rewrite the whole log can recompute the chain; there is no
//    signature or external head commitment. Callers that need
//    tamper evidence must pin length/head externally and pass them
//    to verifyAudit(log, { expectedLength, expectedHead }).
//  - Memory is bounded: at most maxProposals pending+approved
//    proposals, terminal proposals pruned past maxRetainedProposals
//    (an idempotency key replayed after its proposal was pruned is
//    treated as new), applied proposals retained for rollback, and
//    the audit log truncated past maxAuditEntries behind an
//    audit_truncated marker (the dropped prefix is unverifiable).
import crypto from "node:crypto";

export const SELF_MOD_LIMITS = Object.freeze({
  maxPatchBytes: 16_384,
  maxDiffEntries: 64,
  maxDepth: 8,
  maxProposals: 256, // pending + approved only; terminal never bricks
  maxRetainedProposals: 1_024,
  maxTargets: 256,
  maxTargetBytes: 65_536,
  maxAuditEntries: 4_096,
  defaultTtlMs: 24 * 60 * 60 * 1000,
});

const KINDS = new Set(["config", "tool", "skill"]);
// Best-effort secret-key denylist. Word-boundary aware so legit config
// like maxTokens / tokenBudget / author / authEnabled / pinned passes,
// while token, api_token, apiToken, jwt, signingKey, authToken,
// sessionId etc. are rejected. Approval is required regardless.
const FORBIDDEN_KEY = new RegExp([
  "^(?:__proto__|constructor|prototype)$",
  "api[_-]?key", "access[_-]?key", "auth[_-]?key", "signing[_-]?key",
  "encryption[_-]?key", "private[_-]?key", "ssh[_-]?key",
  "password", "passwd", "secret", "credential", "bearer", "cookie",
  "(?:^|[_-])token(?:$|[_-])", "token$", // token / api_token / apiToken, not maxTokens
  "(?:^|[_-])jwt(?:$|[_-])", "jwt$",
  "session[_-]?id", "sessionid$",
  "(?:^|[_-])otp(?:$|[_-])", "(?:^|[_-])pin(?:$|[_-])", "pincode",
].join("|"), "i");
// Obvious secret shapes in string values, wherever the key looks innocent.
const FORBIDDEN_VALUE = /sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{16,}/;
const HIGH_RISK_PATH = /permission|approval|auth|spend|budget|external|network|egress|shell|exec|delete|payment|billing|signing/i;
const PRUNABLE = new Set(["denied", "expired", "conflict", "rolled_back"]);

function codedError(code, message) {
  const err = new Error(code + (message ? ": " + message : ""));
  err.code = code;
  return err;
}
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Deterministic stringify for plain JSON values (sorted object keys). */
function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
}

/** Clone exactly once, then validate the clone: getters run a single
 *  time during cloning, so validation can never see a different value
 *  than the one stored (no getter TOCTOU). */
function cloneOnce(value, code) {
  try {
    return clone(value);
  } catch {
    throw codedError(code, "value is not JSON-serializable");
  }
}

function validatePatch(value, depth = 0) {
  if (depth > SELF_MOD_LIMITS.maxDepth) throw codedError("too_large", "patch nested too deep");
  if (typeof value === "string") {
    if (FORBIDDEN_VALUE.test(value)) throw codedError("forbidden_value", "string value looks like a secret");
    return;
  }
  if (Array.isArray(value)) { for (const v of value) validatePatch(v, depth + 1); return; }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      // Dotted/empty keys would make diff paths ambiguous (a.b as one
      // key vs nested a->b); reject rather than preview misleadingly.
      if (!k || k.includes(".")) throw codedError("invalid_key", JSON.stringify(k));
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
    if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0)
      throw codedError("invalid_ttl", "ttlMs must be a finite number > 0");
    if (typeof now !== "function" || typeof idGen !== "function")
      throw codedError("invalid_option", "now and idGen must be functions");
    this.now = now; this.ttlMs = ttlMs; this.idGen = idGen;
    this.targets = new Map(); this.proposals = new Map(); this.byIdempotency = new Map();
    this.audit = [];
    this._idemKeyById = new Map(); // proposal id -> idempotency key (for pruning)
    this._rollbackConflictLogged = new Set(); // one conflict entry per proposal, ever
  }

  registerTarget({ id, kind, value } = {}) {
    if (typeof id !== "string" || !id.trim() || id.trim().length > 120) throw codedError("invalid_target", "id required");
    id = id.trim();
    if (!KINDS.has(kind)) throw codedError("invalid_target", "kind must be config|tool|skill");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw codedError("invalid_target", "value must be an object");
    const cloned = cloneOnce(value, "invalid_target");
    if (JSON.stringify(cloned).length > SELF_MOD_LIMITS.maxTargetBytes)
      throw codedError("too_large", "target value exceeds " + SELF_MOD_LIMITS.maxTargetBytes + " bytes");
    validatePatch(cloned);
    if (this.targets.has(id)) throw codedError("invalid_target", "already registered: " + id);
    if (this.targets.size >= SELF_MOD_LIMITS.maxTargets) throw codedError("too_many_targets", "target cap reached");
    const target = { id, kind, value: cloned, version: 1 };
    this.targets.set(id, target);
    return clone(target);
  }

  getTarget(id) {
    const t = this.targets.get(id);
    return t ? clone(t) : null;
  }

  #log(event, proposal, actor) {
    const prevHash = this.audit.length ? this.audit[this.audit.length - 1].hash : "genesis";
    const entry = {
      seq: this.audit.length ? this.audit[this.audit.length - 1].seq + 1 : 1,
      at: this.now(), event, proposalId: proposal.id, targetId: proposal.targetId,
      actor, risk: proposal.risk, patchHash: proposal.patchHash, prevHash,
    };
    entry.hash = hash(stableStringify(entry));
    this.audit.push(entry);
    if (this.audit.length > SELF_MOD_LIMITS.maxAuditEntries) this.#truncateAudit();
  }

  #truncateAudit() {
    const keep = Math.floor(SELF_MOD_LIMITS.maxAuditEntries / 2);
    const dropCount = this.audit.length - keep;
    const dropped = this.audit.slice(0, dropCount);
    const lastDropped = dropped[dropped.length - 1];
    const prevMarker = dropped[0]?.event === "audit_truncated" ? dropped[0] : null;
    const marker = {
      seq: lastDropped.seq, at: this.now(), event: "audit_truncated",
      proposalId: null, targetId: null, actor: "system", risk: null, patchHash: null,
      droppedTotal: (prevMarker ? prevMarker.droppedTotal : 0) + dropCount - (prevMarker ? 1 : 0),
      droppedHeadHash: lastDropped.hash, prevHash: lastDropped.hash,
    };
    marker.hash = hash(stableStringify(marker));
    this.audit = [marker, ...this.audit.slice(dropCount)];
  }

  auditLog() { return clone(this.audit); }

  verifyAudit(log = this.audit, { expectedLength, expectedHead } = {}) {
    if (!Array.isArray(log)) return false;
    if (expectedLength !== undefined && log.length !== expectedLength) return false;
    if (expectedHead !== undefined && (log.length ? log[log.length - 1]?.hash : "genesis") !== expectedHead) return false;
    let prevHash = "genesis";
    let expectedSeq = 1;
    for (const [i, e] of log.entries()) {
      if (!e || typeof e !== "object" || typeof e.hash !== "string") return false;
      if (e.event === "audit_truncated") {
        if (i !== 0 || !Number.isInteger(e.droppedTotal) || e.droppedTotal <= 0) return false;
        const { hash: h, ...rest } = e;
        if (hash(stableStringify(rest)) !== h) return false;
        // Retained chain anchors on the dropped head; the dropped
        // prefix itself is unverifiable by design.
        prevHash = e.droppedHeadHash;
        expectedSeq = e.seq + 1;
        continue;
      }
      if (e.seq !== expectedSeq || e.prevHash !== prevHash) return false;
      const { hash: h, ...rest } = e;
      if (hash(stableStringify(rest)) !== h) return false;
      prevHash = h;
      expectedSeq += 1;
    }
    return true;
  }

  #expireIfStale(p) {
    // Approved-but-unapplied expires too: an approval is not a
    // perpetual licence to apply a stale diff.
    if ((p.status === "pending" || p.status === "approved") && this.now() > p.expiresAt) {
      p.status = "expired"; this.#log("expired", p, "system");
    }
    return p;
  }

  #requireActor(actor) {
    if (typeof actor !== "string" || !actor.trim() || actor.trim().length > 200)
      throw codedError("invalid_actor", "actor must be a non-empty string");
    return actor.trim();
  }

  #requireDistinctActor(p, actor, code) {
    const a = this.#requireActor(actor);
    if (a.toLowerCase() === p.actor.toLowerCase())
      throw codedError(code, "actor must differ from proposer");
    return a;
  }

  #pruneTerminal() {
    if (this.proposals.size <= SELF_MOD_LIMITS.maxRetainedProposals) return;
    for (const [id, p] of this.proposals) {
      if (this.proposals.size <= SELF_MOD_LIMITS.maxRetainedProposals) break;
      if (!PRUNABLE.has(p.status)) continue; // applied kept for rollback
      this.proposals.delete(id);
      const key = this._idemKeyById.get(id);
      if (key !== undefined) { this.byIdempotency.delete(key); this._idemKeyById.delete(id); }
      this._rollbackConflictLogged.delete(id);
    }
  }

  propose({ targetId, actor, rationale, idempotencyKey, patch } = {}) {
    const target = this.targets.get(targetId);
    if (!target) throw codedError("unknown_target", String(targetId));
    actor = this.#requireActor(actor);
    if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200) throw codedError("invalid_idempotency_key", "idempotencyKey required");
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw codedError("invalid_patch", "patch must be an object");
    if (rationale !== undefined && rationale !== null && typeof rationale !== "string")
      throw codedError("invalid_rationale", "rationale must be a string");
    const clonedPatch = cloneOnce(patch, "invalid_patch");
    if (JSON.stringify(clonedPatch).length > SELF_MOD_LIMITS.maxPatchBytes) throw codedError("too_large", "patch exceeds " + SELF_MOD_LIMITS.maxPatchBytes + " bytes");
    validatePatch(clonedPatch);
    const cleanRationale = String(rationale ?? "").slice(0, 500);
    if (FORBIDDEN_VALUE.test(cleanRationale)) throw codedError("forbidden_value", "rationale looks like it contains a secret");
    const patchHash = hash(stableStringify(clonedPatch));
    const fingerprint = hash(stableStringify({ targetId, actor, patch: clonedPatch }));
    const seen = this.byIdempotency.get(idempotencyKey);
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw codedError("idempotency_conflict", idempotencyKey);
      return clone(this.#expireIfStale(this.proposals.get(seen.id)));
    }
    const next = merged(target.value, clonedPatch);
    const diff = diffPaths(target.value, next);
    if (!diff.length) throw codedError("no_op", "patch changes nothing");
    // Cap counts non-terminal (pending+approved) only, after sweeping
    // stale ones to expired — resolved history can never brick propose.
    let active = 0;
    for (const p of this.proposals.values()) {
      this.#expireIfStale(p);
      if (p.status === "pending" || p.status === "approved") active += 1;
    }
    if (active >= SELF_MOD_LIMITS.maxProposals) throw codedError("too_many_proposals", "resolve existing proposals first");
    const risk = diff.some((d) => HIGH_RISK_PATH.test(d.path)) ? "high" : target.kind === "config" ? "low" : "medium";
    let id = null;
    for (let attempt = 0; attempt < 8 && id === null; attempt++) {
      const candidate = this.idGen();
      if (typeof candidate !== "string" || !candidate) throw codedError("invalid_id", "idGen must return a non-empty string");
      if (!this.proposals.has(candidate)) id = candidate; // collision: regenerate, never overwrite
    }
    if (id === null) throw codedError("id_collision", "idGen kept returning existing ids");
    const createdAt = this.now();
    const proposal = {
      id, targetId, kind: target.kind, actor,
      rationale: cleanRationale, patch: clonedPatch, patchHash, diff, risk,
      baseVersion: target.version, status: "pending",
      createdAt, expiresAt: createdAt + this.ttlMs,
      approvedBy: null, appliedVersion: null, snapshot: null,
    };
    this.proposals.set(proposal.id, proposal);
    this.byIdempotency.set(idempotencyKey, { id: proposal.id, fingerprint });
    this._idemKeyById.set(proposal.id, idempotencyKey);
    this.#log("proposed", proposal, actor);
    this.#pruneTerminal();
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
    actor = this.#requireActor(actor);
    const p = this.#must(id);
    actor = this.#requireDistinctActor(p, actor, "self_approval");
    if (p.status === "expired") throw codedError("expired", id);
    if (p.status !== "pending") throw codedError("not_pending", p.status);
    p.status = "approved"; p.approvedBy = actor;
    this.#log("approved", p, actor);
    return clone(p);
  }

  deny(id, { actor } = {}) {
    actor = this.#requireActor(actor);
    const p = this.#must(id);
    actor = this.#requireDistinctActor(p, actor, "self_approval");
    if (p.status === "expired") throw codedError("expired", id);
    if (p.status !== "pending") throw codedError("not_pending", p.status);
    p.status = "denied";
    this.#log("denied", p, actor);
    return clone(p);
  }

  apply(id, { actor } = {}) {
    actor = this.#requireActor(actor);
    const p = this.#must(id);
    actor = this.#requireDistinctActor(p, actor, "self_apply");
    if (p.status === "expired") throw codedError("expired", id);
    if (p.status !== "approved") throw codedError("not_approved", p.status);
    const target = this.targets.get(p.targetId);
    if (target.version !== p.baseVersion) {
      p.status = "conflict"; this.#log("conflict", p, actor);
      throw codedError("version_conflict", "target at v" + target.version + ", proposal based on v" + p.baseVersion);
    }
    p.snapshot = clone(target.value);
    target.value = merged(target.value, p.patch);
    target.version += 1;
    p.appliedVersion = target.version;
    p.status = "applied";
    this.#log("applied", p, actor);
    return clone(p);
  }

  rollback(id, { actor } = {}) {
    actor = this.#requireActor(actor);
    const p = this.#must(id);
    actor = this.#requireDistinctActor(p, actor, "self_rollback");
    if (p.status !== "applied") throw codedError("not_applied", p.status);
    const target = this.targets.get(p.targetId);
    if (target.version !== p.appliedVersion) {
      // Log the first conflict only; repeats must not grow the audit.
      if (!this._rollbackConflictLogged.has(p.id)) {
        this._rollbackConflictLogged.add(p.id);
        this.#log("rollback_conflict", p, actor);
      }
      throw codedError("version_conflict", "later change landed at v" + target.version + "; refusing to clobber");
    }
    target.value = clone(p.snapshot);
    target.version += 1;
    p.status = "rolled_back";
    this._rollbackConflictLogged.delete(p.id);
    this.#log("rolled_back", p, actor);
    return clone(p);
  }
}
