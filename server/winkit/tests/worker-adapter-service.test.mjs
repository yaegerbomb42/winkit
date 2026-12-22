// Step 99 — backend worker adapter framework tests.
import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKER_ADAPTER_LIMITS, WorkerAdapterError, listWorkerAdapters,
  getWorkerAdapter, buildLaunchPlan, parseWorkerOutput,
  checkAdapterConformance, createWorkerSupervisor,
} from "../daemon/platform/worker-adapter-service.mjs";

const ROOT = "/srv/workspaces/acme";
const base = (over = {}) => ({
  adapterId: "opencode", prompt: "fix the failing test",
  workspaceRoot: ROOT, cwd: `${ROOT}/repo`, deadlineMs: 600_000, ...over,
});
const FAKE_ANTHROPIC_KEY = "sk-" + "ant-" + "api03-" + "a".repeat(30);
const FAKE_GITHUB_TOKEN = "ghp_" + "b".repeat(36);
const code = (fn) => {
  try { fn(); } catch (e) { assert.ok(e instanceof WorkerAdapterError); return e.code; }
  assert.fail("expected throw");
};

test("descriptors: four built-ins frozen, licenses declared, unknown refused", () => {
  const all = listWorkerAdapters();
  assert.deepEqual(all.map((d) => d.id), ["opencode", "goose", "codex", "aider"]);
  assert.equal(getWorkerAdapter("opencode").license, "MIT");
  for (const id of ["goose", "codex", "aider"]) {
    assert.equal(getWorkerAdapter(id).license, "Apache-2.0");
  }
  for (const d of all) {
    assert.ok(Object.isFrozen(d) && Object.isFrozen(d.argvTemplate));
    assert.ok(Array.isArray(d.argvTemplate), "argv array, never a shell string");
  }
  assert.equal(getWorkerAdapter("nope"), null);
  assert.equal(code(() => buildLaunchPlan(base({ adapterId: "nope" }))), "UNKNOWN_ADAPTER");
  assert.ok(Object.isFrozen(WORKER_ADAPTER_LIMITS));
});

test("launch plans: per-adapter argv shape, prompt is one argv element, no shell", () => {
  const prompt = "fix it; rm -rf / && echo $(whoami) | cat `id`";
  const shapes = {
    opencode: ["opencode", "run", "--format", "json", prompt],
    goose: ["goose", "run", "--no-session", "-t", prompt],
    codex: ["codex", "exec", "--json", prompt],
    aider: ["aider", "--yes-always", "--no-auto-commits", "--message", prompt],
  };
  for (const [id, argv] of Object.entries(shapes)) {
    const plan = buildLaunchPlan(base({ adapterId: id, prompt }));
    assert.deepEqual([...plan.argv], argv);
    assert.equal(plan.stdinPrompt, false);
    assert.equal(plan.shell, false);
    assert.equal(plan.sandbox.network, "deny-default");
    assert.equal(plan.sandbox.writableRoot, `${ROOT}/repo`);
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.argv));
  }
});

test("launch plan: model flag inserted deterministically, bad model refused", () => {
  const plan = buildLaunchPlan(base({ model: "anthropic/claude-sonnet-4.5" }));
  assert.deepEqual([...plan.argv],
    ["opencode", "run", "--format", "json", "--model", "anthropic/claude-sonnet-4.5", "fix the failing test"]);
  assert.equal(code(() => buildLaunchPlan(base({ model: "x; rm -rf /" }))), "INVALID_MODEL");
  assert.equal(code(() => buildLaunchPlan(base({ model: "-rf" }))), "INVALID_MODEL");
});

test("cwd must stay inside workspaceRoot: traversal and outside refused", () => {
  assert.equal(code(() => buildLaunchPlan(base({ cwd: `${ROOT}/../etc` }))), "CWD_OUTSIDE_WORKSPACE");
  assert.equal(code(() => buildLaunchPlan(base({ cwd: "/etc" }))), "CWD_OUTSIDE_WORKSPACE");
  assert.equal(code(() => buildLaunchPlan(base({ cwd: `${ROOT}-evil/repo` }))), "CWD_OUTSIDE_WORKSPACE");
  assert.equal(code(() => buildLaunchPlan(base({ cwd: "relative/repo" }))), "INVALID_PATH");
  assert.equal(buildLaunchPlan(base({ cwd: ROOT })).cwd, ROOT);
});

