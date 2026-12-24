// Platform lane: executor bridge (connector item mapping, approval dispatch
// payloads, slack.post) and telemetry bridge (Claude records + daemon stream
// events → typed telemetry), plus platform identity helpers.
import test from "node:test";
import assert from "node:assert/strict";
import { connectorConnectBody, executeApprovalAction, CONNECTOR_ITEM_IDS } from "../daemon/platform/executor.mjs";
import { claudeRecordToTelemetry, runStreamEventToTelemetry } from "../daemon/platform/telemetry-bridge.mjs";
import { platformUserId, platformUserForWorkspace } from "../daemon/platform/routes.mjs";
import { makeTelemetryEvent } from "../shared/telemetry-events.mjs";

test("connector connect body maps registry ids to daemon connector items and env names", () => {
  assert.equal(CONNECTOR_ITEM_IDS.calendar, "conn:gcal");
  assert.equal(CONNECTOR_ITEM_IDS.drive, "conn:gdrive");
  assert.equal(CONNECTOR_ITEM_IDS.search, "conn:web");

  assert.deepEqual(connectorConnectBody("github", { token: "ghp_x" }), { id: "conn:github", connectorId: "github", secrets: { GH_TOKEN: "ghp_x" } });
  assert.deepEqual(connectorConnectBody("slack", { token: "xoxb-1" }).secrets, { SLACK_BOT_TOKEN: "xoxb-1" });
  assert.deepEqual(connectorConnectBody("gmail", { clientId: "id", clientSecret: "s", refreshToken: "r" }).secrets, {
    GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", GOOGLE_REFRESH_TOKEN: "r",
  });
  assert.deepEqual(connectorConnectBody("search", { apiKey: "k" }).secrets, { BRAVE_SEARCH_API_KEY: "k" });
  assert.equal(connectorConnectBody("media", {}).local, true);
  assert.equal(connectorConnectBody("nope", {}), null);
  // Blank values are not stored.
  assert.deepEqual(connectorConnectBody("github", { token: "  " }).secrets, {});
});

test("approval action executor passes a stable per-attempt ledger stepId and maps connector ids", async () => {
  const calls = [];
  const executeConnectorAction = async (args) => { calls.push(args); return { sent: true }; };
  const approval = { id: "abcdefabcdefabcd", idempotencyKey: "email:1", action: "email.send", connector: "gmail", args: { to: "a@example.com" }, attempts: 1 };
  const res = await executeApprovalAction({ approval, secrets: { gmail: "bundle" }, executeConnectorAction });
  assert.deepEqual(res, { sent: true });
  assert.equal(calls[0].connector, "conn:gmail");
  assert.equal(calls[0].action, "email.send");
  assert.equal(calls[0].runId, "platform-approval");
  assert.equal(calls[0].stepId, "approval:email:1:1");

  // A re-authorized attempt gets a different stepId so the ledger allows one retry.
  await executeApprovalAction({ approval: { ...approval, attempts: 2 }, secrets: {}, executeConnectorAction });
  assert.equal(calls[1].stepId, "approval:email:1:2");

  // Missing connector / action / executor fail clearly.
  await assert.rejects(executeApprovalAction({ approval: { action: "" } }), /action/);
  await assert.rejects(executeApprovalAction({ approval: { action: "email.send", connector: "gmail" } }), /executor/);
});

test("slack.post executes host-side via chat.postMessage with the vault token", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true, channel: "C1", ts: "1.2" }) };
  };
  const res = await executeApprovalAction({
    approval: { id: "aaaaaaaaaaaaaaaa", action: "slack.post", connector: "slack", args: { channel: "C1", text: "hello" }, attempts: 1 },
    secrets: { slack: "xoxb-test" },
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
  assert.equal(calls[0].init.headers.authorization, "Bearer xoxb-test");
  assert.deepEqual(JSON.parse(calls[0].init.body), { channel: "C1", text: "hello" });

  // Slack API error surfaces as a definite failure (ok:false), not success.
  const badFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: "channel_not_found" }) });
  await assert.rejects(executeApprovalAction({
    approval: { id: "aaaaaaaaaaaaaaaa", action: "slack.post", connector: "slack", args: { channel: "C1", text: "hi" }, attempts: 1 },
    secrets: { slack: "xoxb-test" }, fetchImpl: badFetch,
  }), /channel_not_found/);
  await assert.rejects(executeApprovalAction({
    approval: { id: "aaaaaaaaaaaaaaaa", action: "slack.post", connector: "slack", args: { channel: "C1", text: "hi" }, attempts: 1 }, secrets: {},
  }), /not connected/);
});

