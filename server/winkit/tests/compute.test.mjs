import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const settings = await import("../src/lib/settings.ts");

const { hostCpuReserve, computeCeilings, clampCompute, shmForMem, immutableSpec, immutableHash, lifecyclePlan, planGpu, idleAction, ThermalGovernor, KeyedMutex, hotUpdate, vncPasswordFile, hardeningArgs, seccompProfile, exportVmContext, prebuiltImageRef, VM_IMAGE_REPO } = daemon;

const nativeLinux = { hostCores: 8, hostMemGb: 16, engineNcpu: 8, engineMemGb: 16, vmBacked: false, swapLimit: true };
const desktopVm = { hostCores: 10, hostMemGb: 32, engineNcpu: 6, engineMemGb: 8, vmBacked: true, swapLimit: true };

test("host CPU reserve tiers", () => {
  assert.equal(hostCpuReserve(2), 1);
  assert.equal(hostCpuReserve(4), 1);
  assert.equal(hostCpuReserve(8), 2);
  assert.equal(hostCpuReserve(12), 2);
  assert.equal(hostCpuReserve(16), 2);
  assert.equal(hostCpuReserve(64), 9);
});

test("dual-ceiling: engine VM smaller than host caps the VM", () => {
  const c = computeCeilings(desktopVm);
  assert.equal(c.safeMemGb, 7); // min(32 - 8, 8 - 1)
  assert.equal(c.safeCpus, 6); // min(10 - 2, 6)
  const applied = clampCompute({ cpus: 10, memGb: 24 }, desktopVm);
  assert.equal(applied.cpus, 6);
  assert.equal(applied.memGb, 7);
  assert.equal(applied.notes.length, 2);
});

test("native Linux ceilings and floors", () => {
  const c = computeCeilings(nativeLinux);
  assert.equal(c.safeCpus, 6);
  assert.equal(c.safeMemGb, 12); // min(16-4, 16-0.5)
  const low = clampCompute({ cpus: 0.1, memGb: 0.5 }, nativeLinux);
  assert.equal(low.cpus, 1);
  assert.equal(low.memGb, 2);
  const half = clampCompute({ cpus: 2.3 }, nativeLinux);
  assert.equal(half.cpus, 2.5);
});

test("sidecar reserve reduces RAM ceiling; unsafe limits use host max", () => {
  const withSidecar = computeCeilings({ ...nativeLinux }, { sidecarMemReserveGb: 4 });
  assert.equal(withSidecar.safeMemGb, 8);
  const unsafe = clampCompute({ memGb: 15, cpus: 8, allowUnsafeLimits: true }, nativeLinux);
  assert.equal(unsafe.memGb, 15);
  assert.equal(unsafe.cpus, 8);
});

test("swap and memory flags", () => {
  const a = clampCompute({ memGb: 4, swapGb: 10 }, nativeLinux);
  assert.equal(a.swapGb, 4, "swap capped at memory");
  assert.equal(a.memorySwapMb, 8 * 1024);
  assert.equal(a.memoryReservationMb, Math.floor(4 * 0.85 * 1024));
  const noSwap = clampCompute({ memGb: 4, swapGb: 2 }, { ...nativeLinux, swapLimit: false });
  assert.equal(noSwap.swapGb, 0);
  const def = clampCompute({ memGb: 4 }, nativeLinux);
  assert.equal(def.swapGb, 0);
  assert.equal(def.memorySwapMb, 4 * 1024, "no silent 2x swap");
});

test("/dev/shm sizing", () => {
  assert.equal(shmForMem(2), 512);
  assert.equal(shmForMem(4), 1024);
  assert.equal(shmForMem(16), 2048);
  assert.equal(shmForMem(8, 100000), 4096, "explicit request capped at 50% of memory");
  assert.equal(shmForMem(16, 100000), 4096);
  assert.ok(shmForMem(2) <= 2 * 1024 * 0.5);
});