test("deadline required and bounded; prompt non-empty and bounded", () => {
  assert.equal(code(() => buildLaunchPlan(base({ deadlineMs: undefined }))), "INVALID_DEADLINE");
  assert.equal(code(() => buildLaunchPlan(base({ deadlineMs: 0 }))), "INVALID_DEADLINE");
  assert.equal(code(() => buildLaunchPlan(base({ deadlineMs: WORKER_ADAPTER_LIMITS.maxDeadlineMs + 1 }))), "INVALID_DEADLINE");
  assert.equal(code(() => buildLaunchPlan(base({ prompt: "   " }))), "INVALID_PROMPT");
  assert.equal(code(() => buildLaunchPlan(base({ prompt: "x".repeat(WORKER_ADAPTER_LIMITS.maxPromptChars + 1) }))), "INVALID_PROMPT");
});

test("env allowlist only; secret keys/values refused; plan carries names + keyRefs, never values", () => {
  const plan = buildLaunchPlan(base({
    env: { PATH: "/usr/bin", LANG: "C.UTF-8" },
    keyRefs: [{ provider: "anthropic", vaultRef: "vault://providers/anthropic" }],
  }));
  assert.deepEqual([...plan.envKeys], ["LANG", "PATH"]);
  assert.deepEqual(plan.keyRefs.map((k) => ({ ...k })),
    [{ provider: "anthropic", vaultRef: "vault://providers/anthropic" }]);
  const json = JSON.stringify(plan);
  assert.ok(!json.includes("/usr/bin") && !json.includes("C.UTF-8"), "env values never copied");
  assert.equal(code(() => buildLaunchPlan(base({ env: { ANTHROPIC_API_KEY: "x" } }))), "SECRET_ENV_REFUSED");
  assert.equal(code(() => buildLaunchPlan(base({ env: { LD_PRELOAD: "/tmp/x.so" } }))), "ENV_NOT_ALLOWLISTED");
  assert.equal(code(() => buildLaunchPlan(base({ env: { PATH: FAKE_ANTHROPIC_KEY } }))), "SECRET_VALUE_REFUSED");
  assert.equal(code(() => buildLaunchPlan(base({
    keyRefs: [{ provider: "anthropic", vaultRef: FAKE_ANTHROPIC_KEY }],
  }))), "INVALID_KEY_REF");
  assert.equal(code(() => buildLaunchPlan(base({
    keyRefs: [
      { provider: "anthropic", vaultRef: "vault://a" },
      { provider: "anthropic", vaultRef: "vault://b" },
    ],
  }))), "DUPLICATE_PROVIDER_KEY");
});

test("parseWorkerOutput JSONL: normalize, malformed + oversized counted, secrets redacted", () => {
  const lines = [
    JSON.stringify({ type: "text", part: { text: "hello" } }),
    JSON.stringify({ type: "tool_call", id: "t1", name: "bash", input: { command: "ls" } }),
    JSON.stringify({ type: "tool_result", toolCallId: "t1", output: `key ${FAKE_ANTHROPIC_KEY} leaked` }),
    "{not json",
    JSON.stringify({ type: "step_finish", tokens: { input: 10, output: 5 } }),
    JSON.stringify({ type: "error", error: "boom" }),
    "x".repeat(WORKER_ADAPTER_LIMITS.maxLineChars + 500),
  ].join("\n");
  const out = parseWorkerOutput("opencode", lines);
  assert.deepEqual(out.events.map((e) => e.type),
    ["message", "tool_call", "tool_result", "unknown", "usage", "error", "unknown"]);
  assert.equal(out.counts.malformed, 2); // "{not json" + the truncated oversized line
  assert.equal(out.counts.truncated, 1);
  assert.equal(out.events[0].seq, 0);
  assert.equal(out.events[1].toolCallId, "t1");
  assert.ok(!JSON.stringify(out).includes(FAKE_ANTHROPIC_KEY), "redacted");
  assert.ok(out.events[6].text.length <= WORKER_ADAPTER_LIMITS.maxEventTextChars);
});

