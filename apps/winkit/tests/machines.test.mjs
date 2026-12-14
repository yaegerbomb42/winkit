import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const {
  emptyFleet,
  parseFleet,
  serializeFleet,
  upsertMachine,
  renameMachine,
  removeMachine,
  setActiveMachine,
  activeMachine,
  loadFleet,
  saveFleet,
  normalizeDaemonUrl,
  validateMachineInput,
  setupCommand,
  extractPairCode,
  shapeReachability,
  shapeMachineStatus,
  initialWizard,
  wizardReduce,
} = await import("../src/lib/machines.ts");

const profile = (over = {}) => ({
  id: "m-1",
  name: "MacBook",
  os: "macos",
  daemonUrl: "http://127.0.0.1:7777",
  daemonToken: "tok-1",
  createdAt: 1000,
  lastSeenAt: null,
  ...over,
});

test("fleet persistence: save/load round-trip, rename, delete, active switching", () => {
  let raw = null;
  const storage = { get: () => raw, set: (v) => (raw = v) };
  let fleet = emptyFleet();
  fleet = upsertMachine(fleet, profile());
  fleet = upsertMachine(fleet, profile({ id: "m-2", name: "Hetzner VPS", os: "vps", daemonUrl: "https://vps.example.com:7777", daemonToken: "tok-2" }));
  fleet = setActiveMachine(fleet, "m-2");
  saveFleet(fleet, storage);

  const loaded = loadFleet(storage);
  assert.equal(loaded.machines.length, 2);
  assert.equal(activeMachine(loaded).name, "Hetzner VPS");
  assert.equal(activeMachine(loaded).daemonToken, "tok-2");

  const renamed = renameMachine(loaded, "m-1", "  Work Mac  ");
  assert.equal(renamed.machines.find((m) => m.id === "m-1").name, "Work Mac");
  assert.equal(renameMachine(loaded, "m-1", "   "), loaded, "blank rename is a no-op");

  const removed = removeMachine(renamed, "m-2");
  assert.equal(removed.machines.length, 1);
  assert.equal(removed.activeId, "m-1", "active falls back after deleting the active machine");

  assert.equal(setActiveMachine(removed, "nope"), removed, "unknown id cannot become active");
  assert.deepEqual(parseFleet("not json"), emptyFleet());
  assert.deepEqual(parseFleet(null), emptyFleet());
  assert.equal(parseFleet(serializeFleet(removed)).machines[0].id, "m-1");
});

test("upsert replaces a stale profile for the same daemon URL instead of duplicating", () => {
  let fleet = upsertMachine(emptyFleet(), profile());
  fleet = upsertMachine(fleet, profile({ id: "m-9", name: "MacBook (re-paired)", daemonToken: "tok-new" }));
  assert.equal(fleet.machines.length, 1);
  assert.equal(fleet.machines[0].daemonToken, "tok-new");
});

test("parseFleet drops malformed profiles and repairs a dangling activeId", () => {
  const fleet = parseFleet(
    JSON.stringify({
      machines: [profile(), { id: "bad", name: "", daemonUrl: "http://x:7777" }, { name: "no id", daemonUrl: "http://y:7777" }, "junk"],
      activeId: "ghost",
    }),
  );
  assert.equal(fleet.machines.length, 1);
  assert.equal(fleet.activeId, "m-1");
});

test("daemon URL normalization and machine input validation", () => {
  assert.equal(normalizeDaemonUrl("127.0.0.1:7777/"), "http://127.0.0.1:7777");
  assert.equal(normalizeDaemonUrl("https://vps.example.com:7777/path"), "https://vps.example.com:7777");
  assert.equal(normalizeDaemonUrl(""), null);
  assert.equal(normalizeDaemonUrl("ftp://host"), null);
  assert.ok("error" in validateMachineInput({ name: "", daemonUrl: "http://h:7777" }));
  assert.ok("error" in validateMachineInput({ name: "x", daemonUrl: "::::" }));
  assert.deepEqual(validateMachineInput({ name: " Home Linux ", os: "linux", daemonUrl: "192.168.1.9:7777" }), {
    name: "Home Linux",
    os: "linux",
    daemonUrl: "http://192.168.1.9:7777",
  });
});

