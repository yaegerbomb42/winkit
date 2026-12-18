import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { launchPlaybook } = await import("../src/lib/playbookLaunch.ts");
const pb = await import("../src/lib/playbooks.ts");

const brief = pb.compilePlaybookPrompt("research-dossier", {
  topic: "On-device small language models",
  depth: "quick",
  minSources: 3,
});
const launch = { playbookId: "research-dossier", prompt: brief, authority: "safe-read" };

function fakeHost(overrides = {}) {
  const calls = { startRun: [], copyBrief: [] };
  const host = {
    daemonOnline: true,
    running: false,
    startRun: async (prompt) => {
      calls.startRun.push(prompt);
      return true;
    },
    copyBrief: async (prompt) => {
      calls.copyBrief.push(prompt);
      return true;
    },
    ...overrides,
  };
  return { host, calls };
}

test("online + idle: starts a run with the compiled brief, clipboard untouched", async () => {
  const { host, calls } = fakeHost();
  const outcome = await launchPlaybook(launch, host);
  assert.deepEqual(outcome, { status: "started" });
  assert.deepEqual(calls.startRun, [brief.trim()]);
  assert.deepEqual(calls.copyBrief, []);
});

test("daemon unreachable: no run attempted, brief copied as fallback", async () => {
  const { host, calls } = fakeHost({ daemonOnline: false });
  const outcome = await launchPlaybook(launch, host);
  assert.equal(outcome.status, "copied");
  assert.match(outcome.reason, /Daemon unreachable/);
  assert.deepEqual(calls.startRun, []);
  assert.deepEqual(calls.copyBrief, [brief.trim()]);
});

test("run already in flight: playbook does not hijack it, brief copied", async () => {
  const { host, calls } = fakeHost({ running: true });
  const outcome = await launchPlaybook(launch, host);
  assert.equal(outcome.status, "copied");
  assert.match(outcome.reason, /already in progress/);
  assert.deepEqual(calls.startRun, []);
  assert.equal(calls.copyBrief.length, 1);
});

test("host gates the send (provider/VM): brief copied as fallback", async () => {
  const { host, calls } = fakeHost({ startRun: async () => false });
  const outcome = await launchPlaybook(launch, host);
  assert.equal(outcome.status, "copied");
  assert.equal(calls.copyBrief.length, 1);
});

test("startRun throwing still falls back to clipboard", async () => {
  const { host, calls } = fakeHost({
    startRun: async () => {
      throw new Error("boom");
    },
  });
  const outcome = await launchPlaybook(launch, host);
  assert.equal(outcome.status, "copied");
  assert.equal(calls.copyBrief.length, 1);
});

test("clipboard unavailable on fallback: failed with an honest reason", async () => {
  const { host } = fakeHost({ daemonOnline: false, copyBrief: async () => false });
  const outcome = await launchPlaybook(launch, host);
  assert.equal(outcome.status, "failed");
  assert.match(outcome.reason, /Clipboard is unavailable/);
});

test("empty brief never starts or copies", async () => {
  const { host, calls } = fakeHost();
  const outcome = await launchPlaybook({ ...launch, prompt: "  " }, host);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(calls.startRun, []);
  assert.deepEqual(calls.copyBrief, []);
});

test("host wiring: Workspace starts fresh session, drawer no longer clipboard-only", () => {
  const workspace = fs.readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /onPlaybookLaunch/);
  assert.match(workspace, /launchPlaybook\(launch,/);
  assert.match(workspace, /onSend\(prompt, \[\], \{ freshSession: true \}\)/);
  assert.match(workspace, /onPlaybookLaunch=\{onPlaybookLaunch\}/);

  const drawer = fs.readFileSync(new URL("../src/components/SettingsDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /<PlaybookLauncher onLaunch=\{onPlaybookLaunch\} \/>/);
  assert.doesNotMatch(drawer, /Host session wiring pending/);
  assert.doesNotMatch(drawer, /navigator\.clipboard/);

  const launcher = fs.readFileSync(new URL("../src/components/PlaybookLauncher.tsx", import.meta.url), "utf8");
  assert.match(launcher, /await onLaunch\(request\)/);
  assert.match(launcher, /Session started/);
});