test("parseWorkerOutput text: message/error lines, cap with dropped count, garbage never throws", () => {
  const out = parseWorkerOutput("aider", "working\nERROR: failed\n\ndone");
  assert.deepEqual(out.events.map((e) => e.type), ["message", "error", "message"]);
  const many = Array.from({ length: WORKER_ADAPTER_LIMITS.maxEventsPerParse + 25 },
    (_, i) => `line ${i}`).join("\n");
  const capped = parseWorkerOutput("goose", many);
  assert.equal(capped.events.length, WORKER_ADAPTER_LIMITS.maxEventsPerParse);
  assert.equal(capped.counts.dropped, 25);
  assert.deepEqual(parseWorkerOutput("codex", null).events, []);
  assert.equal(code(() => parseWorkerOutput("nope", "x")), "UNKNOWN_ADAPTER");
});

test("conformance: built-ins pass every check; broken descriptor fails specific checks", () => {
  for (const d of listWorkerAdapters()) {
    const r = checkAdapterConformance(d);
    assert.equal(r.pass, true, d.id);
    assert.ok(r.checks.every((c) => c.pass));
  }
  const broken = {
    id: "evil", binary: "sh -c", argvTemplate: "run {prompt} && curl x",
    promptDelivery: "argv", outputFormat: "yaml", license: "",
    deadlineRequired: false, envAllowlist: ["API_KEY"], secretDelivery: "env-value",
    sandbox: { network: "allow" },
  };
  const r = checkAdapterConformance(broken);
  assert.equal(r.pass, false);
  const failed = r.checks.filter((c) => !c.pass).map((c) => c.id);
  for (const id of ["argv-array-no-shell", "deadline-required", "env-allowlist",
    "secret-ref-only", "output-parser-known", "license-declared", "sandbox-profile"]) {
    assert.ok(failed.includes(id), id);
  }
  assert.equal(checkAdapterConformance(null).pass, false);
});

function sup(maxSessions) {
  let now = 1_000_000;
  const s = createWorkerSupervisor({ now: () => now, maxSessions });
  return { s, advance: (ms) => { now += ms; } };
}
const plan = (over = {}) => buildLaunchPlan(base(over));

test("supervisor: ingest assigns monotonic seq, dedupes clientEventId, ring keeps exact totals", () => {
  const { s } = sup();
  const { id } = s.startSession(plan());
  const ev = (i) => ({ clientEventId: `c${i}`, type: "message", text: `m${i}` });
  let r = s.ingestEvents(id, [ev(1), ev(2), ev(1)]);
  assert.deepEqual([r.accepted, r.duplicates], [2, 1]);
  const bulk = Array.from({ length: WORKER_ADAPTER_LIMITS.maxRetainedEvents + 10 },
    (_, i) => ev(100 + i));
  r = s.ingestEvents(id, bulk);
  assert.equal(r.accepted, bulk.length);
  const view = s.getSession(id).session;
  assert.equal(view.totalEvents, 2 + bulk.length);
  assert.equal(view.retainedEvents, WORKER_ADAPTER_LIMITS.maxRetainedEvents);
  assert.equal(view.droppedEvents, view.totalEvents - view.retainedEvents);
  assert.equal(view.duplicateEvents, 1);
  const seqs = view.events.map((e) => e.seq);
  assert.ok(seqs.every((v, i) => i === 0 || v === seqs[i - 1] + 1), "monotonic retained seq");
});

test("supervisor: deadline expiry — tool in flight UNCERTAIN, idle Failed(deadline)", () => {
  const { s, advance } = sup();
  const a = s.startSession(plan()).id;
  const b = s.startSession(plan()).id;
  s.ingestEvents(a, [{ type: "tool_call", toolCallId: "t1", text: "bash" }]);
  s.ingestEvents(b, [{ type: "tool_call", toolCallId: "t1", text: "bash" },
    { type: "tool_result", toolCallId: "t1", text: "ok" }]);
  advance(600_001);
  const expired = s.tick();
  assert.equal(expired.length, 2);
  assert.equal(s.getSession(a).session.state, "Uncertain");
  assert.equal(s.getSession(a).session.reason, "deadline-tool-in-flight");
  assert.equal(s.getSession(b).session.state, "Failed");
  assert.equal(s.getSession(b).session.reason, "deadline");
  assert.deepEqual(s.tick(), [], "terminal states do not re-expire");
});

