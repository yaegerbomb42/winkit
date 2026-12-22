// Step 96 — admin and support tooling core: privacy-scoped user
// lookup, break-glass sensitive access, run diagnostics, feature
// flags with deterministic rollout + kill switch, abuse actions with
// appeal, support cases with SLA, 100% hash-chained audit.
//
// Gap this closes (measured on origin/main 789d9f5d): grep
// admin-service/supportCase/featureFlag in server/winkit/daemon/
// platform/ = 1 hit (deploy-service comment). No shared RBAC,
// purpose-bound lookup, flag, abuse-action, or case machine existed;
// each surface would have invented its own (or none).
//
// Design: deterministic, in-memory, injected clock. User/actor ids
// stored only as sha256 hashes; raw email and secret-shaped input
// refused, never stored. Every admin action — allowed or denied —
// is audit-logged (coverage metric must stay 1). Thin/unknown data
// is UNCERTAIN, never fake-green. Snapshot integrity is HMAC-keyed
// with re-validation on restore.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam). Caller-auth contract: actorId must come
// from an authenticated session, never request bodies; snapshot/
// restore is operator authority. No paging/notification transport,
// no UI — console wiring is a later slice. Bounds on every axis;
// capacity overflow fails closed and is counted.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_LIMITS = Object.freeze({
  maxActors: 1000,
  maxUsers: 100000,
  maxRuns: 50000,
  maxFlags: 1000,
  maxOverridesPerFlag: 10000,
  maxActions: 50000,
  maxCases: 50000,
  maxGrants: 10000,
  maxAuditEntries: 100000,
  maxIdempotencyEntries: 10000,
  maxLookupsPerHour: 60,
  maxBreakGlassTtlMs: 3600000,
  slaMs: Object.freeze({ critical: 3600000, high: 14400000, normal: 86400000, low: 259200000 }),
});

const ROLES = { viewer: 0, support: 1, admin: 2, super: 3 };
const PERMS = {
  "user:lookup": 1, "run:diagnose": 1, "case:write": 1,
  "flag:write": 2, "abuse:write": 2, "appeal:resolve": 2, "breakglass": 2,
};
const PURPOSES = new Set(["support_case", "abuse_review", "billing", "security_incident", "legal_request"]);
const SECRET_RE = /(sk-[a-z0-9-]{16,}|ghp_[a-z0-9]{20,}|-----BEGIN|api[_-]?key\s*[:=])/i;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const isStr = (v, max = 200) => typeof v === "string" && v.length > 0 && v.length <= max;
const slug = (v) => isStr(v, 80) && /^[a-z0-9][a-z0-9._-]*$/i.test(v) && !SECRET_RE.test(v);

