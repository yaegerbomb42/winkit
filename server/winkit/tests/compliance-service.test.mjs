// Step 97 — compliance readiness core tests.
import test from "node:test";
import assert from "node:assert/strict";
import { createComplianceService, COMPLIANCE_LIMITS, CHECKLIST } from "../daemon/platform/compliance-service.mjs";

const KEY = "test-hmac-key-step97";
const DAY = 86400000;
function svc(start = 1_700_000_000_000) {
  let t = start;
  const s = createComplianceService({ now: () => t, hmacKey: KEY });
  return { s, advance: (ms) => { t += ms; }, now: () => t };
}
function withStores(s) {
  s.registerStore({ accountId: "acct1", storeId: "db", dataClasses: ["profile", "runs"] });
  s.registerStore({ accountId: "acct1", storeId: "files", dataClasses: ["artifacts"] });
}

test("DSR lifecycle: SLA deadline, identity gate, fulfilled only when every store confirms", () => {
  const { s, now } = svc(); withStores(s);
  const r = s.openRequest({ accountId: "acct1", subjectId: "user-a", type: "export" });
  assert.equal(r.ok, true);
  assert.equal(r.deadline, now() + COMPLIANCE_LIMITS.slaMs.export);
  assert.equal(s.startRequest({ accountId: "acct1", requestId: r.requestId }).ok, false); // identity first
  assert.equal(s.verifyIdentity({ accountId: "acct1", requestId: r.requestId, method: "session" }).ok, true);
  assert.equal(s.startRequest({ accountId: "acct1", requestId: r.requestId }).ok, true);
  s.recordStoreResult({ accountId: "acct1", requestId: r.requestId, storeId: "db", outcome: "confirmed" });
  const early = s.completeRequest({ accountId: "acct1", requestId: r.requestId });
  assert.equal(early.status, "uncertain"); // files store never answered
  assert.equal(early.verdict, "UNCERTAIN");
  s.recordStoreResult({ accountId: "acct1", requestId: r.requestId, storeId: "files", outcome: "not_found" });
  const done = s.completeRequest({ accountId: "acct1", requestId: r.requestId });
  assert.equal(done.status, "fulfilled");
});

test("DSR with no registered stores is UNCERTAIN, never fake-fulfilled; unknown outcome blocks", () => {
  const { s } = svc();
  const r = s.openRequest({ accountId: "acct1", subjectId: "u1", type: "access" });
  s.verifyIdentity({ accountId: "acct1", requestId: r.requestId, method: "email_link" });
  s.startRequest({ accountId: "acct1", requestId: r.requestId });
  assert.equal(s.completeRequest({ accountId: "acct1", requestId: r.requestId }).verdict, "UNCERTAIN");
  const { s: s2 } = svc(); withStores(s2);
  const r2 = s2.openRequest({ accountId: "acct1", subjectId: "u1", type: "erasure" });
  s2.verifyIdentity({ accountId: "acct1", requestId: r2.requestId, method: "session" });
  s2.startRequest({ accountId: "acct1", requestId: r2.requestId });
  s2.recordStoreResult({ accountId: "acct1", requestId: r2.requestId, storeId: "db", outcome: "unknown" });
  s2.recordStoreResult({ accountId: "acct1", requestId: r2.requestId, storeId: "files", outcome: "confirmed" });
  assert.equal(s2.completeRequest({ accountId: "acct1", requestId: r2.requestId }).status, "uncertain");
});

test("overdue DSRs surface; invalid type/subject refused; idempotent open", () => {
  const { s, advance } = svc();
  assert.equal(s.openRequest({ accountId: "acct1", subjectId: "u1", type: "delete_everything" }).ok, false);
  assert.equal(s.openRequest({ accountId: "acct1", subjectId: "sk-" + "x".repeat(24), type: "access" }).ok, false);
  const a = s.openRequest({ accountId: "acct1", subjectId: "u1", type: "opt_out", idempotencyKey: "k1" });
  const b = s.openRequest({ accountId: "acct1", subjectId: "u1", type: "opt_out", idempotencyKey: "k1" });
  assert.equal(a.requestId, b.requestId); assert.equal(b.replayed, true);
  advance(COMPLIANCE_LIMITS.slaMs.opt_out + 1);
  assert.equal(s.overdueRequests({ accountId: "acct1" }).overdue.length, 1);
});

