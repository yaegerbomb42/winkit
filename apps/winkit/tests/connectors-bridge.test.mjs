import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Own isolated home so vault/profile/token files never leak between test files.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-bridge-"));
delete process.env.DATABASE_URL;
delete process.env.WINKIT_REQUIRE_LOGIN;
delete process.env.WINKIT_HOSTED;

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const ollama = await import("../src/lib/connectors/ollama.ts");
const slack = await import("../src/lib/connectors/slack.ts");
const bridge = await import("../src/lib/connectors/mcpBridge.ts");
const bridgeServer = await import("../src/lib/connectors/mcpBridgeServer.ts");
const mcpRoute = await import("../src/app/api/mcp/route.ts");
const mcpConfigRoute = await import("../src/app/api/mcp/config/route.ts");
const slackRoute = await import("../src/app/api/connectors/slack/route.ts");

/* ───────────────────────── Ollama ───────────────────────── */

test("ollama: /api/show drives vision, tools, thinking and context window", () => {
  const shown = ollama.parseOllamaShow({
    capabilities: ["completion", "tools", "vision", "thinking"],
    model_info: { "qwen2.5vl.context_length": 131072, "general.architecture": "qwen2.5vl" },
    details: { family: "qwen2.5vl", parameter_size: "7B", quantization_level: "Q4_K_M" },
  });
  assert.equal(shown.vision, true);
  assert.equal(shown.tools, true);
  assert.equal(shown.thinking, true);
  assert.equal(shown.embedding, false);
  assert.equal(shown.contextWindow, 131072);
  assert.equal(shown.family, "qwen2.5vl");
  assert.deepEqual(ollama.ollamaCapabilityChips(shown), ["vision", "tools", "thinking", "131k ctx", "7B", "Q4_K_M"]);

  assert.equal(ollama.parseOllamaShow({ parameters: "num_ctx 8192" }).contextWindow, 8192);
  assert.equal(ollama.parseOllamaShow({ details: { family: "llava" } }).vision, true, "family hint when capabilities are absent");
  assert.equal(ollama.parseOllamaShow({ details: { family: "llama3" } }).vision, false);
  assert.equal(ollama.parseOllamaShow({ capabilities: ["embedding"] }).embedding, true);
  assert.equal(ollama.parseOllamaShow(null).contextWindow, 0);
});

test("ollama: tags keep strict native ids and dedupe", () => {
  const tags = ollama.parseOllamaTags({
    models: [
      { name: "qwen2.5-coder:7b", size: 4_000_000_000, digest: "abc", modified_at: "2026-01-01T00:00:00Z", details: { family: "qwen2", parameter_size: "7B", quantization_level: "Q4_0" } },
      { name: "ollama/llama3.2:latest" },
      { name: "qwen2.5-coder:7b" },
      { name: "" },
      { model: "hf.co/acme/vision-model:Q8_0" },
    ],
  });
  assert.deepEqual(tags.map((m) => m.id), ["hf.co/acme/vision-model:Q8_0", "llama3.2:latest", "qwen2.5-coder:7b"]);
  assert.equal(tags.find((m) => m.id === "qwen2.5-coder:7b").parameterSize, "7B");
});

test("ollama: discovery lists models, fetches capabilities and never leaves the host", async () => {
  const calls = [];
  const show = {
    "llava:13b": { capabilities: ["completion", "vision"], model_info: { "llama.context_length": 4096 } },
    "qwen2.5-coder:7b": { capabilities: ["completion", "tools"], model_info: { "qwen2.context_length": 32768 } },
    "nomic-embed-text": { capabilities: ["embedding"] },
  };
  const fakeFetch = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "llava:13b" }, { name: "qwen2.5-coder:7b" }, { name: "nomic-embed-text" }] }), { status: 200 });
    if (String(url).endsWith("/api/show")) {
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify(show[body.model] ?? {}), { status: 200 });
    }
    return new Response("nope", { status: 404 });
  };
  const d = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: fakeFetch, now: () => 1000 });
  assert.equal(d.online, true);
  assert.equal(d.host, "http://127.0.0.1:11434");
  assert.deepEqual(d.models.map((m) => m.id), ["llava:13b", "nomic-embed-text", "qwen2.5-coder:7b"]);
  assert.equal(d.models.find((m) => m.id === "llava:13b").capabilities.vision, true);
  assert.equal(d.models.find((m) => m.id === "qwen2.5-coder:7b").capabilities.contextWindow, 32768);
  assert.equal(d.models.find((m) => m.id === "nomic-embed-text").capabilities.embedding, true);
  assert.deepEqual(ollama.ollamaChatModels(d).map((m) => m.id), ["llava:13b", "qwen2.5-coder:7b"]);
  assert.ok(calls.every((u) => u.startsWith("http://127.0.0.1:11434/")), "never contacts a cloud host");
});

