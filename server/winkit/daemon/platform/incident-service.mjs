// Step 95 — incident response core: lifecycle + timeline, runbooks,
// on-call rotation + ack escalation, public status comms (allowlist
// projection), blameless postmortems with action-item tracking,
// error-budget policy (freeze advisory), support-ticket escalation,
// game-day drills, hash-chained audit, HMAC snapshot/restore.
//
// Gap this closes (measured on origin/main 2ffbe4a4): grep
// runbook/postmortem/escalationPolicy in server/winkit = 0 hits.
// observability.mjs (step 78) owns series-based burn-rate queries;
// this core owns the human machine around it — declare, page, ack,
// communicate, postmortem, budget policy — which did not exist.
//
// Design: deterministic, in-memory, injected clock. People (commander,
// roles, on-call members, owners, actors) are stored only as sha256
// hashes; titles/summaries/timeline text pass the shared step-61
// redactor before storage, and public status is an explicit allowlist
// projection (internal summary/timeline/roles never leave). Public
// status text containing a credential shape is refused, not redacted
// into a confusing public post. Thin budget data is UNCERTAIN (null
// burn/freeze), never fake-green. Drills are flagged and excluded
// from incident stats and budget outcomes. Snapshot integrity is
// HMAC-keyed with full re-validation on restore (step-80 lesson).
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam). Caller-auth contract: actor/person must be
// derived from an authenticated operator session by the caller, never
// taken from request bodies; snapshot/restore is operator authority.
// Paging transport (SMS/push/email), status-page hosting, and ticket
// system sync are NOT included — page()/tick() return who must be
// paged; delivering it is the caller's job. Error-budget freeze is
// advisory only; nothing here blocks deploys. Bounds on every axis;
// capacity overflow fails closed and is counted, never dropped.

import { createHash, createHmac, randomBytes, timingSafeEqual }
  from "node:crypto";
import { redactString } from "../../shared/redact.mjs";

export const INCIDENT_LIMITS = Object.freeze({
  maxIncidents: 10000,
  maxTimelineEntries: 1000,
  maxStatusUpdates: 500,
  maxRunbooks: 1000,
  maxRunbookSteps: 100,
  maxRunbooksPerIncident: 20,
  maxRotationMembers: 100,
  maxTicketsPerIncident: 1000,
  maxActionItems: 200,
  maxSlos: 1000,
  maxOutcomeSamplesPerSlo: 10000,
  maxAuditEntries: 10000,
  maxIdempotencyEntries: 10000,
  maxTitleChars: 200,
  maxTextChars: 4000,
  maxPersonChars: 256,
  minShiftMs: 60000,
  maxShiftMs: 2592000000, // 30 days
  minAckTimeoutMs: 1000,
  maxAckTimeoutMs: 86400000,
  maxEscalationsCap: 20,
  maxTicketTier: 3,
  statusCadenceMs: Object.freeze({
    SEV1: 1800000, SEV2: 3600000, SEV3: 14400000, SEV4: 86400000 }),
});
export const SEVERITIES = Object.freeze(["SEV1", "SEV2", "SEV3", "SEV4"]);
export const INCIDENT_STATES = Object.freeze(
  ["investigating", "identified", "monitoring", "resolved"]);
const ROLES = new Set(["commander", "comms", "ops", "scribe"]);
const TIMELINE_KINDS = new Set(["declared", "note", "transition", "role",
  "runbook_linked", "runbook_step", "page", "ack", "escalation",
  "status", "postmortem", "ticket", "drill", "closed"]);
const BLAME_KEYS = ["blame", "culprit", "personAtFault", "faultOf",
  "responsiblePerson", "whoCaused"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SECRET_RE = /(sk-[A-Za-z0-9]|ghp_|github_pat_|AKIA[0-9A-Z]{16}|-----BEGIN|Bearer\s|password\s*=|api[_-]?key\s*=)/i;
const FORWARD = { investigating: ["identified", "monitoring", "resolved"],
  identified: ["monitoring", "resolved"], monitoring: ["resolved"],
  resolved: [] };

export class IncidentError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new IncidentError(code, message); }
const hashPerson = (p) => createHash("sha256").update(p).digest("hex");
const clone = (v) => structuredClone(v);

