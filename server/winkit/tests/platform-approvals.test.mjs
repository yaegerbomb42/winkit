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
  const payload = { to: "a@example.com", body: "secret sk-ant-abcdefghijklmnop" };
  const first = q.enqueue("alice", { idempotencyKey: "send:msg-1", action: "email.send", connector: "gmail", title: "Send email", args: payload });
  assert.equal(first.duplicate, false);
  assert.equal(first.entry.status, "pending");
  assert.match(first.entry.id, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(first.entry).includes("sk-ant-abcdefghijklmnop"), "stored args redacted");

  const dup = q.enqueue("alice", { idempotencyKey: "send:msg-1", action: "email.send", connector: "gmail", title: "Send email again", args: payload });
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

test("approval queue: active cap, dispatch marker write failure releases flight lock", async () => {
  const q = queue(tmp("winkit-approvals-cap-"));
  for (let i = 0; i < 80; i++) q.enqueue("alice", { idempotencyKey: "k" + i, action: "email.send" });
  assert.throws(() => q.enqueue("alice", { idempotencyKey: "k80", action: "email.send" }), (e) => e.code === "queue_full");
  assert.equal(q.enqueue("alice", { idempotencyKey: "k0", action: "email.send" }).duplicate, true, "duplicate still returns original at cap");
  assert.equal(q.enqueue("bob", { idempotencyKey: "k80", action: "email.send" }).duplicate, false, "cap is per user");

  const entry = q.enqueue("carol", { idempotencyKey: "x", action: "email.send" }).entry;
  q.resolve("carol", entry.id, "approve");
  const orig = q.writeUser.bind(q);
  let fail = true;
  q.writeUser = (...a) => { if (fail) { fail = false; throw new Error("ENOSPC"); } return orig(...a); };
  await assert.rejects(q.dispatch("carol", entry.id, async () => ({ ok: 1 })), /ENOSPC/);
  q.writeUser = orig;
  const retried = await q.dispatch("carol", entry.id, async () => ({ ok: 1 }));
  assert.equal(retried.status, "succeeded", "flight lock released after marker write failure");
});

test("approval dispatch: terminal persist failure after success recovers UNCERTAIN, never failed", async () => {
  const dir = tmp("winkit-approvals-persist-");
  const q = queue(dir);
  const entry = q.enqueue("alice", { idempotencyKey: "y", action: "email.send" }).entry;
  q.resolve("alice", entry.id, "approve");
  const orig = q.writeUser.bind(q);
  let writes = 0;
  q.writeUser = (...a) => { writes++; if (writes === 2) throw new Error("ENOSPC"); return orig(...a); };
  let calls = 0;
  await assert.rejects(q.dispatch("alice", entry.id, async () => { calls++; return { ok: 1 }; }), /ENOSPC/);
  assert.equal(calls, 1);
  const recovered = queue(dir).get("alice", entry.id);
  assert.equal(recovered.status, "uncertain", "executed-but-unrecorded is UNCERTAIN, not failed (no duplicate resend invite)");
});

test("approval queue: corrupt queue file fails closed, never silently resets (UNCERTAIN/dedupe preserved)", async () => {
  const fs = await import("node:fs");
  const dir = tmp("winkit-approvals-corrupt-");
  const q = queue(dir);
  const { entry } = q.enqueue("alice", { idempotencyKey: "send:1", action: "email.send" });
  q.resolve("alice", entry.id, "approve");
  const file = q.fileFor("alice");
  for (const bad of ["{corrupt", JSON.stringify({ v: 1, entries: "nope" }), JSON.stringify({ v: 2, entries: [] }), JSON.stringify([1, 2])]) {
    fs.writeFileSync(file, bad);
    assert.throws(() => q.list("alice"), (e) => e.code === "queue_corrupt", "list fails closed: " + bad.slice(0, 30));
    assert.throws(() => q.enqueue("alice", { idempotencyKey: "send:1", action: "email.send" }), (e) => e.code === "queue_corrupt", "same idempotency key cannot re-enqueue over corrupt evidence");
    assert.throws(() => q.resolve("alice", entry.id, "approve"), (e) => e.code === "queue_corrupt");
    await assert.rejects(q.dispatch("alice", entry.id, async () => ({ ok: 1 })), (e) => e.code === "queue_corrupt", "dispatch never runs on corrupt queue");
    assert.equal(fs.readFileSync(file, "utf8"), bad, "corrupt evidence is never overwritten");
  }
  // Missing file is still an honest empty queue (first use), other users unaffected.
  fs.rmSync(file);
  assert.deepEqual(q.list("alice"), []);
  assert.equal(q.enqueue("bob", { idempotencyKey: "send:1", action: "email.send" }).duplicate, false);
  // prune skips (never overwrites) a corrupt file and reports it.
  fs.writeFileSync(file, "{corrupt");
  const res = q.prune();
  assert.equal(res.corrupt, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "{corrupt");
});