test("immutable hash changes only with immutable fields", () => {
  const base = immutableSpec({ image: "winkit-vm:abc", shmMb: 1024, gpuBackend: "cpu", gpuArgs: [] });
  const same = immutableSpec({ image: "winkit-vm:abc", shmMb: 1024, gpuBackend: "cpu", gpuArgs: [] });
  assert.equal(immutableHash(base), immutableHash(same));
  assert.notEqual(immutableHash(base), immutableHash(immutableSpec({ image: "winkit-vm:abc", shmMb: 2048, gpuBackend: "cpu" })));
  assert.notEqual(immutableHash(base), immutableHash(immutableSpec({ image: "winkit-vm:abc", shmMb: 1024, gpuBackend: "nvidia", gpuArgs: ["--gpus", "all"] })));
  assert.notEqual(immutableHash(base), immutableHash(immutableSpec({ image: "winkit-vm:def", shmMb: 1024, gpuBackend: "cpu" })));
});

test("lifecycle plan: create, start, hot-update, recreate", () => {
  const desired = { immutableHash: "h1", image: "img", cpus: 4, memMb: 4096, swapMb: 0 };
  assert.equal(lifecyclePlan({ exists: false }, desired).action, "create");
  assert.equal(lifecyclePlan({ exists: true, running: true, immutableHash: "h1", cpus: 4, memMb: 4096, swapMb: 0 }, desired).action, "none");
  assert.equal(lifecyclePlan({ exists: true, running: false, immutableHash: "h1", cpus: 4, memMb: 4096, swapMb: 0 }, desired).action, "start");
  assert.equal(lifecyclePlan({ exists: true, running: true, immutableHash: "h1", cpus: 2, memMb: 4096, swapMb: 0 }, desired).action, "hot-update");
  assert.equal(lifecyclePlan({ exists: true, running: false, immutableHash: "h1", cpus: 2, memMb: 2048, swapMb: 0 }, desired).action, "update-and-start");
  assert.equal(lifecyclePlan({ exists: true, running: true, immutableHash: "old", cpus: 4, memMb: 4096 }, desired).action, "recreate");
  assert.equal(lifecyclePlan({ exists: true, running: true, immutableHash: "", cpus: 4, memMb: 4096 }, desired).action, "recreate", "legacy unlabeled container");
});

test("hotUpdate retries with relaxed memory-swap on older engines", async () => {
  const calls = [];
  const runner = async (_cmd, args) => {
    calls.push(args.join(" "));
    if (calls.length === 1) return { ok: false, err: "Cannot update container: Memory limit should be smaller than memory swap" };
    return { ok: true, err: "" };
  };
  const r = await hotUpdate("winkit-vm-default", { cpus: 2, memGb: 4, memoryReservationMb: 3481, memorySwapMb: 4096 }, { runner });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.match(calls[1], /--memory-swap -1/);
});

test("GPU tiers", () => {
  assert.equal(planGpu({ platform: "linux", nvidia: true }, {}).backend, "nvidia");
  assert.deepEqual(planGpu({ platform: "linux", nvidia: true }, {}).args.slice(0, 2), ["--gpus", "all"]);
  const dri = planGpu({ platform: "linux", dri: "/dev/dri", kfd: true, renderGids: [992] }, {});
  assert.equal(dri.backend, "dri");
  assert.ok(dri.args.includes("/dev/kfd"));
  assert.ok(dri.args.includes("992"));
  assert.equal(planGpu({ platform: "linux", wsl: true, nvidia: true }, {}).backend, "wsl-nvidia");
  assert.equal(planGpu({ platform: "linux", wsl: true, dxg: true, wslLib: true }, {}).backend, "wsl-d3d12");
  assert.equal(planGpu({ platform: "darwin", sidecarUrl: "http://127.0.0.1:11434/v1" }, {}).backend, "metal-sidecar");
  assert.equal(planGpu({ platform: "darwin" }, {}).backend, "cpu");
  assert.equal(planGpu({ platform: "linux", nvidia: true }, { gpuMode: "off" }).backend, "cpu");
  assert.equal(planGpu({ platform: "linux" }, { gpuMode: "nvidia", gpuStrict: true }).backend, "error");
  const fb = planGpu({ platform: "linux" }, { gpuMode: "nvidia" });
  assert.equal(fb.backend, "cpu");
  assert.equal(fb.env.LIBGL_ALWAYS_SOFTWARE, "1");
});

