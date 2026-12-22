/* Step 95 incident-response core. Failing-first: incident-service.mjs
   did not exist (grep runbook/postmortem/escalationPolicy in
   server/winkit = 0; observability.mjs owns series burn-rate only,
   no lifecycle/on-call/status/postmortem machine).
   Run: node --test tests/incident-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { IncidentService, IncidentError, INCIDENT_LIMITS, SEVERITIES,
  INCIDENT_STATES } from "../server/winkit/daemon/platform/incident-service.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const code = (fn) => { try { fn(); } catch (e) {
  assert.ok(e instanceof IncidentError, String(e)); return e.code; }
  assert.fail("expected throw"); };
function svc(opts = {}) {
  let t = 1700000000000;
  const s = new IncidentService({ now: () => t,
    integrityKey: "test-integrity-key-0123456789", ...opts });
  return { s, advance: (ms) => { t += ms; }, now: () => t };
}
const decl = (s, over = {}) => s.declare({ severity: "SEV2",
  title: "API errors elevated", summary: "5xx from gateway",
  commander: "alice@example.com", actor: "alice@example.com", ...over });

test("limits/severities/states frozen; declare validation bounded", () => {
  assert.ok(Object.isFrozen(INCIDENT_LIMITS));
  assert.deepEqual([...SEVERITIES], ["SEV1", "SEV2", "SEV3", "SEV4"]);
  assert.deepEqual([...INCIDENT_STATES],
    ["investigating", "identified", "monitoring", "resolved"]);
  const { s } = svc();
  assert.equal(code(() => decl(s, { severity: "SEV9" })), "invalid_severity");
  assert.equal(code(() => decl(s, { title: "" })), "invalid_title");
  assert.equal(code(() => decl(s, { title: "x".repeat(500) })), "invalid_title");
  assert.equal(code(() => decl(s, { commander: "" })), "invalid_actor");
  assert.equal(s.metrics().incidents, 0);
});

test("declare redacts secrets, hashes people, timeline seq append-only", () => {
  const { s, advance } = svc();
  const inc = decl(s, { summary: "key sk-abcdefgh12345678 leaked in log" });
  assert.equal(inc.state, "investigating");
  assert.ok(!JSON.stringify(inc).includes("sk-abcdefgh"));
  assert.ok(!JSON.stringify(inc).includes("alice@example.com"));
  assert.equal(inc.roles.commander, sha("alice@example.com"));
  advance(1000);
  const e = s.addTimeline(inc.id, { kind: "note", text: "checking deploys",
    actor: "bob@example.com" });
  assert.equal(e.seq, 2);
  const view = s.get(inc.id);
  assert.deepEqual(view.timeline.map((x) => x.seq), [1, 2]);
  view.timeline.push({ seq: 99 }); // returned copy must not alias live state
  assert.equal(s.get(inc.id).timeline.length, 2);
});

test("lifecycle transitions validated; resolved needs explicit reopen", () => {
  const { s } = svc();
  const inc = decl(s);
  assert.equal(code(() => s.transition(inc.id, { to: "investigating", actor: "a" })),
    "invalid_transition");
  s.transition(inc.id, { to: "identified", actor: "a" });
  s.transition(inc.id, { to: "monitoring", actor: "a" });
  assert.equal(code(() => s.transition(inc.id, { to: "identified", actor: "a" })),
    "invalid_transition");
  s.transition(inc.id, { to: "resolved", actor: "a" });
  assert.equal(code(() => s.transition(inc.id, { to: "investigating", actor: "a" })),
    "invalid_transition");
  const re = s.transition(inc.id, { to: "investigating", actor: "a", reopen: true });
  assert.equal(re.state, "investigating");
  assert.equal(re.resolvedAt, null);
  assert.equal(code(() => s.transition("nope", { to: "identified", actor: "a" })),
    "unknown_incident");
});

test("idempotency: declare/transition replay returns same, no dup timeline", () => {
  const { s } = svc();
  const a = decl(s, { idempotencyKey: "k1" });
  const b = decl(s, { idempotencyKey: "k1", title: "different title" });
  assert.equal(a.id, b.id);
  assert.equal(s.metrics().incidents, 1);
  s.transition(a.id, { to: "identified", actor: "a", idempotencyKey: "k2" });
  const again = s.transition(a.id, { to: "identified", actor: "a", idempotencyKey: "k2" });
  assert.equal(again.state, "identified");
  assert.equal(s.get(a.id).timeline.length, 2);
});

test("roles assignment bounded + hashed", () => {
  const { s } = svc();
  const inc = decl(s);
  s.assignRole(inc.id, { role: "comms", person: "carol@example.com", actor: "a" });
  assert.equal(s.get(inc.id).roles.comms, sha("carol@example.com"));
  assert.equal(code(() => s.assignRole(inc.id,
    { role: "ceo", person: "x", actor: "a" })), "invalid_role");
});

test("runbooks: register bounded, link, check-off in timeline, unknown refused", () => {
  const { s } = svc();
  const inc = decl(s);
  assert.equal(code(() => s.linkRunbook(inc.id, "rb-x", { actor: "a" })),
    "unknown_runbook");
  s.registerRunbook({ id: "rb-api", title: "API 5xx",
    steps: ["check gateway", "rollback deploy"] });
  assert.equal(code(() => s.registerRunbook({ id: "rb-api", title: "dup",
    steps: ["x"] })), "duplicate_runbook");
  assert.equal(code(() => s.registerRunbook({ id: "rb-big", title: "t",
    steps: Array(INCIDENT_LIMITS.maxRunbookSteps + 1).fill("x") })),
    "invalid_runbook");
  s.linkRunbook(inc.id, "rb-api", { actor: "a" });
  const done = s.checkRunbookStep(inc.id, "rb-api", 0, { actor: "a" });
  assert.equal(done.completedSteps, 1);
  assert.equal(code(() => s.checkRunbookStep(inc.id, "rb-api", 9, { actor: "a" })),
    "invalid_step");
  assert.ok(s.get(inc.id).timeline.some((e) => e.kind === "runbook_step"));
});

test("on-call rotation resolution + handoff at boundaries", () => {
  const { s, now } = svc();
  assert.equal(s.onCallAt(now()), null); // honest: no rotation, no fake person
  s.setRotation({ members: ["a@x.io", "b@x.io"], shiftMs: 3600000,
    startsAt: now(), actor: "ops" });
  assert.equal(s.onCallAt(now()).member, sha("a@x.io"));
  assert.equal(s.onCallAt(now() + 3599999).member, sha("a@x.io"));
  assert.equal(s.onCallAt(now() + 3600000).member, sha("b@x.io"));
  assert.equal(s.onCallAt(now() + 7200000).member, sha("a@x.io"));
  assert.equal(code(() => s.setRotation({ members: [], shiftMs: 1,
    startsAt: now(), actor: "ops" })), "invalid_rotation");
});

test("escalation: ack timeout escalates to next, ack stops it, cap counted", () => {
  const { s, advance, now } = svc();
  s.setRotation({ members: ["a@x.io", "b@x.io", "c@x.io"], shiftMs: 86400000,
    startsAt: now(), actor: "ops" });
  s.setEscalationPolicy({ ackTimeoutMs: 300000, maxEscalations: 2, actor: "ops" });
  const inc = decl(s);
  const page = s.page(inc.id, { actor: "monitor" });
  assert.equal(page.pagedMember, sha("a@x.io"));
  advance(299999);
  assert.deepEqual(s.tick().escalated, []);
  advance(1);
  const t1 = s.tick();
  assert.equal(t1.escalated.length, 1);
  assert.equal(t1.escalated[0].pagedMember, sha("b@x.io"));
  advance(300000);
  assert.equal(s.tick().escalated[0].pagedMember, sha("c@x.io"));
  advance(300000);
  const t3 = s.tick(); // cap reached: counted, not silently dropped
  assert.deepEqual(t3.escalated, []);
  assert.equal(t3.exhausted.length, 1);
  s.ack(inc.id, { actor: "c@x.io" });
  advance(600000);
  assert.deepEqual(s.tick().escalated, []);
  assert.equal(code(() => s.page("nope", { actor: "m" })), "unknown_incident");
});

test("page without rotation is honest refusal, counted", () => {
  const { s } = svc();
  const inc = decl(s);
  assert.equal(code(() => s.page(inc.id, { actor: "m" })), "no_oncall");
  assert.equal(s.metrics().rejected.no_oncall, 1);
});

test("public status allowlist: no internal fields, secrets, or people leak", () => {
  const { s } = svc();
  const inc = decl(s, { summary: "internal db host db-7 token sk-abcdefgh12345678" });
  s.addTimeline(inc.id, { kind: "note", text: "internal only", actor: "a" });
  s.statusUpdate(inc.id, { text: "We are investigating elevated errors.",
    actor: "comms@x.io" });
  const pub = s.publicStatus(inc.id);
  assert.deepEqual(Object.keys(pub).sort(),
    ["declaredAt", "id", "resolvedAt", "severity", "state", "title", "updates"]);
  const blob = JSON.stringify(pub);
  assert.ok(!blob.includes("internal") && !blob.includes("sk-")
    && !blob.includes("alice") && !blob.includes(sha("alice@example.com")));
  assert.equal(pub.updates.length, 1);
  assert.equal(code(() => s.statusUpdate(inc.id,
    { text: "token sk-abcdefgh12345678", actor: "a" })), "secret_in_status");
});

test("status cadence overdue per severity; resolved never overdue", () => {
  const { s, advance } = svc();
  const inc = decl(s, { severity: "SEV1" });
  assert.equal(s.statusOverdue(inc.id), false);
  advance(INCIDENT_LIMITS.statusCadenceMs.SEV1 + 1);
  assert.equal(s.statusOverdue(inc.id), true);
  s.statusUpdate(inc.id, { text: "update", actor: "a" });
  assert.equal(s.statusOverdue(inc.id), false);
  s.transition(inc.id, { to: "resolved", actor: "a" });
  advance(86400000);
  assert.equal(s.statusOverdue(inc.id), false);
});

test("postmortem gate: SEV1/SEV2 cannot close without it; SEV4 can", () => {
  const { s } = svc();
  const inc = decl(s, { severity: "SEV1" });
  s.transition(inc.id, { to: "resolved", actor: "a" });
  assert.equal(code(() => s.close(inc.id, { actor: "a" })), "postmortem_required");
  s.filePostmortem(inc.id, { impact: "30m elevated errors",
    rootCause: "bad deploy config", actor: "a",
    actionItems: [{ title: "add config guard", owner: "d@x.io",
      dueAt: 1700000000000 + 86400000 }] });
  assert.equal(s.close(inc.id, { actor: "a" }).closed, true);
  const low = decl(s, { severity: "SEV4" });
  s.transition(low.id, { to: "resolved", actor: "a" });
  assert.equal(s.close(low.id, { actor: "a" }).closed, true);
  const open = decl(s, { severity: "SEV4" });
  assert.equal(code(() => s.close(open.id, { actor: "a" })), "not_resolved");
});

test("postmortem blameless validation + action item overdue tracking", () => {
  const { s, advance, now } = svc();
  const inc = decl(s);
  assert.equal(code(() => s.filePostmortem(inc.id, { impact: "x",
    rootCause: "y", blame: "alice", actor: "a", actionItems: [] })),
    "blame_field_refused");
  assert.equal(code(() => s.filePostmortem(inc.id, { impact: "",
    rootCause: "y", actor: "a", actionItems: [] })), "invalid_postmortem");
  s.filePostmortem(inc.id, { impact: "x", rootCause: "y", actor: "a",
    actionItems: [{ title: "guard", owner: "d@x.io", dueAt: now() + 1000 },
      { title: "docs", owner: "e@x.io", dueAt: now() + 999999 }] });
  assert.deepEqual(s.overdueActionItems(), []);
  advance(2000);
  const od = s.overdueActionItems();
  assert.equal(od.length, 1);
  assert.equal(od[0].owner, sha("d@x.io"));
  s.completeActionItem(inc.id, 0, { actor: "d@x.io" });
  assert.deepEqual(s.overdueActionItems(), []);
});

test("error budget: burn math, thin data UNCERTAIN, freeze advisory", () => {
  const { s } = svc();
  s.defineSlo({ id: "api", targetBps: 9900, windowMs: 2592000000,
    minSamples: 1000, actor: "ops" });
  let b = s.budgetStatus("api");
  assert.equal(b.uncertain, true);
  assert.equal(b.burnRate, null);
  assert.equal(b.freezeRecommended, null); // unknown, not fake-green
  s.recordOutcomes("api", { good: 995, total: 1000 });
  b = s.budgetStatus("api"); // errorRate .005, allowed .01 -> burn 0.5
  assert.equal(b.uncertain, false);
  assert.ok(Math.abs(b.burnRate - 0.5) < 1e-9);
  assert.ok(Math.abs(b.budgetRemainingRatio - 0.5) < 1e-9);
  assert.equal(b.alert, "none");
  s.recordOutcomes("api", { good: 900, total: 1000 }); // totals 1895/2000
  b = s.budgetStatus("api"); // errorRate .0525 -> burn 5.25
  assert.ok(Math.abs(b.burnRate - 5.25) < 1e-9);
  assert.equal(b.alert, "fast");
  assert.equal(b.freezeRecommended, true);
  assert.equal(code(() => s.recordOutcomes("api", { good: 5, total: 4 })),
    "invalid_outcomes");
  assert.equal(code(() => s.budgetStatus("nope")), "unknown_slo");
});

test("drill incidents excluded from stats + budget; game-day result recorded", () => {
  const { s } = svc();
  s.defineSlo({ id: "api", targetBps: 9900, windowMs: 86400000,
    minSamples: 10, actor: "ops" });
  const drill = decl(s, { isDrill: true, severity: "SEV1" });
  decl(s, { severity: "SEV3" });
  const r = s.recordOutcomes("api", { good: 0, total: 1000, incidentId: drill.id });
  assert.equal(r.counted, false);
  assert.equal(s.budgetStatus("api").uncertain, true);
  s.transition(drill.id, { to: "resolved", actor: "a" });
  assert.equal(s.close(drill.id, { actor: "a" }).closed, true); // no PM for drill
  s.recordDrillResult(drill.id, { passed: true,
    criteria: "page acked <5m", actor: "a" });
  const stats = s.stats();
  assert.equal(stats.incidents, 1);
  assert.equal(stats.drills, 1);
  assert.equal(stats.drillsPassed, 1);
  const real = decl(s, { severity: "SEV4" });
  assert.equal(code(() => s.recordDrillResult(real.id,
    { passed: true, criteria: "x", actor: "a" })), "not_a_drill");
});

test("support escalation: ticket SLA breach detection + tiers", () => {
  const { s, advance } = svc();
  const inc = decl(s);
  s.linkTicket(inc.id, { ticketId: "T-1", tier: 1, slaMs: 3600000, actor: "sup" });
  assert.deepEqual(s.ticketBreaches(), []);
  advance(3600001);
  const br = s.ticketBreaches();
  assert.equal(br.length, 1);
  assert.equal(br[0].ticketId, "T-1");
  s.respondTicket(inc.id, "T-1", { actor: "sup" });
  assert.deepEqual(s.ticketBreaches(), []);
  assert.equal(code(() => s.linkTicket(inc.id,
    { ticketId: "T-2", tier: 9, slaMs: 1, actor: "s" })), "invalid_ticket");
  const esc = s.escalateTicket(inc.id, "T-1", { actor: "sup" });
  assert.equal(esc.tier, 2);
});

test("capacity bounds counted honestly, not silently dropped", () => {
  const { s } = svc({ limits: { maxIncidents: 2 } });
  decl(s); decl(s);
  assert.equal(code(() => decl(s)), "capacity_exceeded");
  assert.equal(s.metrics().rejected.capacity_exceeded, 1);
});

test("snapshot/restore HMAC integrity, tamper refused, no aliasing", () => {
  const { s, advance } = svc();
  const inc = decl(s);
  s.registerRunbook({ id: "rb", title: "t", steps: ["x"] });
  const snap = s.snapshot();
  snap.incidents[0].title = "tampered";
  assert.equal(code(() => svc().s.restore(snap)), "snapshot_integrity");
  const snap2 = s.snapshot();
  const { s: s2 } = svc();
  s2.restore(snap2);
  assert.equal(s2.get(inc.id).title, "API errors elevated");
  snap2.incidents[0].title = "mutated after restore";
  assert.equal(s2.get(inc.id).title, "API errors elevated");
  advance(1000);
  assert.equal(s.get(inc.id).state, "investigating");
});

test("audit hash chain verifies; actors hashed only", () => {
  const { s } = svc();
  const inc = decl(s);
  s.transition(inc.id, { to: "identified", actor: "alice@example.com" });
  const audit = s.auditLog();
  assert.ok(audit.length >= 2);
  assert.ok(!JSON.stringify(audit).includes("alice@example.com"));
  for (let i = 1; i < audit.length; i++)
    assert.equal(audit[i].prevHash, audit[i - 1].hash);
  assert.equal(s.verifyAudit(), true);
});
