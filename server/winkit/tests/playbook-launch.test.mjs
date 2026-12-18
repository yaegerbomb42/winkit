import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { launchPlaybook, normalizeLaunchOutcome, preparePlaybookLaunch } = await import("../src/lib/playbookLaunch.ts");
const pb = await import("../src/lib/playbooks.ts");

const launch = preparePlaybookLaunch("research-dossier", {
  topic: "On-device small language models",
  depth: "quick",
  minSources: 3,
});
const brief = launch.prompt;

function fakeHost(overrides = {}) {
  const calls = { startRun: [], requests: [], copyBrief: [] };
  const host = {
    daemonOnline: true,
    running: false,
    startRun: async (prompt, request) => {
      calls.startRun.push(prompt);
      calls.requests.push(request);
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

/* ───────────────────────────── preparation ───────────────────────────── */

/** A type-correct sample for any field the catalog requires without a default. */
const sampleValue = (field) => {
  if (field.type === "boolean") return true;
  if (field.type === "number") return (field.min ?? 1) + 1;
  if (field.type === "select") return field.options[0].value;
  if (field.type === "url") return "https://example.com/";
  if (field.format === "url-lines") return "https://example.com/a\nhttps://example.com/b";
  return `sample ${field.key}`;
};

/** Defaults plus a valid value for every required field that has no default. */
const bindableValues = (playbook) => {
  const values = pb.defaultPlaybookValues(playbook.id);
  for (const field of playbook.fields) {
    if (field.required && values[field.key] === undefined) values[field.key] = sampleValue(field);
  }
  return values;
};

test("prepare: every catalog playbook binds, validates and compiles in one path", () => {
  for (const playbook of pb.PLAYBOOKS) {
    const values = bindableValues(playbook);
    const request = preparePlaybookLaunch(playbook.id, values);
    assert.equal(request.playbookId, playbook.id);
    assert.equal(request.authority, playbook.recommendedAuthority, `${playbook.id} keeps its authority recommendation`);
    assert.deepEqual(pb.validatePlaybookValues(playbook.id, request.values), {}, `${playbook.id} resolved values are valid`);
    assert.deepEqual(request.values, pb.resolvePlaybookValues(playbook.id, values), `${playbook.id} values are normalized exactly once`);
    assert.equal(request.prompt, pb.compilePlaybookPrompt(playbook.id, request.values), `${playbook.id} brief matches its values`);
    for (const field of playbook.fields) {
      assert.ok(
        request.prompt.includes(`- ${field.label} (\`${field.key}\`):`),
        `${playbook.id}.${field.key} reaches the brief inputs`,
      );
    }
  }
});

test("prepare: defaults alone are enough when every required field is defaulted", () => {
  const request = preparePlaybookLaunch("media-pipeline");
  assert.equal(request.playbookId, "media-pipeline");
  assert.deepEqual(request.values, pb.defaultPlaybookValues("media-pipeline"));
  assert.ok(request.prompt.includes("# Playbook: Bulk Media/File Pipeline"));
});

test("prepare: unknown ids and invalid values throw before anything can launch", () => {
  assert.throws(() => preparePlaybookLaunch("nope"), /Unknown playbook "nope"/);
  assert.throws(
    () => preparePlaybookLaunch("ship-micro-app", { appName: "Bad Name!", idea: "" }),
    (error) => error instanceof Error && /Invalid values for playbook "ship-micro-app"/.test(error.message) && /appName/.test(error.message) && /idea/.test(error.message),
  );
});

/* ───────────────────────────── host dispatch ───────────────────────────── */

test("worker coverage: every catalog playbook reaches the run with its full request", async () => {
  for (const playbook of pb.PLAYBOOKS) {
    const request = preparePlaybookLaunch(playbook.id, bindableValues(playbook));
    const { host, calls } = fakeHost();
    const outcome = await launchPlaybook(request, host);
    assert.deepEqual(outcome, { status: "started" }, `${playbook.id} starts`);
    assert.equal(calls.startRun.length, 1, `${playbook.id} dispatches exactly once`);
    assert.deepEqual(calls.copyBrief, [], `${playbook.id} does not touch the clipboard on success`);
    const forwarded = calls.requests[0];
    assert.equal(calls.startRun[0], request.prompt.trim(), `${playbook.id} runs the exact brief`);
    assert.equal(forwarded.playbookId, playbook.id);
    assert.equal(forwarded.authority, playbook.recommendedAuthority);
    assert.deepEqual(forwarded.values, request.values, `${playbook.id} bound inputs reach the host`);
    assert.equal(forwarded.prompt, request.prompt.trim(), `${playbook.id} forwarded prompt is the one dispatched`);
  }
});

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

test("copyBrief throwing is treated as unavailable, not a crash", async () => {
  const { host } = fakeHost({
    running: true,
    copyBrief: async () => {
      throw new Error("denied");
    },
  });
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

/* ───────────────────────────── outcome normalization ───────────────────────────── */

test("outcome: host results normalize to started / copied / failed, never silence", () => {
  assert.deepEqual(normalizeLaunchOutcome({ status: "started" }), { status: "started" });
  assert.deepEqual(normalizeLaunchOutcome({ status: "copied", reason: "  pasted  " }), { status: "copied", reason: "pasted" });
  assert.deepEqual(normalizeLaunchOutcome({ status: "failed", reason: "no provider" }), { status: "failed", reason: "no provider" });

  const emptyCopied = normalizeLaunchOutcome({ status: "copied" });
  assert.equal(emptyCopied.status, "copied");
  assert.match(emptyCopied.reason, /copied to the clipboard/);

  for (const bad of [undefined, null, {}, { status: "weird" }, "started", 42]) {
    const outcome = normalizeLaunchOutcome(bad);
    assert.equal(outcome.status, "failed", `${JSON.stringify(bad)} is not trusted`);
    assert.ok(outcome.reason.trim(), "a failed outcome always explains itself");
  }
});

/* ───────────────────────────── host wiring ───────────────────────────── */

test("host wiring: Workspace starts a fresh session and respects the daemon run registry", () => {
  const workspace = fs.readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
  assert.match(workspace, /onPlaybookLaunch/);
  assert.match(workspace, /launchPlaybook\(launch,/);
  assert.match(workspace, /onSend\(prompt, \[\], \{ freshSession: true \}\)/);
  assert.match(
    workspace,
    /agent\.reset\(\)[\s\S]{0,240}await new Promise<void>\(\(resolve\) => setTimeout\(resolve, 0\)\)[\s\S]{0,80}agent\.send\(prompt, atts\)/,
    "the fresh-session reset commits before send() reads its refs",
  );
  assert.match(workspace, /running: agent\.running \|\| !!state\?\.running/);
  assert.match(workspace, /onPlaybookLaunch=\{onPlaybookLaunch\}/);

  const drawer = fs.readFileSync(new URL("../src/components/SettingsDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /<PlaybookLauncher onLaunch=\{onPlaybookLaunch\} \/>/);
  assert.doesNotMatch(drawer, /Host session wiring pending/);
  assert.doesNotMatch(drawer, /navigator\.clipboard/);

  const launcher = fs.readFileSync(new URL("../src/components/PlaybookLauncher.tsx", import.meta.url), "utf8");
  assert.match(launcher, /await onLaunch\(request\)/);
  assert.match(launcher, /Session started/);
  assert.match(launcher, /preparePlaybookLaunch\(selected\.id, values\)/);
  assert.match(launcher, /normalizeLaunchOutcome\(/);
  assert.match(launcher, /launchInFlight\.current/, "a double click cannot start two runs");
});
