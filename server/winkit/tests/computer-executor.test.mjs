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
  // POSIX ERE (FilterExtended): [0-9]+ for ports (no Perl-style class).
  assert.match(f, /^\^\(https\?:\/\/\)\?github\\\.com\(:\[0-9\]\+\)\?\(\/\.\*\)\?\$$/m);
  assert.match(f, /^\^\(https\?:\/\/\)\?\(\[a-z0-9-\]\+\\\.\)\*npmjs\\\.org\(:\[0-9\]\+\)\?\(\/\.\*\)\?\$$/m);
  assert.ok(f.includes("[0-9]+"), "tinyproxy POSIX ERE port class");
  assert.ok(!f.includes(String.fromCharCode(92) + "d"), "tinyproxy POSIX ERE has no Perl digit class");
  assert.throws(() => egressConfig({ WINKIT_COMPUTER_EGRESS: "allowlist", WINKIT_COMPUTER_EGRESS_ALLOWLIST: "" }), /non-empty/);
});

test("tinyproxyFilter: CONNECT host:port and http(s) URLs allowed, lookalikes denied", () => {
  // tinyproxy 1.11.2 with FilterURLs + FilterExtended matches each filter
  // line as a POSIX ERE against the CONNECT target (host:port) and against
  // the full proxy request URL. The patterns emitted here are valid JS
  // RegExp too, so simulate that matching directly.
  const lines = tinyproxyFilter([
    "github.com", "api.github.com", "registry.npmjs.org", "*.npmjs.org",
  ]).trim().split("\n");
  assert.deepEqual(lines, [
    "^(https?://)?github\\.com(:[0-9]+)?(/.*)?$",
    "^(https?://)?api\\.github\\.com(:[0-9]+)?(/.*)?$",
    "^(https?://)?registry\\.npmjs\\.org(:[0-9]+)?(/.*)?$",
    "^(https?://)?([a-z0-9-]+\\.)*npmjs\\.org(:[0-9]+)?(/.*)?$",
  ]);
  const res = lines.map((l) => new RegExp(l));
  const filterAllows = (target) => res.some((re) => re.test(target));

  const allow = [
    // Plain host.
    "github.com",
    "api.github.com",
    "registry.npmjs.org",
    // HTTPS CONNECT targets (host:port).
    "github.com:443",
    "api.github.com:443",
    "registry.npmjs.org:443",
    // HTTP port.
    "github.com:80",
    "github.com:80/foo",
    // Full proxy request URLs.
    "http://github.com/foo",
    "https://github.com/foo",
    "http://github.com:80/foo",
    "https://github.com:443/foo",
    "https://api.github.com:443/repos/foo/bar?x=1",
    "http://registry.npmjs.org/react",
    "https://registry.npmjs.org:443/react",
    // Wildcard *.npmjs.org subdomains (and the apex, matching the
    // pre-existing ([a-z0-9-]+\.)* filter behaviour).
    "npmjs.org",
    "npmjs.org:443",
    "api.npmjs.org",
    "api.npmjs.org:443",
    "a.b.npmjs.org:443",
    "https://api.npmjs.org:443/react",
    "http://deep.sub.npmjs.org/foo",
  ];
  for (const t of allow) assert.equal(filterAllows(t), true, `should allow ${t}`);

  const deny = [
    "example.com",
    "example.com:443",
    "example.com:80",
    "http://example.com/foo",
    "https://example.com:443/foo",
    "github.com.evil.com:443",
    "github.com.evil.com/foo",
    "https://github.com.evil.com/foo",
    "evilgithub.com:443",
    "notgithub.com:443",
    "notgithub.com",
    "fakeapi.github.com:443",
    "http://evil.com/github.com",
    "https://evil.com/github.com:443",
    "evilnpmjs.org:443",
    "notnpmjs.org:443",
    "npmjs.org.evil.com:443",
    "api.npmjs.org.evil.com:443",
  ];
  for (const t of deny) assert.equal(filterAllows(t), false, `should deny ${t}`);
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
  assert.match(r.body.session.screen.novncPath, /^\/computer\/sessions\/[^/]+\/screen\/view\?ticket=/);
  assert.equal(r.body.session.screen.hostPort, undefined, "loopback port never leaked to client");
  assert.ok(!JSON.stringify(r.body).includes("vncPassword"), "VNC password never in session response");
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

test("egress: keeps a running proxy until its policy changes", async () => {
  let calls = [], version = null;
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "inspect" && !version) throw new Error("no such container");
    if (args[0] === "inspect" && args[1] === "-f") return { stdout: "true " + version + "\n" };
    if (args[0] === "run") version = args.find((a) => a.startsWith("winkit.computer.egress-version=")).split("=")[1];
    return { stdout: "" };
  };
  await harness({}, run).executor.ensureEgress();
  assert.ok(version, "started once");
  calls = [];
  await harness({}, run).executor.ensureEgress();
  assert.ok(!calls.some((a) => a[0] === "rm" || a[0] === "run"), "same policy: left alone");
  await harness({ WINKIT_COMPUTER_EGRESS: "web" }, run).executor.ensureEgress();
  assert.ok(calls.some((a) => a[0] === "rm" && a[2] === "winkit-egress-proxy"), "new policy: replaced");
  const started = calls.find((a) => a[0] === "run");
  assert.ok(started.includes("/opt/winkit/egress-proxy.cjs") && started.includes("winkit-egress") && !started.includes("--privileged"));
});

