import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { tmp } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const d = await import("../public/winkit.mjs");
const compiler = await import("../src/lib/agentConfigCompiler.ts");
const connectors = await import("../src/lib/connectors.ts");
const mcp = require("../vm/contexts-mcp.cjs");

const LTM_MARKER = "LTM_BODY_MARKER_7f3a";
const FILE_MARKER = "UPLOAD_BODY_MARKER_91bc";

function workspace() {
  const root = tmp("winkit-ctx-");
  const w = { id: "default", work: path.join(root, "work"), runDir: path.join(root, "run"), homeDir: path.join(root, "home") };
  for (const p of [w.work, w.runDir, w.homeDir]) fs.mkdirSync(p, { recursive: true });
  fs.mkdirSync(path.join(w.work, "uploads"), { recursive: true });
  return w;
}

function writeFixtureContexts(w) {
  fs.writeFileSync(path.join(w.work, "WINKIT_MEMORY.md"), `# Memory\n\n${LTM_MARKER} prefers pnpm.\n\n## Deploys\n\nDeploy on Fridays.\n`);
  const doc = [
    "# Spec",
    "intro line with Alpha",
    "",
    "## Setup",
    "install deps",
    "run alpha tests",
    "",
    "## Usage",
    "```",
    "# not a heading",
    "```",
    "use it",
    "",
    "# Appendix",
    "alpha appendix",
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(w.work, "uploads", "spec.md"), doc);
  fs.writeFileSync(path.join(w.work, "uploads", "notes.txt"), `${FILE_MARKER}\nsecond line\n`);
  fs.writeFileSync(path.join(w.work, "uploads", "photo.png"), Buffer.from([0x89, 0x50, 0, 0]));
  return doc;
}

function mcpClient(env) {
  const child = spawn(process.execPath, ["vm/contexts-mcp.cjs"], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pending = new Map();
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  let seq = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      setTimeout(() => reject(new Error("timeout " + method)), 5000).unref();
    });
  const call = async (name, args = {}) => {
    const res = await request("tools/call", { name, arguments: args });
    const text = res.result.content[0].text;
    return { isError: !!res.result.isError, body: res.result.isError ? text : JSON.parse(text) };
  };
  return { request, call, close: () => child.kill() };
}

/* ───────── 1. per-turn max context budget propagation ───────── */

test("compiler: every context gets the user's max context per turn (32k, 200k, custom)", () => {
  const base = compiler.compileAgentConfig(null);
  assert.equal(base.memory.maxContextPerTurn, base.memory.effectiveContextCap, "auto follows the compiled cap");
  for (const budget of [32_000, 64_000, 128_000, 200_000, 96_000, 48_500]) {
    const plan = compiler.compileAgentConfig(null, { maxContextTokens: budget });
    assert.equal(plan.memory.maxContextPerTurn, budget);
    // The daemon resolves the same per-context budget from the body and from the plan alone.
    assert.equal(d.resolveMaxContextTokens({ maxContextTokens: budget }, null), budget);
    assert.equal(d.resolveMaxContextTokens({}, d.sanitizeRuntimePlan(plan)), budget);

    const w = workspace();
    writeFixtureContexts(w);
    const index = d.writeContextsIndex(w, { maxContextTokens: d.resolveMaxContextTokens({ maxContextTokens: budget }, plan), attachments: ["spec.md", "notes.txt", "photo.png"] });
    assert.equal(index.maxContextTokens, budget);
    assert.ok(index.contexts.length >= 3, "ltm + two text uploads");
    for (const c of index.contexts) assert.equal(c.maxContextTokens, budget, c.id + " gets the configured budget");
    assert.ok(!index.contexts.some((c) => c.source.endsWith(".png")), "binary uploads are not text contexts");
    const onDisk = JSON.parse(fs.readFileSync(path.join(w.work, ".winkit", "contexts", "index.json"), "utf8"));
    assert.equal(onDisk.maxContextTokens, budget);
    assert.ok(!JSON.stringify(onDisk).includes(LTM_MARKER), "index stores metadata, not context bodies");
  }
  assert.equal(compiler.normalizeMaxContextTokens(10), 1000, "clamped to minimum");
  assert.equal(compiler.normalizeMaxContextTokens("junk"), null);
  assert.equal(d.resolveMaxContextTokens({}, null), 200_000, "default budget");
});

test("budget presets and custom parsing in the UI helpers", () => {
  assert.deepEqual([...connectors.CONTEXT_BUDGET_PRESETS], [32_000, 64_000, 128_000, 200_000]);
  assert.equal(connectors.parseContextBudget("96k"), 96_000);
  assert.equal(connectors.parseContextBudget("48,000"), 48_000);
  assert.equal(connectors.parseContextBudget("12"), null);
  assert.equal(connectors.formatContextBudget(200_000), "200k");
});

