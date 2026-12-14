import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { deriveHitlUi } = await import("../src/lib/hitl.ts");
const daemon = await import("../public/winkit.mjs");

const status = (locked, by = "user") => ({
  locked,
  lock: locked ? { since: "2026-12-12T00:00:00.000Z", by } : null,
  mode: "high_stakes",
  approvals: [],
  delta: null,
  loopGuard: { strikes: 0 },
});

test("deriveHitlUi: offline and unknown states offer no enabled action", () => {
  assert.deepEqual(deriveHitlUi({ live: false, hitl: status(true), stale: false, acting: null }), {
    state: "offline",
    actionLabel: null,
    actionEnabled: false,
    banner: null,
  });
  const unknown = deriveHitlUi({ live: true, hitl: null, stale: true, acting: null });
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.actionEnabled, false);
});

test("deriveHitlUi: agent state offers Take Control, disabled when status is stale", () => {
  const fresh = deriveHitlUi({ live: true, hitl: status(false), stale: false, acting: null });
  assert.equal(fresh.state, "agent");
  assert.equal(fresh.actionLabel, "Take Control");
  assert.equal(fresh.actionEnabled, true);
  assert.equal(fresh.banner, null);
  const stale = deriveHitlUi({ live: true, hitl: status(false), stale: true, acting: null });
  assert.equal(stale.actionEnabled, false);
});

test("deriveHitlUi: human state shows the control bar and Resume Agent", () => {
  const human = deriveHitlUi({ live: true, hitl: status(true), stale: false, acting: null });
  assert.equal(human.state, "human");
  assert.equal(human.actionLabel, "Resume Agent");
  assert.equal(human.actionEnabled, true);
  assert.match(human.banner, /^You have control/);

  const loopguard = deriveHitlUi({ live: true, hitl: status(true, "loopguard"), stale: false, acting: null });
  assert.match(loopguard.banner, /LoopGuard paused the agent/);

  // Lock held but daemon unreachable: still offer resume (it may fail loudly),
  // but the banner must say the connection is lost.
  const stale = deriveHitlUi({ live: true, hitl: status(true), stale: true, acting: null });
  assert.equal(stale.actionEnabled, true);
  assert.match(stale.banner, /connection to daemon lost/);
});

test("deriveHitlUi: in-flight clicks are unambiguous transitioning states", () => {
  const taking = deriveHitlUi({ live: true, hitl: status(false), stale: false, acting: "takeover" });
  assert.equal(taking.state, "taking-over");
  assert.equal(taking.actionEnabled, false);
  const resuming = deriveHitlUi({ live: true, hitl: status(true), stale: false, acting: "resume" });
  assert.equal(resuming.state, "resuming");
  assert.equal(resuming.actionEnabled, false);
  assert.match(resuming.banner, /^You have control/);
});

test("chromium profile is pinned inside the persisted home, never tmp", () => {
  assert.equal(daemon.CHROMIUM_PROFILE_DIR, "/home/winkit/.config/chromium");
  assert.ok(!daemon.CHROMIUM_PROFILE_DIR.startsWith("/tmp"));
  assert.deepEqual(daemon.chromiumSingletonArtifacts(), [
    "/home/winkit/.config/chromium/SingletonLock",
    "/home/winkit/.config/chromium/SingletonCookie",
    "/home/winkit/.config/chromium/SingletonSocket",
  ]);
  assert.deepEqual(daemon.chromiumSingletonArtifacts("/home/winkit/.config/chromium"), daemon.chromiumSingletonArtifacts());
});

test("entrypoint clears singleton artifacts before launching pinned-profile chromium", () => {
  const entry = daemon.entrypointText();
  for (const artifact of daemon.chromiumSingletonArtifacts()) {
    assert.ok(entry.includes("rm -f") && entry.includes(artifact), `entrypoint removes ${artifact}`);
  }
  const cleanup = entry.indexOf("SingletonLock");
  const launch = entry.indexOf("chromium --user-data-dir=/home/winkit/.config/chromium");
  assert.ok(launch > cleanup, "cleanup runs before the chromium launch");
  assert.ok(entry.includes("mkdir -p /home/winkit/.cache /home/winkit/.config/chromium"), "profile dir seeded in persisted home");
});

test("dockerfile chromium flags pin the same profile without weakening sandbox flags", () => {
  const dockerfile = daemon.dockerfileText();
  assert.ok(dockerfile.includes("--user-data-dir=/home/winkit/.config/chromium"));
  assert.ok(dockerfile.includes("--remote-debugging-address=127.0.0.1"), "CDP stays loopback-only");
});

/* ── Hand Over & Resume state machine ── */

const {
  classifyHandoverReason,
  composeResumeNote,
  detectHandoverRequest,
  handoverBanner,
  initialHandover,
  stripFrames,
  transitionHandover,
  HANDOVER_REQUEST_TIMEOUT_MS,
} = await import("../src/lib/hitl.ts");

