import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// Own isolated home so vault/profile/token files never leak between test files.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-conn-hardening-"));
delete process.env.DATABASE_URL;
delete process.env.WINKIT_REQUIRE_LOGIN;
delete process.env.WINKIT_HOSTED;
delete process.env.SLACK_BOT_TOKEN;
delete process.env.SLACK_SIGNING_SECRET;

const require = createRequire(import.meta.url);
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const ollama = await import("../src/lib/connectors/ollama.ts");
const slack = await import("../src/lib/connectors/slack.ts");
const bridge = await import("../src/lib/connectors/mcpBridge.ts");
const bridgeServer = await import("../src/lib/connectors/mcpBridgeServer.ts");
const vaultMod = await import("../src/lib/server/vault.ts");
const slackRoute = await import("../src/app/api/connectors/slack/route.ts");
const ollamaRoute = await import("../src/app/api/connectors/ollama/route.ts");
const connectorsMcp = require("../vm/connectors-mcp.cjs");
const hook = require("../vm/pretool-hook.cjs");

/* ───────────────────────── Ollama: SSRF policy ───────────────────────── */

test("ollama host policy: metadata, link-local, credentials and public-http are rejected", () => {
  const blocked = [
    "http://169.254.169.254:11434",
    "http://169.254.1.1:11434",
    "http://metadata.google.internal:11434",
    "http://metadata.google.internal.:11434",
    "http://[::ffff:169.254.1.1]:11434",
    "http://[fe80::1]:11434",
    "http://user:pass@127.0.0.1:11434",
    "http://127.0.0.1:11434@evil.com",
    "http://ollama.example.com:11434",
    "http://127.0.0.1:11434/evil/path",
    "http://127.0.0.1:11434?target=169.254.169.254",
    "http://127.0.0.1:11434#fragment",
  ];
  for (const host of blocked) {
    const check = ollama.checkOllamaHost(host);
    assert.equal(check.ok, false, host);
    assert.ok(!check.reason.includes("pass@"), "reason never echoes URL credentials: " + host);
  }
  assert.deepEqual(ollama.checkOllamaHost("127.0.0.1:11434"), { ok: true, host: "http://127.0.0.1:11434" });
  assert.deepEqual(ollama.checkOllamaHost("http://localhost:11434/v1"), { ok: true, host: "http://localhost:11434" });
  assert.deepEqual(ollama.checkOllamaHost("http://192.168.1.20:11434"), { ok: true, host: "http://192.168.1.20:11434" });
  assert.deepEqual(ollama.checkOllamaHost("https://ollama.example.com:11434"), { ok: true, host: "https://ollama.example.com:11434" });
  assert.deepEqual(ollama.checkOllamaHost(""), { ok: true, host: ollama.OLLAMA_DEFAULT_HOST });
});

