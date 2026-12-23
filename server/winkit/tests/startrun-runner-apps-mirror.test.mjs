// Apps (local daemon) startRun runner executor parity (queued after
// #865 runner-pump). Delta on clean main: apps startRun is VM-gated
// (ensureAwake + inspectContainer, 409 "vm is not running", docker
// exec spawn) and the pump inspect-gated every candidate, so locally
// runner-mode jobs/watchers/schedules defer forever and a direct
// runner run cannot execute headless on the host — the personal-
// first 24/7 core. Server has the full runner branch. Port:
// enginePreflight/computeModeFor/runnerHostCwd/runnerMcpServers/
// startRunnerProxy(+Inner) byte-identical into apps; startRun gains
// the mode branch (engine preflight before reserve, runner loopback
// secret proxy instead of the VM bridge, env HOME/base-url rewrite,
// runnerMcpServers effective set, headless prompt note, host spawn
// of runnerConfig().claudeBin in runnerHostCwd, mode+capabilities
// on run:started); the pump inspect adaptation is retired so it
// claims runner work without a VM inspect, byte-identical to server.
// ADAPTATIONS: apps keeps single w.run (no run registry, no
// worktree isolation, no desktop broker — headless only, so
// computerUse/liveView are honestly false in runner mode);
// installClaudeHooks gains the runner command but keeps apps
// atomicWrite/logCatch (catchgate); enginePreflight empty catch
// -> logCatch in BOTH mirrors (apps catchgate; ENOENT stays quiet);
// runner attachment paths in the
// prompt are host paths (server still prints /workspace/uploads).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-startrun-runner-apps-home-"));
process.env.WINKIT_DISABLE_SCHEDULER = "1";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");
const readApps = () => fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
const readServer = () => fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps runner helpers byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = readApps();
  const server = readServer();
  const blocks = [
    ["startRunnerProxy", "/**\n * Runner secret proxy:", "/** Persists the live TCP proxy port"],
    ["enginePreflight+computeModeFor", "/**\n * Engine preflight:", "/**\n * Honest capability flags"],
    ["runnerHostCwd+runnerMcpServers", "/** Maps an in-VM cwd", "const hostedClaims"],
  ];
  for (const [name, start, end] of blocks) {
    // Apps has no hostedClaims block; its runnerMcpServers slice ends
    // at the scheduler section header instead.
    const appsEnd = name === "runnerHostCwd+runnerMcpServers"
      ? "/* ───────────────────────── run scheduler & queue"
      : end;
    assert.equal(
      sliceBetween(apps, start, appsEnd).trimEnd(),
      sliceBetween(server, start, end).trimEnd(),
      `${name} byte-identical`,
    );
  }
});

test("apps computeModeFor/enginePreflight/runnerHostCwd behavior", () => {
  assert.equal(typeof daemon.computeModeFor, "function");
  assert.equal(typeof daemon.enginePreflight, "function");
  assert.equal(typeof daemon.runnerHostCwd, "function");
  assert.equal(typeof daemon.runnerMcpServers, "function");
  assert.equal(typeof daemon.startRunnerProxy, "function");
  assert.equal(daemon.computeModeFor({ compute: { mode: "runner" } }, {}), "runner");
  assert.equal(daemon.computeModeFor({ runner: true }, {}), "runner");
  assert.equal(daemon.computeModeFor({ compute: { mode: "vm" } }, { WINKIT_RUNNER: "1" }), "vm");
  assert.equal(daemon.computeModeFor({}, { WINKIT_RUNNER: "1" }), "runner");
  assert.equal(daemon.computeModeFor({}, {}), "vm");
  const missing = daemon.enginePreflight({ WINKIT_CLAUDE_BIN: "/nonexistent/winkit-engine-xyz", PATH: "" });
  assert.equal(missing.status, 503);
  assert.equal(missing.code, "engine_missing");
  assert.match(missing.error, /WINKIT_CLAUDE_BIN/);
  assert.equal(daemon.enginePreflight({ WINKIT_CLAUDE_BIN: process.execPath, PATH: "" }), null);
  const w = { work: "/tmp/wk-work" };
  assert.equal(daemon.runnerHostCwd(w, null), "/tmp/wk-work");
  assert.equal(daemon.runnerHostCwd(w, { cwd: "/workspace/sub" }), path.join("/tmp/wk-work", "sub"));
  assert.equal(daemon.runnerHostCwd(w, { cwd: "/workspace/../etc" }), "/tmp/wk-work");
});

test("apps runnerMcpServers drops desktop servers, rewrites proxy/workspace", () => {
  const out = daemon.runnerMcpServers({
    computer: { command: "node", args: ["/opt/winkit/computer-mcp.cjs"] },
    playwright: { command: "playwright-mcp", args: [] },
    "winkit-contexts": { command: "node", args: ["/opt/winkit/contexts-mcp.cjs"], env: { WINKIT_WORKSPACE: "/workspace" } },
    remote: { type: "http", url: "http://127.0.0.1:8787/mcp" },
  }, { workspaceDir: "/tmp/wk-work", proxyPort: 9999, vmDir: "/nonexistent-vm-dir" });
  assert.equal(out.computer, undefined);
  assert.equal(out.playwright, undefined);
  // contexts script absent under vmDir -> dropped, never half-wired
  assert.equal(out["winkit-contexts"], undefined);
  assert.equal(out.remote.url, "http://127.0.0.1:9999/mcp");
});

test("apps startRun has the runner branch and pump claims runner work", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = readApps();
  assert.ok(!apps.includes("APPS_RUNNER_EXECUTOR"), "inspect-all adaptation retired");
  assert.match(apps, /if \(jobMode !== "runner"\) \{/);
  const startRun = sliceBetween(apps, "async function startRun(", "\n/**\n * Writes the prompt to a spawned agent");
  assert.match(startRun, /const mode = computeModeFor\(body\);/);
  assert.match(startRun, /enginePreflight\(\)/);
  assert.match(startRun, /runnerProxyPort = await startRunnerProxy\(w\);/);
  assert.match(startRun, /env\.ANTHROPIC_BASE_URL = "http:\/\/127\.0\.0\.1:" \+ runnerProxyPort \+ "\/anthropic";/);
  assert.match(startRun, /runnerMcpServers\(safeMcpServers, \{ workspaceDir: w\.work, proxyPort: runnerProxyPort, vmDir: VM_DIR \}\)/);
  assert.match(startRun, /spawn\(runnerConfig\(\)\.claudeBin, claudeArgs\.slice\(1\)/);
  assert.match(startRun, /capabilities: runnerCapabilities\(mode,/);
  // VM path unchanged: still gated + docker exec when mode is vm.
  assert.match(startRun, /"vm is not running"/);
  assert.match(startRun, /spawn\("docker", args/);
});
