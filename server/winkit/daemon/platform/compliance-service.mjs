// Step 97 — compliance readiness core: GDPR/CCPA data-subject
// requests, retention + legal hold, consent, subprocessors,
// age/region gates, evidence-only readiness score, hash-chained audit.
//
// Gap this closes (measured on origin/main 8d11a549, server/winkit):
// retentionPolicy/subprocessor/consentRegistry/ageGate/dataSubject/
// legalHold/dpa = 0 files each; compliance = 2 incidental hits,
// erasure = 5 (metrics-retention docs/code only). No DSR lifecycle,
// retention registry, consent registry, subprocessor/DPA tracking,
// or readiness scoring existed.
//
// Design: deterministic, in-memory, injected clock, account-isolated.
// Subject/account ids stored only as sha256 hashes; secret-shaped
// input refused. Honest UNCERTAIN everywhere evidence is missing: a
// DSR is fulfilled only when every registered store confirms, an
// unknown data class never expires by guess, consent defaults to
// denied, gates deny by default, readiness counts registered
// unexpired evidence only (missing/expired = UNCERTAIN, never pass).
// Snapshot integrity is HMAC-keyed with re-validation on restore.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam); no network, no store adapters — callers
// report per-store outcomes and this core judges completeness, it
// cannot itself delete or export anything. SLA windows are defaults
// (GDPR 30d / CCPA-style opt-out 15d), not legal advice. Caller-auth
// contract: accountId/subjectId must come from an authenticated
// session, never request bodies. Bounds on every axis; overflow
// fails closed.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const DAY = 86400000;
export const COMPLIANCE_LIMITS = Object.freeze({
  maxRequests: 50000,
  maxStoresPerAccount: 200,
  maxPoliciesPerAccount: 200,
  maxHolds: 50000,
  maxPurposesPerAccount: 200,
  maxConsents: 200000,
  maxSubprocessorsPerAccount: 500,
  maxGateRulesPerAccount: 500,
  maxEvidencePerAccount: 500,
  maxSweepRecords: 10000,
  maxAuditEntries: 100000,
  maxIdempotencyEntries: 10000,
  maxTtlMs: 10 * 365 * DAY,
  slaMs: Object.freeze({
    access: 30 * DAY, export: 30 * DAY, erasure: 30 * DAY,
    rectification: 30 * DAY, opt_out: 15 * DAY,
  }),
});
export const CHECKLIST = Object.freeze([
  "dsr_process", "retention_policy", "consent_registry",
  "subprocessor_dpa", "age_region_gate", "audit_log",
  "breach_notice", "data_minimization",
]);

const REQUEST_TYPES = new Set(Object.keys(COMPLIANCE_LIMITS.slaMs));
const LEGAL_BASES = new Set(["consent", "contract", "legal_obligation", "legitimate_interest", "vital_interest", "public_task"]);
const STORE_OUTCOMES = new Set(["confirmed", "not_found", "failed", "unknown"]);
const DPA_STATUSES = new Set(["signed", "pending", "missing"]);
const SECRET_RE = /(sk-[a-z0-9-]{16,}|ghp_[a-z0-9]{20,}|-----BEGIN|api[_-]?key\s*[:=])/i;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const isStr = (v, max = 200) => typeof v === "string" && v.length > 0 && v.length <= max;
const slug = (v) => isStr(v, 80) && /^[a-z0-9][a-z0-9._-]*$/i.test(v) && !SECRET_RE.test(v);

