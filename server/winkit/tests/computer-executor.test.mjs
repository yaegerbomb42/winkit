// Computer executor + routes + egress allowlist + disk quota.
// Injected docker runner + tmp dirs only — no docker/network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createComputerService } from "../daemon/computer/session-manager.mjs";
import { ComputerExecutor } from "../daemon/computer/executor.mjs";
import { createComputerRoutes } from "../daemon/computer/routes.mjs";
import { egressConfig, hostAllowed, parseAllowlist, tinyproxyFilter } from "../daemon/computer/egress.mjs";
import { measureDir, quotaStatus } from "../daemon/computer/quota.mjs";

const probe = () => ({
  platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
  kvm: { present: false, usable: false }, cgroupVersion: 2,
  runtimes: { docker: true, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
});

function harness(envOver = {}, runImpl) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-computer-"));
  const env = { WINKIT_COMPUTER: "on", ...envOver };
  const service = createComputerService({ env, probe });
  const calls = [];
  const run = runImpl || (async (cmd, args) => {
    calls.push(args);
    if (args[0] === "port") return { stdout: "127.0.0.1:49152\n" };
    if (args[0] === "inspect" && args[1] === "-f") {
      return { stdout: args.includes("{{.State.Running}}") ? "true\n" : "running\n" };
    }
    if (args[0] === "run") return { stdout: "abc123\n" };
    return { stdout: "" };
  });
  const executor = new ComputerExecutor({ service, env, run, rootDir });
  const routes = createComputerRoutes({ service, executor });
  return { rootDir, service, executor, routes, calls };
}

test("egress allowlist: parse, wildcard match, default-deny filter", () => {
  assert.deepEqual(parseAllowlist("github.com, *.npmjs.org"), ["github.com", "*.npmjs.org"]);
  assert.throws(() => parseAllowlist("not a host!"), /invalid/);
  assert.equal(hostAllowed(["github.com", "*.npmjs.org"], "api.npmjs.org"), true);
  assert.equal(hostAllowed(["*.npmjs.org"], "npmjs.org"), false);
  assert.equal(hostAllowed(["github.com"], "evilgithub.com"), false);
  const f = tinyproxyFilter(["github.com", "*.npmjs.org"]);
  assert.match(f, /\^github\\\.com\$/m);
  assert.throws(() => egressConfig({ WINKIT_COMPUTER_EGRESS: "allowlist", WINKIT_COMPUTER_EGRESS_ALLOWLIST: "" }), /non-empty/);
});

test("quota: measures files, ignores symlinks, flags over", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-quota-"));
  fs.writeFileSync(path.join(dir, "a.bin"), Buffer.alloc(1000));
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "b.bin"), Buffer.alloc(500));
  fs.symlinkSync("/etc/hosts", path.join(dir, "link"));
  assert.equal(measureDir(dir).bytes, 1500);
  assert.equal(quotaStatus(dir, 1000).over, true);
  assert.equal(quotaStatus(dir, 2000).remainingBytes, 500);
});

test("quota: truncated measurement fails closed, never reports remaining", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-quota-trunc-"));
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(dir, `f${i}`), Buffer.alloc(100));
  // True total is 1000 > 500 limit, but the entry cap stops the walk at 300.
  const q = quotaStatus(dir, 500, { maxEntries: 3 });
  assert.equal(q.truncated, true);
  assert.equal(q.complete, false);
  assert.equal(q.over, true);
  assert.equal(q.reason, "truncated");
  assert.equal(q.remainingBytes, 0);
});

test("quota: unreadable subdir/stat failures fail closed; missing root is empty", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-quota-err-"));
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "big.bin"), Buffer.alloc(10_000));
  const fsImpl = {
    readdirSync: (p, o) => {
      if (String(p).endsWith("sub")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return fs.readdirSync(p, o);
    },
    statSync: (p) => fs.statSync(p),
  };
  const q = quotaStatus(dir, 500, { fsImpl });
  assert.equal(q.errors, 1);
  assert.equal(q.complete, false);
  assert.equal(q.over, true);
  assert.equal(q.reason, "unreadable");
  const missing = quotaStatus(path.join(dir, "does-not-exist"), 500);
  assert.deepEqual(
    { bytes: missing.bytes, complete: missing.complete, over: missing.over, reason: missing.reason },
    { bytes: 0, complete: true, over: false, reason: null },
  );
});

test("quota: hardlinks counted once, not per link", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-quota-link-"));
  fs.writeFileSync(path.join(dir, "a.bin"), Buffer.alloc(1000));
  fs.linkSync(path.join(dir, "a.bin"), path.join(dir, "b.bin"));
  assert.equal(measureDir(dir).bytes, 1000);
  assert.equal(quotaStatus(dir, 1500).over, false);
  assert.equal(quotaStatus(dir, 1500).reason, null);
});