test("ollama host normalization keeps only the origin; isOllamaBaseUrl parses instead of substring-matching", () => {
  assert.equal(ollama.normalizeOllamaHost("http://user:pass@127.0.0.1:11434/api?x=1#y"), "http://127.0.0.1:11434");
  assert.equal(ollama.isOllamaBaseUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(ollama.isOllamaBaseUrl("http://[::1]:11434/v1"), true);
  assert.equal(ollama.isOllamaBaseUrl("http://evil.com/http://127.0.0.1:11434/"), false, "substring trick must not classify as local Ollama");
  assert.equal(ollama.isOllamaBaseUrl("http://127.0.0.1:11434@evil.com/"), false);
  assert.equal(ollama.isOllamaBaseUrl("http://127.0.0.1:9999/v1"), false);
  assert.equal(ollama.isOllamaBaseUrl("not a url"), false);
});

test("ollama discovery fails closed: invalid host never fetches, redirects and malformed bodies are offline", async () => {
  let calls = 0;
  const countingFetch = async () => {
    calls++;
    return new Response(JSON.stringify({ models: [] }));
  };
  const invalid = await ollama.discoverOllama({ host: "http://user:hunter2@127.0.0.1:11434", fetchImpl: countingFetch });
  assert.equal(invalid.online, false);
  assert.equal(calls, 0, "invalid host must not be contacted");
  assert.match(invalid.error, /Invalid Ollama host/);
  assert.ok(!invalid.error.includes("hunter2"), "error must not echo URL credentials");

  const seen = [];
  const redirectFetch = async (url, init = {}) => {
    seen.push({ url: String(url), redirect: init.redirect, hasSignal: !!init.signal });
    return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
  };
  const redirected = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: redirectFetch });
  assert.equal(redirected.online, false);
  assert.match(redirected.error, /HTTP 302/);
  assert.equal(seen[0].redirect, "manual", "discovery never follows redirects");
  assert.equal(seen[0].hasSignal, true, "discovery is time-boxed");

  const malformed = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: async () => new Response("not json", { status: 200 }) });
  assert.equal(malformed.online, false);
  assert.match(malformed.error, /malformed/);

  const wrongShape = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: async () => new Response(JSON.stringify({ hello: "world" })) });
  assert.equal(wrongShape.online, false, "a 200 with the wrong shape is not silently online with zero models");
  assert.match(wrongShape.error, /malformed/);

  const empty = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: async () => new Response(JSON.stringify({ models: [] })) });
  assert.equal(empty.online, true);
  assert.deepEqual(empty.models, []);

  const oversized = await ollama.discoverOllama({ host: "127.0.0.1:11434", fetchImpl: async () => new Response("x".repeat(2_000_001)) });
  assert.equal(oversized.online, false);
  assert.match(oversized.error, /malformed/);
});

test("ollama discovery caps the body while streaming, not after buffering it whole", async () => {
  // A hostile/misconfigured endpoint must not make discovery pull an
  // unbounded body into memory before the size check runs.
  let pulled = 0;
  const chunk = new Uint8Array(64 * 1024).fill(120);
  const stream = new ReadableStream({
    pull(controller) {
      pulled += chunk.byteLength;
      if (pulled > 64 * 1024 * 1024) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const res = await ollama.discoverOllama({
    host: "127.0.0.1:11434",
    fetchImpl: async () => new Response(stream, { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(res.online, false);
  assert.match(res.error, /malformed/);
  assert.ok(pulled <= 4 * 1024 * 1024, `pulled ${pulled} bytes before the cap stopped the read`);
});

test("ollama route rejects SSRF hosts before discovery", async () => {
  for (const host of ["http://169.254.169.254:11434", "http://user:pass@127.0.0.1:11434", "http://ollama.example.com:11434"]) {
    const res = await ollamaRoute.GET(new Request("http://localhost/api/connectors/ollama?host=" + encodeURIComponent(host)));
    assert.equal(res.status, 400, host);
  }
});

/* ───────────────────────── Slack: signature + payload hardening ───────────────────────── */

test("slack verification rejects malformed timestamps and signature shapes, accepts canonical hex case-insensitively", async () => {
  const secret = "signing-secret-for-tests";
  const body = JSON.stringify({ type: "event_callback" });
  const ts = 1_750_000_000;
  const signature = "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");

  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: "1750000000.5", signature, body, now: ts })).reason, "missing-headers");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: "-5", signature, body, now: ts })).reason, "missing-headers");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature: "v0=deadbeef", body, now: ts })).reason, "mismatch");
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature, body, now: ts })).ok, true);
  assert.equal((await slack.verifySlackRequest({ signingSecret: secret, timestamp: String(ts), signature: signature.toUpperCase().replace("V0=", "v0="), body, now: ts })).ok, true);
});