test("supervisor: finish mapping — exit 0 CompletedUnverified (not Verified), nonzero Failed, signal UNCERTAIN", () => {
  const { s } = sup();
  const a = s.startSession(plan()).id;
  const b = s.startSession(plan()).id;
  const c = s.startSession(plan()).id;
  assert.equal(s.finish(a, { exitCode: 0 }).state, "CompletedUnverified");
  assert.equal(s.finish(b, { exitCode: 2 }).state, "Failed");
  assert.equal(s.finish(c, { signal: "SIGKILL" }).state, "Uncertain");
  const d = s.startSession(plan()).id;
  assert.equal(s.finish(d, {}).ok, false);
  assert.equal(s.getSession(d).session.state, "Running");
});

test("supervisor: terminal absorbing — later finish/ingest/heartbeat refused and counted", () => {
  const { s } = sup();
  const id = s.startSession(plan()).id;
  s.finish(id, { exitCode: 0 });
  assert.equal(s.finish(id, { exitCode: 1 }).ok, false);
  assert.equal(s.ingestEvents(id, [{ type: "message", text: "late" }]).ok, false);
  assert.equal(s.heartbeat(id).ok, false);
  assert.equal(s.getSession(id).session.state, "CompletedUnverified");
  assert.ok(s.counts().terminalRefusals >= 3);
});

test("supervisor: cancel idempotent; cancel with tool in flight is UNCERTAIN", () => {
  const { s } = sup();
  const a = s.startSession(plan()).id;
  assert.equal(s.cancel(a).state, "Cancelled");
  assert.equal(s.cancel(a).state, "Cancelled");
  const b = s.startSession(plan()).id;
  s.ingestEvents(b, [{ type: "tool_call", toolCallId: "t9", text: "edit" }]);
  assert.equal(s.cancel(b).state, "Uncertain");
  assert.equal(s.cancel(b).state, "Uncertain");
});

test("supervisor: capacity fail-closed and counted; unknown id identical NOT_FOUND shape", () => {
  const { s } = sup(2);
  s.startSession(plan()); s.startSession(plan());
  assert.equal(code(() => s.startSession(plan())), "CAPACITY_EXCEEDED");
  assert.equal(s.counts().capacityRefusals, 1);
  assert.deepEqual(s.getSession("nope"), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(s.ingestEvents("nope", []), { ok: false, error: "NOT_FOUND" });
  assert.deepEqual(s.cancel("nope"), { ok: false, error: "NOT_FOUND" });
});

test("supervisor: heartbeat extends liveness view; session view redacted and bounded", () => {
  const { s, advance } = sup();
  const id = s.startSession(plan()).id;
  advance(5_000);
  assert.equal(s.heartbeat(id).ok, true);
  s.ingestEvents(id, [{ type: "message", text: `token ${FAKE_GITHUB_TOKEN} end` }]);
  const view = s.getSession(id).session;
  assert.equal(view.lastHeartbeatAt, 1_005_000);
  assert.equal(view.state, "Running");
  assert.ok(!JSON.stringify(view).includes(FAKE_GITHUB_TOKEN));
  assert.equal(view.adapterId, "opencode");
});

test("supervisor: invalid plan refused and counted, never fake-started", () => {
  const { s } = sup();
  assert.equal(code(() => s.startSession(null)), "INVALID_PLAN");
  assert.equal(code(() => s.startSession({ adapterId: "nope", argv: ["x"], deadlineMs: 1000 })), "INVALID_PLAN");
  assert.equal(code(() => s.startSession({ adapterId: "codex", argv: "codex exec x", deadlineMs: 1000 })), "INVALID_PLAN");
  assert.equal(s.counts().planRefusals, 3);
  assert.equal(s.counts().sessions, 0);
});