test("routes: request admits, starts container on internal egress net, state/stop work", async () => {
  const { routes, calls } = harness();
  const state = await routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.equal(state.body.enabled, true);
  assert.equal(state.body.egress.policy, "allowlist");
  const r = await routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  assert.equal(r.status, 201);
  assert.equal(r.body.session.state, "running");
  assert.equal(r.body.session.screen.hostPort, 49152);
  const runArgv = calls.find((a) => a[0] === "run" && a.includes("--name") && String(a[a.indexOf("--name") + 1]).startsWith("winkit-computer-"));
  assert.ok(runArgv.includes("--network") && runArgv.includes("winkit-egress"));
  assert.ok(!runArgv.some((a) => /VNC_PASSWORD=/.test(a)), "password never in argv");
  // Other user cannot see/stop it; duplicate request conflicts.
  assert.equal((await routes.handle({ method: "GET", pathname: `/computer/sessions/${r.body.session.id}`, userId: "u2" })).status, 404);
  assert.equal((await routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} })).status, 409);
  const del = await routes.handle({ method: "DELETE", pathname: `/computer/sessions/${r.body.session.id}`, userId: "u1" });
  assert.equal(del.body.session.state, "stopped");
  assert.equal(await routes.handle({ method: "GET", pathname: "/other", userId: "u1" }), null);
});

test("routes: docker timeout parks session uncertain, quota blocks start", async () => {
  const timeout = async (cmd, args) => {
    if (args[0] === "run" && String(args[args.indexOf("--name") + 1] || "").startsWith("winkit-computer-")) {
      throw Object.assign(new Error("timeout"), { code: "DOCKER_UNCERTAIN" });
    }
    return { stdout: "" };
  };
  const h1 = harness({}, timeout);
  const r = await h1.routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  assert.equal(r.body.session.state, "uncertain");

  const h2 = harness({ WINKIT_COMPUTER_DISK_GIB: "0.0000001" });
  const q = await h2.routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  // Empty workspace is under even a tiny quota; fill it then retry as u2 path:
  assert.ok([201, 507].includes(q.status));
  const ws = h2.executor.workspaceDir({ userId: "u9", id: "cs-x" });
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "big"), Buffer.alloc(4096));
  await assert.rejects(() => h2.executor.start({ userId: "u9", id: "cs-x" }), /disk quota/);
});

test("egress: WINKIT_COMPUTER_PROXY_IMAGE overrides the sidecar image", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "inspect" && args[1] === "winkit-egress-proxy") {
      throw Object.assign(new Error("no such container"), { stderr: "No such object" });
    }
    if (args[0] === "run") return { stdout: "abc123\n" };
    return { stdout: "" };
  };
  const { executor } = harness({ WINKIT_COMPUTER_PROXY_IMAGE: "winkit/tinyproxy:local" }, run);
  await executor.ensureEgress();
  const runArgv = calls.find((a) => a[0] === "run" && a.includes("--name") && a[a.indexOf("--name") + 1] === "winkit-egress-proxy");
  assert.ok(runArgv, "proxy run invoked");
  assert.equal(runArgv.at(-1), "winkit/tinyproxy:local");
});

test("egress: keeps a running proxy container", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "inspect" && args[1] === "-f") return { stdout: "true\n" };
    return { stdout: "" };
  };
  const { executor } = harness({}, run);
  await executor.ensureEgress();
  assert.ok(!calls.some((a) => a[0] === "rm"), "running proxy not removed");
  assert.ok(!calls.some((a) => a[0] === "run"), "running proxy not recreated");
});

test("egress: recreates a stopped/exited proxy container", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "inspect" && args[1] === "-f") return { stdout: "false\n" };
    if (args[0] === "run") return { stdout: "abc123\n" };
    return { stdout: "" };
  };
  const { executor } = harness({}, run);
  await executor.ensureEgress();
  assert.ok(calls.some((a) => a[0] === "rm" && a[1] === "-f" && a[2] === "winkit-egress-proxy"), "stale proxy removed");
  assert.ok(calls.some((a) => a[0] === "run" && a.includes("winkit-egress-proxy")), "proxy recreated");
  assert.ok(calls.some((a) => a[0] === "network" && a[1] === "connect" && a[2] === "bridge"), "bridge reconnected");
});

test("executor: env file is 0600 and carries proxy + password", async () => {
  const { executor, service } = harness();
  const req = service.manager.request({ userId: "u1" });
  const live = await executor.start(req.session);
  const mode = fs.statSync(live.envFile).mode & 0o777;
  assert.equal(mode, 0o600);
  const envText = fs.readFileSync(live.envFile, "utf8");
  assert.match(envText, /VNC_PASSWORD=.{8}/);
  assert.match(envText, /https_proxy=http:\/\/winkit-egress-proxy:8888/);
});
