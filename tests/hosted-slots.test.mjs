import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";

const {
  hostedConfig, hostedPresetFor, hostedDefaultCompute, hostedActiveIds,
  hostedSlotStatus, claimHostedSlot, releaseHostedSlot, poolConfig, VM_PRESETS,
  fitVmPreset, computeCeilings, HOSTED_ADMIN_ONLY_MESSAGE, applyHostedComputeDefaults,
} = daemon;

const HOSTED = { WINKIT_HOSTED: "1", WINKIT_ADMIN_WORKSPACE: "admin*" };
const HOSTED_TENANTS = { ...HOSTED, WINKIT_HOSTED_ADMIN_ONLY: "0" };
const ws = (id, vm = "off", busy = "") => ({ id, vm, busy });

test("hosted defaults: admin-only, pool off, full-box admin preset", () => {
  const cfg = hostedConfig(HOSTED);
  assert.equal(cfg.hosted, true);
  assert.equal(cfg.adminOnly, true, "hosted is admin-only by default");
  assert.equal(cfg.freeSlots, 3, "legacy free-slot cap default is retained for opt-out mode");
  assert.equal(cfg.tenantPreset, "light");
  assert.equal(cfg.adminPreset, "admin");
  assert.deepEqual(
    { cpus: VM_PRESETS.admin.cpus, memGb: VM_PRESETS.admin.memGb, diskGb: VM_PRESETS.admin.diskGb },
    { cpus: 4, memGb: 16, diskGb: 40 },
    "admin preset is nominal 4 vCPU / 16 GB / 40 GB",
  );
  assert.equal(hostedConfig(HOSTED_TENANTS).adminOnly, false, "explicit 0 opts back into tenant mode");
  assert.equal(hostedConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_ADMIN_ONLY: "yes" }).adminOnly, true, "only explicit 0 opts out");
  assert.equal(hostedConfig({}).adminOnly, false, "local daemon is not admin-only");
  assert.equal(hostedConfig({ WINKIT_HOSTED_ADMIN_ONLY: "1" }).adminOnly, true, "explicit 1 arms the gate");
  assert.deepEqual(
    { cpus: VM_PRESETS.light.cpus, memGb: VM_PRESETS.light.memGb, diskGb: VM_PRESETS.light.diskGb },
    { cpus: 2, memGb: 2, diskGb: 10 },
    "light preset is 2 vCPU / 2 GB / 10 GB",
  );
  const pool = poolConfig(HOSTED);
  assert.equal(pool.size, 0, "admin-only hosted pool defaults off (no idle tenant RAM)");
  assert.equal(pool.adminOnly, true);
  assert.equal(pool.preset, "admin", "explicitly enabled admin-only pool pre-boots the Admin preset");
  assert.equal(poolConfig({ ...HOSTED, WINKIT_POOL_SIZE: "2" }).size, 2, "explicit pool size wins in admin-only mode");
  const tenantPool = poolConfig(HOSTED_TENANTS);
  assert.equal(tenantPool.size, 2, "legacy tenant mode keeps the 2-slot warm pool");
  assert.equal(tenantPool.preset, "light", "legacy pool pre-boots the tenant preset");
  assert.equal(poolConfig({ WINKIT_HOSTED: "1", WINKIT_POOL_PRESET: "heavy" }).preset, "heavy", "explicit pool preset wins");
  assert.equal(poolConfig({}).size, 0, "local pool default unchanged");
  assert.equal(poolConfig({}).preset, "recommended", "local default unchanged");
  assert.equal(hostedConfig({}).hosted, false);
  assert.equal(hostedConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_FREE_SLOTS: "5" }).freeSlots, 5);
  assert.equal(hostedConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_FREE_SLOTS: "0" }).freeSlots, 0, "explicit 0 means zero tenant slots");
  assert.equal(hostedConfig({ WINKIT_HOSTED: "1", WINKIT_HOSTED_FREE_SLOTS: "junk" }).freeSlots, 3, "junk keeps the default");
});

