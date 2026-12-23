import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp } from "./helpers.mjs";

process.env.WINKIT_CATALOG_OFFLINE = "1";

const schema = await import("../src/lib/catalog-schema.ts");
const sec = await import("../src/lib/catalog-security.ts");
const daemon = await import("../public/winkit.mjs");
const hook = (await import("../vm/pretool-hook.cjs")).default;

const SHA512 = "sha512-" + Buffer.alloc(64, 7).toString("base64");

function npmPlan(id = "mcp:filesystem") {
  const spec = sec.buildInVmInstall(
    id,
    { registry: "npm", identifier: "@modelcontextprotocol/server-filesystem", version: "3.4.5", digest: SHA512, args: ["{{workspace}}"] },
    {},
  );
  return {
    id,
    name: "filesystem",
    trust: "builtin",
    transport: "stdio",
    package: { registry: "npm", identifier: "@modelcontextprotocol/server-filesystem", version: "3.4.5", digest: SHA512 },
    runtime: { slug: spec.slug, installDir: spec.installDir },
    install: spec.install,
    config: spec.config,
    materialized: { env: {} },
    secretRefs: {},
  };
}

/** Fake in-VM exec: materializes an npm install into the host workspace dir. */
function fakeNpmExec(w, { integrity = SHA512 } = {}) {
  const calls = [];
  const exec = async (_w, argv) => {
    calls.push(argv);
    assert.equal(argv[0], "npm");
    assert.ok(argv.includes("--ignore-scripts"));
    const prefix = argv[argv.indexOf("--prefix") + 1];
    const hostPrefix = path.join(w.work, prefix.replace(/^\/workspace\//, ""));
    const pkgDir = path.join(hostPrefix, "node_modules", "@modelcontextprotocol", "server-filesystem");
    fs.mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "@modelcontextprotocol/server-filesystem", bin: { "mcp-server-filesystem": "dist/index.js" } }));
    fs.writeFileSync(path.join(pkgDir, "dist", "index.js"), "#!/usr/bin/env node\n");
    fs.writeFileSync(
      path.join(hostPrefix, "package-lock.json"),
      JSON.stringify({ packages: { "node_modules/@modelcontextprotocol/server-filesystem": { integrity } } }),
    );
    return { ok: true, out: "", err: "" };
  };
  return { exec, calls };
}

const FAKE_MCP_SERVER = `
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1" } } }) + "\\n");
    if (msg.id === 2) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "read_file", inputSchema: { type: "object" } }, { name: "write_file", inputSchema: { type: "object" } }] } }) + "\\n");
  }
});
`;