test("egress: a new image under the same tag replaces the sidecar", async () => {
  let id = "sha256:one", version = null, calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "image") return { stdout: id + "\n" };
    if (args[0] === "inspect" && !version) throw new Error("no such container");
    if (args[0] === "inspect" && args[1] === "-f") return { stdout: "true " + version + "\n" };
    if (args[0] === "run") version = args.find((a) => a.startsWith("winkit.computer.egress-version=")).split("=")[1];
    return { stdout: "" };
  };
  const ensure = () => harness({ WINKIT_COMPUTER_EGRESS: "web" }, run).executor.ensureEgress();
  await ensure();
  calls = [];
  await ensure();
  assert.ok(!calls.some((a) => a[0] === "rm"), "same image: left alone");
  id = "sha256:two";
  await ensure();
  assert.ok(calls.some((a) => a[0] === "rm" && a[2] === "winkit-egress-proxy"), "new image: replaced");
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

test("screen tickets: stable across polls (no iframe teardown), bounded map", async () => {
  const { service, executor, routes } = harness();
  const req = service.manager.request({ userId: "u1" });
  await executor.start(req.session);
  service.manager.transition(req.session.id, "running");
  const tickets = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = routes.view(service.manager.get(req.session.id));
    tickets.add(new URLSearchParams(v.screen.novncPath.split("?")[1]).get("ticket"));
  }
  assert.equal(tickets.size, 1, "same ticket across polls keeps the stream alive");
  assert.ok(routes.resolveScreenTicket([...tickets][0], req.session.id), "ticket resolves");
  const refreshed = routes.refreshScreenTicket("u1", req.session.id);
  assert.ok(!tickets.has(refreshed.ticket), "explicit refresh mints fresh");
});

test("screen stream: ticket resolves hostPort+password server-side, paused has no screen, refresh is owner-only", async () => {
  const { service, executor, routes } = harness();
  const req = service.manager.request({ userId: "u1" });
  const live = await executor.start(req.session);
  assert.equal(live.vncPassword, undefined, "start() return strips password");
  service.manager.transition(req.session.id, "running");
  const view = routes.view(service.manager.get(req.session.id));
  const ticket = new URLSearchParams(view.screen.novncPath.split("?")[1]).get("ticket");
  const target = routes.resolveScreenTicket(ticket, req.session.id);
  assert.equal(target.hostPort, 49152);
  assert.ok(target.vncPassword && target.vncPassword.length === 8, "viewer injection gets DES password server-side");
  assert.equal(routes.screenHostPort(req.session.id), 49152);
  const refreshed = routes.refreshScreenTicket("u1", req.session.id);
  assert.ok(refreshed.ticket && refreshed.ticket !== ticket);
  assert.equal(routes.refreshScreenTicket("u2", req.session.id), null, "other user cannot refresh");
  service.manager.transition(req.session.id, "paused");
  assert.equal(routes.view(service.manager.get(req.session.id)).screen, null, "paused: no hanging stream");
  assert.equal(routes.resolveScreenTicket(ticket, req.session.id), null);
  assert.equal(routes.screenHostPort(req.session.id), null);
  const state = await routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.ok(Array.isArray(state.body.adapters), "state reports adapters");
  assert.ok(state.body.adapters.some((a) => a.id === "winkit-native" && a.available));
  assert.ok(!JSON.stringify(state.body.adapters).includes("/usr/bin"), "adapter paths not leaked");
});

test("screen fallback: internal-network null port -> screen-proxy sidecar publishes loopback", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "port" && String(args[1]).startsWith("winkit-screen-")) return { stdout: "127.0.0.1:49200\n" };
    if (args[0] === "port") return { stdout: "" }; // Colima internal-network null publish
    if (args[0] === "inspect" && args[1] === "-f") return { stdout: "true\n" };
    if (args[0] === "run") return { stdout: "abc123\n" };
    return { stdout: "" };
  };
  const { executor, service } = harness({}, run);
  const req = service.manager.request({ userId: "u1" });
  const live = await executor.start(req.session);
  assert.equal(live.hostPort, 49200);
  assert.ok(live.screenProxy?.startsWith("winkit-screen-"));
  const proxyRun = calls.find((a) => a[0] === "run" && a.includes(live.screenProxy));
  assert.ok(proxyRun.includes("bridge") && proxyRun.includes("127.0.0.1::6080"), "proxy primary bridge, loopback publish");
  assert.ok(calls.some((a) => a[0] === "network" && a[1] === "connect" && a[3] === live.screenProxy), "proxy second leg internal");
  await executor.stop(req.session);
  assert.ok(calls.some((a) => a[0] === "rm" && a.includes(live.screenProxy)), "proxy removed on stop");
});

