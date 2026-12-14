import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const {
  poolConfig, isAdminWorkspace, adminIdleAction, selectPoolSlot, claimPoolSlot,
  poolRefillPlan, poolSlotHealth, workspaceDirsFresh, claimPoolContainer,
  poolCreateArgs, poolStatus, clampCompute, desiredSpec, immutableSpec, immutableHash,
  loadOrCreateVncPassword, vncPasswordFile,
} = daemon;

const slot = (n, over = {}) => ({
  slot: n,
  id: "pool-" + n,
  name: "winkit-pool-" + n,
  state: "claimable",
  readyAt: 1000 + n,
  immutableHash: "hash-a",
  hostPort: 16080 + n,
  ...over,
});

test("pool config: off locally and in admin-only hosted, 2 in legacy tenant mode, explicit size wins", () => {
  assert.equal(poolConfig({}).size, 0, "local dev default is disabled");
  assert.equal(poolConfig({}).hosted, false);
  assert.equal(poolConfig({ WINKIT_HOSTED: "1" }).size, 0, "admin-only hosted default is 0 (no idle tenant containers)");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1" }).adminOnly, true);
  assert.equal(poolConfig({ WINKIT_HOSTED: "1", WINKIT_POOL_SIZE: "2" }).size, 2, "explicit size wins in admin-only mode");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_ADMIN_ONLY: "0" }).size, 2, "legacy tenant mode keeps 2");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1", WINKIT_POOL_SIZE: "0" }).size, 0, "explicit 0 disables even when hosted");
  assert.equal(poolConfig({ WINKIT_POOL_SIZE: "3" }).size, 3, "explicit size enables locally");
  assert.equal(poolConfig({ WINKIT_POOL_SIZE: "99" }).size, 8, "size clamped");
  assert.equal(poolConfig({ WINKIT_POOL_SIZE: "junk" }).size, 0, "invalid size disables rather than guessing");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1" }).preset, "admin", "admin-only pool preset is Admin");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_ADMIN_ONLY: "0" }).preset, "light", "legacy tenant pool preset is Light");
  assert.equal(poolConfig({}).preset, "recommended");
  assert.equal(poolConfig({ WINKIT_POOL_PRESET: "light" }).preset, "light");
  assert.equal(poolConfig({ WINKIT_POOL_PRESET: "junk" }).preset, "recommended");
  assert.equal(poolConfig({}).ttlMs, 6 * 60 * 60_000);
  assert.equal(poolConfig({ WINKIT_POOL_TTL_MS: "1000" }).ttlMs, 60_000, "ttl floored at 1 minute");
});

test("claim selection: oldest matching slot, spec mismatch and stale slots skipped", () => {
  const slots = [slot(2), slot(1), slot(3, { immutableHash: "hash-b" }), slot(4, { state: "booting" })];
  assert.equal(selectPoolSlot(slots, { immutableHash: "hash-a", now: 5000, ttlMs: 60_000 }).slot, 1, "oldest claimable wins");
  assert.equal(selectPoolSlot(slots, { immutableHash: "hash-c", now: 5000, ttlMs: 60_000 }), null, "no spec match, no claim");
  assert.equal(selectPoolSlot([slot(1)], { immutableHash: "hash-a", now: 1000 + 120_000, ttlMs: 60_000 }), null, "stale slot is not claimable");
});

test("claim reservation is atomic: two simultaneous claims never share a container", () => {
  const slots = new Map([[1, slot(1)]]);
  const first = claimPoolSlot(slots, { immutableHash: "hash-a", now: 5000, ttlMs: 60_000 });
  const second = claimPoolSlot(slots, { immutableHash: "hash-a", now: 5000, ttlMs: 60_000 });
  assert.equal(first.slot, 1);
  assert.equal(first.state, "claiming", "state flips synchronously before any await");
  assert.equal(second, null, "second claim gets nothing, not the same container");
});

test("refill plan holds the configured size", () => {
  assert.deepEqual(poolRefillPlan([], 2), { active: 0, create: 2, excess: 0 });
  assert.deepEqual(poolRefillPlan([slot(1), slot(2, { state: "booting" })], 2), { active: 2, create: 0, excess: 0 });
  assert.deepEqual(poolRefillPlan([slot(1)], 2), { active: 1, create: 1, excess: 0 }, "one claimed away, refill one");
  assert.deepEqual(poolRefillPlan([slot(1), slot(2), slot(3)], 1), { active: 3, create: 0, excess: 2 }, "size reduced, recycle excess");
  assert.deepEqual(poolRefillPlan([slot(1, { state: "claiming" })], 2), { active: 1, create: 1, excess: 0 });
});