test("ollama: offline discovery is graceful, not an exception", async () => {
  const offline = await ollama.discoverOllama({
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(offline.online, false);
  assert.deepEqual(offline.models, []);
  assert.match(offline.error, /not running/);

  const http500 = await ollama.discoverOllama({ fetchImpl: async () => new Response("boom", { status: 500 }) });
  assert.equal(http500.online, false);
  assert.match(http500.error, /HTTP 500/);

  // A failing /api/show only loses that model's capabilities.
  const partial = await ollama.discoverOllama({
    fetchImpl: async (url) => (String(url).endsWith("/api/tags") ? new Response(JSON.stringify({ models: [{ name: "m:1" }] })) : new Response("bad", { status: 400 })),
  });
  assert.equal(partial.online, true);
  assert.equal(partial.models[0].capabilities.vision, false);
});

test("ollama: profile payload is native, authless and never a cloud slug", () => {
  const payload = ollama.ollamaProfilePayload({
    host: "127.0.0.1:11434/v1",
    models: ["ollama/qwen2.5-coder:7b", "qwen2.5-coder:7b", "llama3.2:latest"],
    model: "llama3.2:latest",
  });
  assert.equal(payload.providerId, "ollama");
  assert.equal(payload.protocol, "openai-chat");
  assert.equal(payload.authScheme, "none");
  assert.equal(payload.baseUrl, "http://127.0.0.1:11434/v1");
  assert.deepEqual(payload.models, ["qwen2.5-coder:7b", "llama3.2:latest"]);
  assert.equal(payload.model, "llama3.2:latest");
  assert.equal(payload.activate, true);
  assert.doesNotMatch(JSON.stringify(payload), /openrouter|anthropic\.com|openai\.com/);
  assert.equal(ollama.ollamaNativeHost("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434");
  assert.equal(ollama.normalizeOllamaHost("localhost:11434/api"), "http://localhost:11434");
});

/* ───────────────────────── Slack ───────────────────────── */

test("slack: v0 HMAC signature verification rejects tampering, replays and missing secrets", async () => {
  const secret = "test-signing-secret";
  const body = JSON.stringify({ type: "event_callback" });
  const ts = 1_750_000_000;
  const signature = "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");

  assert.deepEqual(await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature, body, now: ts + 10 }), { ok: true });
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature, body: body + " ", now: ts + 10 })).ok, false, "body tampering");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature, body, now: ts + 301 })).reason, "stale", "replay window");
  assert.equal((await slack.verifySlackRequest({ signingSecret: "", timestamp: String(ts), signature, body, now: ts })).reason, "missing-secret");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: "", signature, body, now: ts })).reason, "missing-headers");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature: "v0=deadbeef", body, now: ts })).reason, "mismatch");
  assert.equal(slack.constantTimeEqual("abc", "abc"), true);
  assert.equal(slack.constantTimeEqual("abc", "abd"), false);
});

test("slack: mentions and thread replies map to one thread session", () => {
  const mention = slack.parseSlackEvent({
    type: "event_callback",
    team_id: "T1",
    event_id: "Ev1",
    event: { type: "app_mention", channel: "C1", user: "U1", text: "<@U9> fix the failing tests", ts: "100.1" },
  });
  assert.equal(mention.type, "task");
  assert.equal(mention.task.kind, "mention");
  assert.equal(mention.task.text, "fix the failing tests");
  assert.equal(mention.task.threadTs, "100.1");

  const reply = slack.parseSlackEvent({
    type: "event_callback",
    team_id: "T1",
    event_id: "Ev2",
    event: { type: "message", channel: "C1", user: "U1", text: "and rerun them", ts: "100.2", thread_ts: "100.1" },
  });
  assert.equal(reply.task.kind, "thread-reply");
  assert.equal(slack.slackThreadKey(reply.task), slack.slackThreadKey(mention.task));

  const bot = slack.parseSlackEvent({ type: "event_callback", event: { type: "message", bot_id: "B1", text: "hi", ts: "1" } });
  assert.equal(bot.type, "ignored");
  assert.deepEqual(slack.parseSlackEvent({ type: "url_verification", challenge: "abc" }), { type: "url_verification", challenge: "abc" });

  const command = slack.parseSlackCommand({ team_id: "T1", channel_id: "C1", user_id: "U1", text: "ship it", command: "/winkit", trigger_id: "tr1", response_url: "https://hooks.slack.com/services/T1/B1/xyz" });
  assert.equal(command.task.kind, "command");
  assert.equal(command.task.command, "/winkit");
  assert.equal(command.task.responseUrl, "https://hooks.slack.com/services/T1/B1/xyz");
});

