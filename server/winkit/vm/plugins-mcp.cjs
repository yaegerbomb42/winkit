#!/usr/bin/env node
// winkit-plugins meta-MCP (docs/notes/04). One server, three tools, so plugin actions do not bloat
// the tool schema. Manifests live in /workspace/.winkit/plugins/*.json (or /opt/winkit/plugins).
// Shell actions run with execFile and argv arrays only; arguments are substituted as whole argv
// elements, never interpolated into a shell string.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const DIRS = (process.env.WINKIT_PLUGIN_DIRS || "/workspace/.winkit/plugins:/opt/winkit/plugins").split(":").filter(Boolean);
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function validateManifest(m, file) {
  if (!m || typeof m !== "object") return "manifest must be an object";
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) return "invalid plugin id in " + file;
  if (m.mcp !== undefined) {
    if (!m.mcp || typeof m.mcp.command !== "string") return "mcp.command must be a string";
    return null;
  }
  if (!m.actions || typeof m.actions !== "object") return "manifest needs actions or mcp";
  for (const [name, a] of Object.entries(m.actions)) {
    if (!ACTION_RE.test(name)) return "invalid action name " + name;
    if (!a || (a.type !== "shell" && a.type !== "cdp_eval")) return "action " + name + " must be shell or cdp_eval";
    if (a.type === "shell") {
      if (!Array.isArray(a.argv) || !a.argv.length || !a.argv.every((x) => typeof x === "string")) return "shell action " + name + " needs argv string array";
      if (/[\/]/.test(a.argv[0]) && !a.argv[0].startsWith("/usr/") && !a.argv[0].startsWith("/opt/") && !a.argv[0].startsWith("/workspace/")) return "shell binary path not allowed for " + name;
    }
    if (a.type === "cdp_eval" && typeof a.expression !== "string") return "cdp_eval action " + name + " needs expression";
  }
  return null;
}

function loadPlugins() {
  const plugins = new Map();
  const errors = [];
  for (const dir of DIRS) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch (e) { continue; }
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        const m = JSON.parse(fs.readFileSync(full, "utf8"));
        const problem = validateManifest(m, full);
        if (problem) { errors.push(problem); continue; }
        if (!plugins.has(m.id)) plugins.set(m.id, Object.assign({ file: full }, m));
      } catch (e) {
        errors.push(full + ": " + e.message);
      }
    }
  }
  return { plugins, errors };
}

function listActive() {
  const { plugins, errors } = loadPlugins();
  return {
    plugins: [...plugins.values()].map((p) => ({ id: p.id, name: p.name || p.id, kind: p.mcp ? "mcp" : "declarative", description: p.description || "", match: p.match || {}, actions: p.mcp ? [] : Object.keys(p.actions || {}), version: p.version || "0.0.0", surfaces: Array.isArray(p.surfaces) && p.surfaces.length ? p.surfaces : ["plugin"], riskTier: p.riskTier || "execute", authScope: p.authScope || "workspace", signed: typeof p.signature === "string" && p.signature.startsWith("sha256:") })),
    errors,
  };
}

function describe(id) {
  const p = loadPlugins().plugins.get(String(id));
  if (!p) throw new Error("unknown plugin " + id);
  if (p.mcp) return { id: p.id, kind: "mcp", mcp: { command: p.mcp.command, args: p.mcp.args || [] }, description: p.description || "" };
  const actions = {};
  for (const [n, a] of Object.entries(p.actions)) actions[n] = { type: a.type, description: a.description || "", args: a.args || [] };
  return { id: p.id, kind: "declarative", description: p.description || "", match: p.match || {}, actions };
}

function substituteArgv(argv, args) {
  return argv.map((part) => part.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => {
    if (!args || args[k] === undefined) throw new Error("missing argument " + k);
    return String(args[k]);
  }));
}

async function cdpEval(expression) {
  const port = process.env.WINKIT_CDP_PORT || "9222";
  const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no Chromium page on CDP");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP websocket failed")); });
  try {
    return await new Promise((res, rej) => {
      ws.onmessage = (m) => { const msg = JSON.parse(String(m.data)); if (msg.id === 1) res(msg.result && msg.result.result ? msg.result.result.value : msg.result); };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
      setTimeout(() => rej(new Error("CDP timeout")), 20000);
    });
  } finally {
    ws.close();
  }
}

async function invoke(id, action, args) {
  const p = loadPlugins().plugins.get(String(id));
  if (!p) throw new Error("unknown plugin " + id);
  if (p.mcp) throw new Error("plugin " + id + " is a full MCP plugin; call its own tools");
  const a = p.actions[String(action)];
  if (!a) throw new Error("unknown action " + action);
  args = args && typeof args === "object" ? args : {};
  if (a.type === "shell") {
    const argv = substituteArgv(a.argv, args);
    // /workspace only exists inside the VM; host-side tests and dev runs fall back to the cwd.
    const cwd = fs.existsSync("/workspace") ? "/workspace" : process.cwd();
    return await new Promise((resolve) => {
      execFile(argv[0], argv.slice(1), { cwd, timeout: Math.min(120000, a.timeoutMs || 30000), maxBuffer: 1 << 22, shell: false }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err && typeof err.code === "number" ? err.code : err ? 1 : 0, stdout: String(stdout).slice(-20000), stderr: String(stderr).slice(-4000) });
      });
    });
  }
  const expr = substituteArgv([a.expression], args)[0];
  return { ok: true, value: await cdpEval(expr) };
}

const TOOLS = [
  { name: "plugin_list_active", description: "List installed winkit plugins (Tier 0 app adapters).", inputSchema: { type: "object", properties: {} } },
  { name: "plugin_describe", description: "Describe a plugin's actions and arguments.", inputSchema: { type: "object", properties: { plugin_id: { type: "string" } }, required: ["plugin_id"] } },
  { name: "plugin_invoke", description: "Invoke a plugin action by id. Prefer plugins over shell, DOM or vision when one matches the app.", inputSchema: { type: "object", properties: { plugin_id: { type: "string" }, action: { type: "string" }, args: { type: "object" } }, required: ["plugin_id", "action"] } },
];

// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "winkit-plugins", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments || {};
    try {
      let r;
      if (p.name === "plugin_list_active") r = listActive();
      else if (p.name === "plugin_describe") r = describe(a.plugin_id);
      else if (p.name === "plugin_invoke") r = await invoke(a.plugin_id, a.action, a.args);
      else throw new Error("unknown tool " + p.name);
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }], isError: r && r.ok === false } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: "text", text: String(e.message || e) }] } });
    }
  }
  out({ id, error: { code: -32601, message: "method not found" } });
}
let buf = "";
// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }
  }
});

module.exports = { validateManifest, substituteArgv, loadPlugins, negotiateProtocolVersion };
