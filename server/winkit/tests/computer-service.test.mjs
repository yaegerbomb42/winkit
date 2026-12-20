// Computer-service MVP: feasibility verdicts, queue fairness/aging, slot
// clamp, TTL/idle expiry, container-spec hardening. Pure/injected inputs
// only — no docker, no /dev/kvm, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { assessFeasibility, capacitySlots, probeHost } from "../daemon/computer/feasibility.mjs";
import { buildContainerSpec, clampLimits } from "../daemon/computer/container-spec.mjs";
import {
  ComputerSessionManager, clampSlots, computerEnabled, createComputerService,
} from "../daemon/computer/session-manager.mjs";

const probe = (over = {}) => ({
  platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
  kvm: { present: false, usable: false }, cgroupVersion: 2,
  runtimes: { docker: true, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
  ...over,
});

test("feasibility: OCI Ampere shape (no /dev/kvm) => container, not microVM", () => {
  const f = assessFeasibility(probe());
  assert.equal(f.verdict, "container");
  assert.equal(f.microvm.feasible, false);
  assert.match(f.microvm.reasons.join(" "), /\/dev\/kvm absent/);
  assert.equal(f.container.isolation, "runc");
  assert.match(f.reasons.join(" "), /shares the host kernel/);
  assert.equal(f.capacity.slots, 3); // (4-1)/1 cpu-bound, mem allows 5
  assert.equal(f.capacity.heavySlots, 1); // Blender profile 2 vCPU / 8 GiB
});

test("feasibility: kvm + firecracker => microvm; gvisor upgrades container isolation", () => {
  const micro = assessFeasibility(probe({
    kvm: { present: true, usable: true },
    runtimes: { docker: true, podman: false, gvisor: false, firecracker: true, cloudHypervisor: false, kata: false },
  }));
  assert.equal(micro.verdict, "microvm");
  const gv = assessFeasibility(probe({
    runtimes: { docker: true, podman: false, gvisor: true, firecracker: false, cloudHypervisor: false, kata: false },
  }));
  assert.equal(gv.container.isolation, "gvisor");
  assert.equal(gv.reasons.length, 0);
});

test("feasibility: no runtime or tiny host => unavailable with reasons", () => {
  const none = assessFeasibility(probe({
    runtimes: { docker: false, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
  }));
  assert.equal(none.verdict, "unavailable");
  assert.match(none.container.reasons.join(" "), /neither docker nor podman/);
  assert.equal(capacitySlots({ cpus: 1, memGiB: 2 }), 0);
  assert.equal(assessFeasibility(probe({ cpus: 1, memGiB: 2 })).verdict, "unavailable");
});

test("probeHost: injected fs/which drive the probe", () => {
  const p = probeHost({
    fsImpl: { existsSync: (x) => x === "/sys/fs/cgroup/cgroup.controllers", accessSync: () => { throw new Error("no"); } },
    which: (n) => (n === "docker" ? "/usr/bin/docker" : null),
    platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
  });
  assert.equal(p.kvm.present, false);
  assert.equal(p.cgroupVersion, 2);
  assert.equal(p.runtimes.docker, true);
});

test("clampSlots: config always lands in 1..3", () => {
  assert.equal(clampSlots(0), 1);
  assert.equal(clampSlots(99), 3);
  assert.equal(clampSlots(2), 2);
  assert.equal(clampSlots("nope"), 2);
  assert.equal(new ComputerSessionManager({ slots: 50 }).slots, 3);
});

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};

test("queue: slots fill, rest queue with positions, terminal admits next", () => {
  const c = clock();
  const events = [];
  const m = new ComputerSessionManager({ slots: 2, now: c.now, journal: (e) => events.push(e) });
  const a = m.request({ userId: "u1" }).session;
  const b = m.request({ userId: "u2" }).session;
  const d = m.request({ userId: "u3" }).session;
  assert.equal(m.get(a.id).state, "starting");
  assert.equal(m.get(b.id).state, "starting");
  assert.equal(m.get(d.id).state, "queued");
  assert.equal(m.get(d.id).position, 1);
  m.transition(a.id, "running");
  m.transition(a.id, "stopped", { endReason: "user" });
  assert.equal(m.get(d.id).state, "starting");
  assert.ok(events.some((e) => e.event === "computer.session.queued" && e.type === "winkit"));
  assert.equal(m.stats().active, 2);
});

test("fairness: paid jumps a fresh free queue, aging eventually beats paid", () => {
  const c = clock();
  const m = new ComputerSessionManager({ slots: 1, now: c.now, agingMs: 60_000 });
  const holder = m.request({ userId: "holder" }).session;
  const free = m.request({ userId: "free1" }).session;
  const paid = m.request({ userId: "paid1", tier: "paid" }).session;
  assert.equal(m.get(paid.id).position, 1, "paid head start over fresh free");
  c.advance(7 * 60_000); // free ages +7 > paid base 6 (+7 aging for both, paid arrived same time)
  // Both aged equally here; make a *new* paid arrive after free has waited:
  const latePaid = m.request({ userId: "paid2", tier: "paid" }).session;
  assert.ok(m.position(free.id) < m.position(latePaid.id), "aged free outranks newly arrived paid (anti-starvation)");
  m.transition(holder.id, "running");
  m.transition(holder.id, "stopped");
  assert.equal(m.get(paid.id).state, "starting", "highest effective priority admitted first");
});

test("per-user: one live session; invalid tier/queue-full rejected", () => {
  const m = new ComputerSessionManager({ slots: 1, maxQueue: 1 });
  assert.equal(m.request({ userId: "u1" }).ok, true);
  assert.equal(m.request({ userId: "u1" }).code, "USER_HAS_SESSION");
  assert.equal(m.request({ userId: "u2", tier: "gold" }).code, "TIER_INVALID");
  assert.equal(m.request({ userId: "u2" }).ok, true); // fills queue (1)
  assert.equal(m.request({ userId: "u3" }).code, "QUEUE_FULL");
});

test("expiry: idle, ttl, and queue-ttl sweep; uncertain is not expired", () => {
  const c = clock();
  const m = new ComputerSessionManager({ slots: 1, now: c.now, ttlMs: 10_000, idleMs: 5_000, queueTtlMs: 8_000 });
  const a = m.request({ userId: "u1" }).session;
  const b = m.request({ userId: "u2" }).session;
  m.transition(a.id, "running");
  c.advance(4_000);
  m.touch(a.id); // activity resets idle
  c.advance(4_000); // idle 4s < 5s; queue wait 8s not > 8s
  assert.deepEqual(m.sweep(), []);
  c.advance(2_000); // idle 6s > 5s; queue 10s > 8s
  const expired = m.sweep();
  assert.ok(expired.includes(a.id) && expired.includes(b.id));
  assert.equal(m.get(a.id).endReason, "idle");
  assert.equal(m.get(b.id).endReason, "queue_ttl");

  const m2 = new ComputerSessionManager({ slots: 1, now: c.now, ttlMs: 1_000, idleMs: 100_000 });
  const x = m2.request({ userId: "x" }).session;
  m2.transition(x.id, "running");
  c.advance(2_000);
  m2.sweep();
  assert.equal(m2.get(x.id).endReason, "ttl");

  const m3 = new ComputerSessionManager({ slots: 1, now: c.now, ttlMs: 1, idleMs: 1 });
  const y = m3.request({ userId: "y" }).session;
  m3.transition(y.id, "uncertain"); // from starting
  c.advance(10_000);
  assert.deepEqual(m3.sweep(), [], "uncertain holds its slot until reconciled");
  assert.equal(m3.stats().active, 1);
});

test("state machine: invalid transitions throw; snapshot metadata recorded", () => {
  const m = new ComputerSessionManager({ slots: 1 });
  const a = m.request({ userId: "u1" }).session;
  assert.throws(() => m.transition(a.id, "paused"), /invalid session transition/);
  m.transition(a.id, "running");
  m.transition(a.id, "snapshotting");
  const meta = m.recordSnapshot(a.id, { snapshotId: "snap-1", bytes: 1234, location: "workspace/.snapshots/snap-1.tar" });
  assert.equal(meta.stateAtSnapshot, "snapshotting");
  m.transition(a.id, "running");
  assert.equal(m.get(a.id).snapshots.length, 1);
  assert.throws(() => m.transition("nope", "stopped"), /unknown session/);
});

const specOpts = (over = {}) => ({
  sessionId: "cs-1-abc", userId: "u1",
  workspaceDir: "/data/computer/u1/workspace", envFile: "/data/computer/u1/session.env",
  ...over,
});

test("spec: hardening flags, loopback noVNC only, password never in argv", () => {
  const spec = buildContainerSpec(specOpts());
  const argv = spec.argv.join(" ");
  for (const needle of ["--cap-drop ALL", "no-new-privileges:true", "--read-only",
    "--pids-limit 256", "--memory 4g", "--memory-swap 4g", "--cpus 1",
    "--user 10001:10001", "127.0.0.1::6080", "--env-file /data/computer/u1/session.env",
    "winkit.computer.egress=allowlist", "--restart no"]) {
    assert.ok(argv.includes(needle), `argv missing: ${needle}`);
  }
  assert.ok(!argv.includes("5900"), "raw VNC port must not be published");
  assert.ok(!/password/i.test(argv), "no password material in argv");
  assert.equal(spec.mounts.length, 1);
  assert.throws(() => buildContainerSpec(specOpts({ vncPassword: "hunter2" })), /envFile/);
  assert.throws(() => buildContainerSpec(specOpts({ workspaceDir: "relative" })), /absolute/);
  assert.throws(() => buildContainerSpec(specOpts({ sessionId: "../evil" })), /sessionId/);
});

test("spec: limits clamped to ceilings; egress policies + gvisor runtime", () => {
  assert.deepEqual(clampLimits({ cpus: 99, memGiB: 99, pids: 99999 }), { cpus: 2, memGiB: 8, pids: 512 });
  const none = buildContainerSpec(specOpts({ egress: "none" }));
  assert.ok(none.argv.join(" ").includes("--network none"));
  const open = buildContainerSpec(specOpts({ egress: "open" }));
  assert.ok(open.warnings.some((w) => /unrestricted/.test(w)));
  const allow = buildContainerSpec(specOpts());
  assert.ok(allow.warnings.some((w) => /does not enforce an allowlist/.test(w)), "allowlist enforcement not overclaimed");
  const gv = buildContainerSpec(specOpts({ runtime: "gvisor" }));
  assert.ok(gv.argv.includes("--runtime=runsc"));
  assert.throws(() => buildContainerSpec(specOpts({ egress: "sometimes" })), /egress/);
});

test("flag: WINKIT_COMPUTER off by default; on wires feasibility+queue+spec", () => {
  assert.equal(computerEnabled({}), false);
  assert.equal(createComputerService({ env: {} }), null);
  const svc = createComputerService({
    env: { WINKIT_COMPUTER: "on", WINKIT_COMPUTER_SLOTS: "99" },
    probe: {
      fsImpl: { existsSync: (x) => x.includes("cgroup"), accessSync: () => { throw new Error("no"); } },
      which: (n) => (n === "docker" ? "/usr/bin/docker" : null),
      platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
    },
  });
  assert.equal(svc.feasibility.verdict, "container");
  assert.equal(svc.manager.slots, 3, "requested 99 clamped to host capacity 3");
  const s = svc.manager.request({ userId: "u1" }).session;
  const spec = svc.specFor(s, { workspaceDir: "/data/w", envFile: "/data/e" });
  assert.equal(spec.labels["winkit.computer.session"], s.id);
});