function fakeProbeLaunch() {
  return () => spawn(process.execPath, ["-e", FAKE_MCP_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
}

test("slug parity between catalog-schema and daemon", () => {
  for (const id of ["mcp:filesystem", "mcp:io.github.foo/bar", "mcp:memory"]) {
    assert.equal(daemon.mcpInstallSlug(id), schema.mcpInstallSlug(id));
    assert.equal(daemon.mcpInstallVmDir(id), schema.mcpInstallDir(id));
  }
});

test("npm install inside VM: lock config invokes node bin, health persisted, never docker", async () => {
  const work = tmp("winkit-mcp-npm-");
  const w = { id: "default", work, name: "winkit-vm-test" };
  const { exec, calls } = fakeNpmExec(w);
  const plan = npmPlan();
  const result = await daemon.installMcpPlan(w, { plan }, { ensureVm: async () => true, exec, probeLaunch: fakeProbeLaunch() });
  assert.equal(result.state, "installed");
  assert.equal(calls.length, 1);
  const lock = daemon.readMcpLock(w);
  const entry = lock.servers["mcp:filesystem"];
  assert.equal(entry.config.command, "node");
  assert.equal(
    entry.config.args[0],
    schema.mcpInstallDir("mcp:filesystem") + "/node_modules/@modelcontextprotocol/server-filesystem/dist/index.js",
  );
  assert.equal(entry.config.args[1], "/workspace");
  assert.ok(!JSON.stringify(entry).includes("docker"));
  assert.equal(entry.health.status, "ok");
  assert.equal(entry.health.toolCount, 2);
  assert.match(entry.toolSchemaHash, /^[0-9a-f]{64}$/);
  // Installed files live in the workspace bind mount.
  const hostBin = path.join(work, ".winkit", "mcp", schema.mcpInstallSlug("mcp:filesystem"), "node_modules", "@modelcontextprotocol", "server-filesystem", "dist", "index.js");
  assert.ok(fs.existsSync(hostBin));
  // Locked servers activate with the in-VM command.
  const servers = daemon.lockedMcpServers(lock);
  assert.equal(servers["mcp:filesystem"].command, "node");
});

test("npm install integrity mismatch refuses and leaves no lock entry or staging dir", async () => {
  const work = tmp("winkit-mcp-npm-bad-");
  const w = { id: "default", work, name: "winkit-vm-test" };
  const { exec } = fakeNpmExec(w, { integrity: "sha512-" + Buffer.alloc(64, 9).toString("base64") });
  await assert.rejects(
    daemon.installMcpPlan(w, { plan: npmPlan() }, { ensureVm: async () => true, exec, probeLaunch: fakeProbeLaunch() }),
    /integrity does not match/,
  );
  assert.deepEqual(daemon.readMcpLock(w).servers, {});
  const mcpRoot = path.join(work, ".winkit", "mcp");
  const leftovers = fs.existsSync(mcpRoot) ? fs.readdirSync(mcpRoot) : [];
  assert.deepEqual(leftovers, []);
});

test("pypi install: venv + hash-verified wheel, lock config is venv console script", async () => {
  const work = tmp("winkit-mcp-pypi-");
  const w = { id: "default", work, name: "winkit-vm-test" };
  const wheelBytes = Buffer.from("fake wheel bytes");
  const digest = crypto.createHash("sha256").update(wheelBytes).digest("hex");
  const filename = "mcp_server_fetch-0.4.1-py3-none-any.whl";
  const spec = sec.buildInVmInstall(
    "mcp:fetch",
    { registry: "pypi", identifier: "mcp-server-fetch", version: "0.4.1", digest, filename, args: [] },
    {},
  );
  const plan = {
    id: "mcp:fetch",
    name: "fetch",
    trust: "verified",
    transport: "stdio",
    package: { registry: "pypi", identifier: "mcp-server-fetch", version: "0.4.1", digest, filename },
    runtime: { slug: spec.slug, installDir: spec.installDir },
    install: spec.install,
    config: spec.config,
    materialized: { env: {} },
    secretRefs: {},
  };
  assert.equal(daemon.validateMcpPlan(plan), null);
  const hostDir = path.join(work, ".winkit", "mcp", spec.slug);
  const calls = [];
  const exec = async (_w, argv) => {
    calls.push(argv);
    const joined = argv.join(" ");
    if (joined.includes("-m venv")) {
      fs.mkdirSync(path.join(hostDir, ".venv", "bin"), { recursive: true });
      return { ok: true, out: "", err: "" };
    }
    if (joined.includes("download")) {
      assert.ok(argv.includes("--only-binary=:all:"));
      assert.ok(argv.includes("mcp-server-fetch==0.4.1"));
      fs.mkdirSync(path.join(hostDir, "wheel"), { recursive: true });
      fs.writeFileSync(path.join(hostDir, "wheel", filename), wheelBytes);
      return { ok: true, out: "", err: "" };
    }
    if (joined.includes("install")) {
      const site = path.join(hostDir, ".venv", "lib", "python3.12", "site-packages", "mcp_server_fetch-0.4.1.dist-info");
      fs.mkdirSync(site, { recursive: true });
      fs.writeFileSync(path.join(site, "entry_points.txt"), "[console_scripts]\nmcp-server-fetch = mcp_server_fetch:main\n");
      fs.writeFileSync(path.join(hostDir, ".venv", "bin", "mcp-server-fetch"), "#!/bin/sh\n");
      return { ok: true, out: "", err: "" };
    }
    return { ok: false, out: "", err: "unexpected argv " + joined };
  };
  const result = await daemon.installMcpPlan(w, { plan }, { ensureVm: async () => true, exec, probeLaunch: fakeProbeLaunch() });
  assert.equal(result.state, "installed");
  const entry = daemon.readMcpLock(w).servers["mcp:fetch"];
  assert.equal(entry.config.command, spec.installDir + "/.venv/bin/mcp-server-fetch");
  assert.ok(!JSON.stringify(entry).includes("docker"));
  assert.equal(entry.health.status, "ok");
  assert.equal(daemon.lockedMcpServers(daemon.readMcpLock(w))["mcp:fetch"].command, entry.config.command);
});

test("pypi wheel hash mismatch refuses and cleans the install dir", async () => {
  const work = tmp("winkit-mcp-pypi-bad-");
  const w = { id: "default", work, name: "winkit-vm-test" };
  const digest = crypto.createHash("sha256").update("expected").digest("hex");
  const filename = "mcp_server_fetch-0.4.1-py3-none-any.whl";
  const spec = sec.buildInVmInstall("mcp:fetch", { registry: "pypi", identifier: "mcp-server-fetch", version: "0.4.1", digest, filename, args: [] }, {});
  const plan = {
    id: "mcp:fetch", name: "fetch", trust: "verified", transport: "stdio",
    package: { registry: "pypi", identifier: "mcp-server-fetch", version: "0.4.1", digest, filename },
    runtime: { slug: spec.slug, installDir: spec.installDir },
    install: spec.install, config: spec.config, materialized: { env: {} }, secretRefs: {},
  };
  const hostDir = path.join(work, ".winkit", "mcp", spec.slug);
  const exec = async (_w, argv) => {
    const joined = argv.join(" ");
    if (joined.includes("-m venv")) { fs.mkdirSync(path.join(hostDir, ".venv", "bin"), { recursive: true }); return { ok: true, out: "", err: "" }; }
    if (joined.includes("download")) {
      fs.mkdirSync(path.join(hostDir, "wheel"), { recursive: true });
      fs.writeFileSync(path.join(hostDir, "wheel", filename), "tampered");
      return { ok: true, out: "", err: "" };
    }
    return { ok: true, out: "", err: "" };
  };
  await assert.rejects(
    daemon.installMcpPlan(w, { plan }, { ensureVm: async () => true, exec, probeLaunch: fakeProbeLaunch() }),
    /sha256 does not match/,
  );
  assert.deepEqual(daemon.readMcpLock(w).servers, {});
  assert.ok(!fs.existsSync(hostDir));
});

test("health probe: initialize + tools/list, failure and timeout shapes", async () => {
  const ok = await daemon.probeMcpStdio(fakeProbeLaunch(), { timeoutMs: 5000 });
  assert.equal(ok.ok, true);
  assert.equal(ok.toolCount, 2);

  const crash = await daemon.probeMcpStdio(
    () => spawn(process.execPath, ["-e", "process.stderr.write('boom'); process.exit(3)"], { stdio: ["pipe", "pipe", "pipe"] }),
    { timeoutMs: 5000 },
  );
  assert.equal(crash.ok, false);
  assert.match(crash.error, /exited \(3\)/);

  const slow = await daemon.probeMcpStdio(
    () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: ["pipe", "pipe", "pipe"] }),
    { timeoutMs: 300 },
  );
  assert.equal(slow.ok, false);
  assert.match(slow.error, /timed out/);

  // A flooding server (megabytes, no newline) fails fast on the line cap
  // instead of growing the probe buffer until the timeout.
  const flood = await daemon.probeMcpStdio(
    () => spawn(process.execPath, ["-e", "process.stdout.write('x'.repeat(3_000_000)); setTimeout(() => {}, 10000)"], { stdio: ["pipe", "pipe", "pipe"] }),
    { timeoutMs: 5000 },
  );
  assert.equal(flood.ok, false);
  assert.match(flood.error, /line cap/);
});