test("retention: TTL sweep plan expires old, holds legal-hold + fresh, unknown class UNCERTAIN", () => {
  const { s, now } = svc();
  assert.equal(s.defineRetentionPolicy({ accountId: "acct1", dataClass: "runs", ttlMs: 30 * DAY, legalBasis: "contract" }).ok, true);
  assert.equal(s.defineRetentionPolicy({ accountId: "acct1", dataClass: "runs", ttlMs: -1, legalBasis: "contract" }).ok, false);
  const hold = s.placeLegalHold({ accountId: "acct1", subjectId: "u1", dataClass: "runs", reason: "litigation" });
  assert.equal(hold.ok, true);
  const plan = s.retentionSweepPlan({ accountId: "acct1", records: [
    { recordId: "r-old", dataClass: "runs", subjectId: "u2", createdAt: now() - 31 * DAY },
    { recordId: "r-held", dataClass: "runs", subjectId: "u1", createdAt: now() - 31 * DAY },
    { recordId: "r-fresh", dataClass: "runs", subjectId: "u2", createdAt: now() - DAY },
    { recordId: "r-mystery", dataClass: "telemetry", subjectId: "u2", createdAt: now() - 999 * DAY },
  ]});
  assert.deepEqual(plan.expire, ["r-old"]);
  assert.equal(plan.held.length, 1); assert.equal(plan.held[0].recordId, "r-held");
  assert.match(plan.held[0].reason, /legal_hold/);
  assert.deepEqual(plan.uncertain, ["r-mystery"]);
  s.releaseLegalHold({ accountId: "acct1", holdId: hold.holdId });
  const plan2 = s.retentionSweepPlan({ accountId: "acct1", records: [
    { recordId: "r-held", dataClass: "runs", subjectId: "u1", createdAt: now() - 31 * DAY }]});
  assert.deepEqual(plan2.expire, ["r-held"]);
});

test("erasure blocked by legal hold completes partially with named reason", () => {
  const { s } = svc(); withStores(s);
  s.placeLegalHold({ accountId: "acct1", subjectId: "u1", dataClass: "runs", reason: "tax_audit" });
  const r = s.openRequest({ accountId: "acct1", subjectId: "u1", type: "erasure" });
  s.verifyIdentity({ accountId: "acct1", requestId: r.requestId, method: "session" });
  s.startRequest({ accountId: "acct1", requestId: r.requestId });
  s.recordStoreResult({ accountId: "acct1", requestId: r.requestId, storeId: "db", outcome: "confirmed" });
  s.recordStoreResult({ accountId: "acct1", requestId: r.requestId, storeId: "files", outcome: "confirmed" });
  const done = s.completeRequest({ accountId: "acct1", requestId: r.requestId });
  assert.equal(done.status, "partially_fulfilled");
  assert.match(done.reason, /legal_hold/);
});

