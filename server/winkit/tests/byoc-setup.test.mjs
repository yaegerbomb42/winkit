// BYOC local-computer setup (James 2026-12-23): VPS persistent computer
// is admin-only; other users get a one-command local setup card.
// Pure module + route shape only — no docker, no network, no install.
import test from "node:test";
import assert from "node:assert/strict";
import {
  computerSetupCard, detectOs, installPlan, localSetupState,
} from "../daemon/computer/byoc-setup.mjs";
import { createComputerService } from "../daemon/computer/session-manager.mjs";
import { ComputerExecutor } from "../daemon/computer/executor.mjs";
import { createComputerRoutes } from "../daemon/computer/routes.mjs";
import { VmLifecycle } from "../daemon/computer/lifecycle.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("detectOs: UA/platform hints, unknown stays unknown", () => {
  assert.equal(detectOs({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" }), "macos");
  assert.equal(detectOs({ platform: "Win32" }), "windows");
  assert.equal(detectOs({ userAgent: "X11; Linux x86_64" }), "linux");
  assert.equal(detectOs({}), "unknown");
});

test("installPlan: one command per OS from winkit-source, honest limits", () => {
  for (const osName of ["macos", "linux"]) {
    const p = installPlan(osName);
    assert.match(p.command, /winkit-source\/scripts\/install\.sh/);
    assert.match(p.command, /--helper/);
    assert.ok(p.limits.some((l) => /[Uu]nsigned/.test(l)), "signing limit disclosed");
  }
  const win = installPlan("windows");
  assert.match(win.command, /install\.ps1/);
  assert.ok(win.permissions.some((l) => /WSL2/.test(l)));
  const unknown = installPlan("unknown");
  assert.equal(unknown.command, null);
  assert.equal(unknown.choices.length, 3);
});

test("admin card: VPS persistent container, no install, honest not-a-VM", () => {
  const card = computerSetupCard({ isAdmin: true, adminOnly: true });
  assert.equal(card.kind, "vps-persistent");
  assert.equal(card.state, "ready");
  assert.equal(card.install, null);
  assert.match(card.honestLabel, /not a VM/);
});

test("user card: local BYOC, one-click headline, states from client report", () => {
  const fresh = computerSetupCard({ os: "macos" });
  assert.equal(fresh.kind, "local-byoc");
  assert.equal(fresh.state, "not-installed");
  assert.match(fresh.headline, /runs on your machine\. One click\./);
  assert.match(fresh.install.command, /install\.sh/);
  assert.match(fresh.pairing.url, /#pair=$/);
  assert.ok(fresh.install.permissions.some((l) => /TCC|Screen Recording/.test(l)),
    "macOS permission prompts disclosed, not hidden");
  assert.equal(computerSetupCard({ installing: true }).state, "installing");
  assert.equal(computerSetupCard({ paired: true }).state, "offline");
  assert.equal(computerSetupCard({ paired: true, online: true }).state, "online");
  assert.equal(localSetupState({}), "not-installed");
  // Non-admin never gets the VPS card even in adminOnly mode.
  assert.equal(computerSetupCard({ isAdmin: false, adminOnly: true }).kind, "local-byoc");
});

function harness() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-byoc-"));
  const env = { WINKIT_COMPUTER_PERSISTENT_ADMIN: "on", WINKIT_COMPUTER_EGRESS: "none" };
  const probe = () => ({
    platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
    kvm: { present: false, usable: false }, cgroupVersion: 2,
    runtimes: { docker: true, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
  });
  const service = createComputerService({ env, probe });
  const executor = new ComputerExecutor({
    service, env, rootDir,
    run: async () => ({ stdout: "" }),
  });
  const lifecycle = new VmLifecycle({ manager: service.manager, executor, rootDir });
  return createComputerRoutes({ service, executor, lifecycle });
}

test("route: GET /computer/setup serves local card to non-admin, VPS card to admin", async () => {
  const routes = harness();
  const user = await routes.handle({
    method: "GET", pathname: "/computer/setup", userId: "u1", isAdmin: false,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
  });
  assert.equal(user.status, 200);
  assert.equal(user.body.setup.kind, "local-byoc");
  assert.equal(user.body.setup.install.os, "macos");

  const admin = await routes.handle({
    method: "GET", pathname: "/computer/setup", userId: "admin", isAdmin: true,
  });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.setup.kind, "vps-persistent");

  // Denied state for tenants now carries the local setup card, and
  // computer actions stay hard-403 for non-admins.
  const state = await routes.handle({
    method: "GET", pathname: "/computer/state", userId: "u1", isAdmin: false,
  });
  assert.equal(state.body.access, "denied");
  assert.equal(state.body.setup.kind, "local-byoc");
  const ensure = await routes.handle({
    method: "POST", pathname: "/computer/ensure", userId: "u1", isAdmin: false, body: {},
  });
  assert.equal(ensure.status, 403);
});