test("slack: thread sessions are deterministic and round-trip through JSON", () => {
  const map = new slack.SlackThreadSessions();
  const key = "T1:C1:100.1";
  const first = map.ensure(key, { workspaceId: "default", channelId: "C1", threadTs: "100.1", now: "2026-01-01T00:00:00.000Z" });
  assert.equal(first.created, true);
  assert.equal(first.session.sessionId, slack.slackSessionId(key));
  assert.equal(map.ensure(key, { workspaceId: "default", channelId: "C1", threadTs: "100.1" }).created, false);
  assert.equal(map.size, 1);

  const restored = slack.SlackThreadSessions.fromJSON(JSON.parse(JSON.stringify(map.toJSON())));
  assert.equal(restored.get(key).sessionId, first.session.sessionId);

  map.touch(key, { lastRunId: "run-1", now: "2026-01-01T00:01:00.000Z" });
  assert.equal(map.get(key).lastRunId, "run-1");
  assert.notEqual(slack.slackSessionId("T1:C1:other"), first.session.sessionId);
  assert.equal(map.delete(key), true);
  assert.equal(map.get(key), null);
});

test("slack: run reporter starts once, throttles progress and finishes once", () => {
  let t = 0;
  const reporter = slack.createSlackRunReporter({ minProgressMs: 1000, now: () => t });
  assert.deepEqual(reporter.push({ type: "winkit", event: "run:started" }), [{ kind: "started", text: ":hourglass_flowing_sand: Winkit is on it…" }]);
  assert.deepEqual(reporter.push({ type: "winkit", event: "run:started" }), [], "started only once");

  t = 500;
  assert.deepEqual(reporter.push({ type: "assistant", message: { content: [{ type: "tool_use", name: "bash" }] } }), [], "throttled");
  t = 1500;
  const progress = reporter.push({ type: "assistant", message: { content: [{ type: "tool_use", name: "read" }, { type: "text", text: "Reading files" }] } });
  assert.equal(progress[0].kind, "progress");
  assert.match(progress[0].text, /read/);

  assert.deepEqual(reporter.push({ type: "result", result: "All tests pass" }), [{ kind: "final", text: "All tests pass" }]);
  assert.deepEqual(reporter.push({ type: "result", result: "again" }), [], "finished");

  const failing = slack.createSlackRunReporter();
  failing.push({ type: "winkit", event: "run:started" });
  assert.equal(failing.push({ type: "result", is_error: true, result: "boom" })[0].kind, "error");

  assert.deepEqual(slack.slackTextChunks("a".repeat(50), 20).length, 3);
});

test("slack route: signature is enforced and url_verification is answered", async () => {
  const savedSecret = process.env.SLACK_SIGNING_SECRET;
  process.env.SLACK_SIGNING_SECRET = "route-secret";
  try {
    const body = JSON.stringify({ type: "url_verification", challenge: "challenge-123" });
    const ts = Math.floor(Date.now() / 1000);
    const signature = "v0=" + crypto.createHmac("sha256", "route-secret").update(`v0:${ts}:${body}`).digest("hex");
    const request = (payload, sig = signature) =>
      new Request("http://localhost/api/connectors/slack", {
        method: "POST",
        headers: { "content-type": "application/json", "x-slack-request-timestamp": String(ts), "x-slack-signature": sig },
        body: payload,
      });

    const ok = await slackRoute.POST(request(body));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { challenge: "challenge-123" });

    const bad = await slackRoute.POST(request(body, "v0=" + "0".repeat(64)));
    assert.equal(bad.status, 401);

    // Slash commands arrive form-encoded and get a Slack-shaped ephemeral ack.
    const form = new URLSearchParams({ command: "/winkit", text: "ship it", channel_id: "C1", team_id: "T1", user_id: "U1", trigger_id: "tr1", ts: "100.9" }).toString();
    const formTs = Math.floor(Date.now() / 1000);
    const formSig = "v0=" + crypto.createHmac("sha256", "route-secret").update(`v0:${formTs}:${form}`).digest("hex");
    const command = await slackRoute.POST(
      new Request("http://localhost/api/connectors/slack", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": String(formTs), "x-slack-signature": formSig },
        body: form,
      }),
    );
    assert.equal(command.status, 200);
    const ack = await command.json();
    assert.equal(ack.response_type, "ephemeral");
    assert.match(ack.text, /on it/);

    const status = await (await slackRoute.GET(new Request("http://localhost/api/connectors/slack"))).json();
    assert.equal(status.connector, "slack");
    assert.equal(status.bidirectional, true);
  } finally {
    if (savedSecret === undefined) delete process.env.SLACK_SIGNING_SECRET;
    else process.env.SLACK_SIGNING_SECRET = savedSecret;
  }
});