test("slack commands: empty text is ignored and only genuine hooks.slack.com response URLs survive", () => {
  const base = { team_id: "T1", channel_id: "C1", user_id: "U1", command: "/winkit", trigger_id: "tr1" };
  assert.equal(slack.parseSlackCommand({ ...base, text: "   " }).type, "ignored");
  const evil = slack.parseSlackCommand({ ...base, text: "hi", response_url: "https://evil.example.com/hook" });
  assert.equal(evil.type, "task");
  assert.equal(evil.task.responseUrl, "");
  assert.equal(slack.parseSlackCommand({ ...base, text: "hi", response_url: "http://hooks.slack.com/services/x" }).task.responseUrl, "");
  assert.equal(slack.parseSlackCommand({ ...base, text: "hi", response_url: "https://user@hooks.slack.com/services/x" }).task.responseUrl, "");
  assert.equal(slack.parseSlackCommand({ ...base, text: "hi", response_url: "https://hooks.slack.com/services/T/B/x" }).task.responseUrl, "https://hooks.slack.com/services/T/B/x");
});

test("slack secret redaction strips credential shapes and caps error text", () => {
  const raw = "daemon said Bearer abcdefghijklmnop then ghp_" + "a".repeat(24) + " and xoxb-1234567890-abcdefghij failed";
  const out = slack.redactConnectorSecretText(raw);
  assert.ok(!out.includes("abcdefghijklmnop") && !out.includes("ghp_" + "a".repeat(24)) && !out.includes("xoxb-1234567890"), out);
  assert.ok(out.includes("[redacted]"));
  assert.ok(slack.redactConnectorSecretText("x".repeat(5000)).length <= 300);

  const reporter = slack.createSlackRunReporter();
  reporter.push({ type: "winkit", event: "run:started" });
  const updates = reporter.push({ type: "winkit", event: "error", text: "token xoxb-9999999999-secretvalue leaked" });
  assert.equal(updates[0].kind, "error");
  assert.ok(!updates[0].text.includes("xoxb-9999999999"), updates[0].text);
});

/* ───────────────────────── Slack route: vault-first credentials ───────────────────────── */

test("slack route resolves the signing secret vault-first, env only as fallback", async () => {
  const home = tmp("winkit-slack-vault-");
  process.env.WINKIT_HOME = home;
  const vault = vaultMod.getVault();
  vault.set("connectors:default", "item:conn:slack:SLACK_SIGNING_SECRET", "vault-signing-secret");
  vault.set("connectors:default", "item:conn:slack:SLACK_BOT_TOKEN", "xoxb-vault-token-value");
  process.env.SLACK_SIGNING_SECRET = "env-signing-secret";
  try {
    const body = JSON.stringify({ type: "url_verification", challenge: "vault-challenge" });
    const ts = Math.floor(Date.now() / 1000);
    const sign = (secret) => "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex");
    const post = (signature) =>
      slackRoute.POST(
        new Request("http://localhost/api/connectors/slack", {
          method: "POST",
          headers: { "content-type": "application/json", "x-slack-request-timestamp": String(ts), "x-slack-signature": signature },
          body,
        }),
      );
    const ok = await post(sign("vault-signing-secret"));
    assert.equal(ok.status, 200, "vault secret verifies");
    assert.deepEqual(await ok.json(), { challenge: "vault-challenge" });
    assert.equal((await post(sign("env-signing-secret"))).status, 401, "env secret must not override the vault");

    const status = await (await slackRoute.GET(new Request("http://localhost/api/connectors/slack"))).json();
    assert.deepEqual(status.configured, { botToken: true, signingSecret: true });
    assert.ok(!JSON.stringify(status).includes("vault-signing-secret") && !JSON.stringify(status).includes("xoxb-vault-token-value"), "status never carries secret values");
  } finally {
    delete process.env.SLACK_SIGNING_SECRET;
  }

  // Fallback: with an empty vault the operator env secret still verifies.
  process.env.WINKIT_HOME = tmp("winkit-slack-env-");
  process.env.SLACK_SIGNING_SECRET = "env-signing-secret";
  try {
    const body = JSON.stringify({ type: "url_verification", challenge: "env-challenge" });
    const ts = Math.floor(Date.now() / 1000);
    const signature = "v0=" + crypto.createHmac("sha256", "env-signing-secret").update(`v0:${ts}:${body}`).digest("hex");
    const res = await slackRoute.POST(
      new Request("http://localhost/api/connectors/slack", {
        method: "POST",
        headers: { "content-type": "application/json", "x-slack-request-timestamp": String(ts), "x-slack-signature": signature },
        body,
      }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { challenge: "env-challenge" });
  } finally {
    delete process.env.SLACK_SIGNING_SECRET;
  }
});