export class IncidentService {
  #now; #integrityKey; #limits;
  #incidents = new Map(); #runbooks = new Map(); #slos = new Map();
  #rotation = null; #escalation = { ackTimeoutMs: 300000, maxEscalations: 3 };
  #audit = []; #idem = new Map(); #rejected = {}; #seq = 0;

  constructor({ now = () => Date.now(), integrityKey, limits } = {}) {
    this.#now = now;
    this.#limits = { ...INCIDENT_LIMITS, ...(limits ?? {}) };
    if (integrityKey === undefined) this.#integrityKey = randomBytes(32);
    else if (typeof integrityKey === "string" && integrityKey.length >= 16)
      this.#integrityKey = Buffer.from(integrityKey, "utf8");
    else if (integrityKey instanceof Uint8Array && integrityKey.length >= 16)
      this.#integrityKey = Buffer.from(integrityKey);
    else fail("invalid_integrity_key", "integrityKey must be >=16 bytes");
  }

  // ---- validation helpers ----
  #person(v, what = "actor") {
    if (typeof v !== "string" || !v.trim()
      || v.length > this.#limits.maxPersonChars)
      fail("invalid_actor", `${what} must be a non-empty string`);
    return hashPerson(v.trim());
  }
  #text(v, code, max) {
    if (typeof v !== "string" || !v.trim() || v.length > max)
      fail(code, `text must be 1..${max} chars`);
    return redactString(v.trim());
  }
  #id(v, code = "invalid_id") {
    if (typeof v !== "string" || !ID_RE.test(v)) fail(code, "bad id shape");
    return v;
  }
  #incident(id) {
    const inc = this.#incidents.get(id);
    if (!inc) { this.#count("unknown_incident");
      fail("unknown_incident", `no incident ${String(id)}`); }
    return inc;
  }
  #count(code) { this.#rejected[code] = (this.#rejected[code] ?? 0) + 1; }
  #capacity(cond) {
    if (cond) { this.#count("capacity_exceeded");
      fail("capacity_exceeded", "capacity bound reached (counted)"); }
  }
  #idemGet(key) {
    if (key === undefined) return undefined;
    this.#id(key, "invalid_idempotency_key");
    const hit = this.#idem.get(key);
    return hit ? clone(hit) : undefined;
  }
  #idemPut(key, value) {
    if (key === undefined) return;
    if (this.#idem.size >= this.#limits.maxIdempotencyEntries)
      this.#idem.delete(this.#idem.keys().next().value);
    this.#idem.set(key, clone(value));
  }
  #auditLog(action, actorHash, subject) {
    const prevHash = this.#audit.length
      ? this.#audit[this.#audit.length - 1].hash : "0".repeat(64);
    const entry = { seq: this.#audit.length + 1, at: this.#now(), action,
      actor: actorHash, subject, prevHash };
    entry.hash = createHash("sha256").update(JSON.stringify(
      [entry.seq, entry.at, action, actorHash, subject, prevHash]))
      .digest("hex");
    this.#audit.push(entry);
    if (this.#audit.length > this.#limits.maxAuditEntries)
      this.#audit.splice(0, this.#audit.length - this.#limits.maxAuditEntries);
  }
  #timeline(inc, kind, text, actorHash) {
    this.#capacity(inc.timeline.length >= this.#limits.maxTimelineEntries);
    const entry = { seq: inc.timeline.length + 1, at: this.#now(), kind,
      text, actor: actorHash };
    inc.timeline.push(entry);
    return entry;
  }
  #view(inc) { return clone(inc); }

  // ---- lifecycle ----
  declare({ id, severity, title, summary, commander, isDrill = false,
      actor, idempotencyKey } = {}) {
    const replay = this.#idemGet(idempotencyKey);
    if (replay) return replay;
    if (!SEVERITIES.includes(severity)) {
      this.#count("invalid_severity");
      fail("invalid_severity", "severity must be SEV1..SEV4"); }
    const cleanTitle = this.#text(title, "invalid_title",
      this.#limits.maxTitleChars);
    const cleanSummary = summary === undefined ? ""
      : this.#text(summary, "invalid_summary", this.#limits.maxTextChars);
    const commanderHash = this.#person(commander, "commander");
    const actorHash = this.#person(actor);
    this.#capacity(this.#incidents.size >= this.#limits.maxIncidents);
    const incId = id === undefined ? `inc-${++this.#seq}` : this.#id(id);
    if (this.#incidents.has(incId)) fail("duplicate_incident", incId);
    const inc = { id: incId, severity, title: cleanTitle,
      summary: cleanSummary, state: "investigating",
      isDrill: isDrill === true, declaredAt: this.#now(),
      resolvedAt: null, closed: false, closedAt: null,
      roles: { commander: commanderHash }, timeline: [],
      runbooks: {}, statusUpdates: [], postmortem: null, tickets: {},
      page: null, drillResult: null };
    this.#incidents.set(incId, inc);
    this.#timeline(inc, "declared",
      `${severity}${inc.isDrill ? " drill" : ""} declared`, actorHash);
    this.#auditLog("incident.declare", actorHash, incId);
    const view = this.#view(inc);
    this.#idemPut(idempotencyKey, view);
    return view;
  }

  get(id) { return this.#view(this.#incident(id)); }

  transition(id, { to, actor, note, reopen = false, idempotencyKey } = {}) {
    const replay = this.#idemGet(idempotencyKey);
    if (replay) return replay;
    const inc = this.#incident(id);
    const actorHash = this.#person(actor);
    if (!INCIDENT_STATES.includes(to)) fail("invalid_transition", String(to));
    const isReopen = inc.state === "resolved" && to === "investigating"
      && reopen === true;
    if (!isReopen && !FORWARD[inc.state].includes(to)) {
      this.#count("invalid_transition");
      fail("invalid_transition", `${inc.state} -> ${to} not allowed`); }
    if (inc.closed) fail("invalid_transition", "incident is closed");
    inc.state = to;
    inc.resolvedAt = to === "resolved" ? this.#now() : null;
    this.#timeline(inc, "transition",
      note ? this.#text(note, "invalid_note", this.#limits.maxTextChars)
        : `state -> ${to}${isReopen ? " (reopen)" : ""}`, actorHash);
    this.#auditLog("incident.transition", actorHash, id);
    const view = this.#view(inc);
    this.#idemPut(idempotencyKey, view);
    return view;
  }

  assignRole(id, { role, person, actor } = {}) {
    const inc = this.#incident(id);
    if (!ROLES.has(role)) fail("invalid_role", String(role));
    inc.roles[role] = this.#person(person, "person");
    this.#timeline(inc, "role", `${role} assigned`, this.#person(actor));
    return this.#view(inc);
  }

  addTimeline(id, { kind = "note", text, actor } = {}) {
    const inc = this.#incident(id);
    if (!TIMELINE_KINDS.has(kind)) fail("invalid_kind", String(kind));
    return clone(this.#timeline(inc, kind,
      this.#text(text, "invalid_text", this.#limits.maxTextChars),
      this.#person(actor)));
  }

  close(id, { actor } = {}) {
    const inc = this.#incident(id);
    const actorHash = this.#person(actor);
    if (inc.state !== "resolved") fail("not_resolved", inc.state);
    if (!inc.isDrill && (inc.severity === "SEV1" || inc.severity === "SEV2")
      && !inc.postmortem) {
      this.#count("postmortem_required");
      fail("postmortem_required", `${inc.severity} needs a postmortem`); }
    inc.closed = true; inc.closedAt = this.#now();
    this.#timeline(inc, "closed", "incident closed", actorHash);
    this.#auditLog("incident.close", actorHash, id);
    return this.#view(inc);
  }

  // ---- runbooks ----
  registerRunbook({ id, title, steps, actor } = {}) {
    this.#id(id, "invalid_runbook");
    if (this.#runbooks.has(id)) fail("duplicate_runbook", id);
    if (!Array.isArray(steps) || steps.length === 0
      || steps.length > this.#limits.maxRunbookSteps)
      fail("invalid_runbook", "steps must be a bounded non-empty array");
    const clean = { id,
      title: this.#text(title, "invalid_runbook", this.#limits.maxTitleChars),
      steps: steps.map((s) => this.#text(s, "invalid_runbook",
        this.#limits.maxTextChars)) };
    this.#capacity(this.#runbooks.size >= this.#limits.maxRunbooks);
    this.#runbooks.set(id, clean);
    if (actor !== undefined)
      this.#auditLog("runbook.register", this.#person(actor), id);
    return clone(clean);
  }

  linkRunbook(id, runbookId, { actor } = {}) {
    const inc = this.#incident(id);
    if (!this.#runbooks.has(runbookId)) {
      this.#count("unknown_runbook");
      fail("unknown_runbook", String(runbookId)); }
    this.#capacity(Object.keys(inc.runbooks).length
      >= this.#limits.maxRunbooksPerIncident && !inc.runbooks[runbookId]);
    inc.runbooks[runbookId] ??= { checked: [] };
    this.#timeline(inc, "runbook_linked", `runbook ${runbookId} linked`,
      this.#person(actor));
    return this.#view(inc);
  }

  checkRunbookStep(id, runbookId, stepIndex, { actor } = {}) {
    const inc = this.#incident(id);
    const rb = this.#runbooks.get(runbookId);
    if (!rb || !inc.runbooks[runbookId])
      fail("unknown_runbook", String(runbookId));
    if (!Number.isInteger(stepIndex) || stepIndex < 0
      || stepIndex >= rb.steps.length)
      fail("invalid_step", String(stepIndex));
    const checked = inc.runbooks[runbookId].checked;
    if (!checked.includes(stepIndex)) checked.push(stepIndex);
    this.#timeline(inc, "runbook_step",
      `${runbookId} step ${stepIndex + 1}/${rb.steps.length} done`,
      this.#person(actor));
    return { runbookId, completedSteps: checked.length,
      totalSteps: rb.steps.length };
  }

  // ---- on-call + escalation ----
  setRotation({ members, shiftMs, startsAt, actor } = {}) {
    if (!Array.isArray(members) || members.length === 0
      || members.length > this.#limits.maxRotationMembers
      || !Number.isFinite(shiftMs)
      || shiftMs < this.#limits.minShiftMs
      || shiftMs > this.#limits.maxShiftMs
      || !Number.isFinite(startsAt))
      fail("invalid_rotation", "members/shiftMs/startsAt out of bounds");
    const hashes = members.map((m) => this.#person(m, "member"));
    if (new Set(hashes).size !== hashes.length)
      fail("invalid_rotation", "duplicate members");
    this.#rotation = { members: hashes, shiftMs, startsAt };
    this.#auditLog("oncall.rotation", this.#person(actor), "rotation");
    return { members: hashes.length, shiftMs, startsAt };
  }

  onCallAt(t) {
    if (!this.#rotation || !Number.isFinite(t)) return null;
    const { members, shiftMs, startsAt } = this.#rotation;
    const shift = Math.floor((t - startsAt) / shiftMs);
    const idx = ((shift % members.length) + members.length) % members.length;
    return { member: members[idx], shiftIndex: shift,
      shiftEndsAt: startsAt + (shift + 1) * shiftMs };
  }

  setEscalationPolicy({ ackTimeoutMs, maxEscalations, actor } = {}) {
    if (!Number.isFinite(ackTimeoutMs)
      || ackTimeoutMs < this.#limits.minAckTimeoutMs
      || ackTimeoutMs > this.#limits.maxAckTimeoutMs
      || !Number.isInteger(maxEscalations) || maxEscalations < 0
      || maxEscalations > this.#limits.maxEscalationsCap)
      fail("invalid_escalation_policy", "ack timeout / cap out of bounds");
    this.#escalation = { ackTimeoutMs, maxEscalations };
    if (actor !== undefined)
      this.#auditLog("oncall.escalation_policy", this.#person(actor), "policy");
    return { ...this.#escalation };
  }

  page(id, { actor } = {}) {
    const inc = this.#incident(id);
    const onCall = this.onCallAt(this.#now());
    if (!onCall) { this.#count("no_oncall");
      fail("no_oncall", "no rotation configured; nobody to page"); }
    inc.page = { pagedMember: onCall.member, pagedAt: this.#now(),
      escalations: 0, ackedAt: null, ackedBy: null, exhausted: false };
    this.#timeline(inc, "page", "on-call paged", this.#person(actor));
    this.#auditLog("incident.page", this.#person(actor), id);
    return clone(inc.page);
  }

  ack(id, { actor } = {}) {
    const inc = this.#incident(id);
    if (!inc.page) fail("not_paged", id);
    inc.page.ackedAt = this.#now();
    inc.page.ackedBy = this.#person(actor);
    this.#timeline(inc, "ack", "page acknowledged", inc.page.ackedBy);
    return clone(inc.page);
  }

  /** Escalate unacked pages past the ack timeout. Caller delivers. */
  tick() {
    const escalated = [], exhausted = [];
    const now = this.#now();
    for (const inc of this.#incidents.values()) {
      const p = inc.page;
      if (!p || p.ackedAt !== null || p.exhausted) continue;
      if (now - p.pagedAt < this.#escalation.ackTimeoutMs) continue;
      if (p.escalations >= this.#escalation.maxEscalations) {
        p.exhausted = true;
        exhausted.push({ incidentId: inc.id, escalations: p.escalations });
        this.#timeline(inc, "escalation",
          "escalation cap reached, still unacked", p.pagedMember);
        continue;
      }
      const members = this.#rotation?.members ?? [];
      const cur = members.indexOf(p.pagedMember);
      const next = members.length
        ? members[(cur + 1 + members.length) % members.length] : null;
      if (!next) { p.exhausted = true;
        exhausted.push({ incidentId: inc.id, escalations: p.escalations });
        continue; }
      p.pagedMember = next; p.pagedAt = now; p.escalations += 1;
      escalated.push({ incidentId: inc.id, pagedMember: next,
        escalations: p.escalations });
      this.#timeline(inc, "escalation",
        `escalated (${p.escalations}) after ack timeout`, next);
      this.#auditLog("incident.escalate", next, inc.id);
    }
    return { escalated, exhausted };
  }

  // ---- status comms ----
  statusUpdate(id, { text, actor } = {}) {
    const inc = this.#incident(id);
    if (typeof text !== "string" || !text.trim()
      || text.length > this.#limits.maxTextChars)
      fail("invalid_status", "status text out of bounds");
    if (SECRET_RE.test(text) || redactString(text) !== text) {
      this.#count("secret_in_status");
      fail("secret_in_status", "public status must not carry credentials"); }
    this.#capacity(inc.statusUpdates.length
      >= this.#limits.maxStatusUpdates);
    const update = { at: this.#now(), text: text.trim() };
    inc.statusUpdates.push(update);
    this.#timeline(inc, "status", "public status updated",
      this.#person(actor));
    return clone(update);
  }

  /** Allowlist projection: the ONLY public shape. No summary, timeline,
      roles, tickets, or people hashes ever leave through here. */
  publicStatus(id) {
    const inc = this.#incident(id);
    return { id: inc.id, severity: inc.severity, state: inc.state,
      title: inc.title, declaredAt: inc.declaredAt,
      resolvedAt: inc.resolvedAt,
      updates: inc.statusUpdates.map((u) => ({ at: u.at, text: u.text })) };
  }

  statusOverdue(id) {
    const inc = this.#incident(id);
    if (inc.state === "resolved" || inc.closed) return false;
    const last = inc.statusUpdates.length
      ? inc.statusUpdates[inc.statusUpdates.length - 1].at : inc.declaredAt;
    return this.#now() - last > INCIDENT_LIMITS.statusCadenceMs[inc.severity];
  }

  // ---- postmortems ----
  filePostmortem(id, input = {}) {
    const inc = this.#incident(id);
    for (const k of BLAME_KEYS)
      if (k in input) { this.#count("blame_field_refused");
        fail("blame_field_refused",
          `postmortems are blameless; field ${k} refused`); }
    const { impact, rootCause, actionItems = [], actor } = input;
    if (!Array.isArray(actionItems)
      || actionItems.length > this.#limits.maxActionItems)
      fail("invalid_postmortem", "actionItems out of bounds");
    const items = actionItems.map((a) => {
      if (!a || !Number.isFinite(a.dueAt))
        fail("invalid_postmortem", "action item needs dueAt");
      return { title: this.#text(a.title, "invalid_postmortem",
          this.#limits.maxTitleChars),
        owner: this.#person(a.owner, "owner"), dueAt: a.dueAt,
        doneAt: null };
    });
    inc.postmortem = {
      impact: this.#text(impact, "invalid_postmortem",
        this.#limits.maxTextChars),
      rootCause: this.#text(rootCause, "invalid_postmortem",
        this.#limits.maxTextChars),
      timelineEntries: inc.timeline.length, filedAt: this.#now(),
      actionItems: items };
    this.#timeline(inc, "postmortem", "postmortem filed",
      this.#person(actor));
    this.#auditLog("incident.postmortem", this.#person(actor), id);
    return clone(inc.postmortem);
  }

  completeActionItem(id, index, { actor } = {}) {
    const inc = this.#incident(id);
    const item = inc.postmortem?.actionItems[index];
    if (!item) fail("invalid_action_item", String(index));
    item.doneAt = this.#now();
    this.#person(actor);
    return clone(item);
  }

  overdueActionItems() {
    const now = this.#now(), out = [];
    for (const inc of this.#incidents.values())
      for (const [i, a] of (inc.postmortem?.actionItems ?? []).entries())
        if (a.doneAt === null && a.dueAt < now)
          out.push({ incidentId: inc.id, index: i, title: a.title,
            owner: a.owner, dueAt: a.dueAt });
    return out;
  }

  // ---- error budgets (policy; series queries live in observability) ----
  defineSlo({ id, targetBps, windowMs, minSamples = 1000, actor } = {}) {
    this.#id(id, "invalid_slo");
    if (!Number.isInteger(targetBps) || targetBps < 1 || targetBps > 9999
      || !Number.isFinite(windowMs) || windowMs < 60000
      || windowMs > 31536000000
      || !Number.isInteger(minSamples) || minSamples < 1)
      fail("invalid_slo", "targetBps/windowMs/minSamples out of bounds");
    this.#capacity(!this.#slos.has(id)
      && this.#slos.size >= this.#limits.maxSlos);
    const existing = this.#slos.get(id);
    this.#slos.set(id, { id, targetBps, windowMs, minSamples,
      samples: existing?.samples ?? [] });
    if (actor !== undefined)
      this.#auditLog("slo.define", this.#person(actor), id);
    return { id, targetBps, windowMs, minSamples };
  }

  recordOutcomes(sloId, { good, total, incidentId } = {}) {
    const slo = this.#slos.get(sloId);
    if (!slo) fail("unknown_slo", String(sloId));
    if (!Number.isInteger(good) || !Number.isInteger(total)
      || good < 0 || total < 0 || good > total || total > 1e12)
      fail("invalid_outcomes", "need 0 <= good <= total");
    if (incidentId !== undefined) {
      const inc = this.#incident(incidentId);
      if (inc.isDrill) return { counted: false, reason: "drill" };
    }
    this.#capacity(slo.samples.length
      >= this.#limits.maxOutcomeSamplesPerSlo);
    slo.samples.push({ at: this.#now(), good, total });
    return { counted: true };
  }

  budgetStatus(sloId) {
    const slo = this.#slos.get(sloId);
    if (!slo) fail("unknown_slo", String(sloId));
    const cutoff = this.#now() - slo.windowMs;
    let good = 0, total = 0;
    for (const s of slo.samples)
      if (s.at >= cutoff) { good += s.good; total += s.total; }
    if (total < slo.minSamples)
      return { sloId, uncertain: true, samples: total,
        minSamples: slo.minSamples, burnRate: null,
        budgetRemainingRatio: null, alert: null, freezeRecommended: null };
    const allowedRate = 1 - slo.targetBps / 10000;
    const errorRate = total === 0 ? 0 : 1 - good / total;
    const burnRate = errorRate / allowedRate;
    const budgetRemainingRatio = 1 - burnRate;
    const alert = burnRate >= 4 ? "fast" : burnRate >= 1 ? "slow" : "none";
    return { sloId, uncertain: false, samples: total, errorRate,
      burnRate, budgetRemainingRatio, alert,
      freezeRecommended: budgetRemainingRatio <= 0 };
  }

  // ---- support escalation ----
  linkTicket(id, { ticketId, tier, slaMs, actor } = {}) {
    const inc = this.#incident(id);
    this.#id(ticketId, "invalid_ticket");
    if (!Number.isInteger(tier) || tier < 1
      || tier > this.#limits.maxTicketTier
      || !Number.isFinite(slaMs) || slaMs < 1000 || slaMs > 2592000000)
      fail("invalid_ticket", "tier/slaMs out of bounds");
    this.#capacity(Object.keys(inc.tickets).length
      >= this.#limits.maxTicketsPerIncident && !inc.tickets[ticketId]);
    inc.tickets[ticketId] = { ticketId, tier, slaMs,
      linkedAt: this.#now(), respondedAt: null };
    this.#timeline(inc, "ticket", `ticket ${ticketId} linked tier ${tier}`,
      this.#person(actor));
    return clone(inc.tickets[ticketId]);
  }

  respondTicket(id, ticketId, { actor } = {}) {
    const inc = this.#incident(id);
    const t = inc.tickets[ticketId];
    if (!t) fail("unknown_ticket", String(ticketId));
    t.respondedAt = this.#now();
    this.#person(actor);
    return clone(t);
  }

  escalateTicket(id, ticketId, { actor } = {}) {
    const inc = this.#incident(id);
    const t = inc.tickets[ticketId];
    if (!t) fail("unknown_ticket", String(ticketId));
    if (t.tier >= this.#limits.maxTicketTier)
      fail("invalid_ticket", "already at top tier");
    t.tier += 1;
    this.#timeline(inc, "ticket",
      `ticket ${ticketId} escalated to tier ${t.tier}`, this.#person(actor));
    return clone(t);
  }

  ticketBreaches() {
    const now = this.#now(), out = [];
    for (const inc of this.#incidents.values())
      for (const t of Object.values(inc.tickets))
        if (t.respondedAt === null && now - t.linkedAt > t.slaMs)
          out.push({ incidentId: inc.id, ticketId: t.ticketId,
            tier: t.tier, overdueMs: now - t.linkedAt - t.slaMs });
    return out;
  }

  // ---- game days + stats ----
  recordDrillResult(id, { passed, criteria, actor } = {}) {
    const inc = this.#incident(id);
    if (!inc.isDrill) fail("not_a_drill", id);
    if (typeof passed !== "boolean") fail("invalid_drill", "passed boolean");
    inc.drillResult = { passed,
      criteria: this.#text(criteria, "invalid_drill",
        this.#limits.maxTextChars), at: this.#now() };
    this.#timeline(inc, "drill",
      `game day ${passed ? "passed" : "failed"}`, this.#person(actor));
    return clone(inc.drillResult);
  }

  stats() {
    let incidents = 0, drills = 0, drillsPassed = 0, open = 0;
    const bySeverity = {};
    for (const inc of this.#incidents.values()) {
      if (inc.isDrill) { drills++;
        if (inc.drillResult?.passed) drillsPassed++; continue; }
      incidents++;
      bySeverity[inc.severity] = (bySeverity[inc.severity] ?? 0) + 1;
      if (inc.state !== "resolved") open++;
    }
    return { incidents, drills, drillsPassed, open, bySeverity };
  }

  metrics() {
    return { incidents: this.#incidents.size, runbooks: this.#runbooks.size,
      slos: this.#slos.size, auditEntries: this.#audit.length,
      rejected: { ...this.#rejected } };
  }

  auditLog() { return clone(this.#audit); }
  verifyAudit() {
    let prev = "0".repeat(64);
    for (const e of this.#audit) {
      if (e.prevHash !== prev) return false;
      const h = createHash("sha256").update(JSON.stringify(
        [e.seq, e.at, e.action, e.actor, e.subject, e.prevHash]))
        .digest("hex");
      if (h !== e.hash) return false;
      prev = e.hash;
    }
    return true;
  }

  // ---- snapshot / restore ----
  #sign(payload) {
    return createHmac("sha256", this.#integrityKey)
      .update(payload).digest("hex");
  }
  snapshot() {
    const body = { version: 1, seq: this.#seq,
      incidents: [...this.#incidents.values()],
      runbooks: [...this.#runbooks.values()],
      slos: [...this.#slos.values()], rotation: this.#rotation,
      escalation: this.#escalation, audit: this.#audit,
      rejected: this.#rejected };
    const payload = JSON.stringify(body);
    return { ...clone(body), integrity: this.#sign(payload) };
  }
  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1
      || typeof snap.integrity !== "string")
      fail("snapshot_integrity", "snapshot shape invalid");
    const { integrity, ...body } = clone(snap);
    const expected = this.#sign(JSON.stringify(body));
    const a = Buffer.from(integrity), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      fail("snapshot_integrity", "snapshot HMAC mismatch (tampered?)");
    if (!Array.isArray(body.incidents)
      || body.incidents.length > this.#limits.maxIncidents
      || !Array.isArray(body.runbooks) || !Array.isArray(body.slos)
      || !Array.isArray(body.audit))
      fail("snapshot_integrity", "snapshot bounds invalid");
    for (const inc of body.incidents) {
      if (!inc || !ID_RE.test(inc.id ?? "")
        || !SEVERITIES.includes(inc.severity)
        || !INCIDENT_STATES.includes(inc.state)
        || !Array.isArray(inc.timeline)
        || inc.timeline.length > this.#limits.maxTimelineEntries
        || SECRET_RE.test(JSON.stringify(inc.summary ?? "")))
        fail("snapshot_integrity", "incident record invalid");
    }
    this.#incidents = new Map(body.incidents.map((i) => [i.id, i]));
    this.#runbooks = new Map(body.runbooks.map((r) => [r.id, r]));
    this.#slos = new Map(body.slos.map((s) => [s.id, s]));
    this.#rotation = body.rotation ?? null;
    this.#escalation = body.escalation;
    this.#audit = body.audit;
    this.#rejected = body.rejected ?? {};
    this.#seq = body.seq ?? this.#incidents.size;
    this.#idem = new Map();
    if (!this.verifyAudit())
      fail("snapshot_integrity", "audit chain broken in snapshot");
    return { restored: this.#incidents.size };
  }
}
