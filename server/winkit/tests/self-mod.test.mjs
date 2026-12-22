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
  assert.throws(() => p.apply(pr.id, { actor: "james" }), /not_approved/);
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
});

test("self-approval refused; distinct approver approves, apply bumps version once", () => {
  const p = setup(); const pr = propose(p);
  assert.throws(() => p.approve(pr.id, { actor: "agent" }), /self_approval/);
  p.approve(pr.id, { actor: "james" });
  const applied = p.apply(pr.id, { actor: "james" });
  assert.equal(applied.status, "applied");
  assert.equal(p.getTarget("agent-config").version, 2);
  assert.equal(p.getTarget("agent-config").value.effort, "high");
  assert.throws(() => p.apply(pr.id, { actor: "james" }), /not_approved/); // no double-apply
});

test("rollback restores snapshot; rollback of unapplied refused", () => {
  const p = setup(); const pr = propose(p);
  assert.throws(() => p.rollback(pr.id, { actor: "james" }), /not_applied/);
  p.approve(pr.id, { actor: "james" }); p.apply(pr.id, { actor: "james" });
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
  p.apply(b.id, { actor: "james" });
  assert.throws(() => p.apply(a.id, { actor: "james" }), /version_conflict/);
  assert.equal(p.getProposal(a.id).status, "conflict");
  assert.equal(p.getTarget("agent-config").value.effort, "low");
});

test("rollback after a later change is a conflict, not a clobber", () => {
  const p = setup(); const a = propose(p);
  p.approve(a.id, { actor: "james" }); p.apply(a.id, { actor: "james" });
  const b = propose(p, { idempotencyKey: "k2", patch: { effort: "low" } });
  p.approve(b.id, { actor: "james" }); p.apply(b.id, { actor: "james" });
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
  assert.throws(() => p.apply(pr.id, { actor: "james" }), /not_approved/);
});