/* ───────────────────────── MCP bridge core ───────────────────────── */

test("mcp bridge validates tool arguments fail-closed before handlers run", async () => {
  process.env.WINKIT_HOME = tmp("winkit-bridge-hardening-");
  const b = bridge.createMcpBridge(bridgeServer.createWinkitBridgeTools("default"));
  const call = (name, args) => b.handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } });

  const missing = await call("winkit_vm_exec", {});
  assert.equal(missing.error.code, -32602);
  assert.match(missing.error.message, /missing required argument: command/);

  const wrongType = await call("winkit_vm_exec", { command: 123 });
  assert.equal(wrongType.error.code, -32602);
  assert.match(wrongType.error.message, /must be a string/);

  const tooLong = await call("winkit_vm_exec", { command: "x".repeat(8001) });
  assert.equal(tooLong.error.code, -32602);

  const outOfBounds = await call("winkit_vm_exec", { command: "id", timeoutMs: 999_999 });
  assert.equal(outOfBounds.error.code, -32602);

  const unexpected = await call("winkit_skill_catalog", { bogus: 1 });
  assert.equal(unexpected.error.code, -32602);
  assert.match(unexpected.error.message, /unexpected argument: bogus/);

  const tooLongQuery = await call("winkit_memory_search", { query: "q".repeat(501) });
  assert.equal(tooLongQuery.error.code, -32602);

  // Workspace-id pattern is enforced fail-closed: a bad id is an error,
  // never a silent reroute to the default workspace.
  const execDef = bridge.BRIDGE_TOOL_DEFS.find((d) => d.name === "winkit_vm_exec");
  assert.match(bridge.validateToolArgs(execDef, { command: "id", workspaceId: "../etc" }), /workspaceId does not match/);
  assert.equal(bridge.validateToolArgs(execDef, { command: "id" }), null);

  const ok = await call("winkit_skill_catalog", {});
  assert.equal(ok.error, undefined);
  assert.equal(ok.result.isError, undefined);
});

test("mcp bridge redacts handler errors and parses bearer tokens strictly", async () => {
  const throwing = bridge.createMcpBridge([
    {
      definition: { name: "boom", description: "", inputSchema: { type: "object" } },
      handler: async () => {
        throw new Error("upstream failed Bearer supersecrettokenvalue ghp_" + "b".repeat(24));
      },
    },
  ]);
  const failed = await throwing.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "boom" } });
  assert.equal(failed.result.isError, true);
  assert.ok(!failed.result.content[0].text.includes("supersecrettokenvalue"), failed.result.content[0].text);
  assert.ok(!failed.result.content[0].text.includes("ghp_" + "b".repeat(24)));
  assert.ok(failed.result.content[0].text.includes("[redacted]"));

  assert.equal(bridge.parseBearerToken("Bearer abc"), "abc");
  assert.equal(bridge.parseBearerToken("Bearer abc def"), null, "a token with embedded whitespace is malformed, not truncated");
  assert.equal(bridge.parseBearerToken("Bearer"), null);
  assert.equal(bridge.parseBearerToken("Basic abc"), null);
});

/* ───────────────────────── MCP bridge server ───────────────────────── */

test("bridge server: vmExec rejects non-string commands without coercion", async () => {
  const r = await bridgeServer.vmExec("default", { toString: () => "id" });
  assert.equal(r.ok, false);
  assert.match(r.error, /must be a string/);
  const checkpoint = await bridgeServer.bridgeCheckpointDiff("default", { from: "abcdef1", path: "x".repeat(2000) });
  assert.equal(checkpoint.ok, false);
  assert.match(checkpoint.error, /path is too long/);
});