export function createComplianceService({ now = Date.now, hmacKey } = {}) {
  if (!isStr(hmacKey, 500)) throw new Error("hmacKey required");
  let stores = new Map(), requests = new Map(), policies = new Map();
  let holds = new Map(), purposes = new Map(), consents = new Map();
  let subprocessors = new Map(), gateRules = new Map(), evidence = new Map();
  let audit = [], idem = new Map();
  let seq = 0, denied = 0;
  const key = (accountId, id) => `${sha(accountId)}:${id}`;
  const subjKey = (accountId, subjectId, extra = "") => `${sha(accountId)}:${sha(subjectId)}${extra}`;

  function log(accountId, action, target, outcome) {
    const prev = audit.length ? audit[audit.length - 1].hash : "0".repeat(64);
    const entry = { seq: ++seq, at: now(), account: accountId ? sha(accountId) : null, action, target: target ?? null, outcome, prev };
    entry.hash = sha(JSON.stringify(entry));
    audit.push(entry);
    if (audit.length > COMPLIANCE_LIMITS.maxAuditEntries) audit.splice(0, audit.length - COMPLIANCE_LIMITS.maxAuditEntries);
    return entry;
  }
  const fail = (error) => { denied++; return { ok: false, error }; };
  const countFor = (map, accountId) => {
    const p = `${sha(accountId)}:`; let n = 0;
    for (const k of map.keys()) if (k.startsWith(p)) n++;
    return n;
  };
  const activeHolds = (accountId, subjectId, dataClass) => [...holds.values()].filter((h) =>
    h.account === sha(accountId) && !h.released &&
    (subjectId === undefined || h.subject === sha(subjectId)) &&
    (dataClass === undefined || h.dataClass === dataClass));

  return {
    registerStore({ accountId, storeId, dataClasses } = {}) {
      if (!slug(accountId) || !slug(storeId) || !Array.isArray(dataClasses) ||
          dataClasses.length === 0 || dataClasses.length > 50 || !dataClasses.every(slug))
        return fail("invalid_store");
      const k = key(accountId, storeId);
      if (!stores.has(k) && countFor(stores, accountId) >= COMPLIANCE_LIMITS.maxStoresPerAccount) return fail("capacity");
      stores.set(k, { account: sha(accountId), storeId, dataClasses: [...dataClasses] });
      log(accountId, "store.register", sha(storeId), "allowed");
      return { ok: true };
    },

    openRequest({ accountId, subjectId, type, idempotencyKey } = {}) {
      if (idempotencyKey && idem.has(sha(idempotencyKey))) return { ...idem.get(sha(idempotencyKey)), replayed: true };
      if (!slug(accountId) || !slug(subjectId) || !REQUEST_TYPES.has(type)) return fail("invalid_request");
      if (requests.size >= COMPLIANCE_LIMITS.maxRequests) return fail("capacity");
      const requestId = sha(`${accountId}:${subjectId}:${type}:${now()}:${seq}`).slice(0, 32);
      const deadline = now() + COMPLIANCE_LIMITS.slaMs[type];
      requests.set(requestId, {
        account: sha(accountId), subject: sha(subjectId), type, status: "received",
        openedAt: now(), deadline, identityMethod: null, storeResults: {},
      });
      log(accountId, `dsr.open.${type}`, sha(subjectId), "allowed");
      const result = { ok: true, requestId, deadline, status: "received" };
      if (idempotencyKey && idem.size < COMPLIANCE_LIMITS.maxIdempotencyEntries) idem.set(sha(idempotencyKey), result);
      return result;
    },
    verifyIdentity({ accountId, requestId, method } = {}) {
      const r = requests.get(requestId);
      if (!r || r.account !== sha(accountId || "") || r.status !== "received" || !slug(method)) return fail("invalid_transition");
      r.status = "identity_verified"; r.identityMethod = method;
      log(accountId, "dsr.identity_verified", requestId, "allowed");
      return { ok: true, status: r.status };
    },
    startRequest({ accountId, requestId } = {}) {
      const r = requests.get(requestId);
      if (!r || r.account !== sha(accountId || "") || r.status !== "identity_verified") return fail("invalid_transition");
      r.status = "in_progress";
      log(accountId, "dsr.start", requestId, "allowed");
      return { ok: true, status: r.status };
    },
    recordStoreResult({ accountId, requestId, storeId, outcome } = {}) {
      const r = requests.get(requestId);
      if (!r || r.account !== sha(accountId || "") || !STORE_OUTCOMES.has(outcome) ||
          !stores.has(key(accountId, storeId || ""))) return fail("invalid_store_result");
      if (!["in_progress", "uncertain"].includes(r.status)) return fail("invalid_transition");
      r.storeResults[storeId] = outcome;
      log(accountId, "dsr.store_result", requestId, outcome);
      return { ok: true };
    },
    completeRequest({ accountId, requestId } = {}) {
      const r = requests.get(requestId);
      if (!r || r.account !== sha(accountId || "")) return fail("unknown_request");
      if (!["in_progress", "uncertain"].includes(r.status)) return fail("invalid_transition");
      const accountStores = [...stores.values()].filter((s) => s.account === sha(accountId));
      const missing = accountStores.filter((s) => !(s.storeId in r.storeResults)).map((s) => s.storeId);
      const bad = Object.entries(r.storeResults).filter(([, o]) => o === "unknown" || o === "failed").map(([s]) => s);
      if (accountStores.length === 0 || missing.length || bad.length) {
        r.status = "uncertain";
        log(accountId, "dsr.complete", requestId, "uncertain");
        return { ok: true, status: "uncertain", verdict: "UNCERTAIN", missing, unconfirmed: bad };
      }
      if (r.type === "erasure") {
        const held = [...holds.values()].filter((h) => h.account === sha(accountId) && h.subject === r.subject && !h.released);
        if (held.length) {
          r.status = "partially_fulfilled";
          log(accountId, "dsr.complete", requestId, "partially_fulfilled");
          return { ok: true, status: r.status, reason: `legal_hold:${held.map((h) => h.dataClass).join(",")}` };
        }
      }
      r.status = "fulfilled"; r.completedAt = now();
      log(accountId, "dsr.complete", requestId, "fulfilled");
      return { ok: true, status: "fulfilled", late: now() > r.deadline };
    },
    requestStatus({ accountId, requestId } = {}) {
      const r = requests.get(requestId);
      if (!r || r.account !== sha(accountId || "")) return fail("unknown_request");
      return { ok: true, type: r.type, status: r.status, deadline: r.deadline, overdue: now() > r.deadline && !["fulfilled", "partially_fulfilled"].includes(r.status) };
    },
    overdueRequests({ accountId } = {}) {
      if (!slug(accountId)) return fail("invalid_account");
      const overdue = [...requests.entries()]
        .filter(([, r]) => r.account === sha(accountId) && now() > r.deadline && !["fulfilled", "partially_fulfilled"].includes(r.status))
        .map(([requestId, r]) => ({ requestId, type: r.type, status: r.status, deadline: r.deadline }));
      return { ok: true, overdue };
    },

    defineRetentionPolicy({ accountId, dataClass, ttlMs, legalBasis } = {}) {
      if (!slug(accountId) || !slug(dataClass) || !LEGAL_BASES.has(legalBasis) ||
          !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > COMPLIANCE_LIMITS.maxTtlMs)
        return fail("invalid_policy");
      const k = key(accountId, dataClass);
      if (!policies.has(k) && countFor(policies, accountId) >= COMPLIANCE_LIMITS.maxPoliciesPerAccount) return fail("capacity");
      policies.set(k, { account: sha(accountId), dataClass, ttlMs, legalBasis });
      log(accountId, "retention.define", sha(dataClass), "allowed");
      return { ok: true };
    },
    placeLegalHold({ accountId, subjectId, dataClass, reason } = {}) {
      if (!slug(accountId) || !slug(subjectId) || !slug(dataClass) || !slug(reason)) return fail("invalid_hold");
      if (holds.size >= COMPLIANCE_LIMITS.maxHolds) return fail("capacity");
      const holdId = sha(`${accountId}:${subjectId}:${dataClass}:${now()}:${seq}`).slice(0, 32);
      holds.set(holdId, { account: sha(accountId), subject: sha(subjectId), dataClass, reason, released: false, placedAt: now() });
      log(accountId, "legal_hold.place", sha(subjectId), "allowed");
      return { ok: true, holdId };
    },
    releaseLegalHold({ accountId, holdId } = {}) {
      const h = holds.get(holdId);
      if (!h || h.account !== sha(accountId || "") || h.released) return fail("unknown_hold");
      h.released = true; h.releasedAt = now();
      log(accountId, "legal_hold.release", holdId, "allowed");
      return { ok: true };
    },
    retentionSweepPlan({ accountId, records } = {}) {
      if (!slug(accountId) || !Array.isArray(records)) return fail("invalid_records");
      if (records.length > COMPLIANCE_LIMITS.maxSweepRecords) return fail("too_many_records");
      const expire = [], held = [], uncertain = [], keep = [];
      for (const rec of records) {
        if (!rec || !slug(rec.recordId) || !slug(rec.dataClass) || !slug(rec.subjectId) || !Number.isFinite(rec.createdAt)) {
          uncertain.push(rec && slug(rec.recordId) ? rec.recordId : "invalid_record");
          continue;
        }
        const policy = policies.get(key(accountId, rec.dataClass));
        if (!policy) { uncertain.push(rec.recordId); continue; }
        if (now() - rec.createdAt < policy.ttlMs) { keep.push(rec.recordId); continue; }
        const hold = activeHolds(accountId, rec.subjectId, rec.dataClass)[0];
        if (hold) held.push({ recordId: rec.recordId, reason: `legal_hold:${hold.reason}` });
        else expire.push(rec.recordId);
      }
      log(accountId, "retention.sweep_plan", null, `expire:${expire.length},held:${held.length},uncertain:${uncertain.length}`);
      return { ok: true, expire, held, uncertain, keep };
    },

    definePurpose({ accountId, purpose, version } = {}) {
      if (!slug(accountId) || !slug(purpose) || !Number.isInteger(version) || version <= 0) return fail("invalid_purpose");
      const k = key(accountId, purpose);
      const prev = purposes.get(k);
      if (prev && version < prev.version) return fail("version_regression");
      if (!prev && countFor(purposes, accountId) >= COMPLIANCE_LIMITS.maxPurposesPerAccount) return fail("capacity");
      purposes.set(k, { account: sha(accountId), purpose, version });
      log(accountId, "consent.purpose_define", sha(purpose), "allowed");
      return { ok: true };
    },
    recordConsent({ accountId, subjectId, purpose, version, granted, defaulted } = {}) {
      // No dark patterns: a pre-ticked/defaulted "consent" is refused outright.
      if (defaulted === true) return fail("defaulted_consent_refused");
      const p = purposes.get(key(accountId || "", purpose || ""));
      if (!slug(accountId) || !slug(subjectId) || !p || version !== p.version || typeof granted !== "boolean")
        return fail("invalid_consent");
      if (consents.size >= COMPLIANCE_LIMITS.maxConsents) return fail("capacity");
      consents.set(subjKey(accountId, subjectId, `:${purpose}`),
        { account: sha(accountId), subject: sha(subjectId), purpose, version, granted, at: now(), withdrawn: false });
      log(accountId, granted ? "consent.grant" : "consent.deny", sha(subjectId), "allowed");
      return { ok: true };
    },
    withdrawConsent({ accountId, subjectId, purpose } = {}) {
      const c = consents.get(subjKey(accountId || "", subjectId || "", `:${purpose}`));
      if (!c) return fail("unknown_consent");
      c.granted = false; c.withdrawn = true; c.at = now();
      log(accountId, "consent.withdraw", sha(subjectId), "allowed");
      return { ok: true };
    },
    checkConsent({ accountId, subjectId, purpose } = {}) {
      const p = purposes.get(key(accountId || "", purpose || ""));
      if (!p) return { ok: true, granted: false, verdict: "UNCERTAIN" };
      const c = consents.get(subjKey(accountId, subjectId || "", `:${purpose}`));
      if (!c) return { ok: true, granted: false, verdict: "no_record" };
      return { ok: true, granted: c.granted && !c.withdrawn && c.version === p.version, version: c.version };
    },

    registerSubprocessor({ accountId, name, purpose, region, dpaStatus, noticeDays = 30 } = {}) {
      if (!slug(accountId) || !slug(name) || !slug(purpose) || !slug(region) ||
          !DPA_STATUSES.has(dpaStatus) || !Number.isFinite(noticeDays) || noticeDays < 0 || noticeDays > 365)
        return fail("invalid_subprocessor");
      const k = key(accountId, name);
      if (!subprocessors.has(k) && countFor(subprocessors, accountId) >= COMPLIANCE_LIMITS.maxSubprocessorsPerAccount) return fail("capacity");
      subprocessors.set(k, { account: sha(accountId), name, purpose, region, dpaStatus, noticeDays, pending: null });
      log(accountId, "subprocessor.register", sha(name), dpaStatus);
      return { ok: true };
    },
    updateSubprocessor({ accountId, name, region, purpose, dpaStatus } = {}) {
      const sp = subprocessors.get(key(accountId || "", name || ""));
      if (!sp) return fail("unknown_subprocessor");
      if (region !== undefined && !slug(region)) return fail("invalid_region");
      if (purpose !== undefined && !slug(purpose)) return fail("invalid_purpose");
      if (dpaStatus !== undefined && !DPA_STATUSES.has(dpaStatus)) return fail("invalid_dpa_status");
      const effectiveAt = now() + sp.noticeDays * DAY;
      sp.pending = { region: region ?? sp.region, purpose: purpose ?? sp.purpose, dpaStatus: dpaStatus ?? sp.dpaStatus, effectiveAt };
      log(accountId, "subprocessor.change_notice", sha(name), "allowed");
      return { ok: true, effectiveAt };
    },
    listSubprocessors({ accountId } = {}) {
      if (!slug(accountId)) return fail("invalid_account");
      const list = [...subprocessors.values()].filter((s) => s.account === sha(accountId)).map((s) => {
        if (s.pending && now() >= s.pending.effectiveAt) {
          Object.assign(s, { region: s.pending.region, purpose: s.pending.purpose, dpaStatus: s.pending.dpaStatus, pending: null });
        }
        return { name: s.name, purpose: s.purpose, region: s.region, dpaStatus: s.dpaStatus, noticeDays: s.noticeDays };
      });
      return { ok: true, subprocessors: list };
    },
    pendingSubprocessorChanges({ accountId } = {}) {
      if (!slug(accountId)) return fail("invalid_account");
      const changes = [...subprocessors.values()]
        .filter((s) => s.account === sha(accountId) && s.pending && now() < s.pending.effectiveAt)
        .map((s) => ({ name: s.name, ...s.pending }));
      return { ok: true, changes };
    },

    defineGateRule({ accountId, region, minAge, allowed } = {}) {
      if (!slug(accountId) || !slug(region) || !Number.isFinite(minAge) || minAge < 0 || minAge > 120 ||
          typeof allowed !== "boolean") return fail("invalid_gate_rule");
      const k = key(accountId, region);
      if (!gateRules.has(k) && countFor(gateRules, accountId) >= COMPLIANCE_LIMITS.maxGateRulesPerAccount) return fail("capacity");
      gateRules.set(k, { account: sha(accountId), region, minAge, allowed });
      log(accountId, "gate.define", sha(region), "allowed");
      return { ok: true };
    },
    evaluateGate({ accountId, region, ageYears } = {}) {
      const rule = gateRules.get(key(accountId || "", region || ""));
      if (!rule) return { ok: true, allowed: false, verdict: "UNCERTAIN", reason: "no_rule_for_region" };
      if (!rule.allowed) return { ok: true, allowed: false, reason: "region_blocked" };
      if (!Number.isFinite(ageYears)) return { ok: true, allowed: false, verdict: "UNCERTAIN", reason: "age_unknown" };
      if (ageYears < rule.minAge) return { ok: true, allowed: false, reason: "under_min_age" };
      return { ok: true, allowed: true };
    },

    registerEvidence({ accountId, control, status, evidenceRef, expiresAt } = {}) {
      if (!slug(accountId) || !CHECKLIST.includes(control) || !["pass", "fail"].includes(status) ||
          !slug(evidenceRef) || (expiresAt !== undefined && !Number.isFinite(expiresAt)))
        return fail("invalid_evidence");
      const k = key(accountId, control);
      if (!evidence.has(k) && countFor(evidence, accountId) >= COMPLIANCE_LIMITS.maxEvidencePerAccount) return fail("capacity");
      evidence.set(k, { account: sha(accountId), control, status, evidenceRef, expiresAt: expiresAt ?? null, at: now() });
      log(accountId, "evidence.register", sha(control), status);
      return { ok: true };
    },
    readiness({ accountId } = {}) {
      if (!slug(accountId)) return fail("invalid_account");
      const items = CHECKLIST.map((control) => {
        const e = evidence.get(key(accountId, control));
        if (!e) return { control, status: "UNCERTAIN", reason: "no_evidence" };
        if (e.expiresAt !== null && now() >= e.expiresAt) return { control, status: "UNCERTAIN", reason: "evidence_expired" };
        return { control, status: e.status, evidenceRef: e.evidenceRef };
      });
      const passed = items.filter((i) => i.status === "pass").length;
      return { ok: true, score: passed / CHECKLIST.length, passed, total: CHECKLIST.length, items };
    },

    auditLog() { return audit.map((a) => ({ ...a })); },
    verifyAudit() {
      let prev = "0".repeat(64);
      for (const e of audit) {
        if (e.prev !== prev) return { ok: false, atSeq: e.seq };
        const { hash, ...rest } = e;
        if (sha(JSON.stringify(rest)) !== hash) return { ok: false, atSeq: e.seq };
        prev = hash;
      }
      return { ok: true, entries: audit.length };
    },
    metrics() {
      return {
        stores: stores.size, requests: requests.size, policies: policies.size,
        holds: [...holds.values()].filter((h) => !h.released).length,
        purposes: purposes.size, consents: consents.size,
        subprocessors: subprocessors.size, gateRules: gateRules.size,
        evidence: evidence.size, denied, auditEntries: audit.length,
      };
    },
    snapshot() {
      const state = {
        stores: [...stores.entries()], requests: [...requests.entries()],
        policies: [...policies.entries()], holds: [...holds.entries()],
        purposes: [...purposes.entries()], consents: [...consents.entries()],
        subprocessors: [...subprocessors.entries()], gateRules: [...gateRules.entries()],
        evidence: [...evidence.entries()], audit, seq, denied,
      };
      const mac = createHmac("sha256", hmacKey).update(JSON.stringify(state)).digest("hex");
      return { v: 1, state, mac };
    },
    restore(snap) {
      if (!snap || snap.v !== 1 || !snap.state || !isStr(snap.mac, 100)) return fail("invalid_snapshot");
      const expect = createHmac("sha256", hmacKey).update(JSON.stringify(snap.state)).digest("hex");
      const a = Buffer.from(expect), b = Buffer.from(snap.mac);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return fail("mac_mismatch");
      const s = snap.state;
      for (const k of ["stores", "requests", "policies", "holds", "purposes", "consents", "subprocessors", "gateRules", "evidence", "audit"])
        if (!Array.isArray(s[k])) return fail("invalid_state");
      stores = new Map(s.stores); requests = new Map(s.requests); policies = new Map(s.policies);
      holds = new Map(s.holds); purposes = new Map(s.purposes); consents = new Map(s.consents);
      subprocessors = new Map(s.subprocessors); gateRules = new Map(s.gateRules);
      evidence = new Map(s.evidence); audit = s.audit; seq = s.seq; denied = s.denied;
      idem = new Map();
      return { ok: true };
    },
  };
}
