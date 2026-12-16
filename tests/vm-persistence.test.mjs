import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const vm = await import("../src/lib/vmPersistence.ts");
const settings = await import("../src/lib/settings.ts");

/* ── policy helpers ── */

test("vm persistence normalizes to persistent by default", () => {
  assert.equal(vm.VM_PERSISTENCE_DEFAULT, "persistent");
  assert.equal(vm.normalizeVmPersistence(undefined), "persistent");
  assert.equal(vm.normalizeVmPersistence("junk"), "persistent");
  assert.equal(vm.normalizeVmPersistence("reset"), "reset");
  assert.equal(vm.vmPersistenceLabel("persistent"), "Persistent");
  assert.equal(vm.vmPersistenceLabel("reset"), "Resets per task");
});

test("hosted VPS persistence is admin-only, local is always allowed", () => {
  assert.deepEqual(vm.vmPersistenceGate({ mode: "local", vpsAllowed: false }), { persistent: true, reset: true });
  const gated = vm.vmPersistenceGate({ mode: "vps", vpsAllowed: false });
  assert.equal(gated.persistent, false);
  assert.equal(gated.reset, true);
  assert.match(gated.reason, /admin-only/);
  assert.equal(vm.vmPersistenceGate({ mode: "vps", vpsAllowed: true }).persistent, true);
});

test("effective choice falls back to reset when persistence is not allowed", () => {
  assert.equal(vm.effectiveVmPersistence("persistent", { mode: "vps", vpsAllowed: false }), "reset");
  assert.equal(vm.effectiveVmPersistence("persistent", { mode: "vps", vpsAllowed: true }), "persistent");
  assert.equal(vm.effectiveVmPersistence("persistent", { mode: "local", vpsAllowed: false }), "persistent");
  assert.equal(vm.effectiveVmPersistence("reset", { mode: "local", vpsAllowed: true }), "reset");
});

test("reset request discards the workspace only in hosted VPS mode", () => {
  assert.equal(vm.vmResetRequest({ persistence: "persistent", mode: "local" }), null);
  assert.equal(vm.vmResetRequest({ persistence: "persistent", mode: "vps" }), null);
  assert.deepEqual(vm.vmResetRequest({ persistence: "reset", mode: "local" }), {
    path: "/vm/reset",
    body: { force: true, ephemeral: true, discardWorkspace: false },
  });
  assert.deepEqual(vm.vmResetRequest({ persistence: "reset", mode: "vps" }), {
    path: "/vm/reset",
    body: { force: true, ephemeral: true, discardWorkspace: true },
  });
});

test("only terminal run states reset the VM; paused runs stay resumable", () => {
  for (const status of ["completed", "error", "stopped"]) assert.equal(vm.shouldResetAfterRun("reset", status), true, status);
  for (const status of ["running", "paused"]) assert.equal(vm.shouldResetAfterRun("reset", status), false, status);
  for (const status of ["completed", "error", "stopped"]) assert.equal(vm.shouldResetAfterRun("persistent", status), false, status);
});

test("a completed task in reset mode produces the right lifecycle request", () => {
  const run = (persistence, mode) => (vm.shouldResetAfterRun(persistence, "completed") ? vm.vmResetRequest({ persistence, mode }) : null);
  assert.equal(run("persistent", "local"), null);
  assert.equal(run("persistent", "vps"), null);
  assert.equal(run("reset", "local").body.discardWorkspace, false);
  assert.equal(run("reset", "vps").body.discardWorkspace, true);
  assert.equal(vm.shouldResetAfterRun("reset", "paused") ? "reset" : null, null, "a paused run is not discarded");
});

/* ── settings + compute/session config wiring ── */

test("settings default to persistent and carry the choice into compute config", () => {
  assert.equal(settings.DEFAULTS.vmPersistence, "persistent");
  assert.equal(settings.COMPUTE_DEFAULTS.vmPersistence, "persistent");
  assert.equal(settings.pickComputeSettings({ ...settings.DEFAULTS, vmPersistence: "reset" }).vmPersistence, "reset");
  assert.equal(settings.pickComputeSettings(settings.DEFAULTS).vmPersistence, "persistent");
});

/* ── daemon-side ephemeral reset ── */

test("ephemeral reset plan keeps admin and local /workspace", () => {
  assert.deepEqual(daemon.ephemeralResetPlan(), { home: true, work: false });
  assert.deepEqual(daemon.ephemeralResetPlan({ discardWorkspace: true }), { home: true, work: true });
  assert.deepEqual(daemon.ephemeralResetPlan({ isAdmin: true, discardWorkspace: true }), { home: true, work: false }, "admin workspaces stay persistent");
});

test("resetWorkspaceState clears the VM home and only discards /workspace when planned", async () => {
  const root = tmp("winkit-reset-test-");
  const w = { work: path.join(root, "work"), homeDir: path.join(root, "home"), runDir: path.join(root, "run") };
  for (const dir of [w.work, w.homeDir, w.runDir]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(w.homeDir, ".claude.json"), "{}");
  fs.writeFileSync(path.join(w.work, "project.txt"), "keep me");
  fs.mkdirSync(path.join(w.work, "uploads"));
  fs.writeFileSync(path.join(w.runDir, "vnc.password"), "pw\n");

  await daemon.resetWorkspaceState(w, daemon.ephemeralResetPlan({ discardWorkspace: false }));
  assert.deepEqual(fs.readdirSync(w.homeDir), [], "VM home is reset for a clean container");
  assert.equal(fs.readFileSync(path.join(w.work, "project.txt"), "utf8"), "keep me", "local /workspace is preserved");
  assert.ok(fs.existsSync(path.join(w.runDir, "vnc.password")), "runtime dir (VNC/proxy) is kept");

  await daemon.resetWorkspaceState(w, daemon.ephemeralResetPlan({ discardWorkspace: true }));
  assert.deepEqual(fs.readdirSync(w.work), ["uploads"], "hosted /workspace is discarded but stays claimable");
  assert.deepEqual(fs.readdirSync(w.homeDir), []);
});
