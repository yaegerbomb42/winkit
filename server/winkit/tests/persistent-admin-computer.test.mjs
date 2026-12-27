// Persistent admin computer (James 2026-12-23): single admin-only GUI
// container on the VPS that does not expire, with durable workspace +
// browser profile. Injected docker runner + tmp dirs only — CI has no GUI,
// so screen proof is the ticket-scoped noVNC path shape, labeled as such;
// real desktop proof needs the VPS deploy + seeded admin.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createComputerService, persistentAdminEnabled } from "../daemon/computer/session-manager.mjs";
import { ComputerExecutor } from "../daemon/computer/executor.mjs";
import { createComputerRoutes } from "../daemon/computer/routes.mjs";
import { VmLifecycle } from "../daemon/computer/lifecycle.mjs";
import { buildContainerSpec, BROWSER_PROFILE_DIR } from "../daemon/computer/container-spec.mjs";

const probe = () => ({
  platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
  kvm: { present: false, usable: false }, cgroupVersion: 2,
  runtimes: { docker: true, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
});

function fakeDocker(containers, calls) {
  return async (cmd, args) => {
    calls.push(args);
    if (args[0] === "run") { containers.set(args[args.indexOf("--name") + 1], "running"); return { stdout: "cid\n" }; }
    if (args[0] === "port") return { stdout: "127.0.0.1:49152\n" };
    if (args[0] === "inspect") {
      const name = args.at(-1);
      if (!containers.has(name)) throw Object.assign(new Error("no such"), { stderr: "No such container" });
      return { stdout: containers.get(name) + "\n" };
    }
    if (args[0] === "pause" || args[0] === "unpause") {
      if (!containers.has(args.at(-1))) throw Object.assign(new Error("no such"), { stderr: "No such container" });
      containers.set(args.at(-1), args[0] === "pause" ? "paused" : "running");
    }
    if (args[0] === "rm") containers.delete(args.at(-1));
    return { stdout: "" };
  };
}

function harness({ rootDir, now } = {}) {
  rootDir = rootDir || fs.mkdtempSync(path.join(os.tmpdir(), "winkit-persist-admin-"));
  const env = { WINKIT_COMPUTER_PERSISTENT_ADMIN: "on", WINKIT_COMPUTER_SLOTS: "3", WINKIT_COMPUTER_EGRESS: "none" };
  const service = createComputerService({ env, probe, now });
  const calls = [], containers = new Map();
  const executor = new ComputerExecutor({ service, env, run: fakeDocker(containers, calls), rootDir });
  const lifecycle = new VmLifecycle({
    manager: service.manager, executor, rootDir,
    idleSuspendMs: service.config.idleSuspendMs, now,
  });
  const routes = createComputerRoutes({ service, executor, lifecycle });
  return { rootDir, service, executor, lifecycle, routes, calls, containers, env };
}

test("config: persistent-admin env enables single-slot, no-expiry, honest label", () => {
  assert.equal(persistentAdminEnabled({ WINKIT_COMPUTER_PERSISTENT_ADMIN: "on" }), true);
  assert.equal(persistentAdminEnabled({ WINKIT_COMPUTER_PERSISTENT_ADMIN: "off" }), false);
  assert.equal(persistentAdminEnabled({}), false);
  const h = harness();
  assert.ok(h.service, "persistent-admin flag alone enables the service");
  assert.equal(h.service.config.mode, "persistent-admin");
  assert.equal(h.service.config.adminOnly, true);
  assert.equal(h.service.config.persistent, true);
  assert.match(h.service.config.label, /persistent computer/);
  assert.match(h.service.config.label, /not a VM/);
  assert.equal(h.service.manager.slots, 1, "single slot whatever SLOTS says");
  assert.equal(h.service.manager.ttlMs, Infinity);
  assert.equal(h.service.manager.idleMs, Infinity);
  assert.equal(h.service.config.idleSuspendMs, Infinity);
  assert.equal(h.service.feasibility.verdict, "container", "no KVM on Ampere: never claim microVM");
  // Default remains off.
  assert.equal(createComputerService({ env: {}, probe }), null);
  assert.equal(createComputerService({ env: { WINKIT_COMPUTER: "on" }, probe }).config.mode, "sessions");
});

test("persistent session never expires or idle-suspends", async () => {
  let t = 1_000_000;
  const h = harness({ now: () => t });
  const r = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "operator", isAdmin: true, tier: "paid", body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.session.state, "running");
  assert.equal(r.body.session.persistent, true);
  assert.equal(r.body.session.expiresAt, null);
  t += 30 * 24 * 60 * 60 * 1000; // 30 days later, no heartbeat
  assert.deepEqual(h.service.manager.expiredIds(), []);
  assert.deepEqual(await h.lifecycle.sweepIdle(), [], "no idle suspend in persistent-admin mode");
  assert.equal(h.service.manager.get(r.body.session.id).state, "running");
});