test("telemetry bridge: Claude records map to typed events; junk is skipped", () => {
  const start = claudeRecordToTelemetry({ kind: "session", model: "claude-x", at: 1000 });
  assert.equal(start.type, "run.started");
  assert.equal(start.ts, 1000);
  const cmd = claudeRecordToTelemetry({ kind: "command", tool: "Bash", command: "ls", at: 1001 });
  assert.equal(cmd.type, "command");
  assert.equal(cmd.detail, "ls");
  const file = claudeRecordToTelemetry({ kind: "file", tool: "Write", file: "/Users/alice/x.ts", at: 1002 });
  assert.equal(file.type, "file.write");
  assert.deepEqual(file.files, ["/Users/alice/x.ts"]);
  const result = claudeRecordToTelemetry({ kind: "result", ok: true, text: "done", inputTokens: 10, outputTokens: 5, costUsd: 0.02, at: 1003 });
  assert.equal(result.type, "run.finished");
  assert.equal(result.tokens, 15);
  assert.equal(result.cost, 0.02);
  const failed = claudeRecordToTelemetry({ kind: "result", ok: false, text: "boom", at: 1004 });
  assert.equal(failed.status, "failed");
  assert.equal(claudeRecordToTelemetry({ kind: "usage", at: 1005 }), null);
  assert.equal(claudeRecordToTelemetry(null), null);
  // Every mapped event validates against the strict schema (redaction included).
  for (const rec of [
    { kind: "session", model: "m", at: 1 },
    { kind: "tool", tool: "Read", summary: "file", at: 1 },
    { kind: "tool-result", ok: false, text: "error", at: 1 },
  ]) {
    assert.ok(makeTelemetryEvent(claudeRecordToTelemetry(rec)));
  }
});

test("telemetry bridge: daemon stream events map to telemetry, unknown events yield nothing", () => {
  const ev = [
    { type: "winkit", event: "run:started", mode: "runner" },
    { type: "winkit", event: "exit", code: 0 },
    { type: "winkit", event: "checkpoint", filesChanged: 3 },
    { type: "winkit", event: "connector-action", connector: "github", action: "pr.merge", ok: false },
    { type: "winkit", event: "approval:pending", tool: "Bash", reason: "risky" },
    { type: "winkit", event: "approval:resolved", tool: "Bash", decision: "deny" },
    { type: "winkit", event: "stderr", text: "noise" },
  ];
  const types = ev.flatMap((e) => runStreamEventToTelemetry(e)).map((t) => [t.type, t.status]);
  assert.deepEqual(types, [
    ["run.started", "running"],
    ["run.finished", "ok"],
    ["snapshot.saved", "ok"],
    ["connector.action", "failed"],
    ["approval.requested", "pending"],
    ["approval.resolved", "denied"],
  ]);
  assert.equal(runStreamEventToTelemetry({ type: "winkit", event: "exit", code: 2 })[0].status, "failed");
  assert.deepEqual(runStreamEventToTelemetry({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } })[0].type, "message");
  assert.deepEqual(runStreamEventToTelemetry(null), []);
});

test("platform identity: namespace sessions, VPS scoped workspace, operator fallback", () => {
  assert.equal(platformUserId({ namespace: "u1234-" }, {}), "u1234-");
  assert.equal(platformUserId({ kind: "operator" }, { "x-winkit-workspace": "uabcdef123456-default" }), "uabcdef123456-");
  assert.equal(platformUserId({ kind: "operator" }, { "x-winkit-workspace": "default" }), "operator");
  assert.equal(platformUserId({}, {}), "operator");
  assert.equal(platformUserForWorkspace("uabc12345-default"), "uabc12345-");
  assert.equal(platformUserForWorkspace("default"), "operator");
  assert.equal(platformUserForWorkspace("proj-a"), "proj-a");
  assert.equal(platformUserForWorkspace(""), "operator");
});

test("slack.post: 200 without ok:true+ts is UNCERTAIN, never fake-succeeded; fetch is time-bounded", async () => {
  const approval = { id: "aaaaaaaaaaaaaaaa", action: "slack.post", connector: "slack", args: { channel: "C1", text: "hi" }, attempts: 1 };
  for (const fetchImpl of [
    async () => ({ ok: true, status: 200, json: async () => ({}) }),
    async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }),
    async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
  ]) {
    await assert.rejects(
      executeApprovalAction({ approval, secrets: { slack: "xoxb-test" }, fetchImpl }),
      (e) => e.code === "UNCERTAIN",
    );
  }
  let seenSignal = null;
  const okFetch = async (url, init) => { seenSignal = init.signal; return { ok: true, status: 200, json: async () => ({ ok: true, channel: "C1", ts: "1.2" }) }; };
  await executeApprovalAction({ approval, secrets: { slack: "xoxb-test" }, fetchImpl: okFetch });
  assert.ok(seenSignal instanceof AbortSignal, "slack fetch carries a timeout signal");
});
