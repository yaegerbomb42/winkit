import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const n = await import("../src/lib/runNotify.ts");

const run = (id, phase, extra = {}) => ({ id, label: `Task ${id}`, phase, ...extra });
const snap = (runs = [], approvals = []) => ({ runs, approvals });
const base = { enabled: true, permission: "granted", visible: false, now: 100_000 };

test("running -> completed while backgrounded notifies on every channel", () => {
  const { decisions, suppressed } = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", "completed", { startedAt: 0 })]), base);
  assert.equal(suppressed.length, 0);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].kind, "finished");
  assert.equal(decisions[0].key, "run:r1:completed");
  assert.deepEqual(
    { b: decisions[0].channels.browser, t: decisions[0].channels.titleBadge, toast: decisions[0].channels.toastOnReturn, h: decisions[0].channels.history },
    { b: true, t: true, toast: true, h: true },
  );
});

test("running -> error is failed, running -> stopped is stopped, unknown outcome is honestly 'ended'", () => {
  for (const [phase, kind] of [["error", "failed"], ["stopped", "stopped"], ["ended", "ended"]]) {
    const { decisions } = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", phase, { startedAt: 0 })]), base);
    assert.equal(decisions.length, 1, phase);
    assert.equal(decisions[0].kind, kind, phase);
  }
  const ended = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", "ended", { startedAt: 0 })]), base).decisions[0];
  assert.match(ended.body, /see how it ended/);
  assert.doesNotMatch(ended.title, /finished/i);
});

test("paused -> completed still notifies; running -> paused / running does not", () => {
  assert.equal(n.diffNotify(snap([run("r1", "paused", { startedAt: 0 })]), snap([run("r1", "completed", { startedAt: 0 })]), base).decisions.length, 1);
  assert.equal(n.diffNotify(snap([run("r1", "running")]), snap([run("r1", "paused")]), base).decisions.length, 0);
  assert.equal(n.diffNotify(snap([run("r1", "running")]), snap([run("r1", "running")]), base).decisions.length, 0);
});

test("foreground finish is history-only: no browser pop-up, no badge, no toast", () => {
  const { decisions } = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", "completed", { startedAt: 0 })]), { ...base, visible: true });
  assert.equal(decisions.length, 1);
  assert.deepEqual(
    { b: decisions[0].channels.browser, t: decisions[0].channels.titleBadge, toast: decisions[0].channels.toastOnReturn, h: decisions[0].channels.history },
    { b: false, t: false, toast: false, h: true },
  );
});

test("first observation never notifies (hydrated terminal run / pending approval)", () => {
  const { decisions, suppressed } = n.diffNotify(null, snap([run("r1", "completed")], [{ id: "a1", tool: "Bash", reason: "rm" }]), base);
  assert.equal(decisions.length, 0);
  assert.deepEqual(suppressed.map((s) => s.reason), ["first-observation", "first-observation"]);
});

test("run appearing already-terminal mid-session is baseline, not news", () => {
  const { decisions, suppressed } = n.diffNotify(snap([]), snap([run("r9", "completed")]), base);
  assert.equal(decisions.length, 0);
  assert.equal(suppressed[0].reason, "first-observation");
});

test("dedupe: same outcome re-observed, and seen keys from history, never re-notify", () => {
  const prev = snap([run("r1", "completed", { startedAt: 0 })]);
  const again = n.diffNotify(prev, snap([run("r1", "completed", { startedAt: 0 })]), base);
  assert.equal(again.decisions.length, 0);
  assert.equal(again.suppressed[0].reason, "duplicate");
  // Even if a snapshot flip-flops back through running (reconnect replay),
  // a persisted seen key blocks the second announcement.
  const replay = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", "completed", { startedAt: 0 })]), {
    ...base,
    seen: new Set(["run:r1:completed"]),
  });
  assert.equal(replay.decisions.length, 0);
  assert.equal(replay.suppressed[0].reason, "duplicate");
});

test("short runs don't earn a finish notification; unknown start time still does", () => {
  const short = n.diffNotify(snap([run("r1", "running", { startedAt: 99_000 })]), snap([run("r1", "completed", { startedAt: 99_000 })]), base);
  assert.equal(short.decisions.length, 0);
  assert.equal(short.suppressed[0].reason, "too-short");
  const unknown = n.diffNotify(snap([run("r1", "running")]), snap([run("r1", "completed")]), base);
  assert.equal(unknown.decisions.length, 1);
  // Exactly at the threshold counts as long.
  const edge = n.diffNotify(
    snap([run("r1", "running", { startedAt: base.now - n.NOTIFY_MIN_RUN_MS })]),
    snap([run("r1", "completed", { startedAt: base.now - n.NOTIFY_MIN_RUN_MS })]),
    base,
  );
  assert.equal(edge.decisions.length, 1);
});

test("new pending approval notifies immediately (no min-duration), still-pending does not repeat", () => {
  const approval = { id: "a1", tool: "Bash", reason: "delete files" };
  const first = n.diffNotify(snap([run("r1", "running", { startedAt: base.now })]), snap([run("r1", "running", { startedAt: base.now })], [approval]), base);
  assert.equal(first.decisions.length, 1);
  assert.equal(first.decisions[0].kind, "approval");
  assert.match(first.decisions[0].body, /Bash/);
  assert.match(first.decisions[0].body, /paused until you decide/);
  const still = n.diffNotify(snap([], [approval]), snap([], [approval]), base);
  assert.equal(still.decisions.length, 0);
  // Resolved then reappearing with the same id is a duplicate, not a new ask.
  const reappeared = n.diffNotify(snap([]), snap([], [approval]), { ...base, seen: new Set(["approval:a1"]) });
  assert.equal(reappeared.decisions.length, 0);
  assert.equal(reappeared.suppressed[0].reason, "duplicate");
});