test("tenant denied in persistent-admin mode; admin gets state + screen ticket", async () => {
  const h = harness();
  const denied = await h.routes.handle({ method: "GET", pathname: "/computer/state", userId: "tenant-1", isAdmin: false });
  assert.equal(denied.status, 200);
  assert.equal(denied.body.access, "denied");
  assert.equal(denied.body.adminOnly, true);
  assert.equal(denied.body.session, null);
  for (const [method, pathname] of [["POST", "/computer/ensure"], ["POST", "/computer/sessions"], ["POST", "/computer/kill"]]) {
    const r = await h.routes.handle({ method, pathname, userId: "tenant-1", isAdmin: false, body: {} });
    assert.equal(r.status, 403, `${method} ${pathname}`);
    assert.equal(r.body.error, "computer_admin_only");
  }
  const started = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "operator", isAdmin: true, tier: "paid", body: {} });
  assert.equal(started.status, 200);
  const state = await h.routes.handle({ method: "GET", pathname: "/computer/state", userId: "operator", isAdmin: true });
  assert.equal(state.body.mode, "persistent-admin");
  assert.equal(state.body.access, "admin");
  assert.equal(state.body.session.state, "running");
  // CI has no GUI: this proves the ticket-scoped noVNC handoff shape only.
  assert.match(state.body.session.screen.novncPath, /^\/computer\/sessions\/[^/]+\/screen\/view\?ticket=[A-Za-z0-9_-]+$/);
  assert.equal(JSON.stringify(state.body).includes("vncPassword"), false);
  assert.equal(JSON.stringify(state.body).includes("49152"), false, "loopback hostPort never leaked");
  // Tenant cannot refresh a screen ticket into the admin session.
  assert.equal(h.routes.refreshScreenTicket("tenant-1", started.body.session.id, { isAdmin: false }), null);
  assert.ok(h.routes.refreshScreenTicket("operator", started.body.session.id, { isAdmin: true })?.novncPath);
});

test("kill switch + daemon restart preserves files and browser profile", async () => {
  const h = harness();
  const started = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "operator", isAdmin: true, tier: "paid", body: {} });
  const ws = h.executor.workspaceDir(started.body.session);
  fs.writeFileSync(path.join(ws, "notes.txt"), "james file");
  const profileMarker = path.join(ws, ".winkit-computer", "browser-profile", "Default", "Preferences");
  fs.mkdirSync(path.dirname(profileMarker), { recursive: true });
  fs.writeFileSync(profileMarker, "{\"session\":\"kept\"}");

  const killed = await h.routes.handle({ method: "POST", pathname: "/computer/kill", userId: "operator", isAdmin: true, body: {} });
  assert.equal(killed.status, 200);
  assert.equal(killed.body.killed, true);
  assert.equal(h.containers.size, 0, "container removed by kill");
  const killedAgain = await h.routes.handle({ method: "POST", pathname: "/computer/kill", userId: "operator", isAdmin: true, body: {} });
  assert.equal(killedAgain.body.killed, false, "kill is idempotent");

  // Daemon restart: fresh service/manager/lifecycle over the same root.
  const h2 = harness({ rootDir: h.rootDir });
  const resumed = await h2.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "operator", isAdmin: true, tier: "paid", body: {} });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.session.state, "running");
  assert.equal(fs.readFileSync(path.join(ws, "notes.txt"), "utf8"), "james file");
  assert.equal(fs.readFileSync(profileMarker, "utf8"), "{\"session\":\"kept\"}");
  const runArgv = h2.calls.find((a) => a[0] === "run");
  assert.ok(runArgv.some((a) => a.includes(`src=${ws},`)), "same durable workspace remounted");
  assert.ok(runArgv.includes(`WINKIT_BROWSER_PROFILE=${BROWSER_PROFILE_DIR}`), "browser profile env points into workspace");
  assert.ok(runArgv.includes("winkit.computer.persistent=1"));
});