const T0 = "2026-12-12T15:00:00.000Z";
const frame = (kind, at = T0) => ({ kind, at, image: null });

test("handover: request → confirm → resume → resumed, frames carried through", () => {
  let s = transitionHandover(initialHandover, { type: "request", reason: "login", detail: "browser · sign in", at: T0 });
  assert.equal(s.phase, "requested");
  assert.match(handoverBanner(s), /login wall/);
  s = transitionHandover(s, { type: "confirm", at: T0, frame: frame("before") });
  assert.equal(s.phase, "human-control");
  assert.equal(s.reason, "login");
  assert.equal(handoverBanner(s), "Your turn — interact on the VM screen, then click Resume");
  s = transitionHandover(s, { type: "resume", at: T0, frame: frame("after", "2026-12-12T15:02:00.000Z") });
  assert.equal(s.phase, "resuming");
  assert.deepEqual(stripFrames(s).map((f) => f.kind), ["before", "after"]);
  s = transitionHandover(s, { type: "resumed" });
  assert.equal(s.phase, "idle");
  assert.equal(s.frames.length, 2, "strip survives for the completed handover");
  assert.equal(handoverBanner(s), null);
});

test("handover: manual takeover confirms straight from idle", () => {
  const s = transitionHandover(initialHandover, { type: "confirm", at: T0, frame: frame("before") });
  assert.equal(s.phase, "human-control");
  assert.equal(s.reason, "manual");
});

test("handover: illegal transitions are rejected unchanged", () => {
  assert.equal(transitionHandover(initialHandover, { type: "resume", at: T0 }), initialHandover);
  assert.equal(transitionHandover(initialHandover, { type: "resumed" }), initialHandover);
  const human = transitionHandover(initialHandover, { type: "confirm", at: T0 });
  assert.equal(transitionHandover(human, { type: "request", reason: "captcha", at: T0 }), human);
  assert.equal(transitionHandover(human, { type: "cancel" }), human, "human control ends via resume, not cancel");
  assert.equal(transitionHandover(human, { type: "confirm", at: T0 }), human);
});

test("handover: cancel and timeout only dismiss a pending request", () => {
  const req = transitionHandover(initialHandover, { type: "request", reason: "captcha", at: T0 });
  assert.equal(transitionHandover(req, { type: "cancel" }).phase, "idle");
  const early = new Date(Date.parse(T0) + HANDOVER_REQUEST_TIMEOUT_MS - 1).toISOString();
  assert.equal(transitionHandover(req, { type: "timeout", now: early }), req);
  const late = new Date(Date.parse(T0) + HANDOVER_REQUEST_TIMEOUT_MS).toISOString();
  assert.equal(transitionHandover(req, { type: "timeout", now: late }).phase, "idle");
});

test("handover: failed resume falls back to human control", () => {
  let s = transitionHandover(initialHandover, { type: "confirm", at: T0 });
  s = transitionHandover(s, { type: "resume", at: T0, frame: frame("after") });
  s = transitionHandover(s, { type: "fail" });
  assert.equal(s.phase, "human-control");
});

test("handover: reason classification from approval text", () => {
  assert.equal(classifyHandoverReason("computer_click solve the captcha"), "captcha");
  assert.equal(classifyHandoverReason("type the two-factor code"), "two-factor");
  assert.equal(classifyHandoverReason("browser login with password"), "login");
  assert.equal(classifyHandoverReason("bash rm -rf build"), "approval");
});

test("handover: detect request from pending approval and LoopGuard lock only", () => {
  const pending = { ...status(false), approvals: [{ id: "a1", tool: "computer_type", reason: "enter 2FA code", input: "", status: "pending", createdAt: T0 }] };
  assert.equal(detectHandoverRequest(pending, T0).reason, "two-factor");
  assert.equal(detectHandoverRequest(status(true, "loopguard"), T0).reason, "loopguard");
  assert.equal(detectHandoverRequest(status(true, "user"), T0), null, "manual lock is not a request");
  assert.equal(detectHandoverRequest(status(false), T0), null);
  assert.equal(detectHandoverRequest(null, T0), null);
});

test("handover: strip model and resume note carry before/after state", () => {
  let s = transitionHandover(initialHandover, { type: "request", reason: "captcha", at: T0 });
  assert.deepEqual(stripFrames(s).map((f) => f.kind), ["before"]);
  s = transitionHandover(s, { type: "confirm", at: T0, frame: frame("before") });
  s = transitionHandover(s, { type: "resume", at: T0, frame: frame("after", "2026-12-12T15:03:00.000Z") });
  const strip = stripFrames(s);
  assert.match(strip[0].label, /^Before · 15:00:00$/);
  assert.match(strip[1].label, /^After · 15:03:00$/);
  const note = composeResumeNote(s, "Solved it");
  assert.match(note, /^Solved it \[handover\] Human handled: captcha; screen before .* after .*\.$/);
  assert.equal(composeResumeNote(initialHandover, "  "), "");
});
