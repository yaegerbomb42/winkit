// Platform lane: approval queue with exactly-once external actions.
// Duplicate idempotency keys are refused; duplicate resolve/dispatch refused;
// UNCERTAIN outcomes are terminal and never auto-resent (explicit re-auth only).
import test from "node:test";
import assert from "node:assert/strict";
import { tmp } from "./helpers.mjs";
import { ApprovalQueue, approvalNotification } from "../daemon/platform/approvals.mjs";

function queue(dir, now = () => 1_700_000_000_000) {
  return new ApprovalQueue({ dir, now, retentionMs: 60_000 });
}

test("approval queue: enqueue is idempotent-refusing on duplicate key, per user", () => {
  const q = queue(tmp("winkit-approvals-"));
  const first = q.enqueue("alice", { idempotencyKey: "send:msg-1", action: "email.send", connector: "gmail", title: "Send email", args: { to: "a@example.com", body: "secret sk-ant-abcdefghijklmnop" } });
  assert.equal(first.duplicate, false);
  assert.equal(first.entry.status, "pending");
  assert.match(first.entry.id, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(first.entry).includes("sk-ant-abcdefghijklmnop"), "stored args redacted");

  const dup = q.enqueue("alice", { idempotencyKey: "send:msg-1", action: "email.send", connector: "gmail", title: "Send email again", args: {} });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.entry.id, first.entry.id, "duplicate key returns the original entry, no second action");
  assert.equal(q.list("alice").length, 1);

  // Same key for another user is a separate queue (isolation).
  const bob = q.enqueue("bob", { idempotencyKey: "send:msg-1", action: "email.send", connector: "gmail", title: "Bob send" });
  assert.equal(bob.duplicate, false);
  assert.notEqual(bob.entry.id, first.entry.id);
  assert.equal(q.get("bob", first.entry.id), null, "cross-user lookup is uniform not-found");

  assert.throws(() => q.enqueue("alice", { idempotencyKey: "", action: "email.send" }), /idempotencyKey/);
  assert.throws(() => q.enqueue("alice", { idempotencyKey: "k-1", action: "" }), /action/);
});

test("approval resolution: only pending resolves, duplicate decisions refused", async () => {
  const q = queue(tmp("winkit-approvals-resolve-"));
  const { entry } = q.enqueue("alice", { idempotencyKey: "pr:merge:7", action: "pr.merge", connector: "github", title: "Merge PR #7" });
  await assert.rejects(q.dispatch("alice", entry.id, async () => ({ ok: true })), (e) => e.code === "not_approved");

  const approved = q.resolve("alice", entry.id, "approve", { actor: "alice", note: "ok" });
  assert.equal(approved.status, "approved");
  assert.equal(approved.approvedBy, "alice");

  assert.throws(() => q.resolve("alice", entry.id, "approve"), (e) => e.code === "already_resolved");
  assert.throws(() => q.resolve("alice", entry.id, "deny"), (e) => e.code === "already_resolved");
  assert.throws(() => q.resolve("alice", entry.id, "maybe"), (e) => e.code === "invalid_decision");
  assert.throws(() => q.resolve("bob", entry.id, "approve"), (e) => e.code === "not_found");

  const denied = q.enqueue("alice", { idempotencyKey: "x:1", action: "email.delete", connector: "gmail", title: "Delete" });
  const d = q.resolve("alice", denied.entry.id, "deny", { note: "no" });
  assert.equal(d.status, "denied");
  await assert.rejects(q.dispatch("alice", denied.entry.id, async () => ({ ok: true })), (e) => e.code === "not_approved");
});

test("approval dispatch: exactly once even under concurrent/duplicate dispatch calls", async () => {
  const dir = tmp("winkit-approvals-dispatch-");
  const q = queue(dir);
  const { entry } = q.enqueue("alice", { idempotencyKey: "email:1", action: "email.send", connector: "gmail", title: "Send" });
  q.resolve("alice", entry.id, "approve");

  let calls = 0;
  const executor = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return { messageId: "m-1" };
  };
  const p1 = q.dispatch("alice", entry.id, executor);
  const p2 = q.dispatch("alice", entry.id, executor);
  await assert.rejects(p2, (e) => e.code === "dispatch_in_flight");
  const done = await p1;
  assert.equal(done.status, "succeeded");
  assert.equal(done.dispatch.attempts, 1);
  assert.deepEqual(done.dispatch.result, { messageId: "m-1" });
  assert.equal(calls, 1);

  // Duplicate dispatch after success is refused; executor never runs again.
  await assert.rejects(q.dispatch("alice", entry.id, executor), (e) => e.code === "already_dispatched");
  assert.equal(calls, 1);

  // Persisted state survives reload: still refused, still exactly once.
  const q2 = queue(dir);
  const reloaded = q2.get("alice", entry.id);
  assert.equal(reloaded.status, "succeeded");
  await assert.rejects(q2.dispatch("alice", entry.id, executor), (e) => e.code === "already_dispatched");
  assert.equal(calls, 1);
  assert.equal(q2.enqueue("alice", { idempotencyKey: "email:1", action: "email.send", connector: "gmail", title: "Send" }).duplicate, true);
});