test("slot health verdicts drive recycle decisions", () => {
  const ok = { exists: true, running: true, paused: false, immutableHash: "hash-a" };
  const opts = { now: 5000, ttlMs: 60_000, desiredHash: "hash-a" };
  assert.equal(poolSlotHealth(slot(1), ok, opts), "ok");
  assert.equal(poolSlotHealth(slot(1), { exists: false }, opts), "dead");
  assert.equal(poolSlotHealth(slot(1), { ...ok, running: false }, opts), "dead");
  assert.equal(poolSlotHealth(slot(1), { ...ok, paused: true }, opts), "paused");
  assert.equal(poolSlotHealth(slot(1), { ...ok, immutableHash: "hash-b" }, opts), "wrong-spec");
  assert.equal(poolSlotHealth(slot(1), ok, { ...opts, now: 1000 + 120_000 }), "stale");
});

test("workspace freshness gates pool adoption", () => {
  assert.equal(workspaceDirsFresh({ work: [], home: [], run: [] }).fresh, true);
  assert.equal(workspaceDirsFresh({ work: ["uploads"], home: [], run: ["vnc.password", "proxy-token"] }).fresh, true, "daemon-created dirs are fresh");
  assert.equal(workspaceDirsFresh({ work: ["uploads", "project"], home: [], run: [] }).fresh, false, "returning tenant files block claim");
  assert.equal(workspaceDirsFresh({ work: [], home: [".config"], run: [] }).fresh, false);
  assert.equal(workspaceDirsFresh({ work: [], home: [], run: ["agent.env"] }).fresh, false, "unknown run-dir files block claim");
});

test("admin workspace matching and idle policy", () => {
  assert.equal(isAdminWorkspace("admin1", {}), false, "unset env means no admin workspace");
  assert.equal(isAdminWorkspace("admin1", { WINKIT_ADMIN_WORKSPACE: "admin1" }), true);
  assert.equal(isAdminWorkspace("other1", { WINKIT_ADMIN_WORKSPACE: "admin1" }), false);
  assert.equal(isAdminWorkspace("u123-default", { WINKIT_ADMIN_WORKSPACE: "u123-*" }), true, "namespace prefix matches");
  assert.equal(isAdminWorkspace("u999-default", { WINKIT_ADMIN_WORKSPACE: "u123-*" }), false);
  assert.equal(adminIdleAction("stop", true, "running"), "pause", "admin pauses instead of stopping");
  assert.equal(adminIdleAction("stop", true, "paused"), null, "admin stays paused, never stopped");
  assert.equal(adminIdleAction("pause", true, "running"), "pause");
  assert.equal(adminIdleAction("stop", false, "running"), "stop", "regular tenants keep the stop policy");
  assert.equal(adminIdleAction(null, true, "running"), null);
});

test("pool create args carry pool labels, slot mounts, and preset resources", () => {
  const caps = { hostCores: 8, hostMemGb: 16, engineNcpu: 8, engineMemGb: 16, vmBacked: false, swapLimit: true };
  const applied = clampCompute({ cpus: 4, memGb: 4 }, caps);
  const hash = immutableHash(immutableSpec({ image: "winkit-vm:test", shmMb: applied.shmMb, gpuBackend: "cpu", gpuArgs: [] }));
  const s = {
    ...slot(1),
    work: "/pool/slot-1/work", homeDir: "/pool/slot-1/home", runDir: "/pool/slot-1/run",
    proxyTransport: "unix", proxyPort: 0,
  };
  const args = poolCreateArgs(s, applied, { backend: "cpu", args: [], env: {} }, hash, 12345);
  const joined = args.join(" ");
  assert.ok(joined.includes("--name winkit-pool-1"));
  assert.ok(joined.includes("com.winkit.pool=1"));
  assert.ok(joined.includes("com.winkit.pool.slot=1"));
  assert.ok(joined.includes("com.winkit.pool.created=12345"));
  assert.ok(joined.includes("/pool/slot-1/work:/workspace"));
  assert.ok(joined.includes("/pool/slot-1/home:/home/winkit"));
  assert.ok(joined.includes("/pool/slot-1/run:/run/winkit"));
  assert.ok(joined.includes("--cpus 4"));
  assert.ok(joined.includes("--memory 4096m"));
  assert.equal(args[args.length - 2], "com.winkit.pool.created=12345", "extra labels land before the image arg");
});