test("consent: purpose-bound, versioned, withdraw honored, no dark-pattern defaults", () => {
  const { s } = svc();
  s.definePurpose({ accountId: "acct1", purpose: "marketing", version: 1 });
  assert.equal(s.checkConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing" }).granted, false); // deny-default
  assert.equal(s.recordConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing", version: 1, granted: true, defaulted: true }).ok, false);
  assert.equal(s.recordConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing", version: 1, granted: true }).ok, true);
  assert.equal(s.checkConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing" }).granted, true);
  s.definePurpose({ accountId: "acct1", purpose: "marketing", version: 2 }); // version bump invalidates old grant
  assert.equal(s.checkConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing" }).granted, false);
  s.recordConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing", version: 2, granted: true });
  s.withdrawConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing" });
  assert.equal(s.checkConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing" }).granted, false);
  assert.equal(s.checkConsent({ accountId: "acct1", subjectId: "u1", purpose: "unknown_purpose" }).verdict, "UNCERTAIN");
});

test("subprocessors: DPA status tracked, changes carry notice window", () => {
  const { s, now } = svc();
  assert.equal(s.registerSubprocessor({ accountId: "acct1", name: "hostco", purpose: "hosting", region: "us", dpaStatus: "signed", noticeDays: 30 }).ok, true);
  assert.equal(s.registerSubprocessor({ accountId: "acct1", name: "bad", purpose: "x", region: "us", dpaStatus: "probably" }).ok, false);
  const ch = s.updateSubprocessor({ accountId: "acct1", name: "hostco", region: "eu" });
  assert.equal(ch.ok, true);
  assert.equal(ch.effectiveAt, now() + 30 * DAY);
  assert.equal(s.listSubprocessors({ accountId: "acct1" }).subprocessors[0].region, "us"); // not yet effective
  assert.equal(s.pendingSubprocessorChanges({ accountId: "acct1" }).changes.length, 1);
});

test("age/region gate: deny-default, unknown is UNCERTAIN, rules enforced", () => {
  const { s } = svc();
  s.defineGateRule({ accountId: "acct1", region: "eu", minAge: 16, allowed: true });
  s.defineGateRule({ accountId: "acct1", region: "xx", minAge: 0, allowed: false });
  assert.equal(s.evaluateGate({ accountId: "acct1", region: "eu", ageYears: 20 }).allowed, true);
  assert.equal(s.evaluateGate({ accountId: "acct1", region: "eu", ageYears: 12 }).allowed, false);
  assert.equal(s.evaluateGate({ accountId: "acct1", region: "xx", ageYears: 40 }).allowed, false);
  const unk = s.evaluateGate({ accountId: "acct1", region: "zz", ageYears: 40 });
  assert.equal(unk.allowed, false); assert.equal(unk.verdict, "UNCERTAIN");
  const noAge = s.evaluateGate({ accountId: "acct1", region: "eu" });
  assert.equal(noAge.allowed, false); assert.equal(noAge.verdict, "UNCERTAIN");
});

test("readiness: evidence-only, missing/expired = UNCERTAIN, never fake pass", () => {
  const { s, now } = svc();
  const empty = s.readiness({ accountId: "acct1" });
  assert.equal(empty.score, 0);
  assert.equal(empty.items.every((i) => i.status === "UNCERTAIN"), true);
  assert.equal(empty.items.length, CHECKLIST.length);
  s.registerEvidence({ accountId: "acct1", control: CHECKLIST[0], status: "pass", evidenceRef: "doc-1", expiresAt: now() + DAY });
  s.registerEvidence({ accountId: "acct1", control: CHECKLIST[1], status: "fail", evidenceRef: "doc-2" });
  s.registerEvidence({ accountId: "acct1", control: CHECKLIST[2], status: "pass", evidenceRef: "doc-3", expiresAt: now() - 1 });
  const r = s.readiness({ accountId: "acct1" });
  assert.equal(r.items.find((i) => i.control === CHECKLIST[0]).status, "pass");
  assert.equal(r.items.find((i) => i.control === CHECKLIST[1]).status, "fail");
  assert.equal(r.items.find((i) => i.control === CHECKLIST[2]).status, "UNCERTAIN"); // expired
  assert.equal(r.score, 1 / CHECKLIST.length);
  assert.equal(s.registerEvidence({ accountId: "acct1", control: "made_up", status: "pass", evidenceRef: "x" }).ok, false);
});

test("account isolation: other account sees nothing", () => {
  const { s } = svc(); withStores(s);
  const r = s.openRequest({ accountId: "acct1", subjectId: "u1", type: "access" });
  assert.equal(s.requestStatus({ accountId: "acct2", requestId: r.requestId }).ok, false);
  assert.equal(s.overdueRequests({ accountId: "acct2" }).overdue.length, 0);
  assert.equal(s.readiness({ accountId: "acct2" }).score, 0);
  s.recordConsent; // noop
  s.definePurpose({ accountId: "acct1", purpose: "marketing", version: 1 });
  s.recordConsent({ accountId: "acct1", subjectId: "u1", purpose: "marketing", version: 1, granted: true });
  assert.equal(s.checkConsent({ accountId: "acct2", subjectId: "u1", purpose: "marketing" }).granted, false);
});

test("audit hash chain + snapshot HMAC round-trip, tamper refused", () => {
  const { s } = svc(); withStores(s);
  s.openRequest({ accountId: "acct1", subjectId: "u1", type: "access" });
  assert.equal(s.verifyAudit().ok, true);
  assert.ok(s.metrics().auditEntries >= 1);
  const snap = s.snapshot();
  const s2 = createComplianceService({ now: () => 1_700_000_000_000, hmacKey: KEY });
  assert.equal(s2.restore(snap).ok, true);
  assert.equal(s2.metrics().requests, 1);
  const bad = JSON.parse(JSON.stringify(snap));
  bad.state.requests[0][1].status = "fulfilled";
  assert.equal(s2.restore(bad).ok, false);
  const s3 = createComplianceService({ now: () => 1_700_000_000_000, hmacKey: "wrong" });
  assert.equal(s3.restore(snap).ok, false);
});

test("bounds: sweep input capped, raw subject id never in audit", () => {
  const { s } = svc();
  const many = Array.from({ length: COMPLIANCE_LIMITS.maxSweepRecords + 1 }, (_, i) =>
    ({ recordId: `r${i}`, dataClass: "runs", subjectId: "u1", createdAt: 0 }));
  assert.equal(s.retentionSweepPlan({ accountId: "acct1", records: many }).ok, false);
  s.openRequest({ accountId: "acct1", subjectId: "user-secret-name", type: "access" });
  assert.equal(JSON.stringify(s.auditLog()).includes("user-secret-name"), false);
});