test("audit log is append-only, sequenced and hash-chained; verify detects tamper", () => {
  const p = setup(); const pr = propose(p);
  p.approve(pr.id, { actor: "james" }); p.apply(pr.id, { actor: "james" }); p.rollback(pr.id, { actor: "james" });
  const log = p.auditLog();
  assert.deepEqual(log.map((e) => e.event), ["proposed", "approved", "applied", "rolled_back"]);
  assert.deepEqual(log.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(p.verifyAudit(log), true);
  const tampered = log.map((e) => ({ ...e })); tampered[1].actor = "agent";
  assert.equal(p.verifyAudit(tampered), false);
  log[0].event = "hacked"; // returned copy must not mutate internal log
  assert.equal(p.auditLog()[0].event, "proposed");
});

test("apply/rollback require a distinct non-empty string actor; failures mutate nothing", () => {
  const p = setup(); const pr = propose(p);
  p.approve(pr.id, { actor: "james" });
  const auditBefore = p.auditLog().length;
  for (const bad of [undefined, null, "", "   ", 42, {}, []])
    assert.throws(() => p.apply(pr.id, { actor: bad }), /invalid_actor/, String(bad));
  assert.throws(() => p.apply(pr.id), /invalid_actor/);
  for (const self of ["agent", " Agent ", "AGENT"])
    assert.throws(() => p.apply(pr.id, { actor: self }), /self_apply/, self);
  assert.equal(p.getProposal(pr.id).status, "approved");
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
  assert.equal(p.auditLog().length, auditBefore); // failed attempts not logged
  p.apply(pr.id, { actor: "james" });
  for (const bad of [undefined, "", "  ", 42, {}])
    assert.throws(() => p.rollback(pr.id, { actor: bad }), /invalid_actor/, String(bad));
  assert.throws(() => p.rollback(pr.id), /invalid_actor/);
  for (const self of ["agent", " agent", "Agent"])
    assert.throws(() => p.rollback(pr.id, { actor: self }), /self_rollback/, self);
  assert.equal(p.getProposal(pr.id).status, "applied");
  assert.equal(p.getTarget("agent-config").value.effort, "high");
  p.rollback(pr.id, { actor: "james" });
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
});

test("approve/deny validate actor type and normalize trim/case vs proposer", () => {
  const p = setup(); const pr = propose(p);
  for (const bad of [undefined, null, "", "   ", 42, {}]) {
    assert.throws(() => p.approve(pr.id, { actor: bad }), /invalid_actor/, String(bad));
    assert.throws(() => p.deny(pr.id, { actor: bad }), /invalid_actor/, String(bad));
  }
  for (const self of ["agent", " AGENT ", "Agent"]) {
    assert.throws(() => p.approve(pr.id, { actor: self }), /self_approval/, self);
    assert.throws(() => p.deny(pr.id, { actor: self }), /self_approval/, self);
  }
  assert.equal(p.getProposal(pr.id).status, "pending");
  p.deny(pr.id, { actor: " james " });
  assert.equal(p.getProposal(pr.id).status, "denied");
});

test("ttlMs must be finite and > 0; approved-but-unapplied proposals expire", () => {
  for (const ttlMs of [NaN, Infinity, -Infinity, 0, -1, "1000", null, {}])
    assert.throws(() => new SelfModificationProtocol({ ttlMs }), /invalid_ttl/, String(ttlMs));
  let t = 1_000; const p = setup(() => t); const pr = propose(p);
  p.approve(pr.id, { actor: "james" });
  t += 10_001;
  assert.throws(() => p.apply(pr.id, { actor: "james" }), /expired/);
  assert.equal(p.getProposal(pr.id).status, "expired");
  assert.equal(p.getTarget("agent-config").value.effort, "medium");
});

test("proposal cap counts pending+approved only; terminal/applied free slots", () => {
  const p = setup();
  const pending = [];
  for (let i = 0; i < 256; i++) pending.push(propose(p, { idempotencyKey: "c" + i, patch: { effort: "v" + i } }));
  assert.throws(() => propose(p, { idempotencyKey: "over", patch: { effort: "x" } }), /too_many_proposals/);
  for (const pr of pending) p.deny(pr.id, { actor: "james" });
  assert.equal(propose(p, { idempotencyKey: "after-deny", patch: { effort: "x" } }).status, "pending");

  const q = setup();
  const approved = [];
  for (let i = 0; i < 256; i++) {
    const pr = propose(q, { idempotencyKey: "c" + i, patch: { effort: "v" + i } });
    q.approve(pr.id, { actor: "james" }); approved.push(pr);
  }
  assert.throws(() => propose(q, { idempotencyKey: "over", patch: { effort: "x" } }), /too_many_proposals/);
  q.apply(approved[0].id, { actor: "james" }); // applied no longer counts
  assert.equal(propose(q, { idempotencyKey: "after-apply", patch: { effort: "after" } }).status, "pending");
});

test("audit entries bind patch content; verifyAudit pins length/head when given", () => {
  const p = setup(); const pr = propose(p);
  p.approve(pr.id, { actor: "james" }); p.apply(pr.id, { actor: "james" });
  const log = p.auditLog();
  assert.ok(pr.patchHash);
  assert.deepEqual(log.map((e) => e.patchHash), [pr.patchHash, pr.patchHash, pr.patchHash]);
  assert.equal(p.verifyAudit(log, { expectedLength: 3, expectedHead: log[2].hash }), true);
  assert.equal(p.verifyAudit(log, { expectedLength: 4 }), false);
  assert.equal(p.verifyAudit(log, { expectedHead: "deadbeef" }), false);
  const swapped = log.map((e) => ({ ...e })); swapped[0].patchHash = "0".repeat(64);
  assert.equal(p.verifyAudit(swapped), false);
});

test("denylist covers token/jwt/signingKey shapes and secret-looking values, not legit config", () => {
  const p = setup();
  const keys = ["token", "api_token", "apiToken", "jwt", "signingKey", "authToken", "bearer", "sessionId", "clientSecret", "refresh_token"];
  for (const [i, k] of keys.entries())
    assert.throws(() => propose(p, { idempotencyKey: "d" + i, patch: { [k]: "x" } }), /forbidden_key/, k);
  const values = ["sk-" + "a".repeat(24), "ghp_" + "b".repeat(24),
    ["eyJ" + "a".repeat(10), "eyJ" + "b".repeat(10), "c".repeat(10)].join(".")];
  for (const [i, v] of values.entries())
    assert.throws(() => propose(p, { idempotencyKey: "v" + i, patch: { note: v } }), /forbidden_value/);
  const legit = propose(p, { idempotencyKey: "legit", patch: { maxTokens: 1000, tokenBudget: 5, author: "x", authEnabled: true, pinned: true, sessionTimeout: 30 } });
  assert.equal(legit.status, "pending");
});

test("dotted and empty patch keys rejected (diff-path ambiguity)", () => {
  const p = setup();
  assert.throws(() => propose(p, { patch: { "a.b": 1 } }), /invalid_key/);
  assert.throws(() => propose(p, { idempotencyKey: "k2", patch: { nested: { "x.y": 1 } } }), /invalid_key/);
  assert.throws(() => propose(p, { idempotencyKey: "k3", patch: { "": 1 } }), /invalid_key/);
});

test("propose clones once before validating (getter cannot swap the value)", () => {
  const p = setup();
  let calls = 0;
  const patch = { get effort() { calls += 1; return calls === 1 ? "high" : "low"; } };
  const pr = propose(p, { patch });
  assert.equal(calls, 1);
  assert.equal(pr.patch.effort, "high");
  assert.deepEqual(pr.diff, [{ path: "effort", before: "medium", after: "high" }]);
  assert.throws(() => propose(p, { idempotencyKey: "circ", patch: (() => { const o = {}; o.self = o; return o; })() }), /invalid_patch/);
});

test("idGen collisions regenerate and never overwrite an existing proposal", () => {
  const ids = ["dup", "dup", "unique"];
  const p = new SelfModificationProtocol({ now: () => 1_000, ttlMs: 10_000, idGen: () => ids.shift() });
  p.registerTarget({ id: "agent-config", kind: "config", value: { effort: "medium" } });
  const a = propose(p);
  const b = propose(p, { idempotencyKey: "k2", patch: { effort: "low" } });
  assert.equal(a.id, "dup"); assert.equal(b.id, "unique");
  assert.equal(p.getProposal("dup").patch.effort, "high");
  const q = new SelfModificationProtocol({ now: () => 1_000, ttlMs: 10_000, idGen: () => "same" });
  q.registerTarget({ id: "agent-config", kind: "config", value: { effort: "medium" } });
  propose(q);
  assert.throws(() => propose(q, { idempotencyKey: "k2", patch: { effort: "low" } }), /id_collision/);
});

test("repeated rollback conflicts log once; audit truncates behind a verifiable marker", () => {
  const p = setup(); const a = propose(p);
  p.approve(a.id, { actor: "james" }); p.apply(a.id, { actor: "james" });
  const b = propose(p, { idempotencyKey: "k2", patch: { effort: "low" } });
  p.approve(b.id, { actor: "james" }); p.apply(b.id, { actor: "james" });
  for (let i = 0; i < 3; i++)
    assert.throws(() => p.rollback(a.id, { actor: "james" }), /version_conflict/);
  assert.equal(p.auditLog().filter((e) => e.event === "rollback_conflict").length, 1);

  const q = setup();
  for (let i = 0; i < 2_100; i++) {
    const pr = propose(q, { idempotencyKey: "t" + i, patch: { effort: "v" + i } });
    q.deny(pr.id, { actor: "james" });
  }
  const log = q.auditLog();
  assert.ok(log.length <= 4_096, "audit bounded, got " + log.length);
  assert.equal(log[0].event, "audit_truncated");
  assert.ok(log[0].droppedTotal > 0);
  assert.equal(log[log.length - 1].seq, 4_200);
  assert.equal(q.verifyAudit(log), true);
});

test("terminal proposals prune past retention; replayed pruned key is treated as new", () => {
  const p = setup();
  let first;
  for (let i = 0; i < 1_030; i++) {
    const pr = propose(p, { idempotencyKey: "p" + i, patch: { effort: "v" + i } });
    if (i === 0) first = pr;
    p.deny(pr.id, { actor: "james" });
  }
  assert.equal(p.getProposal(first.id), null);
  const replay = propose(p, { idempotencyKey: "p0", patch: { effort: "v0" } });
  assert.notEqual(replay.id, first.id);
  assert.equal(replay.status, "pending");
});

test("registerTarget caps count and value size", () => {
  const p = setup();
  assert.throws(() => p.registerTarget({ id: "big", kind: "config", value: { blob: "x".repeat(70_000) } }), /too_large/);
  const q = new SelfModificationProtocol({ now: () => 1_000, ttlMs: 10_000 });
  for (let i = 0; i < 256; i++) q.registerTarget({ id: "t" + i, kind: "config", value: { x: 1 } });
  assert.throws(() => q.registerTarget({ id: "one-more", kind: "config", value: { x: 1 } }), /too_many_targets/);
});
