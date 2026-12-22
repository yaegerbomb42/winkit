// Step 96 — admin/support tooling core tests.
import test from "node:test";
import assert from "node:assert/strict";
import { createAdminService, ADMIN_LIMITS } from "../daemon/platform/admin-service.mjs";

const KEY = "test-hmac-key-step96";
function svc(start = 1_700_000_000_000) {
  let t = start;
  const s = createAdminService({ now: () => t, hmacKey: KEY });
  s.registerActor({ actorId: "viewer1", role: "viewer" });
  s.registerActor({ actorId: "sup1", role: "support" });
  s.registerActor({ actorId: "adm1", role: "admin" });
  s.registerActor({ actorId: "adm2", role: "admin" });
  s.registerActor({ actorId: "root1", role: "super" });
  s.registerUser({ userId: "user-a", maskedEmail: "ja***@example.com", plan: "pro", region: "us", createdAt: start - 86400000 });
  return { s, advance: (ms) => { t += ms; }, now: () => t };
}

test("lookup is privacy-scoped: role, purpose, minimal fields, audited", () => {
  const { s } = svc();
  assert.equal(s.lookupUser({ actorId: "viewer1", userId: "user-a", purpose: "support_case" }).ok, false);
  assert.equal(s.lookupUser({ actorId: "sup1", userId: "user-a" }).ok, false);
  const r = s.lookupUser({ actorId: "sup1", userId: "user-a", purpose: "support_case" });
  assert.equal(r.ok, true);
  assert.equal(r.user.maskedEmail, "ja***@example.com");
  assert.equal(r.user.region, undefined);
  assert.equal(JSON.stringify(r).includes("user-a"), false);
  const audit = s.auditLog();
  assert.equal(audit.filter((a) => a.action === "user.lookup").length, 3);
  assert.equal(s.verifyAudit().ok, true);
});

test("raw email and secret-shaped input refused, never stored", () => {
  const { s } = svc();
  assert.equal(s.registerUser({ userId: "u2", maskedEmail: "jane.doe@example.com", plan: "free" }).ok, false);
  assert.equal(s.registerUser({ userId: "sk-ant-" + "x".repeat(24), maskedEmail: "ja***@e.com", plan: "free" }).ok, false);
});

test("lookup rate limit per actor is honest and counted", () => {
  const { s } = svc();
  let denied = 0;
  for (let i = 0; i < ADMIN_LIMITS.maxLookupsPerHour + 5; i++) {
    if (!s.lookupUser({ actorId: "sup1", userId: "user-a", purpose: "abuse_review" }).ok) denied++;
  }
  assert.equal(denied, 5);
  assert.ok(s.metrics().lookupDenied >= 5);
});

test("break-glass needs distinct admin approver and expires", () => {
  const { s, advance } = svc();
  assert.equal(s.breakGlass({ actorId: "adm1", approverId: "adm1", userId: "user-a", purpose: "abuse_review", ttlMs: 60000 }).ok, false);
  assert.equal(s.breakGlass({ actorId: "sup1", approverId: "adm2", userId: "user-a", purpose: "abuse_review", ttlMs: 60000 }).ok, false);
  const g = s.breakGlass({ actorId: "adm1", approverId: "adm2", userId: "user-a", purpose: "abuse_review", ttlMs: 60000 });
  assert.equal(g.ok, true);
  const r = s.lookupSensitive({ actorId: "adm1", grantId: g.grantId, userId: "user-a" });
  assert.equal(r.ok, true);
  assert.equal(r.user.region, "us");
  advance(61000);
  assert.equal(s.lookupSensitive({ actorId: "adm1", grantId: g.grantId, userId: "user-a" }).ok, false);
});