test("container spec: profile in workspace, egress deny-default posture, hardening intact", () => {
  const spec = buildContainerSpec({
    sessionId: "cs-1", userId: "operator", workspaceDir: "/home/ubuntu/winkit-computer/op/work",
    envFile: "/tmp/session.env", persistent: true,
  });
  assert.equal(spec.egress, "allowlist", "default egress is allowlist, never open");
  assert.ok(spec.argv.includes(`WINKIT_BROWSER_PROFILE=${BROWSER_PROFILE_DIR}`));
  assert.ok(BROWSER_PROFILE_DIR.startsWith("/home/winkit/workspace/"), "profile survives container recreation");
  assert.ok(spec.argv.includes("127.0.0.1::6080"), "noVNC loopback-only");
  assert.ok(spec.argv.includes("--cap-drop") && spec.argv.includes("ALL"));
  assert.equal(spec.mounts.length, 1, "exactly one rw mount");
  assert.throws(() => buildContainerSpec({
    sessionId: "cs-1", userId: "operator", workspaceDir: "/w", envFile: "/tmp/e", vncPassword: "x",
  }), /envFile/);
});

test("deploy wiring: persistent-admin enable path is explicit and gated", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const vps = fs.readFileSync(path.join(root, "ops/scripts/vps.mjs"), "utf8");
  assert.match(vps, /WINKIT_COMPUTER_PERSISTENT_ADMIN/);
  assert.match(vps, /docker-compose\.computer\.yml/);
  assert.match(vps, /winkit-computer:latest/);
  const wf = fs.readFileSync(path.join(root, ".github/workflows/deploy-vps.yml"), "utf8");
  assert.match(wf, /WINKIT_COMPUTER_PERSISTENT_ADMIN:\s*"on"/);
  const entry = fs.readFileSync(path.join(root, "server/winkit/deploy/computer/entrypoint.sh"), "utf8");
  assert.match(entry, /WINKIT_BROWSER_PROFILE/);
  const dockerfile = fs.readFileSync(path.join(root, "server/winkit/deploy/computer/Dockerfile"), "utf8");
  assert.match(dockerfile, /user-data-dir/);
});

test("cdp: spec publishes Chromium CDP loopback-only; image autostarts signed-in browser", () => {
  const spec = buildContainerSpec({ sessionId: "s1", userId: "operator", workspaceDir: "/tmp/ws", envFile: "/tmp/ws/session.env", persistent: true, egress: "open" });
  assert.ok(spec.argv.includes("127.0.0.1::9222"), "CDP published loopback-only");
  assert.ok(spec.ports.some((p) => p.containerPort === 9222 && p.service === "cdp" && p.hostIp === "127.0.0.1"));
  const dockerfile = fs.readFileSync(new URL("../deploy/computer/Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /--remote-debugging-port=9223/);
  const entry = fs.readFileSync(new URL("../deploy/computer/entrypoint.sh", import.meta.url), "utf8");
  assert.match(entry, /"0\.0\.0\.0", 9222\).*9223/, "published port relays to Chromium, which only listens on container loopback");
  assert.match(entry, /rm -f "\$PROFILE_DIR\/SingletonLock"/, "a killed container must not lock the profile forever");
  assert.match(entry, /chromium .*about:blank/, "browser autostarts so CDP + profile are live for the agent");
});

test("cdp: executor records cdpHostPort from docker port", async () => {
  const containers = new Map(); const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    if (args[0] === "run") { containers.set(args[args.indexOf("--name") + 1], "running"); return { stdout: "cid\n" }; }
    if (args[0] === "port" && args[2] === "9222/tcp") return { stdout: "127.0.0.1:49333\n" };
    if (args[0] === "port") return { stdout: "127.0.0.1:49152\n" };
    return { stdout: "" };
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-cdp-"));
  const service = createComputerService({ env: { WINKIT_COMPUTER: "on", WINKIT_COMPUTER_PERSISTENT_ADMIN: "on", WINKIT_COMPUTER_EGRESS: "open" }, probe });
  const executor = new ComputerExecutor({ service, env: { WINKIT_COMPUTER_EGRESS: "open" }, run, rootDir: root });
  const req = service.manager.request({ userId: "operator" });
  const live = await executor.start(req.session);
  assert.equal(live.cdpHostPort, 49333);
  assert.equal(executor.live.get(req.session.id).cdpHostPort, 49333);
});