test("GPU device selection has no literal quotes; fallback recomputes a CPU spec", () => {
  const multi = planGpu({ platform: "linux", nvidia: true }, { gpuDeviceIds: ["0", "1"] });
  assert.deepEqual(multi.args.slice(0, 2), ["--gpus", "device=0,1"]);
  assert.ok(!multi.args.join(" ").includes('"'), "docker must receive device=0,1 without shell quotes");
  const fallback = daemon.fallbackToCpu(multi, "no driver");
  assert.deepEqual(fallback.gpu, { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" } });
  assert.deepEqual(fallback.gpuFallback, { requested: "nvidia", backend: "cpu", reason: "no driver" });
  const gpuHash = immutableHash(immutableSpec({ image: "img", shmMb: 1024, gpuBackend: multi.backend, gpuArgs: multi.args }));
  const cpuHash = immutableHash(immutableSpec({ image: "img", shmMb: 1024, gpuBackend: fallback.gpu.backend, gpuArgs: fallback.gpu.args }));
  assert.notEqual(gpuHash, cpuHash, "the immutable hash follows the fallback");
});

test("GPU fallback records persist and are read back", () => {
  const dir = tmp("winkit-gpu-fb-");
  assert.equal(daemon.readGpuFallback(dir), null);
  const record = { requested: "nvidia", backend: "cpu", reason: "no driver" };
  fs.writeFileSync(path.join(dir, "gpu-fallback.json"), JSON.stringify(record));
  assert.deepEqual(daemon.readGpuFallback(dir), record);
});

test("computeDiffMode is clean for a recorded GPU fallback", () => {
  const caps = {
    platform: "linux", wsl: false, hostCores: 8, hostMemGb: 16, engineNcpu: 8, engineMemGb: 16, vmBacked: false, swapLimit: true,
    cpuReserve: 2, ramReserveGb: 4, safeCpus: 6, safeMemGb: 12, maxCpus: 8, maxMemGb: 16,
    gpu: { nvidia: true, dri: false, kfd: false, dxg: false, sidecarUrl: "", planned: "nvidia" },
  };
  const s = { ...settings.COMPUTE_DEFAULTS, auto: false, cpus: 4, memGb: 4, gpuMode: "nvidia" };
  const applied = { cpus: 4, memGb: 4, swapGb: 0, shmMb: 1024, gpuBackend: "cpu", immutableHash: "h", gpuFallback: { requested: "nvidia", backend: "cpu", reason: "no driver" } };
  assert.equal(settings.computeDiffMode(s, applied, caps), "clean");
  assert.equal(settings.computeDiffMode(s, { ...applied, gpuFallback: null }, caps), "recreate-required");
});

test("idle sweeper policy", () => {  const m = 60000;
  assert.equal(idleAction({ state: "running", idleMs: 14 * m, runActive: false }), null);
  assert.equal(idleAction({ state: "running", idleMs: 15 * m, runActive: false }), "pause");
  assert.equal(idleAction({ state: "running", idleMs: 90 * m, runActive: true }), null);
  assert.equal(idleAction({ state: "paused", idleMs: 59 * m, runActive: false }), null);
  assert.equal(idleAction({ state: "paused", idleMs: 60 * m, runActive: false }), "stop");
  assert.equal(idleAction({ state: "off", idleMs: 90 * m, runActive: false }), null);
});

test("thermal governor hysteresis", () => {
  const g = new ThermalGovernor();
  assert.equal(g.sample(true, 8), null);
  assert.equal(g.sample(true, 8), null);
  const down = g.sample(true, 8);
  assert.equal(down.direction, "down");
  assert.equal(down.cpus, 6);
  for (let i = 0; i < 5; i++) assert.equal(g.sample(false, 8), null);
  const up = g.sample(false, 8);
  assert.equal(up.direction, "up");
  assert.equal(up.cpus, 8);
});

test("KeyedMutex returns 409 on concurrent lifecycle operations", async () => {
  const m = new KeyedMutex();
  let release;
  const first = m.run("a", () => new Promise((r) => (release = r)));
  await assert.rejects(m.run("a", async () => 1), (e) => e.status === 409);
  assert.equal(await m.run("b", async () => 2), 2);
  release(1);
  assert.equal(await first, 1);
  assert.equal(await m.run("a", async () => 3), 3);
});

test("hardening args and seccomp profile", () => {
  const args = hardeningArgs({ seccompFile: "/x/seccomp.json" }).join(" ");
  for (const flag of ["--cap-drop=ALL", "no-new-privileges:true", "--read-only", "--pids-limit=512", "nofile=4096:8192", "--user 1000:1000", "seccomp=/x/seccomp.json"]) assert.ok(args.includes(flag), flag);
  const names = seccompProfile().syscalls[0].names;
  for (const sc of ["ptrace", "bpf", "userfaultfd", "mount", "unshare", "setns", "kexec_load", "keyctl"]) assert.ok(names.includes(sc), sc);
});

test("DES and VNC password file", () => {
  assert.equal(daemon.desEncryptBlock(Buffer.from("133457799BBCDFF1", "hex"), Buffer.from("0123456789ABCDEF", "hex")).toString("hex"), "85e813540f0ab405");
  const f = vncPasswordFile("password");
  assert.equal(f.length, 8);
  assert.equal(vncPasswordFile("password").toString("hex"), f.toString("hex"));
  assert.notEqual(vncPasswordFile("different").toString("hex"), f.toString("hex"));
});

test("generated Dockerfile keeps every && line as a continuation", () => {
  const text = daemon.dockerfileText();
  assert.equal(typeof text, "string");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith("&&")) continue;
    assert.ok(i > 0 && lines[i - 1].endsWith("\\"), "orphan && on line " + (i + 1) + ": " + lines[i]);
  }
  const merged =
    "RUN git config --system --add safe.directory '*' \\\n" +
    "  && git config --system url.http://127.0.0.1:8787/github/.insteadOf https://github.com/ \\\n" +
    "  && git config --system http.http://127.0.0.1:8787/.extraHeader \"x-winkit-git: 1\"";
  assert.ok(text.includes(merged), "git configuration is a single RUN instruction");
});

