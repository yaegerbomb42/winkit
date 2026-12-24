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

// Two computers for admin (James 2026-12-23 21:37 CST): admin may choose
// the VPS persistent computer OR local BYOC like other users; both stay
// available, selecting one never disables the other.
test("admin card: both computers selectable, VPS ready + local one-command", () => {
  const card = computerSetupCard({ isAdmin: true, adminOnly: true, os: "macos" });
  // Backward-compatible top level.
  assert.equal(card.kind, "vps-persistent");
  assert.equal(card.state, "ready");
  assert.equal(card.install, null);
  assert.equal(card.bothAvailable, true);
  assert.equal(card.selected, "vps-persistent");
  assert.equal(card.active, "vps-persistent");
  assert.match(card.headline, /VPS/);
  assert.match(card.headline, /this computer|your computer/i);
  assert.equal(card.choices.length, 2);
  const [vps, local] = card.choices;
  assert.equal(vps.id, "vps-persistent");
  assert.equal(vps.kind, "vps-persistent");
  assert.equal(vps.state, "ready");
  assert.equal(vps.available, true);
  assert.equal(vps.selected, true);
  assert.equal(vps.active, true);
  assert.equal(vps.install, null);
  assert.match(vps.honestLabel, /not a VM/);
  assert.ok(vps.steps.length >= 2 && vps.permissions.length >= 1 && vps.limits.length >= 1,
    "VPS choice explains steps/permissions/limits");
  assert.equal(local.id, "local-byoc");
  assert.equal(local.kind, "local-byoc");
  assert.equal(local.state, "not-installed");
  assert.equal(local.available, true);
  assert.equal(local.selected, false);
  assert.equal(local.active, false);
  assert.match(local.install.command, /winkit-source\/scripts\/install\.sh/);
  assert.match(local.install.command, /--helper/);
  assert.ok(local.steps.length >= 2, "local choice has friendly steps");
  assert.ok(local.permissions.some((l) => /Screen Recording|Accessibility/.test(l)));
  assert.ok(local.limits.some((l) => /[Uu]nsigned/.test(l)));
  assert.match(local.pairing.url, /#pair=$/);
  assert.ok(vps.recommendedFor && local.recommendedFor, "each choice says when to pick it");
});

test("admin selected local + online: active switches, VPS stays available", () => {
  const card = computerSetupCard({
    isAdmin: true, adminOnly: true, os: "linux",
    selected: "local-byoc", paired: true, online: true,
  });
  assert.equal(card.selected, "local-byoc");
  assert.equal(card.active, "local-byoc");
  assert.equal(card.bothAvailable, true);
  const [vps, local] = card.choices;
  assert.equal(local.selected, true);
  assert.equal(local.active, true);
  assert.equal(local.state, "online");
  // Both-available semantics: picking local never turns the VPS off.
  assert.equal(vps.available, true);
  assert.equal(vps.state, "ready");
  assert.equal(vps.selected, false);
});

test("admin selected local before install: VPS is the ready fallback", () => {
  const card = computerSetupCard({
    isAdmin: true, adminOnly: true, os: "windows", selected: "local-byoc",
  });
  assert.equal(card.selected, "local-byoc");
  assert.equal(card.active, "vps-persistent",
    "work can run on the ready VPS until the local computer is online");
  const local = card.choices[1];
  assert.match(local.install.command, /install\.ps1/);
  assert.ok(local.permissions.some((l) => /WSL2/.test(l)));
  assert.ok(local.limits.some((l) => /Two pastes/.test(l)));
  assert.match(card.choiceNote, /one command/i);
  assert.match(card.choiceNote, /VPS/);
  // Invalid preference falls back to the ready VPS, never breaks the card.
  assert.equal(computerSetupCard({ isAdmin: true, adminOnly: true, selected: "bogus" }).selected,
    "vps-persistent");
  // Unknown OS: local choice still offered, with per-OS install choices.
  const unknown = computerSetupCard({ isAdmin: true, adminOnly: true });
  assert.equal(unknown.choices[1].install.command, null);
  assert.equal(unknown.choices[1].install.choices.length, 3);
});

test("non-admin unchanged: local only, VPS selection forced away", () => {
  const card = computerSetupCard({ isAdmin: false, adminOnly: true, os: "macos", selected: "vps-persistent" });
  assert.equal(card.kind, "local-byoc");
  assert.equal(card.bothAvailable, false);
  assert.equal(card.selected, "local-byoc");
  assert.equal(card.choices.length, 1);
  assert.equal(card.choices[0].id, "local-byoc");
  assert.ok(!JSON.stringify(card.choices).includes("vps-persistent"),
    "tenant card never offers the VPS computer");
  assert.equal(computerSetupCard({ paired: true, online: true }).active, "local-byoc");
  assert.equal(computerSetupCard({}).active, null);
});

test("route: admin setup carries both choices; tenant actions stay 403", async () => {
  const routes = harness();
  const admin = await routes.handle({
    method: "GET", pathname: "/computer/setup", userId: "admin", isAdmin: true,
    body: { selected: "local-byoc", os: "linux", paired: true, online: true },
  });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.setup.bothAvailable, true);
  assert.equal(admin.body.setup.selected, "local-byoc");
  assert.equal(admin.body.setup.active, "local-byoc");
  assert.equal(admin.body.setup.choices.length, 2);

  const tenant = await routes.handle({
    method: "GET", pathname: "/computer/setup", userId: "u1", isAdmin: false,
    body: { selected: "vps-persistent" },
  });
  assert.equal(tenant.body.setup.kind, "local-byoc");
  assert.equal(tenant.body.setup.selected, "local-byoc");
  for (const pathname of ["/computer/ensure", "/computer/kill", "/computer/pause"]) {
    const r = await routes.handle({ method: "POST", pathname, userId: "u1", isAdmin: false, body: {} });
    assert.equal(r.status, 403, `${pathname} stays admin-only`);
  }
});
