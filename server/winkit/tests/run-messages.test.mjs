import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import http from "node:http"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { mayUseComputer, withUserMessages, RUNNER_SYSTEM, RunRegistry, connectorsPromptIndex, JIT_CORE_MCP } from "../public/winkit.mjs";
import { queueUserMessage, takeUserMessages, MAX_WAITING_MESSAGES } from "../daemon/runs/registry.mjs";
const require = createRequire(import.meta.url);

const workspace = (...ids) => {
  const runs = new RunRegistry(4);
  for (const runId of ids) assert.equal(runs.reserve({ runId, isolation: ids.length > 1 ? { kind: "worktree", cwd: "/w/" + runId } : { kind: "workspace", cwd: "/workspace" } }).ok, true);
  return { id: "admin", runs, get run() { return runs.primary(); } };
};
const body = (system, extra = "") => ({ system: [{ type: "text", text: system + extra }], messages: [{ role: "user", content: "task" }] });

test("a message reaches the main agent's next request once", () => {
  const w = workspace("r1");
  assert.equal(queueUserMessage(w.runs.primary(), "make it blue", "m1"), true);
  const next = withUserMessages(w, body(RUNNER_SYSTEM));
  assert.match(JSON.stringify(next.messages), /make it blue/);
  assert.doesNotMatch(JSON.stringify(withUserMessages(w, body(RUNNER_SYSTEM)).messages), /make it blue/);
});

test("a sub-agent never swallows a message meant for the main one", () => {
  const w = workspace("r1");
  queueUserMessage(w.runs.primary(), "make it blue", "m1");
  assert.doesNotMatch(JSON.stringify(withUserMessages(w, body("You are a search helper"))), /make it blue/);
  assert.match(JSON.stringify(withUserMessages(w, body(RUNNER_SYSTEM))), /make it blue/);
});

test("with runs side by side, only the addressed one gets the message", () => {
  const w = workspace("r1", "r2");
  queueUserMessage(w.runs.list().find((r) => r.runId === "r2"), "stop at three", "m1");
  assert.doesNotMatch(JSON.stringify(withUserMessages(w, body(RUNNER_SYSTEM, "\n<winkit_run:r1>"))), /stop at three/);
  assert.match(JSON.stringify(withUserMessages(w, body(RUNNER_SYSTEM, "\n<winkit_run:r2>"))), /stop at three/);
});

test("the queue is bounded and hands back what was not delivered", () => {
  const run = {};
  for (let i = 0; i < MAX_WAITING_MESSAGES; i++) assert.equal(queueUserMessage(run, "x", "m" + i), true);
  assert.equal(queueUserMessage(run, "x", "over"), false);
  assert.equal(takeUserMessages(run).ids.length, MAX_WAITING_MESSAGES);
  assert.equal(takeUserMessages(run), null);
});

const mcp = (file, env, messages) => new Promise((resolve) => {
  const p = spawn(process.execPath, [file], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const got = []; let buf = "";
  p.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) got.push(JSON.parse(buf.slice(0, i))); if (got.length === messages.length) { p.kill(); resolve(got.sort((a, b) => a.id - b.id)); } });
  for (const [i, m] of messages.entries()) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...m }) + "\n");
});

test("web tools are their own small server and return plain text", async () => {
  const seen = [];
  const bridge = http.createServer((q, s) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { seen.push([q.headers["x-winkit-proxy-token"], JSON.parse(b)]); s.end(JSON.stringify({ ok: true, result: { url: "https://a.example", text: "line \"one\"\nline two" } })); }); });
  await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
  const [list, read, other] = await mcp("vm/connectors-mcp.cjs", { WINKIT_TOOLSET: "web", WINKIT_PROXY_TOKEN: "t", WINKIT_PROXY_BASE: "http://127.0.0.1:" + bridge.address().port }, [
    { method: "tools/list" }, { method: "tools/call", params: { name: "web_read", arguments: { url: "https://a.example", find: "two" } } }, { method: "tools/call", params: { name: "email_send", arguments: { to: "x" } } }]);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["web_search", "web_read"]);
  assert.match(read.result.content[0].text, /line "one"\nline two$/);
  assert.equal(other.result.isError, true);
  assert.deepEqual(seen, [["t", { connector: "web", action: "web.fetch", args: { url: "https://a.example", find: "two", slice: true } }]]);
  assert.equal(require("../vm/connectors-mcp.cjs").TOOLS.some((t) => t.name.startsWith("web_")), false);
  assert.ok(JIT_CORE_MCP.has("winkit-web"));
  bridge.close(); bridge.closeAllConnections();
});

test("the first use of a computer that is off turns it on, and listing tools does not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-on-")), sock = path.join(dir, "d.sock");
  let started = 0;
  const desk = http.createServer((q, s) => { q.resume(); s.end(JSON.stringify({ ok: true, screen: "window: Files" })); });
  const bridge = http.createServer((q, s) => { q.resume(); started++; assert.equal(q.headers["x-winkit-proxy-token"], "t"); desk.listen(sock, () => s.end(JSON.stringify({ ok: true, sock }))); });
  await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
  const env = { WINKIT_DESK_SOCK: path.join(dir, "missing.sock"), WINKIT_DESK_ENSURE: "http://127.0.0.1:" + bridge.address().port + "/computer/desk", WINKIT_PROXY_TOKEN: "t" };
  const [list] = await mcp("deploy/computer/desk-mcp.cjs", env, [{ method: "tools/list" }]);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["computer_look", "computer_act"]);
  assert.equal(started, 0);
  const [a, b] = await mcp("deploy/computer/desk-mcp.cjs", env, [{ method: "tools/call", params: { name: "computer_look" } }, { method: "tools/call", params: { name: "computer_look" } }]);
  assert.match(a.result.content[0].text, /window: Files/);
  assert.match(b.result.content[0].text, /window: Files/);
  assert.equal(started, 1, "two calls at once start it once");
  for (const x of [desk, bridge]) { x.close(); x.closeAllConnections(); }
});

test("only the signed-in owner gets the computer, whatever workspace a request names", () => {
  const tenant = { "x-winkit-workspace": "u1a2b3-default" }, plain = { "x-winkit-workspace": "default" };
  assert.equal(mayUseComputer({ scope: "admin", kind: "cookie", namespace: null }, plain), true);
  assert.equal(mayUseComputer({ scope: "workspace", kind: "operator", namespace: null }, plain), true);
  assert.equal(mayUseComputer({ scope: "workspace", kind: "operator", namespace: null }, tenant), false, "operator token forwarded for a tenant");
  assert.equal(mayUseComputer({ scope: "workspace", kind: "session", namespace: "u1a2b3-*" }, plain), false);
  assert.equal(mayUseComputer({ scope: "workspace", kind: "session", namespace: null }, { "x-winkit-workspace": "admin" }), false);
  assert.equal(mayUseComputer(null), false);
});