test("exportVmContext materializes the VM image context with a stable content hash", () => {
  const dir = tmp("winkit-vm-ctx-");
  const image = exportVmContext(dir);
  assert.match(image, /^winkit-vm:[0-9a-f]{10}$/);
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    "Dockerfile", "authority.cjs", "browser-fast.cjs", "browser-mcp.cjs", "computer-mcp.cjs", "connectors-mcp.cjs", "contexts-mcp.cjs", "entrypoint.sh",
    "fast-tools.cjs", "library-mcp.cjs", "models-mcp.cjs", "plugins-mcp.cjs", "pretool-hook.cjs", "scene.cjs", "secret-bridge.cjs", "verified.cjs", "winkit_daemon.py",
  ]);
  assert.match(fs.readFileSync(path.join(dir, "Dockerfile"), "utf8"), /^FROM debian:bookworm-slim/);
  assert.equal(exportVmContext(dir), image, "same sources produce the same hash");
});

test("prebuiltImageRef maps the content hash to the GHCR winkit-desktop tag", () => {
  assert.equal(VM_IMAGE_REPO, "ghcr.io/yaegerbomb42/winkit-desktop");
  assert.equal(prebuiltImageRef("winkit-vm:0123456789"), "ghcr.io/yaegerbomb42/winkit-desktop:0123456789");
});