test("setup command per OS uses the real one-command flow", () => {
  for (const os of ["macos", "linux"]) {
    const cmd = setupCommand(os);
    assert.match(cmd, /git clone https:\/\/github\.com\/yaegerbomb42\/winkit/);
    assert.match(cmd, /npm ci && npm run dev$/);
  }
  assert.match(setupCommand("vps"), /npm run dev:daemon$/);
  assert.equal(extractPairCode("http://localhost:3000/#pair=abc123"), "abc123");
  assert.equal(extractPairCode("  bare-code  "), "bare-code");
});

test("reachability shaping: ok / auth / unreachable / docker down", () => {
  assert.deepEqual(shapeReachability({ status: 200, state: { docker: true }, hasToken: true }), { daemon: "ok", docker: "ok", paired: true, error: undefined });
  const dockerDown = shapeReachability({ status: 200, state: { docker: false, dockerRuntime: { status: "stopped", error: "colima stopped" } }, hasToken: true });
  assert.equal(dockerDown.daemon, "ok");
  assert.equal(dockerDown.docker, "down");
  assert.equal(dockerDown.error, "colima stopped");
  assert.equal(shapeReachability({ status: 401, hasToken: false }).daemon, "auth");
  assert.equal(shapeReachability({ fetchError: "daemon unreachable", hasToken: false }).daemon, "unreachable");
  assert.equal(shapeReachability({ status: 500, state: null, hasToken: true }).daemon, "unreachable");
});

test("machine status badges shape from daemon state, nulls when unexposed", () => {
  const st = shapeMachineStatus({
    vm: "running",
    docker: true,
    host: { cores: 10, cpu: 23.4, memUsed: 8 * 1024 ** 3, memTotal: 16 * 1024 ** 3 },
    vmStats: { cpu: 41, memUsed: 1.5 * 1024 ** 3 },
  });
  assert.equal(st.link, "online");
  assert.equal(st.hostCores, 10);
  assert.equal(st.hostMemGb, 16);
  assert.equal(st.hostCpuPct, 23);
  assert.equal(st.hostMemUsedPct, 50);
  assert.equal(st.vmCpuPct, 41);
  assert.equal(shapeMachineStatus(null).link, "offline");
  assert.equal(shapeMachineStatus({ vm: "off" }).hostCpuPct, null);
});

test("wizard state machine: os → command → checking → pair → name → done, with error retry", () => {
  let w = initialWizard();
  assert.equal(w.step, "os");
  w = wizardReduce(w, { type: "choose-os", os: "vps" });
  assert.equal(w.step, "command");
  assert.equal(w.os, "vps");
  w = wizardReduce(w, { type: "set-url", daemonUrl: "https://vps.example.com:7777" });
  w = wizardReduce(w, { type: "check" });
  assert.equal(w.step, "checking");
  w = wizardReduce(w, { type: "check-result", checks: { daemon: "unreachable", docker: "unknown", paired: false, error: "daemon unreachable" } });
  assert.equal(w.step, "error");
  assert.match(w.error, /unreachable/);
  w = wizardReduce(w, { type: "retry" });
  assert.equal(w.step, "command");
  w = wizardReduce(w, { type: "check" });
  w = wizardReduce(w, { type: "check-result", checks: { daemon: "auth", docker: "unknown", paired: false } });
  assert.equal(w.step, "pair");
  w = wizardReduce(w, { type: "paired" });
  assert.equal(w.step, "name");
  w = wizardReduce(w, { type: "saved" });
  assert.equal(w.step, "done");

  // Already-paired daemon skips the pair step.
  let w2 = wizardReduce(initialWizard("linux"), { type: "choose-os", os: "linux" });
  w2 = wizardReduce(w2, { type: "check" });
  w2 = wizardReduce(w2, { type: "check-result", checks: { daemon: "ok", docker: "ok", paired: true } });
  assert.equal(w2.step, "name");
});