test("approval while foreground is history-only, same as finish", () => {
  const { decisions } = n.diffNotify(snap([]), snap([], [{ id: "a1", tool: "Bash", reason: "x" }]), { ...base, visible: true });
  assert.equal(decisions[0].channels.browser, false);
  assert.equal(decisions[0].channels.history, true);
});

test("disabled toggle suppresses everything but reports why", () => {
  const { decisions, suppressed } = n.diffNotify(snap([run("r1", "running", { startedAt: 0 })]), snap([run("r1", "completed", { startedAt: 0 })]), {
    ...base,
    enabled: false,
  });
  assert.equal(decisions.length, 0);
  assert.equal(suppressed[0].reason, "disabled");
  assert.equal(n.notifyChannels({ enabled: false, permission: "granted", visible: false }).history, false);
});

test("denied / unsupported / ungranted permission: no browser pop-up promised, badge+history still on, honest note", () => {
  for (const permission of ["denied", "unsupported", "default"]) {
    const ch = n.notifyChannels({ enabled: true, permission, visible: false });
    assert.equal(ch.browser, false, permission);
    assert.equal(ch.titleBadge, true, permission);
    assert.equal(ch.toastOnReturn, true, permission);
    assert.equal(ch.history, true, permission);
    assert.ok(ch.note && ch.note.length > 20, permission);
  }
  assert.match(n.notifyChannels({ enabled: true, permission: "denied", visible: false }).note, /blocked/);
  assert.match(n.notifyChannels({ enabled: true, permission: "unsupported", visible: false }).note, /doesn't support/);
  assert.equal(n.notifyChannels({ enabled: true, permission: "granted", visible: false }).note, null);
  // Status line for the toggle row is equally honest.
  assert.match(n.notifyStatusLine({ enabled: true, permission: "denied" }), /blocked/);
  assert.match(n.notifyStatusLine({ enabled: false, permission: "granted" }), /^Off/);
});

test("title badge is idempotent and clears at zero", () => {
  assert.equal(n.badgedTitle("Winkit", 2), "(2) Winkit");
  assert.equal(n.badgedTitle("(2) Winkit", 3), "(3) Winkit");
  assert.equal(n.badgedTitle("(2) Winkit", 0), "Winkit");
  assert.equal(n.badgedTitle("", 1), "(1) Winkit");
});

test("history: newest first, deduped by key, capped, seen flags preserved", () => {
  const mk = (key, at) => ({ kind: "finished", key, title: key, body: "", at, channels: n.notifyChannels(base) });
  let list = n.appendHistory([], [mk("run:a:completed", 1), mk("run:b:completed", 2)]);
  assert.deepEqual(list.map((e) => e.key), ["run:b:completed", "run:a:completed"]);
  list = n.appendHistory(list, [mk("run:a:completed", 3)]);
  assert.equal(list.length, 2);
  list[0].seen = true;
  list = n.appendHistory(list, [mk("run:c:completed", 4)], 2);
  assert.deepEqual(list.map((e) => e.key), ["run:c:completed", "run:b:completed"]);
  assert.equal(n.unseenCount(list), 1);
  assert.deepEqual(n.parseHistory("not json"), []);
  assert.deepEqual(n.parseHistory(null), []);
  assert.equal(n.parseHistory(JSON.stringify(list)).length, 2);
});

test("deriveLocalRun: phase from entries since last user prompt, stable turn identity", () => {
  const user = { kind: "user", text: "build the thing" };
  assert.equal(n.deriveLocalRun([], false, "s1", "T"), null);
  assert.equal(n.deriveLocalRun([user], true, "s1", "T").phase, "running");
  assert.equal(n.deriveLocalRun([user, { kind: "assistant", text: "done" }], false, "s1", "T").phase, "completed");
  assert.equal(n.deriveLocalRun([user, { kind: "error", text: "boom", err: true }], false, "s1", "T").phase, "error");
  assert.equal(n.deriveLocalRun([user, { kind: "status", tag: "stopped", text: "" }], false, "s1", "T").phase, "stopped");
  // Errors from a previous turn don't poison the current one.
  const two = [user, { kind: "error", text: "old", err: true }, { kind: "user", text: "again" }, { kind: "assistant", text: "ok" }];
  assert.equal(n.deriveLocalRun(two, false, "s1", "T").phase, "completed");
  // Identity stable when the daemon runId stamp appears mid-turn.
  const before = n.deriveLocalRun([user], true, "s1", "T");
  const after = n.deriveLocalRun([user, { kind: "assistant", text: "x", runId: "run-9" }], false, "s1", "T");
  assert.equal(before.id, after.id);
  assert.equal(n.localDaemonRunId([user, { kind: "assistant", text: "x", runId: "run-9" }]), "run-9");
  assert.equal(n.localDaemonRunId([user]), null);
});

test("long labels are truncated in notification copy", () => {
  const long = { id: "r1", label: "x".repeat(300), phase: "completed", startedAt: 0 };
  const { decisions } = n.diffNotify(snap([{ ...long, phase: "running" }]), snap([long]), base);
  assert.ok(decisions[0].body.length < 220);
});