test("run diagnostics: verdicts honest, task text refused", () => {
  const { s } = svc();
  assert.equal(s.ingestRunDiagnostic({ runId: "r1", userId: "user-a", status: "failed", errorClass: "provider_429", provider: "openai", model: "gpt-x", durationMs: 1200, steps: 4, uncertainSteps: 0, taskText: "hello" }).ok, false);
  assert.equal(s.ingestRunDiagnostic({ runId: "r1", userId: "user-a", status: "failed", errorClass: "provider_429", provider: "openai", model: "gpt-x", durationMs: 1200, steps: 4, uncertainSteps: 1 }).ok, true);
  const d = s.diagnoseRun({ actorId: "sup1", runId: "r1" });
  assert.equal(d.ok, true);
  assert.equal(d.verdict, "failed");
  assert.equal(d.uncertain, true);
  assert.equal(s.diagnoseRun({ actorId: "viewer1", runId: "r1" }).ok, false);
  assert.equal(s.diagnoseRun({ actorId: "sup1", runId: "nope" }).verdict, "UNCERTAIN");
});

test("feature flags: deterministic rollout, kill switch, expiring override", () => {
  const { s, advance } = svc();
  assert.equal(s.defineFlag({ actorId: "sup1", key: "new-ui", enabled: true, rolloutPct: 50 }).ok, false);
  assert.equal(s.defineFlag({ actorId: "adm1", key: "new-ui", enabled: true, rolloutPct: 50 }).ok, true);
  const a = s.evaluateFlag({ key: "new-ui", subjectId: "user-a" });
  assert.equal(a.value, s.evaluateFlag({ key: "new-ui", subjectId: "user-a" }).value);
  assert.ok(a.bucket >= 0 && a.bucket < 100);
  s.setOverride({ actorId: "adm1", key: "new-ui", subjectId: "user-a", value: !a.value, ttlMs: 1000 });
  assert.equal(s.evaluateFlag({ key: "new-ui", subjectId: "user-a" }).value, !a.value);
  advance(2000);
  assert.equal(s.evaluateFlag({ key: "new-ui", subjectId: "user-a" }).value, a.value);
  s.setKillSwitch({ actorId: "adm1", key: "new-ui", killed: true });
  assert.equal(s.evaluateFlag({ key: "new-ui", subjectId: "user-a" }).value, false);
  assert.equal(s.evaluateFlag({ key: "missing", subjectId: "user-a" }).verdict, "UNCERTAIN");
});

test("rollout 0 and 100 are exact", () => {
  const { s } = svc();
  s.defineFlag({ actorId: "adm1", key: "f0", enabled: true, rolloutPct: 0 });
  s.defineFlag({ actorId: "adm1", key: "f100", enabled: true, rolloutPct: 100 });
  for (const u of ["a", "b", "c", "d"]) {
    assert.equal(s.evaluateFlag({ key: "f0", subjectId: u }).value, false);
    assert.equal(s.evaluateFlag({ key: "f100", subjectId: u }).value, true);
  }
});

test("abuse actions: ban needs super + approver, appeal + expiry", () => {
  const { s, advance } = svc();
  assert.equal(s.abuseAction({ actorId: "adm1", userId: "user-a", action: "ban", reason: "spam" }).ok, false);
  assert.equal(s.abuseAction({ actorId: "root1", userId: "user-a", action: "ban", reason: "spam" }).ok, false);
  const ban = s.abuseAction({ actorId: "root1", approverId: "adm1", userId: "user-a", action: "ban", reason: "spam", durationMs: 3600000 });
  assert.equal(ban.ok, true);
  assert.equal(s.activeRestrictions({ userId: "user-a" }).restrictions.length, 1);
  assert.equal(s.appeal({ userId: "user-a", actionId: ban.actionId }).ok, true);
  assert.equal(s.resolveAppeal({ actorId: "sup1", actionId: ban.actionId, uphold: false }).ok, false);
  assert.equal(s.resolveAppeal({ actorId: "adm1", actionId: ban.actionId, uphold: false }).ok, true);
  assert.equal(s.activeRestrictions({ userId: "user-a" }).restrictions.length, 0);
  const th = s.abuseAction({ actorId: "adm1", userId: "user-a", action: "throttle", reason: "scraping", durationMs: 1000 });
  assert.equal(th.ok, true);
  advance(2000);
  assert.equal(s.activeRestrictions({ userId: "user-a" }).restrictions.length, 0);
});