/* ───────────────────────── MCP bridge ───────────────────────── */

test("mcp core: initialize, tool discovery, calls and JSON-RPC errors", async () => {
  const calls = [];
  const b = bridge.createMcpBridge([
    { definition: { name: "echo", description: "Echo", inputSchema: { type: "object" } }, handler: async (args) => (calls.push(args), { content: [{ type: "text", text: "ok:" + args.value }] }) },
  ]);
  const init = await b.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } } });
  assert.equal(init.result.serverInfo.name, "winkit");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false }, experimental: { lazyToolSchema: { method: "tools/schema", listParam: "lazy" } } });
  assert.equal(await b.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);

  const list = await b.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name), ["echo"]);

  const call = await b.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { value: "hi" } } });
  assert.equal(call.result.content[0].text, "ok:hi");
  assert.deepEqual(calls, [{ value: "hi" }]);

  assert.equal((await b.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } })).error.code, -32602);
  assert.equal((await b.handle({ jsonrpc: "2.0", id: 5, method: "nope" })).error.code, -32601);
  assert.equal((await b.handle({ jsonrpc: "2.0", id: 6, method: "ping" })).result !== undefined, true);

  const throwing = bridge.createMcpBridge([{ definition: { name: "boom", description: "", inputSchema: {} }, handler: async () => { throw new Error("kaput"); } }]);
  const failed = await throwing.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "boom" } });
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /kaput/);
});

test("mcp core: bearer parsing and client config snippets", () => {
  assert.equal(bridge.parseBearerToken("bearer abc"), "abc");
  assert.equal(bridge.parseBearerToken("Basic abc"), null);
  assert.equal(bridge.parseBearerToken(null), null);
  assert.equal(bridge.bridgeTokensEqual("a", "a"), true);
  assert.equal(bridge.bridgeTokensEqual("a", "b"), false);

  const snippets = bridge.mcpClientSnippets("http://127.0.0.1:3000/api/mcp", "tok_123");
  assert.deepEqual(snippets.map((s) => s.id), ["cursor", "claude-code", "vscode"]);
  const cursor = JSON.parse(snippets.find((s) => s.id === "cursor").snippet);
  assert.equal(cursor.mcpServers.winkit.url, "http://127.0.0.1:3000/api/mcp");
  assert.equal(cursor.mcpServers.winkit.headers.Authorization, "Bearer tok_123");
  const claude = snippets.find((s) => s.id === "claude-code");
  assert.equal(JSON.parse(claude.snippet).mcpServers.winkit.type, "http");
  assert.match(claude.note, /claude mcp add --transport http/);
  assert.ok(JSON.parse(snippets.find((s) => s.id === "vscode").snippet).servers.winkit);
});

test("mcp route: bearer auth is enforced, tools are discoverable and rotation invalidates old tokens", async () => {
  const home = tmp("winkit-mcp-route-");
  process.env.WINKIT_HOME = home;
  const token = bridgeServer.ensureBridgeToken(home);
  assert.equal(fs.statSync(bridgeServer.bridgeTokenPath(home)).mode & 0o777, 0o600, "token file is private");

  const call = (body, auth) =>
    mcpRoute.POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth ? { authorization: "Bearer " + auth } : {}) },
        body: JSON.stringify(body),
      }),
    );

  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "initialize" })).status, 401, "no token");
  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "initialize" }, "wrong-token")).status, 401, "wrong token");

  const ok = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, token.token);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).result.serverInfo.name, "winkit");

  const list = await (await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token.token)).json();
  const names = list.result.tools.map((t) => t.name);
  for (const expected of ["winkit_vm_exec", "winkit_checkpoint_create", "winkit_checkpoint_diff", "winkit_checkpoint_rollback", "winkit_memory_search", "winkit_preview_status", "winkit_skill_catalog"]) assert.ok(names.includes(expected), expected);

  assert.equal((await call({ jsonrpc: "2.0", method: "notifications/initialized" }, token.token)).status, 202, "notifications get 202");

  const rotated = bridgeServer.rotateBridgeToken(home);
  assert.notEqual(rotated.token, token.token);
  assert.equal((await call({ jsonrpc: "2.0", id: 3, method: "ping" }, token.token)).status, 401);
  assert.equal((await call({ jsonrpc: "2.0", id: 3, method: "ping" }, rotated.token)).status, 200);
});