test("approval dispatch: definite failure is terminal, UNCERTAIN never auto-resends", async () => {
  const dir = tmp("winkit-approvals-uncertain-");
  const q = queue(dir);

  const failEntry = q.enqueue("alice", { idempotencyKey: "slack:1", action: "slack.post", connector: "slack", title: "Post" }).entry;
  q.resolve("alice", failEntry.id, "approve");
  const failed = await q.dispatch("alice", failEntry.id, async () => { throw Object.assign(new Error("HTTP 400 bad request"), { code: "BAD_REQUEST" }); });
  assert.equal(failed.status, "failed");
  assert.match(failed.dispatch.error, /400/);
  await assert.rejects(q.dispatch("alice", failEntry.id, async () => ({ ok: true })), (e) => e.code === "already_dispatched");

  const uEntry = q.enqueue("alice", { idempotencyKey: "email:2", action: "email.send", connector: "gmail", title: "Send 2" }).entry;
  q.resolve("alice", uEntry.id, "approve");
  let uCalls = 0;
  const uncertain = await q.dispatch("alice", uEntry.id, async () => {
    uCalls++;
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET", uncertain: true });
  });
  assert.equal(uncertain.status, "uncertain");
  assert.equal(uCalls, 1);

  // Never auto-resend: every dispatch attempt on UNCERTAIN is refused, even after reload.
  await assert.rejects(q.dispatch("alice", uEntry.id, async () => { uCalls++; return { ok: true }; }), (e) => e.code === "uncertain_no_auto_resend");
  const q2 = queue(dir);
  await assert.rejects(q2.dispatch("alice", uEntry.id, async () => { uCalls++; return { ok: true }; }), (e) => e.code === "uncertain_no_auto_resend");
  assert.equal(uCalls, 1);
  // Resolving an uncertain entry is also refused.
  assert.throws(() => q2.resolve("alice", uEntry.id, "approve"), (e) => e.code === "already_resolved");

  // Explicit human re-auth (confirm:true) allows a new dispatch; still gated.
  assert.throws(() => q2.reauthorizeUncertain("alice", uEntry.id, { confirm: false }), (e) => e.code === "confirm_required");
  const re = q2.reauthorizeUncertain("alice", uEntry.id, { confirm: true, actor: "alice", note: "verified not sent" });
  assert.equal(re.status, "approved");
  const sent = await q2.dispatch("alice", uEntry.id, async () => { uCalls++; return { messageId: "m-2" }; });
  assert.equal(sent.status, "succeeded");
  assert.equal(uCalls, 2);
});

test("approval dispatch: crash mid-flight recovers as UNCERTAIN, never resent after restart", async () => {
  const dir = tmp("winkit-approvals-crash-");
  const q = queue(dir);
  const { entry } = q.enqueue("alice", { idempotencyKey: "email:crash", action: "email.send", connector: "gmail", title: "Crash" });
  q.resolve("alice", entry.id, "approve");
  // Simulate a crash after persisting the dispatching transition: executor hangs forever.
  const hung = q.dispatch("alice", entry.id, () => new Promise(() => {}));
  hung.catch(() => {});
  // Reload from disk while the first process is "dead".
  const q2 = queue(dir);
  const recovered = q2.get("alice", entry.id);
  assert.equal(recovered.status, "uncertain");
  assert.match(recovered.dispatch.error, /interrupted/);
  let calls = 0;
  await assert.rejects(q2.dispatch("alice", entry.id, async () => { calls++; return {}; }), (e) => e.code === "uncertain_no_auto_resend");
  assert.equal(calls, 0);
});

test("approval notifications: pure idempotent builders", () => {
  const entry = { id: "abcdefabcdefabcd", idempotencyKey: "email:9", action: "email.send", connector: "gmail", title: "Send " + "sk-ant-abcdefghijklmnop", status: "approved" };
  const n1 = approvalNotification(entry, "resolved");
  const n2 = approvalNotification(entry, "resolved");
  assert.deepEqual(n1, n2);
  assert.equal(n1.idempotencyKey, "email:9:resolved");
  assert.equal(n1.entryId, entry.id);
  assert.ok(!n1.title.includes("sk-ant-abc"));
  const u = approvalNotification(entry, "uncertain");
  assert.match(u.body, /not retried automatically/i);
  assert.throws(() => approvalNotification(entry, "bogus"), /event/);
});

test("approval queue retention prunes only old terminal entries", () => {
  let clock = 1_700_000_000_000;
  const dir = tmp("winkit-approvals-retention-");
  const q = new ApprovalQueue({ dir, now: () => clock, retentionMs: 5_000 });
  const pending = q.enqueue("alice", { idempotencyKey: "p:1", action: "email.send", connector: "gmail", title: "p" }).entry;
  const terminal = q.enqueue("alice", { idempotencyKey: "p:2", action: "email.send", connector: "gmail", title: "t" }).entry;
  q.resolve("alice", terminal.id, "deny");
  clock += 10_000;
  const pruned = q.prune();
  assert.equal(pruned.pruned, 1);
  assert.equal(q.get("alice", terminal.id), null);
  assert.ok(q.get("alice", pending.id), "pending approvals are never silently dropped");
});
