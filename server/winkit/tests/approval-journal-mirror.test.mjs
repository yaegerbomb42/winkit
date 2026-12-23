import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (reliability lane, queued triage from #816):
// server resolveApproval journals approval:pending (once, via seenApprovals)
// and approval:resolved into the owning run's journal, so replay/trajectory
// shows the human decision. The apps daemon journaled approval:pending via
// send() during a run but resolveApproval never journaled the resolution —
// replay of a local run showed the approval pending forever, and an approval
// resolved while no run was polling left no trajectory record at all.
// (Server also mints a one-time approval grant for gated credentialed
// actions; apps has no grant/gate system yet — queued separately, not here.)
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-journal-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");
const { resolveApproval, runJournals } = daemon;

let seq = 0;
function workspace({ runId = "run-current", seen = [] } = {}) {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-ws-"));
  fs.mkdirSync(path.join(runDir, "approvals"), { recursive: true });
  return { runDir, run: runId ? { runId } : null, seenApprovals: new Set(seen) };
}
function approval(w, { runId = "run-current", tool = "email_send" } = {}) {
  const id = (++seq).toString(16).padStart(16, "0");
  fs.writeFileSync(path.join(w.runDir, "approvals", id + ".json"),
    JSON.stringify({ id, status: "pending", tool, runId, input: "{}" }));
  return id;
}
function fakeJournal(runId) {
  const events = [];
  runJournals.set(runId, { append: (ev) => events.push(ev) });
  return events;
}

test("apps resolveApproval: approve journals pending once + resolved into owning run", () => {
  const w = workspace();
  const events = fakeJournal("run-current");
  const id = approval(w);
  const out = resolveApproval(w, id, "approve");
  assert.equal(out.status, "approved");
  assert.deepEqual(events.map((e) => e.event), ["approval:pending", "approval:resolved"]);
  assert.equal(events[1].approvalId, id);
  assert.equal(events[1].decision, "approve");
  assert.equal(events[1].status, "approved");
  assert.ok(w.seenApprovals.has(id), "pending marked seen so run poll does not re-journal it");
  runJournals.delete("run-current");
});

test("apps resolveApproval: deny after pending seen journals resolved only", () => {
  const w = workspace({ seen: [] });
  const events = fakeJournal("run-current");
  const id = approval(w);
  w.seenApprovals.add(id);
  const out = resolveApproval(w, id, "deny", "not now");
  assert.equal(out.status, "denied");
  assert.deepEqual(events.map((e) => e.event), ["approval:resolved"]);
  assert.equal(events[0].decision, "deny");
  runJournals.delete("run-current");
});

test("apps resolveApproval: approval for another run does not pollute current journal", () => {
  const w = workspace();
  const events = fakeJournal("run-current");
  const id = approval(w, { runId: "run-gone" });
  const out = resolveApproval(w, id, "approve");
  assert.equal(out.status, "approved", "resolution still succeeds without its journal");
  assert.deepEqual(events, [], "no events appended to a different run's trajectory");
  runJournals.delete("run-current");
});

test("apps resolveApproval: double resolve is 409 and journals nothing extra", () => {
  const w = workspace();
  const events = fakeJournal("run-current");
  const id = approval(w);
  resolveApproval(w, id, "approve");
  assert.throws(() => resolveApproval(w, id, "deny"), (e) => e.status === 409 || /already/.test(e.message));
  assert.equal(events.filter((e) => e.event === "approval:resolved").length, 1);
  runJournals.delete("run-current");
});