test("admin preset sizing: full-box host-fitted, tenants light, explicit size wins", () => {
  // Pin the host so sizing is deterministic: Oracle-class 4 vCPU / 23 GiB.
  const prev = { ...process.env };
  process.env.WINKIT_HOST_DISK_GB = "500";
  process.env.WINKIT_HOST_CORES = "4";
  process.env.WINKIT_HOST_MEM_GB = "23";
  process.env.WINKIT_HOST_PLATFORM = "linux";
  try {
    assert.equal(hostedPresetFor("tenant-a", HOSTED_TENANTS), "light");
    assert.equal(hostedPresetFor("admin-main", HOSTED), "admin");
    assert.equal(hostedPresetFor("tenant-a", {}), null, "not hosted, no forced preset");

    const admin = hostedDefaultCompute("admin-main", {}, HOSTED);
    assert.equal(admin.preset, "admin");
    assert.deepEqual(
      { cpus: admin.cpus, memGb: admin.memGb, diskGb: admin.diskGb },
      { cpus: 3, memGb: 16, diskGb: 40 },
      "Oracle host fits full-box to 3 vCPU (1 core OS reserve) / 16 GB / 40 GB",
    );
    const ceilings = computeCeilings({ hostCores: 4, hostMemGb: 23, engineNcpu: 4, engineMemGb: 23, platform: "linux" });
    assert.ok(admin.cpus <= ceilings.safeCpus && admin.memGb <= ceilings.safeMemGb, "never beyond safe ceilings");

    // A larger host gets the full nominal preset; a small host scales down.
    assert.deepEqual(
      (({ cpus, memGb, diskGb }) => ({ cpus, memGb, diskGb }))(fitVmPreset("admin", { platform: "linux", hostCores: 8, hostMemGb: 32, hostDiskGb: 500 })),
      { cpus: 4, memGb: 16, diskGb: 40 },
    );
    const small = fitVmPreset("admin", { platform: "linux", hostCores: 2, hostMemGb: 4, hostDiskGb: 500 });
    const smallCeilings = computeCeilings({ hostCores: 2, hostMemGb: 4, engineNcpu: 2, engineMemGb: 4, platform: "linux" });
    assert.ok(small.cpus <= smallCeilings.safeCpus && small.memGb <= smallCeilings.safeMemGb, "small host respects safe ceilings");

    const tenant = hostedDefaultCompute("tenant-a", {}, HOSTED_TENANTS);
    assert.equal(tenant.preset, "light");
    assert.ok(tenant.cpus <= 2 && tenant.memGb <= 2, "tenant sized at or under 2 vCPU / 2 GB");
    assert.equal(tenant.diskGb, 10, "tenant disk is 10 GB");

    assert.deepEqual(hostedDefaultCompute("tenant-a", { cpus: 6, memGb: 8 }, HOSTED_TENANTS), {}, "explicit size is never overridden");
    assert.deepEqual(hostedDefaultCompute("admin-main", { cpus: 1, memGb: 2 }, HOSTED), {}, "explicit admin size wins");
    const autoAdmin = hostedDefaultCompute("admin-main", { compute: { auto: true, cpus: 4, memGb: 4, diskGb: 20 } }, HOSTED);
    assert.equal(autoAdmin.memGb, 16, "auto start applies the Admin preset over stale settings");
    assert.equal(autoAdmin.diskGb, 40);
    assert.deepEqual(hostedDefaultCompute("tenant-a", {}, {}), {}, "local daemon applies no hosted defaults");
    const appliedBody = applyHostedComputeDefaults("admin-main", { compute: { auto: true, cpus: 4, memGb: 4, diskGb: 20, gpuMode: "auto" } }, HOSTED);
    assert.deepEqual(
      { cpus: appliedBody.compute.cpus, memGb: appliedBody.compute.memGb, diskGb: appliedBody.compute.diskGb, auto: appliedBody.compute.auto, gpuMode: appliedBody.compute.gpuMode },
      { cpus: 3, memGb: 16, diskGb: 40, auto: false, gpuMode: "auto" },
      "defaults land in nested compute (what computeRequest reads) without dropping other settings",
    );
  } finally {
    for (const k of ["WINKIT_HOST_DISK_GB", "WINKIT_HOST_CORES", "WINKIT_HOST_MEM_GB", "WINKIT_HOST_PLATFORM"]) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
});

test("legacy opt-out 3-slot cap: fourth non-admin start gets structured hosted_slots_full", () => {
  const claims = new Set();
  const list = [];
  for (const id of ["t1", "t2", "t3"]) {
    const r = claimHostedSlot(id, HOSTED_TENANTS, list, claims);
    assert.equal(r.ok, true, id + " claims a slot");
  }
  const denied = claimHostedSlot("t4", HOSTED_TENANTS, list, claims);
  assert.deepEqual(
    { ok: denied.ok, code: denied.code, active: denied.active, limit: denied.limit },
    { ok: false, code: "hosted_slots_full", active: 3, limit: 3 },
    "structured 429 payload at the limit",
  );
  assert.equal(claims.has("t4"), false, "denied claim mutates nothing");
  // Re-starting a workspace that already holds a slot is idempotent, not denied.
  assert.equal(claimHostedSlot("t2", HOSTED_TENANTS, list, claims).ok, true);
  const status = hostedSlotStatus(HOSTED_TENANTS, list, claims);
  assert.deepEqual({ active: status.active, limit: status.limit, full: status.full }, { active: 3, limit: 3, full: true });
});

test("admin exemption: admin starts never consume or hit the cap in either mode", () => {
  for (const env of [HOSTED, HOSTED_TENANTS]) {
    const claims = new Set(["t1", "t2", "t3"]);
    const list = [ws("admin-main", "running")];
    const r = claimHostedSlot("admin-main", env, list, claims);
    assert.equal(r.ok, true, "admin passes even when all free slots are taken");
    assert.equal(claims.has("admin-main"), false, "admin claim is not recorded against the cap");
    assert.equal(hostedActiveIds(list, claims, env).size, 3, "running admin VM is not counted");
  }
});

test("admin-only blocks non-admin starts with 403 hosted_admin_only", () => {
  const claims = new Set();
  const denied = claimHostedSlot("tenant-a", HOSTED, [], claims);
  assert.deepEqual(
    { ok: denied.ok, code: denied.code, status: denied.status, error: denied.error, limit: denied.limit },
    { ok: false, code: "hosted_admin_only", status: 403, error: HOSTED_ADMIN_ONLY_MESSAGE, limit: 0 },
  );
  assert.equal(claims.size, 0, "blocked claim mutates nothing");
  // Already-active tenant workspaces do not grandfather past the gate.
  assert.equal(claimHostedSlot("tenant-a", HOSTED, [ws("tenant-a", "running")], new Set(["tenant-a"])).ok, false);
  const status = hostedSlotStatus(HOSTED, [], claims, "tenant-a");
  assert.deepEqual(
    { adminOnly: status.adminOnly, adminWorkspace: status.adminWorkspace, limit: status.limit, full: status.full, adminPreset: status.adminPreset },
    { adminOnly: true, adminWorkspace: false, limit: 0, full: false, adminPreset: "admin" },
  );
  assert.equal(hostedSlotStatus(HOSTED, [], claims, "admin-main").adminWorkspace, true);
  assert.ok(status.adminCompute.memGb >= 1 && status.adminCompute.diskGb >= 5, "status carries fitted Admin size");
});

test("slot release on stop and idle timeout frees capacity", () => {
  const claims = new Set();
  const list = [ws("t1", "running"), ws("t2", "paused"), ws("t3", "running")];
  assert.equal(claimHostedSlot("t4", HOSTED_TENANTS, list, claims).ok, false, "full: running + paused VMs hold slots");

  // Stop: VM goes off and its claim is released (the /vm/stop path).
  list[0].vm = "off";
  releaseHostedSlot("t1", claims);
  assert.equal(claimHostedSlot("t4", HOSTED_TENANTS, list, claims).ok, true, "stopped VM's slot is reusable");

  // Idle timeout: sweeper stops the paused VM and releases its claim.
  list[1].vm = "off";
  releaseHostedSlot("t2", claims);
  assert.equal(hostedSlotStatus(HOSTED_TENANTS, list, claims).active, 2, "idle-stopped VM no longer counts");

  // A failed start releases its claim so the slot is not leaked.
  const claims2 = new Set();
  assert.equal(claimHostedSlot("t9", HOSTED_TENANTS, [], claims2).ok, true);
  releaseHostedSlot("t9", claims2);
  assert.equal(hostedSlotStatus(HOSTED_TENANTS, [], claims2).active, 0);
});

test("cap only applies when hosted; freeSlots 0 blocks non-admin starts", () => {
  const claims = new Set(["a", "b", "c", "d"]);
  assert.equal(claimHostedSlot("e", {}, [], claims).ok, true, "local daemon has no cap");
  const zero = claimHostedSlot("e", { ...HOSTED_TENANTS, WINKIT_HOSTED_FREE_SLOTS: "0" }, [], claims);
  assert.deepEqual(
    { ok: zero.ok, code: zero.code, status: zero.status },
    { ok: false, code: "hosted_admin_only", status: 403 },
    "zero free slots blocks instead of exempting, even in legacy opt-out mode",
  );
  assert.equal(
    claimHostedSlot("admin-main", { ...HOSTED_TENANTS, WINKIT_HOSTED_FREE_SLOTS: "0" }, [], claims).ok,
    true,
    "admin still passes with zero free slots",
  );
  assert.equal(hostedSlotStatus({}, [], claims).full, false);
  assert.equal(hostedSlotStatus({}, [], claims).adminOnly, false);
});