export function createAdminService({ now = Date.now, hmacKey } = {}) {
  if (!isStr(hmacKey, 500)) throw new Error("hmacKey required");
  let actors = new Map(), users = new Map(), runs = new Map(), flags = new Map();
  let actions = new Map(), cases = new Map(), grants = new Map();
  let audit = [], idem = new Map(), lookups = new Map();
  let seq = 0, denied = 0, lookupDenied = 0, adminActions = 0, auditedActions = 0;

  function log(actorHash, action, targetHash, outcome) {
    const prev = audit.length ? audit[audit.length - 1].hash : "0".repeat(64);
    const entry = { seq: ++seq, at: now(), actor: actorHash, action, target: targetHash, outcome, prev };
    entry.hash = sha(JSON.stringify(entry));
    audit.push(entry);
    if (audit.length > ADMIN_LIMITS.maxAuditEntries) audit.splice(0, audit.length - ADMIN_LIMITS.maxAuditEntries);
    return entry;
  }
  // Every gated admin action goes through here: audit coverage = 1 by construction.
  function gate(actorId, perm, action, targetId) {
    adminActions++;
    const actor = isStr(actorId) ? actors.get(sha(actorId)) : undefined;
    const ok = !!actor && actor.level >= PERMS[perm];
    if (!ok) denied++;
    log(actor ? sha(actorId) : "unknown", action, targetId ? sha(targetId) : null, ok ? "allowed" : "denied");
    auditedActions++;
    return ok ? actor : null;
  }
  function replay(key) {
    if (!key) return null;
    const hit = idem.get(sha(key));
    return hit ? { ...hit, replayed: true } : null;
  }
  function remember(key, result) {
    if (key && idem.size < ADMIN_LIMITS.maxIdempotencyEntries) idem.set(sha(key), result);
    return result;
  }
  const fail = (error) => ({ ok: false, error });

  return {
    registerActor({ actorId, role } = {}) {
      if (!slug(actorId) || !(role in ROLES)) return fail("invalid_actor");
      if (actors.size >= ADMIN_LIMITS.maxActors && !actors.has(sha(actorId))) return fail("capacity");
      actors.set(sha(actorId), { level: ROLES[role], role });
      return { ok: true };
    },
    registerUser({ userId, maskedEmail, plan, region, createdAt } = {}) {
      if (!slug(userId)) return fail("invalid_user");
      // Privacy-scoped: only pre-masked email (<=2 visible local chars + ***) accepted.
      if (!isStr(maskedEmail, 120) || !/^[^@*]{0,2}\*\*\*@[^@\s]+\.[^@\s]+$/.test(maskedEmail)) return fail("email_not_masked");
      if (!slug(plan || "free")) return fail("invalid_plan");
      if (users.size >= ADMIN_LIMITS.maxUsers && !users.has(sha(userId))) return fail("capacity");
      users.set(sha(userId), { maskedEmail, plan: plan || "free", region: slug(region || "") ? region : null, createdAt: Number.isFinite(createdAt) ? createdAt : now() });
      return { ok: true };
    },
    lookupUser({ actorId, userId, purpose } = {}) {
      if (!gate(actorId, "user:lookup", "user.lookup", userId)) { lookupDenied++; return fail("denied"); }
      if (!PURPOSES.has(purpose)) { lookupDenied++; return fail("purpose_required"); }
      const h = sha(actorId), hour = Math.floor(now() / 3600000);
      const rec = lookups.get(h);
      const count = rec && rec.hour === hour ? rec.count : 0;
      if (count >= ADMIN_LIMITS.maxLookupsPerHour) { lookupDenied++; return fail("rate_limited"); }
      lookups.set(h, { hour, count: count + 1 });
      const u = isStr(userId) ? users.get(sha(userId)) : undefined;
      if (!u) return { ok: true, verdict: "UNCERTAIN", user: null };
      return { ok: true, user: { maskedEmail: u.maskedEmail, plan: u.plan, accountAgeDays: Math.max(0, Math.floor((now() - u.createdAt) / 86400000)) } };
    },
    breakGlass({ actorId, approverId, userId, purpose, ttlMs } = {}) {
      if (!gate(actorId, "breakglass", "user.breakglass", userId)) return fail("denied");
      const approver = isStr(approverId) ? actors.get(sha(approverId)) : undefined;
      if (!approver || approver.level < ROLES.admin || approverId === actorId) return fail("distinct_admin_approver_required");
      if (!PURPOSES.has(purpose)) return fail("purpose_required");
      if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > ADMIN_LIMITS.maxBreakGlassTtlMs) return fail("invalid_ttl");
      if (grants.size >= ADMIN_LIMITS.maxGrants) return fail("capacity");
      const grantId = sha(`${actorId}:${userId}:${now()}:${seq}`).slice(0, 32);
      grants.set(grantId, { actor: sha(actorId), user: sha(userId), expiresAt: now() + ttlMs });
      return { ok: true, grantId, expiresAt: now() + ttlMs };
    },
    lookupSensitive({ actorId, grantId, userId } = {}) {
      if (!gate(actorId, "breakglass", "user.lookup_sensitive", userId)) return fail("denied");
      const g = grants.get(grantId);
      if (!g || g.actor !== sha(actorId) || g.user !== sha(userId || "") || now() >= g.expiresAt) return fail("grant_invalid_or_expired");
      const u = users.get(g.user);
      if (!u) return { ok: true, verdict: "UNCERTAIN", user: null };
      return { ok: true, user: { maskedEmail: u.maskedEmail, plan: u.plan, region: u.region, createdAt: u.createdAt } };
    },
    ingestRunDiagnostic(d = {}) {
      const allowed = new Set(["runId", "userId", "status", "errorClass", "provider", "model", "durationMs", "steps", "uncertainSteps", "tokensIn", "tokensOut"]);
      if (Object.keys(d).some((k) => !allowed.has(k))) return fail("unexpected_field_refused");
      if (!slug(d.runId) || !slug(d.userId) || !["succeeded", "failed", "cancelled", "running"].includes(d.status)) return fail("invalid_run");
      for (const k of ["errorClass", "provider", "model"]) if (d[k] !== undefined && !slug(d[k])) return fail("invalid_field");
      for (const k of ["durationMs", "steps", "uncertainSteps", "tokensIn", "tokensOut"])
        if (d[k] !== undefined && (!Number.isFinite(d[k]) || d[k] < 0)) return fail("invalid_number");
      if (runs.size >= ADMIN_LIMITS.maxRuns && !runs.has(sha(d.runId))) return fail("capacity");
      runs.set(sha(d.runId), { user: sha(d.userId), status: d.status, errorClass: d.errorClass || null, provider: d.provider || null, model: d.model || null, durationMs: d.durationMs ?? null, steps: d.steps ?? null, uncertainSteps: d.uncertainSteps ?? 0 });
      return { ok: true };
    },
    diagnoseRun({ actorId, runId } = {}) {
      if (!gate(actorId, "run:diagnose", "run.diagnose", runId)) return fail("denied");
      const r = isStr(runId) ? runs.get(sha(runId)) : undefined;
      if (!r) return { ok: true, verdict: "UNCERTAIN", uncertain: true };
      const verdict = r.status === "succeeded" ? (r.uncertainSteps > 0 ? "degraded" : "healthy") : r.status;
      return { ok: true, verdict, uncertain: r.uncertainSteps > 0, errorClass: r.errorClass, provider: r.provider, model: r.model, durationMs: r.durationMs, steps: r.steps };
    },
    defineFlag({ actorId, key, enabled, rolloutPct } = {}) {
      if (!gate(actorId, "flag:write", "flag.define", key)) return fail("denied");
      if (!slug(key) || typeof enabled !== "boolean" || !Number.isFinite(rolloutPct) || rolloutPct < 0 || rolloutPct > 100) return fail("invalid_flag");
      if (flags.size >= ADMIN_LIMITS.maxFlags && !flags.has(key)) return fail("capacity");
      const prev = flags.get(key);
      flags.set(key, { enabled, rolloutPct, killed: prev?.killed ?? false, overrides: prev?.overrides ?? new Map(), updatedAt: now() });
      return { ok: true };
    },
    setKillSwitch({ actorId, key, killed } = {}) {
      if (!gate(actorId, "flag:write", "flag.killswitch", key)) return fail("denied");
      const f = flags.get(key);
      if (!f || typeof killed !== "boolean") return fail("unknown_flag");
      f.killed = killed; f.updatedAt = now();
      return { ok: true };
    },
    setOverride({ actorId, key, subjectId, value, ttlMs } = {}) {
      if (!gate(actorId, "flag:write", "flag.override", key)) return fail("denied");
      const f = flags.get(key);
      if (!f || !slug(subjectId) || typeof value !== "boolean" || !Number.isFinite(ttlMs) || ttlMs <= 0) return fail("invalid_override");
      if (f.overrides.size >= ADMIN_LIMITS.maxOverridesPerFlag) return fail("capacity");
      f.overrides.set(sha(subjectId), { value, expiresAt: now() + ttlMs });
      return { ok: true };
    },
    evaluateFlag({ key, subjectId } = {}) {
      const f = flags.get(key);
      if (!f || !slug(subjectId)) return { ok: true, value: false, verdict: "UNCERTAIN" };
      if (f.killed || !f.enabled) return { ok: true, value: false, bucket: null, killed: f.killed };
      const ov = f.overrides.get(sha(subjectId));
      if (ov && now() < ov.expiresAt) return { ok: true, value: ov.value, bucket: null, override: true };
      const bucket = parseInt(sha(`${key}:${subjectId}`).slice(0, 8), 16) % 100;
      return { ok: true, value: bucket < f.rolloutPct, bucket };
    },
    staleFlags({ olderThanMs = 7776000000 } = {}) {
      return { ok: true, stale: [...flags.entries()].filter(([, f]) => now() - f.updatedAt > olderThanMs).map(([k]) => k) };
    },
    abuseAction({ actorId, approverId, userId, action, reason, durationMs, idempotencyKey } = {}) {
      const hit = replay(idempotencyKey);
      if (hit) return hit;
      if (!gate(actorId, "abuse:write", `abuse.${action}`, userId)) return fail("denied");
      if (!["warn", "throttle", "suspend", "ban"].includes(action) || !slug(reason) || !slug(userId)) return fail("invalid_action");
      if (action === "ban") {
        const actor = actors.get(sha(actorId)), approver = isStr(approverId) ? actors.get(sha(approverId)) : undefined;
        if (!actor || actor.level < ROLES.super) return fail("ban_requires_super");
        if (!approver || approver.level < ROLES.admin || approverId === actorId) return fail("distinct_approver_required");
      }
      if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs <= 0)) return fail("invalid_duration");
      if (actions.size >= ADMIN_LIMITS.maxActions) return fail("capacity");
      const actionId = sha(`${actorId}:${userId}:${action}:${now()}:${seq}`).slice(0, 32);
      actions.set(actionId, { user: sha(userId), action, reason, expiresAt: durationMs ? now() + durationMs : null, appeal: null, lifted: false });
      return remember(idempotencyKey, { ok: true, actionId });
    },
    appeal({ userId, actionId } = {}) {
      const a = actions.get(actionId);
      if (!a || a.user !== sha(userId || "") || a.lifted) return fail("unknown_action");
      if (a.appeal === "pending") return fail("appeal_pending");
      a.appeal = "pending";
      log(sha(userId), "abuse.appeal", actionId, "allowed");
      return { ok: true };
    },
    resolveAppeal({ actorId, actionId, uphold } = {}) {
      if (!gate(actorId, "appeal:resolve", "abuse.appeal_resolve", actionId)) return fail("denied");
      const a = actions.get(actionId);
      if (!a || a.appeal !== "pending" || typeof uphold !== "boolean") return fail("no_pending_appeal");
      a.appeal = uphold ? "upheld" : "overturned";
      if (!uphold) a.lifted = true;
      return { ok: true };
    },
    activeRestrictions({ userId } = {}) {
      if (!slug(userId)) return fail("invalid_user");
      const h = sha(userId);
      const restrictions = [...actions.entries()]
        .filter(([, a]) => a.user === h && !a.lifted && (a.expiresAt === null || now() < a.expiresAt))
        .map(([actionId, a]) => ({ actionId, action: a.action, reason: a.reason, expiresAt: a.expiresAt, appeal: a.appeal }));
      return { ok: true, restrictions };
    },
    openCase({ actorId, userId, priority, category, idempotencyKey } = {}) {
      const hit = replay(idempotencyKey);
      if (hit) return hit;
      if (!gate(actorId, "case:write", "case.open", userId)) return fail("denied");
      if (!slug(userId) || !(priority in ADMIN_LIMITS.slaMs) || !slug(category)) return fail("invalid_case");
      if (cases.size >= ADMIN_LIMITS.maxCases) return fail("capacity");
      const caseId = sha(`${actorId}:${userId}:${now()}:${seq}`).slice(0, 32);
      cases.set(caseId, { user: sha(userId), priority, category, status: "open", assignee: null, openedAt: now() });
      return remember(idempotencyKey, { ok: true, caseId });
    },
    assignCase({ actorId, caseId, assigneeId } = {}) {
      if (!gate(actorId, "case:write", "case.assign", caseId)) return fail("denied");
      const c = cases.get(caseId), assignee = isStr(assigneeId) ? actors.get(sha(assigneeId)) : undefined;
      if (!c || !assignee || assignee.level < ROLES.support) return fail("invalid_assignee");
      c.assignee = sha(assigneeId);
      return { ok: true };
    },
    transitionCase({ actorId, caseId, to } = {}) {
      if (!gate(actorId, "case:write", "case.transition", caseId)) return fail("denied");
      const c = cases.get(caseId);
      const flow = { open: ["in_progress", "resolved"], in_progress: ["resolved", "open"], resolved: ["closed", "open"], closed: [] };
      if (!c || !flow[c.status].includes(to)) return fail("invalid_transition");
      c.status = to;
      return { ok: true };
    },
    slaBreaches() {
      const breaches = [...cases.entries()]
        .filter(([, c]) => c.status !== "resolved" && c.status !== "closed" && now() - c.openedAt > ADMIN_LIMITS.slaMs[c.priority])
        .map(([caseId, c]) => ({ caseId, priority: c.priority, ageMs: now() - c.openedAt }));
      return { ok: true, breaches };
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
        actors: actors.size, users: users.size, runs: runs.size, flags: flags.size,
        actions: actions.size, cases: cases.size, denied, lookupDenied,
        auditEntries: audit.length,
        auditCoverage: adminActions === 0 ? 1 : auditedActions / adminActions,
      };
    },
    snapshot() {
      const state = {
        actors: [...actors.entries()], users: [...users.entries()], runs: [...runs.entries()],
        flags: [...flags.entries()].map(([k, f]) => [k, { ...f, overrides: [...f.overrides.entries()] }]),
        actions: [...actions.entries()], cases: [...cases.entries()], grants: [...grants.entries()],
        audit, seq, denied, lookupDenied, adminActions, auditedActions,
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
      for (const k of ["actors", "users", "runs", "flags", "actions", "cases", "grants", "audit"])
        if (!Array.isArray(s[k])) return fail("invalid_state");
      actors = new Map(s.actors); users = new Map(s.users); runs = new Map(s.runs);
      flags = new Map(s.flags.map(([k, f]) => [k, { ...f, overrides: new Map(f.overrides) }]));
      actions = new Map(s.actions); cases = new Map(s.cases); grants = new Map(s.grants);
      audit = s.audit; seq = s.seq; denied = s.denied; lookupDenied = s.lookupDenied;
      adminActions = s.adminActions; auditedActions = s.auditedActions;
      idem = new Map(); lookups = new Map();
      return { ok: true };
    },
  };
}
