import test from "node:test";
import assert from "node:assert/strict";

// local-up.mjs is import-safe (isMain guard): only its pure helpers are exercised here.
const local = await import("../scripts/local-up.mjs");
const doctor = await import("../scripts/doctor.mjs");
const { daemon } = await import("./helpers.mjs");

const { assessEngine, resizeHint } = local;
const { detectDockerProvider } = daemon;

test("assessEngine: unreachable engine is a problem", () => {
  const a = assessEngine(null, { vm: false });
  assert.equal(a.ok, false);
  assert.deepEqual(a.problems, ["unreachable"]);
});

test("assessEngine: plain mode wants 4 CPU / 8 GiB", () => {
  assert.equal(assessEngine({ cpus: 4, memBytes: 8 * 1024 ** 3 }, {}).ok, true);
  const small = assessEngine({ cpus: 2, memBytes: 2 * 1024 ** 3 }, {});
  assert.equal(small.ok, false);
  assert.match(small.problems.join(";"), /cpus 2 < 4/);
  assert.match(small.problems.join(";"), /memory 2\.0GiB < 8GiB/);
});

test("assessEngine: VM mode is stricter (6 CPU / 12 GiB)", () => {
  const a = assessEngine({ cpus: 4, memBytes: 4 * 1024 ** 3 }, { vm: true });
  assert.equal(a.ok, false);
  assert.equal(a.wantCpus, 6);
  assert.equal(a.wantMemGiB, 12);
  assert.equal(assessEngine({ cpus: 8, memBytes: 16 * 1024 ** 3 }, { vm: true }).ok, true);
});

test("resizeHint: colima gets a concrete resize command, others a UI hint", () => {
  assert.match(resizeHint({ context: "colima" }), /colima stop && colima start --cpu 6 --memory 12 --disk 60/);
  assert.match(resizeHint({ context: "desktop-linux" }), /Docker Desktop|Resources/);
});

test("detectDockerProvider: WINKIT_DOCKER_PROVIDER override wins", () => {
  assert.equal(detectDockerProvider({ platform: "darwin", env: { WINKIT_DOCKER_PROVIDER: "orbstack" }, currentContext: "colima" }), "orbstack");
  assert.equal(detectDockerProvider({ platform: "darwin", env: { WINKIT_DOCKER_PROVIDER: "bogus" }, currentContext: "desktop-linux" }), "docker-desktop");
});

test("detectDockerProvider: active context beats binary presence on macOS", () => {
  // colima binary on PATH used to shadow a running Docker Desktop; context now wins.
  assert.equal(detectDockerProvider({ platform: "darwin", env: {}, envPath: "/usr/bin:/bin:/opt/homebrew/bin", currentContext: "desktop-linux" }), "docker-desktop");
  assert.equal(detectDockerProvider({ platform: "darwin", env: {}, envPath: "/usr/bin:/bin", currentContext: "colima" }), "colima");
});

test("doctor: docker check warns when unreachable, ok when sized", () => {
  const base = {
    platform: "darwin", nodeVersion: "22.19.0", prefix: "/tmp/wk", daemonUrl: "http://127.0.0.1:7777", webUrl: null,
    ping: { ok: true, json: { winkit: true, version: "0.2.0" } }, health: { ok: true, json: { runner: false, vmAttach: true } },
    providers: null, tokenProvided: false, ports: { daemon: true }, disk: { freeGb: 50 }, prefixMode: 0o700,
  };
  const down = doctor.doctorChecks({ ...base, docker: { ok: false } });
  assert.equal(down.checks.find((c) => c.id === "docker").status, "warn");
  const tight = doctor.doctorChecks({ ...base, docker: { ok: true, cpus: 4, memGiB: 4, context: "colima" } });
  const tightCheck = tight.checks.find((c) => c.id === "docker");
  assert.equal(tightCheck.status, "warn");
  assert.match(tightCheck.detail, /colima stop && colima start/);
  const good = doctor.doctorChecks({ ...base, docker: { ok: true, cpus: 8, memGiB: 16, context: "desktop-linux" } });
  assert.equal(good.checks.find((c) => c.id === "docker").status, "ok");
  const skipped = doctor.doctorChecks({ ...base, offline: true, docker: undefined });
  assert.equal(skipped.checks.find((c) => c.id === "docker").status, "skip");
});