/** Builds a fake fresh workspace + one claimable slot on real tmp dirs. */
function claimFixture() {
  const root = tmp("winkit-pool-test-");
  const w = {
    id: "tenant1",
    name: "winkit-vm-tenant1",
    work: path.join(root, "workspaces", "tenant1"),
    homeDir: path.join(root, "workspaces", "tenant1.home"),
    runDir: path.join(root, "run", "tenant1"),
    vncPassword: "tenantpw",
    vncHostPort: 0,
  };
  fs.mkdirSync(path.join(w.work, "uploads"), { recursive: true });
  fs.mkdirSync(w.homeDir, { recursive: true });
  fs.mkdirSync(w.runDir, { recursive: true });
  fs.writeFileSync(path.join(w.runDir, "vnc.password"), "tenantpw\n");
  fs.writeFileSync(path.join(w.runDir, "gpu-fallback.json"), JSON.stringify({ backend: "cpu" }));

  const slotRoot = path.join(root, "pool", "slot-1");
  const s = {
    ...slot(1),
    root: slotRoot,
    work: path.join(slotRoot, "work"),
    homeDir: path.join(slotRoot, "home"),
    runDir: path.join(slotRoot, "run"),
    readyAt: Date.now(),
  };
  fs.mkdirSync(path.join(s.work, "uploads"), { recursive: true });
  fs.mkdirSync(s.homeDir, { recursive: true });
  fs.mkdirSync(s.runDir, { recursive: true });
  fs.writeFileSync(path.join(s.homeDir, ".claude.json"), "{}");
  const slotPassword = loadOrCreateVncPassword(s.runDir);
  fs.writeFileSync(path.join(s.runDir, "vnc.pass"), vncPasswordFile(slotPassword));
  return { root, w, s, slotPassword, slots: new Map([[1, s]]) };
}

test("claim renames container and slot dirs onto the workspace, adopts VNC password, refills", async () => {
  const { w, s, slotPassword, slots } = claimFixture();
  const calls = [];
  let refills = 0;
  const runner = async (cmd, args) => { calls.push([cmd, ...args]); return { ok: true, out: "", err: "" }; };
  const claimed = await claimPoolContainer(w, {
    hash: "hash-a", runner, slots,
    config: { size: 2, ttlMs: 60_000 },
    refill: () => { refills++; },
  });
  assert.equal(claimed.slot, 1);
  assert.deepEqual(calls, [["docker", "rename", "winkit-pool-1", "winkit-vm-tenant1"]]);
  assert.ok(fs.existsSync(path.join(w.work, "uploads")), "slot work dir now at workspace path");
  assert.ok(fs.existsSync(path.join(w.homeDir, ".claude.json")), "slot home (seeded desktop state) adopted");
  assert.ok(fs.existsSync(path.join(w.runDir, "vnc.pass")), "slot run dir adopted");
  assert.ok(fs.existsSync(path.join(w.runDir, "gpu-fallback.json")), "daemon records carried over");
  assert.equal(w.vncPassword, slotPassword, "viewer password matches the running Xtigervnc");
  assert.equal(w.vncHostPort, s.hostPort);
  assert.equal(slots.size, 0, "claimed slot leaves the pool registry");
  assert.equal(refills, 1, "refill triggered after claim");
});

test("claim misses leave the slot claimable: spec mismatch, dirty workspace, disabled pool", async () => {
  const runner = async () => ({ ok: true, out: "", err: "" });
  {
    const { w, s, slots } = claimFixture();
    const claimed = await claimPoolContainer(w, { hash: "hash-other", runner, slots, config: { size: 2, ttlMs: 60_000 }, refill: () => {} });
    assert.equal(claimed, null);
    assert.equal(s.state, "claimable");
  }
  {
    const { w, s, slots } = claimFixture();
    fs.writeFileSync(path.join(w.work, "my-project.txt"), "tenant data");
    const claimed = await claimPoolContainer(w, { hash: "hash-a", runner, slots, config: { size: 2, ttlMs: 60_000 }, refill: () => {} });
    assert.equal(claimed, null, "returning tenant data is never displaced");
    assert.equal(s.state, "claimable");
    assert.ok(fs.existsSync(path.join(w.work, "my-project.txt")));
  }
  {
    const { w, slots } = claimFixture();
    const claimed = await claimPoolContainer(w, { hash: "hash-a", runner, slots, config: { size: 0, ttlMs: 60_000 }, refill: () => {} });
    assert.equal(claimed, null, "disabled pool never claims");
  }
});

test("failed docker rename rolls the slot back to claimable", async () => {
  const { w, s, slots } = claimFixture();
  const runner = async () => ({ ok: false, out: "", err: "rename conflict" });
  const claimed = await claimPoolContainer(w, { hash: "hash-a", runner, slots, config: { size: 2, ttlMs: 60_000 }, refill: () => {} });
  assert.equal(claimed, null);
  assert.equal(s.state, "claimable");
  assert.ok(fs.existsSync(path.join(w.work, "uploads")), "tenant dirs untouched on rename failure");
});

test("pool status reports counts and claim latency without tenant ids", () => {
  const status = poolStatus({ size: 2, preset: "recommended", hosted: true, ttlMs: 60_000 });
  assert.equal(status.enabled, true);
  assert.equal(status.size, 2);
  assert.equal(typeof status.claimable, "number");
  assert.equal(typeof status.misses, "number");
  assert.ok(status.hits >= 1, "earlier claim test recorded a hit");
  assert.equal(typeof status.lastClaimMs, "number");
  assert.ok(!JSON.stringify(status).includes("tenant1"), "no workspace ids leak into pool status");
});