test("bridge server memory search refuses symlink escapes and oversized files", () => {
  const home = tmp("winkit-memory-escape-");
  const root = path.join(home, "workspaces", "default");
  fs.mkdirSync(path.join(root, ".winkit", "memory"), { recursive: true });
  fs.writeFileSync(path.join(home, "outside-secret.md"), "the markerword lives outside the workspace\n");
  fs.writeFileSync(path.join(root, ".winkit", "memory", "notes.md"), "the markerword is recorded in a normal note\n");
  fs.symlinkSync(path.join(home, "outside-secret.md"), path.join(root, ".winkit", "memory", "linked.md"));
  fs.symlinkSync(path.join(home, "outside-secret.md"), path.join(root, "WINKIT_MEMORY.md"));
  fs.writeFileSync(path.join(root, ".winkit", "memory", "huge.md"), "markerword " + "y".repeat(4 * 1024 * 1024));

  const result = bridgeServer.searchWorkspaceMemory("default", "markerword", { home });
  const sources = result.hits.map((h) => h.source);
  assert.ok(sources.includes(".winkit/memory/notes.md"), "normal note still searchable: " + sources.join(","));
  assert.ok(!sources.some((s) => s.includes("linked.md")), "symlinked note escaping the workspace is refused");
  assert.ok(!sources.includes("WINKIT_MEMORY.md"), "symlinked long-term memory escaping the workspace is refused");
  assert.ok(!sources.some((s) => s.includes("huge.md")), "oversized memory file is skipped");
  assert.ok(!result.hits.some((h) => h.text.includes("outside the workspace")), "outside content never surfaces");
});

/* ───────────────────────── VM connectors MCP ───────────────────────── */

test("vm connectors: proxy base is loopback-only and falls back to the default bridge", () => {
  assert.equal(connectorsMcp.resolveProxyBase("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(connectorsMcp.resolveProxyBase("http://localhost:8787/"), "http://localhost:8787");
  assert.equal(connectorsMcp.resolveProxyBase("http://[::1]:9999/anything?x=1"), "http://[::1]:9999");
  for (const bad of ["https://evil.example.com", "http://user:pass@127.0.0.1:8787", "http://169.254.169.254:8787", "http://127.0.0.1.nip.io:8787", "not a url", ""]) {
    assert.equal(connectorsMcp.resolveProxyBase(bad), "http://127.0.0.1:8787", bad);
  }
});

test("vm connectors: provider allowlist, pairing and required args fail closed before any fetch", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  await assert.rejects(() => connectorsMcp.callTool("email_search", { query: "x", provider: "slack" }, fetchImpl), /unsupported connector provider/);
  await assert.rejects(() => connectorsMcp.callTool("drive_search", { query: "x", provider: "gmail" }, fetchImpl), /cannot be used/);
  await assert.rejects(() => connectorsMcp.callTool("email_search", { query: "x", provider: "caldav" }, fetchImpl), /cannot be used/);
  await assert.rejects(() => connectorsMcp.callTool("email_read", {}, fetchImpl), /needs id/);
  await assert.rejects(() => connectorsMcp.callTool("email_read", { id: "   " }, fetchImpl), /needs id/);
  assert.equal(calls, 0, "rejected calls never reach the proxy");

  await connectorsMcp.callTool("email_search", { query: "x", provider: "imap" }, fetchImpl);
  assert.equal(calls, 1, "valid paired provider still works");
});

test("vm connectors: action calls never follow redirects, time out cleanly and redact errors", async () => {
  const seen = [];
  const okFetch = async (url, init) => {
    seen.push(init);
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { messages: [] } }) };
  };
  assert.deepEqual(await connectorsMcp.callAction("gmail", "email.search", { query: "x" }, okFetch), { messages: [] });
  assert.equal(seen[0].redirect, "error");
  assert.ok(seen[0].signal instanceof AbortSignal);

  const leaky = async () => ({ ok: false, status: 502, json: async () => ({ error: "upstream Bearer abcdefghijklmnop refused" }) });
  await assert.rejects(() => connectorsMcp.callAction("gmail", "email.search", {}, leaky), (e) => {
    assert.ok(!e.message.includes("abcdefghijklmnop"), e.message);
    assert.ok(e.message.includes("[redacted]"));
    return true;
  });

  const nonJson = async () => ({ ok: false, status: 500, json: async () => null });
  await assert.rejects(() => connectorsMcp.callAction("gmail", "email.search", {}, nonJson), /HTTP 500/);

  const timingOut = async () => {
    const e = new Error("");
    e.name = "TimeoutError";
    throw e;
  };
  await assert.rejects(() => connectorsMcp.callAction("gmail", "email.search", {}, timingOut), /timed out after 60s/);

  const down = async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.1:8787");
  };
  await assert.rejects(() => connectorsMcp.callAction("gmail", "email.search", {}, down), /connector proxy unreachable/);
});

