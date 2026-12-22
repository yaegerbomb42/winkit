// Step 71 — self-modification safety protocol.
import test from "node:test";
import assert from "node:assert/strict";
import { SelfModificationProtocol } from "../daemon/platform/self-mod.mjs";

function setup(now = () => 1_000) {
  const p = new SelfModificationProtocol({ now, ttlMs: 10_000 });
  p.registerTarget({ id: "agent-config", kind: "config", value: { effort: "medium", budget: { dailyUsd: 5 }, tools: { shell: false } } });
  p.registerTarget({ id: "skill:notes", kind: "skill", value: { prompt: "be brief" } });
  return p;
}
const propose = (p, over = {}) => p.propose({ targetId: "agent-config", actor: "agent", rationale: "faster", idempotencyKey: "k1", patch: { effort: "high" }, ...over });

test("no unapproved self-change: apply before approval is refused, value untouched", () => {
  const p = setup(); const pr = propose(p);
  assert.equal(pr.status, "pending");
  assert.deepEqual(pr.diff, [{ path: "effort", before: "medium", after: "high" }]);
  assert.throws(() => p.apply(pr.id), /not_approved/);
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
});

test("self-approval refused; distinct approver approves, apply bumps version once", () => {
  const p = setup(); const pr = propose(p);
  assert.throws(() => p.approve(pr.id, { actor: "agent" }), /self_approval/);
  p.approve(pr.id, { actor: "james" });
  const applied = p.apply(pr.id);
  assert.equal(applied.status, "applied");
  assert.equal(p.getTarget("agent-config").version, 2);
  assert.equal(p.getTarget("agent-config").value.effort, "high");
  assert.throws(() => p.apply(pr.id), /not_approved/); // no double-apply
});

test("rollback restores snapshot; rollback of unapplied refused", () => {
  const p = setup(); const pr = propose(p);
  assert.throws(() => p.rollback(pr.id, { actor: "james" }), /not_applied/);
  p.approve(pr.id, { actor: "james" }); p.apply(pr.id);
  p.rollback(pr.id, { actor: "james" });
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
  assert.equal(p.getProposal(pr.id).status, "rolled_back");
});

test("risk: permission/spend paths are high, tool/skill at least medium, plain config low", () => {
  const p = setup();
  assert.equal(propose(p).risk, "low");
  assert.equal(p.propose({ targetId: "agent-config", actor: "agent", rationale: "x", idempotencyKey: "k2", patch: { tools: { shell: true } } }).risk, "high");
  assert.equal(p.propose({ targetId: "agent-config", actor: "agent", rationale: "x", idempotencyKey: "k3", patch: { budget: { dailyUsd: 500 } } }).risk, "high");
  assert.equal(p.propose({ targetId: "skill:notes", actor: "agent", rationale: "x", idempotencyKey: "k4", patch: { prompt: "be verbose" } }).risk, "medium");
});

test("secret-bearing and prototype-polluting patches rejected outright", () => {
  const p = setup();
  for (const [i, patch] of [{ apiKey: "sk-x" }, { nested: { accessToken: "t" } }, JSON.parse('{"__proto__":{"polluted":1}}'), { constructor: { prototype: {} } }].entries())
    assert.throws(() => propose(p, { idempotencyKey: "s" + i, patch }), /forbidden_key/, JSON.stringify(patch));
  assert.equal({}.polluted, undefined);
});

test("CAS: target moved since proposal -> apply refused as conflict, never overwrites", () => {
  const p = setup();
  const a = propose(p);
  const b = propose(p, { idempotencyKey: "k2", patch: { effort: "low" } });
  p.approve(a.id, { actor: "james" }); p.approve(b.id, { actor: "james" });
  p.apply(b.id);
  assert.throws(() => p.apply(a.id), /version_conflict/);
  assert.equal(p.getProposal(a.id).status, "conflict");
  assert.equal(p.getTarget("agent-config").value.effort, "low");
});

test("rollback after a later change is a conflict, not a clobber", () => {
  const p = setup(); const a = propose(p);
  p.approve(a.id, { actor: "james" }); p.apply(a.id);
  const b = propose(p, { idempotencyKey: "k2", patch: { effort: "low" } });
  p.approve(b.id, { actor: "james" }); p.apply(b.id);
  assert.throws(() => p.rollback(a.id, { actor: "james" }), /version_conflict/);
  assert.equal(p.getTarget("agent-config").value.effort, "low");
});

test("expiry: stale pending proposal cannot be approved or applied", () => {
  let t = 1_000; const p = setup(() => t); const pr = propose(p);
  t += 10_001;
  assert.throws(() => p.approve(pr.id, { actor: "james" }), /expired/);
  assert.equal(p.getProposal(pr.id).status, "expired");
});

test("idempotency: same key+payload returns original; same key different payload refused", () => {
  const p = setup(); const a = propose(p); const b = propose(p);
  assert.equal(a.id, b.id);
  assert.throws(() => propose(p, { patch: { effort: "low" } }), /idempotency_conflict/);
});

test("no-op, unknown target, oversize and non-object patches refused; deny is terminal", () => {
  const p = setup();
  assert.throws(() => propose(p, { patch: { effort: "medium" } }), /no_op/);
  assert.throws(() => propose(p, { targetId: "nope" }), /unknown_target/);
  assert.throws(() => propose(p, { patch: { effort: "x".repeat(20_000) } }), /too_large/);
  assert.throws(() => propose(p, { patch: "high" }), /invalid_patch/);
  const pr = propose(p); p.deny(pr.id, { actor: "james" });
  assert.throws(() => p.approve(pr.id, { actor: "james" }), /not_pending/);
  assert.throws(() => p.apply(pr.id), /not_approved/);
});

test("audit log is append-only, sequenced and hash-chained; verify detects tamper", () => {
  const p = setup(); const pr = propose(p);
  p.approve(pr.id, { actor: "james" }); p.apply(pr.id); p.rollback(pr.id, { actor: "james" });
  const log = p.auditLog();
  assert.deepEqual(log.map((e) => e.event), ["proposed", "approved", "applied", "rolled_back"]);
  assert.deepEqual(log.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(p.verifyAudit(log), true);
  const tampered = log.map((e) => ({ ...e })); tampered[1].actor = "agent";
  assert.equal(p.verifyAudit(tampered), false);
  log[0].event = "hacked"; // returned copy must not mutate internal log
  assert.equal(p.auditLog()[0].event, "proposed");
});