test("mcp route: the skill catalog tool returns a real catalog", async () => {
  const home = tmp("winkit-mcp-tools-");
  process.env.WINKIT_HOME = home;
  const token = bridgeServer.ensureBridgeToken(home);
  const res = await mcpRoute.POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token.token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "winkit_skill_catalog", arguments: {} } }),
    }),
  );
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.result.isError, undefined);
  const payload = JSON.parse(j.result.content[0].text);
  assert.equal(payload.workspaceId, "default");
  assert.ok(payload.skills.some((s) => s.source === "starter"));
});

test("mcp config route: Integrations panel gets the token, tools and snippets", async () => {
  process.env.WINKIT_HOME = tmp("winkit-mcp-config-");
  const res = await mcpConfigRoute.GET(new Request("http://localhost:3000/api/mcp/config"));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.match(j.endpoint, /\/api\/mcp$/);
  assert.ok(j.token.length >= 32);
  assert.equal(j.snippets.length, 3);
  assert.ok(j.tools.some((t) => t.name === "winkit_vm_exec"));

  const rotated = await (
    await mcpConfigRoute.POST(new Request("http://localhost:3000/api/mcp/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "rotate" }) }))
  ).json();
  assert.notEqual(rotated.token, j.token);
});

/* ───────────────────────── bridge tool backends ───────────────────────── */

test("bridge: workspace memory search reads long-term memory and the scratchpad", () => {
  const home = tmp("winkit-memory-");
  const root = path.join(home, "workspaces", "default");
  fs.mkdirSync(path.join(root, ".winkit", "memory"), { recursive: true });
  fs.writeFileSync(path.join(root, "WINKIT_MEMORY.md"), "# Memory\nThe deploy target is Fly.io.\nUse pnpm for installs.\n");
  fs.writeFileSync(path.join(root, ".winkit", "stm.json"), JSON.stringify({ notes: ["Tests run with node --test"] }));
  fs.writeFileSync(path.join(root, ".winkit", "memory", "fixes.jsonl"), JSON.stringify({ fix: "parser off-by-one in memory search" }) + "\n");

  const deploy = bridgeServer.searchWorkspaceMemory("default", "deploy fly", { home });
  assert.ok(deploy.hits.some((h) => /Fly\.io/.test(h.text) && h.source === "WINKIT_MEMORY.md"));
  assert.ok(deploy.files.includes("WINKIT_MEMORY.md"));

  const scratch = bridgeServer.searchWorkspaceMemory("default", "node --test", { home });
  assert.ok(scratch.hits.some((h) => h.source.endsWith("stm.json")));

  const fixes = bridgeServer.searchWorkspaceMemory("default", "off-by-one", { home });
  assert.ok(fixes.hits.some((h) => h.source.endsWith("fixes.jsonl")));

  assert.deepEqual(bridgeServer.searchWorkspaceMemory("default", "", { home }).hits, []);
});

test("bridge: vm exec validates input before touching docker", async () => {
  const invalid = await bridgeServer.vmExec("../escape", "id");
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /workspace/);
  const empty = await bridgeServer.vmExec("default", "   ");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /command/);
});

test("bridge: daemon-backed tools degrade gracefully when the daemon is offline", async () => {
  process.env.WINKIT_HOME = tmp("winkit-offline-");
  bridgeServer.resetLocalDaemonCache();
  const preview = await bridgeServer.bridgePreviewStatus("default");
  assert.equal(preview.available, false);
  assert.match(preview.error, /daemon/i);
  const checkpoint = await bridgeServer.bridgeCheckpointCreate("default");
  assert.equal(checkpoint.ok, false);
  assert.match(checkpoint.error, /daemon/i);
  const diff = await bridgeServer.bridgeCheckpointDiff("default", { from: "not-a-sha" });
  assert.equal(diff.ok, false);
  assert.match(diff.error, /sha/i);
});

test("bridge: workspace ids are validated everywhere", () => {
  assert.equal(bridgeServer.bridgeWorkspaceId("default"), "default");
  assert.equal(bridgeServer.bridgeWorkspaceId("../etc"), "default");
  assert.equal(bridgeServer.bridgeWorkspaceId("ok-id_1"), "ok-id_1");
  assert.equal(bridgeServer.bridgeWorkspaceId("UPPER"), "default");
});