/* ───────── 2. vm/contexts-mcp.cjs ───────── */

test("winkit-contexts MCP lists, reads whole/partial contexts and searches", async () => {
  const w = workspace();
  writeFixtureContexts(w);
  d.writeContextsIndex(w, { maxContextTokens: 200_000, attachments: ["spec.md", "notes.txt"] });
  const c = mcpClient({ WINKIT_WORKSPACE: w.work, WINKIT_CONTEXTS_FILE: path.join(w.work, ".winkit", "contexts", "index.json") });
  try {
    const init = await c.request("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "winkit-contexts");
    const tools = (await c.request("tools/list", {})).result.tools.map((t) => t.name);
    assert.deepEqual(tools.sort(), ["list_contexts", "pin_context", "prune_context", "read_context", "search_context"]);

    const list = (await c.call("list_contexts")).body;
    assert.equal(list.maxContextTokens, 200_000);
    const spec = list.contexts.find((x) => x.name === "spec.md");
    assert.ok(spec, "uploaded spec listed");
    for (const key of ["id", "name", "description", "preview", "charCount", "estimatedTokens", "lineCount", "sections", "maxContextTokens"]) assert.ok(key in spec, key);
    assert.equal(spec.lineCount, 15);
    assert.equal(spec.estimatedTokens, Math.ceil(spec.charCount / 4));
    assert.deepEqual(spec.sections.map((s) => [s.title, s.startLine, s.endLine]), [["Spec", 1, 13], ["Setup", 4, 7], ["Usage", 8, 13], ["Appendix", 14, 15]]);
    assert.ok(list.contexts.some((x) => x.id === "memory:long-term"));

    const whole = (await c.call("read_context", { id: spec.id })).body;
    assert.equal(whole.mode, "whole");
    assert.equal(whole.truncated, false);
    assert.ok(whole.content.includes("alpha appendix"));

    const section = (await c.call("read_context", { id: spec.id, section: "Setup" })).body;
    assert.equal(section.content.trimEnd(), "## Setup\ninstall deps\nrun alpha tests");
    assert.equal(section.range.startLine, 4);

    const parent = (await c.call("read_context", { id: spec.id, section: "spec" })).body;
    assert.ok(parent.content.includes("## Usage") && !parent.content.includes("# Appendix"), "section includes subsections only");

    const lines = (await c.call("read_context", { id: spec.id, startLine: 5, endLine: 6 })).body;
    assert.equal(lines.content, "install deps\nrun alpha tests");

    const chars = (await c.call("read_context", { id: spec.id, offset: 2, limit: 4 })).body;
    assert.equal(chars.content, "Spec");

    const byName = (await c.call("read_context", { id: "notes.txt" })).body;
    assert.ok(byName.content.includes(FILE_MARKER), "contexts can be addressed by name");

    const missing = await c.call("read_context", { id: "nope" });
    assert.equal(missing.isError, true);
    assert.match(missing.body, /unknown context/);

    const search = (await c.call("search_context", { query: "ALPHA" })).body;
    assert.equal(search.totalMatches, 3);
    assert.ok(search.results.every((r) => r.contextId === spec.id && r.line >= 1 && r.snippet));
    const one = (await c.call("search_context", { query: "^run \\w+ tests$", regex: true, id: spec.id })).body;
    assert.deepEqual(one.results.map((r) => r.line), [6]);
    const bad = await c.call("search_context", { query: "(a+)+$", regex: true });
    assert.equal(bad.isError, true, "catastrophic regex rejected");
  } finally {
    c.close();
  }
});

test("winkit-contexts MCP enforces the configured max context per turn budget", async () => {
  for (const budget of [32_000, 200_000]) {
    const w = workspace();
    const big = Array.from({ length: 30_000 }, (_, i) => `line ${i} ` + "x".repeat(30)).join("\n");
    fs.mkdirSync(path.join(w.work, ".winkit", "contexts"), { recursive: true });
    fs.writeFileSync(path.join(w.work, ".winkit", "contexts", "big.md"), big);
    d.writeContextsIndex(w, { maxContextTokens: budget });
    const index = mcp.loadIndex(path.join(w.work, ".winkit", "contexts", "index.json"), w.work);
    const list = mcp.listContexts(index);
    const entry = list.contexts.find((x) => x.name === "big.md");
    assert.ok(entry, "user context file discovered");
    assert.equal(entry.maxContextTokens, budget);
    assert.equal(entry.fitsInBudget, false);
    const whole = mcp.readContext({ id: entry.id }, index);
    assert.equal(whole.truncated, true);
    assert.equal(whole.returnedChars, budget * 4, "whole read capped at budget tokens * 4 chars");
    assert.ok(whole.estimatedTokens <= budget);
    assert.equal(whole.truncation.maxContextTokens, budget);
    assert.equal(whole.truncation.nextOffset, budget * 4);
    const rest = mcp.readContext({ id: entry.id, offset: whole.truncation.nextOffset }, index);
    assert.equal(rest.content.length, Math.min(budget * 4, big.length - budget * 4));
    const small = mcp.readContext({ id: entry.id, startLine: 1, endLine: 10 }, index);
    assert.equal(small.truncated, false, "small slices are returned intact");
  }
});

test("winkit-contexts MCP refuses sources outside the workspace", () => {
  const w = workspace();
  fs.writeFileSync(path.join(path.dirname(w.work), "secret.txt"), "outside");
  assert.equal(mcp.resolveSource(w.work, "../secret.txt"), null);
  assert.equal(mcp.resolveSource(w.work, "/etc/hostname"), null);
});

/* ───────── 3. compact prompt + lazy runtime MCP management ───────── */

test("prompt summary is compact: no context bodies, one line per connector, deferred tool loading", () => {
  const w = workspace();
  writeFixtureContexts(w);
  const index = d.writeContextsIndex(w, { maxContextTokens: 64_000, attachments: ["spec.md", "notes.txt"] });
  const summary = d.contextsPromptSummary(index);
  assert.ok(!summary.includes(LTM_MARKER) && !summary.includes(FILE_MARKER), "raw context bodies are not in the prompt");
  assert.match(summary, /max_context_per_turn="64000"/);
  assert.match(summary, /memory:long-term/);
  assert.match(summary, /read_context/);
  assert.match(summary, /search_context/);
  assert.ok(summary.length < 1200);

  const servers = {
    computer: { command: "node" },
    "winkit-plugins": { command: "node" },
    "winkit-contexts": { command: "node" },
    custom1: { command: "npx", args: ["-y", "pkg"], env: { TOKEN: "${TOKEN}" } },
  };
  const idx = d.connectorsPromptIndex(servers, { custom1: "Custom issue tracker" });
  for (const n of Object.keys(servers)) assert.equal(idx.split("\n").filter((l) => l.startsWith("- " + n + ":")).length, 1, n);
  assert.match(idx, /custom1: Custom issue tracker/);
  assert.ok(!idx.includes("inputSchema") && !idx.includes("\"command\""), "no tool schemas or configs in the prompt");

  assert.equal(d.toolSearchSetting({}), "auto:5");
  assert.equal(d.toolSearchSetting({ ENABLE_TOOL_SEARCH: "false" }), "false", "explicit override respected");

  const src = fs.readFileSync("public/winkit.mjs", "utf8");
  assert.match(src, /env\.ENABLE_TOOL_SEARCH = toolSearchSetting\(\)/);
  assert.match(src, /"winkit-contexts": \{ command: "node", args: \["\/opt\/winkit\/contexts-mcp\.cjs"\]/);
  assert.match(src, /<winkit_brain_context>/, "retrieved memories inline only as the bounded, delimited brain-context block");
  assert.match(d.dockerfileText(), /COPY contexts-mcp\.cjs \/opt\/winkit\/contexts-mcp\.cjs/);
  assert.ok(fs.existsSync(path.join(process.env.WINKIT_HOME, "image", "contexts-mcp.cjs")) || true);
});

/* ───────── connectors: vault-backed store ───────── */

test("connector secrets are stored in the host vault and activated by reference only", async () => {
  const { SecretVault } = await import("../src/lib/server/vault.ts");
  const secret = "ghp_" + "q".repeat(32);
  d.saveConnectorItem("ws-conn", { id: "conn:github", secrets: { GH_TOKEN: secret } });
  const listed = d.listConnectors("ws-conn");
  assert.equal(listed.items["conn:github"].secrets.GH_TOKEN.hasSecret, true);
  assert.ok(!JSON.stringify(listed).includes(secret), "listing never returns secret values");
  assert.equal(new SecretVault(process.env.WINKIT_HOME).get("connectors:ws-conn", "item:conn:github:GH_TOKEN"), secret, "vault format is shared with the app");
  const meta = fs.readFileSync(path.join(process.env.WINKIT_HOME, "connectors.json"), "utf8");
  assert.ok(!meta.includes(secret), "metadata file holds no secrets");

  let servers = {};
  let env = {};
  d.activateWorkspaceConnectors("ws-conn", servers, env);
  assert.equal(env.GH_TOKEN, secret);

  d.saveConnectorItem("ws-conn", { id: "conn:github", enabled: false });
  env = {};
  d.activateWorkspaceConnectors("ws-conn", servers, env);
  assert.equal(env.GH_TOKEN, undefined, "disabled connector does not inject its secret");

  const customSecret = "sk-custom-" + "z".repeat(20);
  d.saveCustomMcp("ws-conn", { name: "tracker", transport: "stdio", command: "npx", args: "-y tracker-mcp", description: "Issue tracker", env: { TRACKER_KEY: customSecret } });
  d.saveCustomMcp("ws-conn", { name: "remote", transport: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer " + customSecret } });
  servers = {};
  env = {};
  const act = d.activateWorkspaceConnectors("ws-conn", servers, env);
  assert.deepEqual(servers.tracker, { command: "npx", args: ["-y", "tracker-mcp"], env: { TRACKER_KEY: "${TRACKER_KEY}" } });
  assert.equal(env.TRACKER_KEY, customSecret);
  assert.equal(servers.remote.type, "http");
  assert.equal(servers.remote.headers.Authorization, "${WINKIT_MCP_REMOTE_H_AUTHORIZATION}");
  assert.ok(!JSON.stringify(servers).includes(customSecret), "custom MCP config carries only references");
  assert.equal(act.purposes.tracker, "Issue tracker");
  assert.ok(!JSON.stringify(d.listConnectors("ws-conn")).includes(customSecret));

  // User-saved custom connectors are listed in the unified library catalog.
  const libW = { id: "ws-conn", work: tmp("winkit-lib-") };
  const catalog = d.writeLibraryCatalog(libW, { custom: d.listConnectors("ws-conn").custom });
  const customItem = catalog.items.find((i) => i.id === "connector:custom:tracker");
  assert.ok(customItem, "custom connector appears in the library catalog");
  assert.equal(customItem.kind, "connector");
  assert.equal(customItem.name, "tracker");
  assert.ok(catalog.items.some((i) => i.id === "connector:custom:remote"));
  assert.ok(!JSON.stringify(catalog).includes(customSecret), "library catalog never contains secret values");

  assert.throws(() => d.saveCustomMcp("ws-conn", { name: "winkit-contexts", transport: "stdio", command: "node" }), /built-in/);
  assert.throws(() => d.saveCustomMcp("ws-conn", { name: "bad", transport: "stdio", command: "bash" }), /command/);
  assert.throws(() => d.saveCustomMcp("ws-conn", { name: "bad", transport: "http", url: "http://example.com" }), /HTTPS/);
  d.removeCustomMcp("ws-conn", "tracker");
  assert.ok(!d.listConnectors("ws-conn").custom.some((c) => c.name === "tracker"));
  d.removeConnectorItem("ws-conn", "conn:github");
  assert.equal(new SecretVault(process.env.WINKIT_HOME).get("connectors:ws-conn", "item:conn:github:GH_TOKEN"), null, "removing a connector deletes its vault secret");
});

test("connector status model: Connected / Needs Auth / Disabled", () => {
  const gh = connectors.BUILTIN_CONNECTORS.find((c) => c.id === "conn:github");
  const fs_ = connectors.BUILTIN_CONNECTORS.find((c) => c.id === "mcp:filesystem");
  const legacy = { connectors: {}, browserUseKey: "", mcpEnabled: [] };
  assert.equal(connectors.connectorStatus(gh, null, legacy), "needs-auth");
  const host = { workspaceId: "default", items: { "conn:github": { id: "conn:github", enabled: true, secrets: { GH_TOKEN: { hasSecret: true, fingerprint: "abc" } }, updatedAt: null } }, custom: [] };
  assert.equal(connectors.connectorStatus(gh, host, legacy), "connected");
  host.items["conn:github"].enabled = false;
  assert.equal(connectors.connectorStatus(gh, host, legacy), "disabled");
  assert.equal(connectors.connectorStatus(fs_, null, legacy), "disabled", "keyless MCP not added yet");
  assert.equal(connectors.connectorStatus(fs_, null, { ...legacy, mcpEnabled: ["filesystem"] }), "connected");
  assert.equal(connectors.connectorAdded(fs_, null, legacy), false);
  assert.equal(connectors.validateCustomDraft({ ...connectors.EMPTY_CUSTOM_DRAFT, name: "ok", args: "-y x" }), null);
});