test("vm connectors stdio: malformed JSON gets a structured parse error instead of silence", async () => {
  const child = spawn(process.execPath, ["vm/connectors-mcp.cjs"], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    const line = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("no parse-error response from connectors-mcp")), 5000);
      child.stdout.on("data", (d) => {
        buf += d;
        const i = buf.indexOf("\n");
        if (i >= 0) {
          clearTimeout(timer);
          resolve(buf.slice(0, i));
        }
      });
      child.stdin.write("this is not json\n");
    });
    const msg = JSON.parse(line);
    assert.equal(msg.id, null);
    assert.equal(msg.error.code, -32700);
  } finally {
    child.kill();
  }
});

/* ───────────────────────── Approval gating (PreToolUse hook) ───────────────────────── */

test("hook approval: guest-notifying calendar creates ask, plain creates and reads allow", () => {
  assert.equal(hook.classify("mcp__winkit-connectors__calendar_create", { summary: "Lunch", notifyGuests: true }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__calendar_create", { summary: "Lunch", notifyGuests: false }).decision, "allow");
  assert.equal(hook.classify("mcp__winkit-connectors__calendar_create", { summary: "Lunch" }).decision, "allow");
  assert.equal(
    hook.classify("Bash", { command: 'curl -X POST http://127.0.0.1:8787/connectors/action -d \'{"connector":"gcal","action":"calendar.create","args":{"notifyGuests":true}}\'' }).decision,
    "ask",
    "proxy bypass with guest notification also asks",
  );
  assert.equal(
    hook.classify("Bash", { command: 'curl -X POST http://127.0.0.1:8787/connectors/action -d \'{"connector":"gcal","action":"calendar.create","args":{}}\'' }).decision,
    "allow",
    "plain calendar create via the action API is not over-gated",
  );
  assert.equal(hook.classify("mcp__winkit-connectors__email_send", { to: "a@b.c" }).decision, "ask");
  assert.equal(hook.classify("mcp__winkit-connectors__email_search", { query: "x" }).decision, "allow");
});

test("slack webhook caps a chunked body while streaming, before signature check", async () => {
  process.env.WINKIT_HOME = tmp("winkit-slack-chunked-");
  process.env.SLACK_SIGNING_SECRET = "chunked-signing-secret";
  try {
    let pulls = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulls >= 128) return controller.close();
        pulls++;
        controller.enqueue(new Uint8Array(64 * 1024).fill(0x61));
      },
    });
    // No Content-Length (chunked): the declared-length check cannot fire, so
    // the 1,000,000-byte cap must be enforced while reading, pre-auth.
    const res = await slackRoute.POST(
      new Request("http://localhost/api/connectors/slack", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      }),
    );
    assert.equal(res.status, 413);
    assert.ok(pulls <= 17, `pulled ${pulls}/128 chunks (8MiB offered); expected stop near the 1,000,000-byte cap`);
  } finally {
    delete process.env.SLACK_SIGNING_SECRET;
  }
});
