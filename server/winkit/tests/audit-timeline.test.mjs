import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const a = await import("../src/lib/auditTimeline.ts");

const T = 1_700_000_000_000;
const ev = (over = {}) => ({
  t: new Date(T).toISOString(),
  adapterId: "github",
  action: "create-pr",
  scope: { decision: "allow", reasons: [] },
  outcome: "ok",
  ...over,
});

test("normalize: newest-first input becomes oldest-first, fields carried", () => {
  const items = a.normalizeAuditEvents([
    ev({ t: new Date(T + 5000).toISOString(), action: "merge", durationMs: 812.4, surface: "workspace", surfaceSource: "policy" }),
    ev(),
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].at, T);
  assert.equal(items[1].action, "merge");
  assert.equal(items[1].durationMs, 812);
  assert.equal(items[1].surface, "workspace (policy)");
  assert.equal(items[0].severity, "ok");
});

test("normalize: untimed/unparseable events dropped, duplicates collapse", () => {
  const items = a.normalizeAuditEvents([ev(), ev(), ev({ t: "not-a-date" }), ev({ t: undefined }), ev({ t: 0 })]);
  assert.equal(items.length, 1);
  assert.equal(a.auditEventTime(T), T);
  assert.equal(a.auditEventTime(""), null);
  assert.equal(a.auditEventTime(-5), null);
});

test("severity: only recorded denial/error count, never inferred", () => {
  const sev = (over) => a.normalizeAuditEvents([ev(over)])[0].severity;
  assert.equal(sev({ scope: { decision: "deny", reasons: ["egress"] }, outcome: "ok" }), "denied");
  assert.equal(sev({ scope: undefined, outcome: "error" }), "error");
  assert.equal(sev({ scope: undefined, outcome: "failed" }), "error");
  assert.equal(sev({ scope: undefined, outcome: undefined, action: "delete-everything" }), "info");
  assert.equal(sev({ scope: { decision: "allow" }, outcome: undefined }), "ok");
});

test("detail: approval + reasons, reason fallback, absent stays null", () => {
  const [withApproval] = a.normalizeAuditEvents([
    ev({ approval: { tier: "write", action: "approve", decidedBy: "user" }, scope: { decision: "allow", reasons: ["host allowlisted"] } }),
  ]);
  assert.equal(withApproval.detail, "approval write/approve by user — host allowlisted");
  const [withReason] = a.normalizeAuditEvents([ev({ scope: undefined, reason: "no surface" })]);
  assert.equal(withReason.detail, "no surface");
  const [bare] = a.normalizeAuditEvents([ev({ scope: undefined })]);
  assert.equal(bare.detail, null);
  assert.equal(bare.decision, null);
});

test("window: slack both sides, running extends end, untimed entries = no window", () => {
  const items = a.normalizeAuditEvents([
    ev({ t: new Date(T - 60_000).toISOString(), action: "just-before" }),
    ev({ t: new Date(T - 10 * 60_000).toISOString(), action: "long-before" }),
    ev({ t: new Date(T + 30_000).toISOString(), action: "inside" }),
    ev({ t: new Date(T + 10 * 60_000).toISOString(), action: "after" }),
  ]);
  const entryTimes = [T, T + 60_000];
  assert.deepEqual(a.auditItemsInWindow(items, entryTimes).map((i) => i.action), ["just-before", "inside"]);
  // Live run: an audit event after the last entry but before now is included.
  assert.deepEqual(
    a.auditItemsInWindow(items, entryTimes, { running: true, now: T + 10 * 60_000 }).map((i) => i.action),
    ["just-before", "inside", "after"],
  );
  // Idle with a stale now does not extend.
  assert.equal(a.auditItemsInWindow(items, entryTimes, { running: false, now: T + 10 * 60_000 }).length, 2);
  assert.deepEqual(a.auditItemsInWindow(items, [undefined, null]), []);
  assert.equal(a.auditWindow([]), null);
});

test("filter: query matches adapter/action/decision, errorsOnly keeps denied+error", () => {
  const items = a.normalizeAuditEvents([
    ev(),
    ev({ t: new Date(T + 1).toISOString(), adapterId: "shell", action: "exec", scope: { decision: "deny", reasons: ["egress open"] }, outcome: undefined }),
    ev({ t: new Date(T + 2).toISOString(), adapterId: "mail", action: "send", scope: undefined, outcome: "error" }),
  ]);
  assert.deepEqual(a.filterAuditItems(items, { query: "SHELL" }).map((i) => i.adapterId), ["shell"]);
  assert.deepEqual(a.filterAuditItems(items, { query: "deny" }).map((i) => i.adapterId), ["shell"]);
  assert.deepEqual(a.filterAuditItems(items, { errorsOnly: true }).map((i) => i.adapterId), ["shell", "mail"]);
  assert.equal(a.filterAuditItems(items, {}).length, 3);
});

test("merge: interleaves by time, untimed blocks attract nothing, tail appended", () => {
  const items = a.normalizeAuditEvents([
    ev({ t: new Date(T - 1000).toISOString(), action: "before" }),
    ev({ t: new Date(T + 1500).toISOString(), action: "middle" }),
    ev({ t: new Date(T + 9000).toISOString(), action: "tail" }),
  ]);
  const blocks = [
    { name: "untimed", at: null },
    { name: "b1", at: T },
    { name: "b2", at: T + 2000 },
  ];
  const rows = a.mergeAuditIntoBlocks(blocks, (b) => b.at, items);
  assert.deepEqual(
    rows.map((r) => (r.kind === "block" ? r.block.name : `audit:${r.item.action}`)),
    ["untimed", "audit:before", "b1", "audit:middle", "b2", "audit:tail"],
  );
  assert.deepEqual(a.mergeAuditIntoBlocks(blocks, (b) => b.at, []).map((r) => r.kind), ["block", "block", "block"]);
});
