import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { daemon, tmp } from "./helpers.mjs";

const policy = daemon.createSecurityPolicy({ port: 7777, appOrigin: "http://localhost:3000", bindHost: "127.0.0.1" });
const req = (headers) => ({ headers });

test("0400 runtime files (vnc.pass, proxy-token, secret-proxy.port) can be rewritten repeatedly", () => {
  const dir = tmp("winkit-ro-");
  for (const name of ["vnc.pass", "proxy-token", "secret-proxy.port"]) {
    const file = path.join(dir, name);
    daemon.writeReadOnlyFileAtomic(file, "first\n", 0o400);
    assert.equal(fs.statSync(file).mode & 0o777, 0o400);
    // Second and third writes must not fail with EACCES on the read-only existing file.
    daemon.writeReadOnlyFileAtomic(file, "second\n", 0o400);
    daemon.writeReadOnlyFileAtomic(file, "third\n", 0o400);
    assert.equal(fs.readFileSync(file, "utf8"), "third\n");
    assert.equal(fs.statSync(file).mode & 0o777, 0o400);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ["proxy-token", "secret-proxy.port", "vnc.pass"], "no temp files left behind");
});

test("writeRuntimeFiles succeeds on consecutive VM starts", () => {
  const runDir = tmp("winkit-run-");
  const w = { runDir, proxyToken: "tok", vncPass: path.join(runDir, "vnc.pass"), vncPassword: "abcd1234" };
  daemon.writeRuntimeFiles(w);
  daemon.writeRuntimeFiles(w);
  daemon.writeRuntimeFiles(w, { vnc: false });
  assert.equal(fs.readFileSync(path.join(runDir, "proxy-token"), "utf8"), "tok\n");
  assert.equal(fs.statSync(path.join(runDir, "vnc.pass")).mode & 0o777, 0o400);
});

test("noVNC iframe navigations are allowed only from allowlisted Referer origins", () => {
  const base = { host: "127.0.0.1:7777", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" };
  assert.equal(daemon.validateRequest(policy, req({ ...base, referer: "http://localhost:3000/" })).ok, true);
  assert.equal(daemon.validateRequest(policy, req({ ...base })).ok, true, "missing Referer allowed for iframe navigation");
  const bad = daemon.validateRequest(policy, req({ ...base, referer: "https://evil.example/page" }));
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 403);
  assert.equal(daemon.validateRequest(policy, req({ ...base, referer: "not a url" })).ok, false);
  assert.equal(daemon.validateRequest(policy, req({ ...base, referer: "http://localhost:3000/" }), { websocket: true }).ok, false);
});

test("lighter VM presets and disk cap", () => {
  const rec = daemon.computeRecommendedResources({ platform: "darwin", hostCores: 10, hostMemGb: 32, hostDiskGb: 500 });
  assert.deepEqual([rec.cpus, rec.memGb, rec.diskGb], [4, 4, 20]);
  const presets = daemon.vmPresetChoices({ platform: "darwin", hostCores: 10, hostMemGb: 32, hostDiskGb: 500 });
  assert.deepEqual(presets.map((p) => p.diskGb), [10, 20, 40]);
  const dir = tmp("winkit-quota-");
  fs.mkdirSync(path.join(dir, "work"));
  fs.mkdirSync(path.join(dir, "home"));
  fs.writeFileSync(path.join(dir, "work", "big.bin"), Buffer.alloc(3 * 1024 * 1024));
  const w = { work: path.join(dir, "work"), homeDir: path.join(dir, "home"), applied: { diskGb: 20 } };
  assert.equal(daemon.diskCapFor(w), 20);
  const under = daemon.checkWorkspaceQuota(w);
  assert.equal(under.exceeded, false);
  const over = daemon.checkWorkspaceQuota(w, { diskGb: 0.001 });
  assert.equal(over.exceeded, true);
});

test("ephemeral per-task library activations reset when the task ends, pins stay", async () => {
  const work = tmp("winkit-lib-");
  const w = { work };
  daemon.writeLibraryCatalog(w, { mcpServers: { playwright: {}, customsrv: {} } });
  daemon.setLibraryPinned(w, ["skill:debugging"]);
  daemon.beginLibraryTask(w, "task-1");

  const child = spawn(process.execPath, ["vm/library-mcp.cjs"], { env: { ...process.env, WINKIT_WORKSPACE: work }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const pending = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
    }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
  });
  const tool = async (name, args) => JSON.parse((await call("tools/call", { name, arguments: args })).result.content[0].text);

  const found = await tool("search_library", { query: "research", kind: "skill" });
  assert.ok(found.results.some((r) => r.id === "skill:web-research"));
  await tool("activate_library_item", { id: "skill:web-research" });
  await tool("activate_library_item", { id: "skill:debugging" });
  const skillDir = path.join(work, ".claude", "skills", "winkit-skill-web-research");
  assert.ok(fs.existsSync(path.join(skillDir, "SKILL.md")), "activated skill materialized");
  assert.deepEqual((await tool("list_active_library", {})).activeForTask, ["skill:web-research"]);
  child.kill();

  const removed = daemon.resetLibraryTask(w);
  assert.deepEqual(removed, ["skill:web-research"]);
  assert.equal(fs.existsSync(skillDir), false, "task skill removed");
  const state = daemon.readLibraryState(w);
  assert.deepEqual(state.activeForTask, []);
  assert.deepEqual(state.pinned, ["skill:debugging"], "pinned defaults untouched");
  assert.ok(state.items.some((i) => i.id === "mcp:customsrv"));
});

test("Playwright MCP is installed and registered against the visible Chromium CDP endpoint", () => {
  const src = fs.readFileSync("public/winkit.mjs", "utf8");
  assert.match(daemon.dockerfileText(), /npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+ @playwright\/mcp@\d+\.\d+\.\d+/);
  assert.match(src, /playwright: \{ command: "playwright-mcp", args: \["--cdp-endpoint", "http:\/\/127\.0\.0\.1:9222"\] \}/);
  assert.match(src, /"browser-local": \{ command: "node", args: \["\/opt\/winkit\/browser-mcp\.cjs"\] \}/);
  assert.match(src, /"winkit-library": \{ command: "node", args: \["\/opt\/winkit\/library-mcp\.cjs"\]/);
  assert.match(src, /rfb\.resizeSession = true/);
});