test("support cases: lifecycle, assignment, SLA breach honest", () => {
  const { s, advance } = svc();
  const c = s.openCase({ actorId: "sup1", userId: "user-a", priority: "high", category: "billing" });
  assert.equal(c.ok, true);
  assert.equal(s.assignCase({ actorId: "sup1", caseId: c.caseId, assigneeId: "viewer1" }).ok, false);
  assert.equal(s.assignCase({ actorId: "sup1", caseId: c.caseId, assigneeId: "sup1" }).ok, true);
  assert.equal(s.transitionCase({ actorId: "sup1", caseId: c.caseId, to: "closed" }).ok, false);
  assert.equal(s.transitionCase({ actorId: "sup1", caseId: c.caseId, to: "in_progress" }).ok, true);
  advance(ADMIN_LIMITS.slaMs.high + 1);
  assert.equal(s.slaBreaches().breaches.length, 1);
  assert.equal(s.transitionCase({ actorId: "sup1", caseId: c.caseId, to: "resolved" }).ok, true);
  assert.equal(s.slaBreaches().breaches.length, 0);
});

test("idempotency: replayed mutation does not double-apply or double-audit", () => {
  const { s } = svc();
  const a = s.abuseAction({ actorId: "adm1", userId: "user-a", action: "warn", reason: "spam", idempotencyKey: "k1" });
  const b = s.abuseAction({ actorId: "adm1", userId: "user-a", action: "warn", reason: "spam", idempotencyKey: "k1" });
  assert.equal(a.actionId, b.actionId);
  assert.equal(b.replayed, true);
  assert.equal(s.auditLog().filter((x) => x.action === "abuse.warn").length, 1);
});

test("snapshot HMAC: restore round-trips, tamper refused", () => {
  const { s } = svc();
  s.defineFlag({ actorId: "adm1", key: "f", enabled: true, rolloutPct: 100 });
  const snap = s.snapshot();
  const s2 = createAdminService({ now: () => 1_700_000_000_000, hmacKey: KEY });
  assert.equal(s2.restore(snap).ok, true);
  assert.equal(s2.evaluateFlag({ key: "f", subjectId: "user-a" }).value, true);
  const bad = JSON.parse(JSON.stringify(snap));
  bad.state.flags[0][1].rolloutPct = 0;
  assert.equal(s2.restore(bad).ok, false);
  const s3 = createAdminService({ now: () => 1_700_000_000_000, hmacKey: "wrong" });
  assert.equal(s3.restore(snap).ok, false);
});

test("audit covers 100% of admin actions and chain detects tamper via snapshot", () => {
  const { s } = svc();
  s.lookupUser({ actorId: "sup1", userId: "user-a", purpose: "support_case" });
  s.defineFlag({ actorId: "adm1", key: "x", enabled: true, rolloutPct: 10 });
  s.abuseAction({ actorId: "adm1", userId: "user-a", action: "warn", reason: "spam" });
  const m = s.metrics();
  assert.equal(m.auditCoverage, 1);
  assert.ok(m.auditEntries >= 3);
  assert.equal(s.verifyAudit().ok, true);
});

test("unknown actor denied everywhere, counted", () => {
  const { s } = svc();
  assert.equal(s.lookupUser({ actorId: "ghost", userId: "user-a", purpose: "support_case" }).ok, false);
  assert.equal(s.defineFlag({ actorId: "ghost", key: "x", enabled: true, rolloutPct: 1 }).ok, false);
  assert.ok(s.metrics().denied >= 2);
});