test("ollama preflight: unreachable and missing model fail fast actionable", async () => {
  const { preflightOllama } = await import("../daemon/runs/local-first.mjs");
  const down = await preflightOllama({ model: "m", fetchFn: async () => { throw Object.assign(new Error("refused"), { cause: { code: "ECONNREFUSED" } }); } });
  assert.equal(down.ok, false); assert.match(down.error, /OLLAMA_ORIGINS/);
  const missing = await preflightOllama({ model: "nope", fetchFn: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3.5:9b" }] }) }) });
  assert.equal(missing.code, "OLLAMA_MODEL_MISSING");
  const ok = await preflightOllama({ model: "qwen3.5:9b", fetchFn: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3.5:9b" }] }) }) });
  assert.equal(ok.ok, true);
});

test("state view: claimed running/paused is container-evidenced on read, vanished container degrades + no screen ticket", async () => {
  let containerStatus = "running";
  const run = async (cmd, args) => {
    if (args[0] === "port") return { stdout: "127.0.0.1:49152\n" };
    if (args[0] === "inspect" && args[1] === "-f") {
      if (args.includes("{{.State.Running}}")) return { stdout: containerStatus === "running" ? "true\n" : "false\n" };
      if (containerStatus === "absent") throw Object.assign(new Error("no such"), { stderr: "No such object" });
      return { stdout: `${containerStatus}\n` };
    }
    if (args[0] === "run") return { stdout: "abc123\n" };
    return { stdout: "" };
  };
  const { service, executor, routes } = harness({}, run);
  const req = service.manager.request({ userId: "u1" });
  await executor.start(req.session);
  service.manager.transition(req.session.id, "running");

  const ok = await routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.equal(ok.body.session.evidence.verified, true, "running + container running = verified");
  assert.equal(ok.body.session.evidence.degraded, false);
  assert.match(ok.body.session.screen.novncPath, /ticket=/);

  containerStatus = "absent"; // container vanished between ops; claim must not read as live VM
  const gone = await routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.equal(gone.body.session.evidence.verified, false);
  assert.equal(gone.body.session.evidence.degraded, true);
  assert.equal(gone.body.session.evidence.container, "absent");
  assert.equal(gone.body.session.evidence.claimed, "running");
  assert.ok(!gone.body.session.screen?.novncPath, "no screen ticket for a vanished container");
  assert.equal(gone.body.session.screen.error, "screen_unavailable");

  const one = await routes.handle({ method: "GET", pathname: `/computer/sessions/${req.session.id}`, userId: "u1" });
  assert.equal(one.body.session.evidence.degraded, true, "single-session GET degrades too");
  assert.ok(!one.body.session.screen?.novncPath);

  service.manager.transition(req.session.id, "paused");
  containerStatus = "running"; // claimed paused, container actually running
  const mismatch = await routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.equal(mismatch.body.session.evidence.verified, false);
  assert.equal(mismatch.body.session.evidence.degraded, true);
  assert.equal(mismatch.body.session.evidence.container, "running");
});

test("inspect: only 'no such object/container' means absent; daemon errors are uncertain evidence", async () => {
  const cases = [
    // [stderr, expectedStatus, expectedExists]
    ["Error response from daemon: No such container: winkit-computer-cs-1\n", "absent", false],
    ["Error: No such object: winkit-computer-cs-1\n", "absent", false],
    ["Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n", "uncertain", null],
    ["permission denied while trying to connect to the Docker daemon socket\n", "uncertain", null],
    ["", "uncertain", null],
  ];
  for (const [stderr, status, exists] of cases) {
    const { executor } = harness({}, async () => {
      const e = new Error("docker inspect failed");
      e.stderr = stderr;
      throw e;
    });
    const byName = await executor.inspectName("winkit-computer-cs-1");
    assert.equal(byName.status, status, `inspectName stderr=${JSON.stringify(stderr)}`);
    assert.equal(byName.exists, exists, `inspectName stderr=${JSON.stringify(stderr)}`);
    const bySession = await executor.inspect({ id: "cs-1", userId: "u1" });
    assert.equal(bySession.status, status, `inspect stderr=${JSON.stringify(stderr)}`);
    assert.equal(bySession.exists, exists, `inspect stderr=${JSON.stringify(stderr)}`);
  }
  // Missing docker binary: spawn ENOENT is unknown evidence, never absent.
  const { executor } = harness({}, async () => {
    const e = new Error("spawn docker ENOENT");
    e.code = "ENOENT";
    throw e;
  });
  assert.equal((await executor.inspectName("winkit-computer-cs-1")).status, "uncertain");
});