test("uninstall removes lock entry and installed directory completely", async () => {
  const work = tmp("winkit-mcp-uninstall-");
  const w = { id: "default", work, name: "winkit-vm-test" };
  const { exec } = fakeNpmExec(w);
  await daemon.installMcpPlan(w, { plan: npmPlan() }, { ensureVm: async () => true, exec, probeLaunch: fakeProbeLaunch() });
  const hostDir = path.join(work, ".winkit", "mcp", schema.mcpInstallSlug("mcp:filesystem"));
  assert.ok(fs.existsSync(hostDir));
  const result = daemon.uninstallMcp(w, "mcp:filesystem");
  assert.equal(result.removedDir, true);
  assert.ok(!fs.existsSync(hostDir));
  assert.deepEqual(daemon.readMcpLock(w).servers, {});
  assert.throws(() => daemon.uninstallMcp(w, "mcp:filesystem"), /not installed/);
  assert.throws(() => daemon.uninstallMcp(w, "../evil"), /invalid id/);
});

test("pretool hook fails closed for mutating tools, open only for read-only", () => {
  for (const tool of ["Write", "Edit", "MultiEdit", "Bash", "NotebookEdit", "mcp__computer__click", "mcp__something__mutate", ""]) {
    assert.equal(hook.failClosedDecision(tool), "ask", tool || "(unknown)");
  }
  for (const tool of ["Read", "Grep", "Glob", "WebFetch", "WebSearch"]) {
    assert.equal(hook.failClosedDecision(tool), "allow", tool);
  }
});