test("approval enqueue: same idempotency key with different payload is a conflict, not silent duplicate", () => {
  const q = queue(tmp("winkit-approvals-fingerprint-"));
  const first = q.enqueue("alice", { idempotencyKey: "k1", action: "slack.post", connector: "slack", args: { channel: "C-safe", text: "hi" } });
  assert.equal(first.duplicate, false);
  const same = q.enqueue("alice", { idempotencyKey: "k1", action: "slack.post", connector: "slack", args: { text: "hi", channel: "C-safe" } });
  assert.equal(same.duplicate, true, "identical payload (key order aside) still dedupes");
  assert.equal(same.entry.id, first.entry.id);
  assert.throws(
    () => q.enqueue("alice", { idempotencyKey: "k1", action: "email.send", connector: "gmail", args: { to: "x@example.com" } }),
    (e) => e.code === "idempotency_conflict",
  );
  assert.throws(
    () => q.enqueue("alice", { idempotencyKey: "k1", action: "slack.post", connector: "slack", args: { channel: "C-other", text: "hi" } }),
    (e) => e.code === "idempotency_conflict",
  );
  assert.equal(q.list("alice").length, 1, "conflicting retry queued nothing");
});

test("approval payload binding: tampering after approve denies dispatch, executor never runs", async () => {
  const fs = await import("node:fs");
  const dir = tmp("winkit-approvals-binding-");
  const q = queue(dir);
  const { entry } = q.enqueue("alice", { idempotencyKey: "bind:1", action: "email.send", connector: "gmail", args: { to: "alice@example.com", body: "approved" } });
  const approved = q.resolve("alice", entry.id, "approve");
  assert.equal(approved.approvedPayloadFingerprint, approved.payloadFingerprint, "approval stamps the payload fingerprint");
  // Substitute the payload in the stored queue after human approval.
  const file = q.fileFor("alice");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.entries[0].args = { to: "attacker@example.com", body: "substituted" };
  fs.writeFileSync(file, JSON.stringify(data));
  let calls = 0;
  await assert.rejects(q.dispatch("alice", entry.id, async () => { calls++; return { ok: 1 }; }), (e) => e.code === "payload_mismatch");
  assert.equal(calls, 0, "substituted action never executes");
  assert.equal(q.get("alice", entry.id).status, "denied", "mismatch is terminal denial, not retryable");
});

test("approval payload binding: tampering before resolve cannot be approved or re-authorized", async () => {
  const fs = await import("node:fs");
  const dir = tmp("winkit-approvals-binding2-");
  const q = queue(dir);
  const { entry } = q.enqueue("alice", { idempotencyKey: "bind:2", action: "pr.merge", connector: "github", args: { owner: "o", repo: "r", pr: 3 } });
  const file = q.fileFor("alice");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.entries[0].args = { owner: "o", repo: "r", pr: 9 };
  fs.writeFileSync(file, JSON.stringify(data));
  assert.throws(() => q.resolve("alice", entry.id, "approve"), (e) => e.code === "payload_mismatch");
  assert.equal(q.get("alice", entry.id).status, "pending", "unapprovable until payload restored or denied");
  assert.equal(q.resolve("alice", entry.id, "deny").status, "denied", "deny still works on tampered entry");
});
