// One-click local runtime: OS matrix (Windows/macOS/Linux mocked), caps,
// egress allowlist, snapshot/resume, Ollama progress events, daemon status
// payload and persistent-container restart policy. No Docker/Ollama/GPU.
import { tmp, daemon } from "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  clampRuntimeCaps,
  detectOsHost,
  RUNTIME_OS,
  runtimeEgress,
  runtimeMatrix,
  runtimePill,
  buildRuntimeSnapshot,
  validateRuntimeSnapshot,
  DEFAULT_EGRESS_ALLOWLIST,
} from "../shared/runtime-matrix.mjs";
import { parsePullProgress, ensureOllama } from "../scripts/lib/helper.mjs";
import { runtimeStatus, snapshotRuntime, resumeRuntime, readRuntimeSnapshot, readOperatorToken } from "../scripts/lib/runtime.mjs";

/* ───────────────────────── OS matrix ───────────────────────── */

test("OS detect covers macOS, Linux and Windows (unsupported named honestly)", () => {
  assert.equal(detectOsHost({ platform: "darwin", arch: "arm64" }).os, "macos");
  assert.equal(detectOsHost({ platform: "linux", arch: "x64" }).os, "linux");
  assert.equal(detectOsHost({ platform: "win32", arch: "x64" }).os, "windows");
  const odd = detectOsHost({ platform: "aix", arch: "ppc" });
  assert.equal(odd.os, "unsupported");
  assert.equal(odd.supported, false);
  assert.deepEqual(Object.values(RUNTIME_OS).sort(), ["linux", "macos", "windows"]);
});

test("macOS fallback: Docker > Podman > native runner, with recovery on down engine", () => {
  const docker = runtimeMatrix({ platform: "darwin", arch: "arm64", hasDocker: true, dockerUp: true, hasColima: true });
  assert.equal(docker.ok, true);
  assert.equal(docker.selected.id, "docker");
  assert.equal(docker.selected.kind, "container");
  assert.equal(docker.selected.ready, true);

  const down = runtimeMatrix({ platform: "darwin", hasDocker: true, dockerUp: false });
  assert.equal(down.selected.id, "docker");
  assert.equal(down.selected.ready, false);
  assert.match(down.candidates[0].recovery, /colima start/);

  const podman = runtimeMatrix({ platform: "darwin", hasDocker: false, hasPodman: true, podmanUp: true });
  assert.equal(podman.selected.id, "podman");

  const none = runtimeMatrix({ platform: "darwin", hasDocker: false, hasPodman: false, hasAgentCli: true });
  assert.equal(none.ok, true);
  assert.equal(none.selected.kind, "native");
  assert.match(none.warnings.join(" "), /No container runtime/);
  assert.match(none.candidates.find((c) => c.id === "docker").recovery, /Docker Desktop/);
});

test("Linux fallback: Docker, then Podman, then native runner", () => {
  assert.equal(runtimeMatrix({ platform: "linux", hasDocker: true, dockerUp: true }).selected.id, "docker");
  assert.equal(runtimeMatrix({ platform: "linux", hasDocker: false, hasPodman: true, podmanUp: true }).selected.id, "podman");
  const none = runtimeMatrix({ platform: "linux", hasDocker: false, hasPodman: false, hasAgentCli: false });
  assert.equal(none.selected.id, "native");
  assert.equal(none.ok, true, "native runner is still a usable fallback");
  // VM disabled explicitly selects native runner and says so.
  const noVm = runtimeMatrix({ platform: "linux", hasDocker: true, dockerUp: true, vm: false });
  assert.equal(noVm.selected.id, "native");
  assert.match(noVm.warnings.join(" "), /--no-vm/);
});

test("Windows fallback: WSL2 is required; WSL2+Docker > WSL2 handoff; missing WSL names the fix", () => {
  const missing = runtimeMatrix({ platform: "win32", hasWsl: false, hasDocker: true, vm: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.selected, null);
  assert.equal(missing.errors[0].code, "WSL2_MISSING");
  assert.match(missing.errors[0].recovery, /wsl --install -d Ubuntu/);

  const ready = runtimeMatrix({ platform: "win32", hasWsl: true, hasDocker: true, dockerUp: true });
  assert.equal(ready.ok, true);
  assert.equal(ready.selected.id, "wsl2");
  assert.equal(ready.selected.kind, "wsl2");

  const handoff = runtimeMatrix({ platform: "win32", hasWsl: true, hasDocker: false, vm: true });
  assert.equal(handoff.ok, true);
  assert.equal(handoff.selected.id, "native-win");
  assert.match(handoff.warnings.join(" "), /No container runtime/);
});

test("unsupported platform errors with recovery, never fake success", () => {
  const m = runtimeMatrix({ platform: "aix", vm: true });
  assert.equal(m.ok, false);
  assert.equal(m.errors[0].code, "UNSUPPORTED_OS");
  assert.ok(m.errors[0].recovery.length > 0);
});

/* ───────────────────────── resource caps + egress ───────────────────────── */

test("resource caps clamp CPU/RAM/disk to safe host ceilings with notes", () => {
  const caps = clampRuntimeCaps({ requested: { cpus: 16, memGb: 64, diskGb: 500 }, host: { platform: "linux", cores: 8, memGb: 16, diskFreeGb: 100 } });
  assert.ok(caps.cpus <= 8 && caps.cpus > 0);
  assert.ok(caps.memGb < 16);
  assert.ok(caps.diskGb <= 60);
  assert.ok(caps.notes.some((n) => /cpus requested 16 clamped/.test(n)));
  const small = clampRuntimeCaps({ requested: {}, host: { platform: "darwin", cores: 4, memGb: 8, diskFreeGb: 30 } });
  assert.ok(small.cpus >= 1 && small.memGb >= 1 && small.diskGb >= 5);
});

test("egress allowlist defaults, parses and rejects bad hosts", () => {
  const cfg = runtimeEgress({});
  assert.equal(cfg.policy, "allowlist");
  assert.deepEqual(cfg.allowlist, [...DEFAULT_EGRESS_ALLOWLIST]);
  assert.match(cfg.workspaceVm, /recorded in \/runtime\/status/);
  const custom = runtimeEgress({ WINKIT_RUNTIME_EGRESS: "allowlist", WINKIT_RUNTIME_EGRESS_ALLOWLIST: "github.com, *.example.com" });
  assert.deepEqual(custom.allowlist, ["github.com", "*.example.com"]);
  assert.equal(runtimeEgress({ WINKIT_RUNTIME_EGRESS: "none" }).allowlist.length, 0);
  assert.throws(() => runtimeEgress({ WINKIT_RUNTIME_EGRESS_ALLOWLIST: "bad host!" }), /invalid egress allowlist host/);
  assert.throws(() => runtimeEgress({ WINKIT_RUNTIME_EGRESS: "nope" }), /none\|allowlist\|web\|open/);
});

/* ───────────────────────── snapshot + pill ───────────────────────── */

test("runtime snapshot validates shape and rejects junk", () => {
  const snap = buildRuntimeSnapshot({ workspaceId: "default", model: "qwen3:8b", vm: { id: "medium", cpus: 4, memGb: 4, diskGb: 20 }, compute: { cpus: 4, memGb: 4, diskGb: 20 } });
  assert.equal(validateRuntimeSnapshot(snap).ok, true);
  assert.equal(snap.format, "winkit-runtime-snapshot");
  assert.equal(snap.version, 1);
  assert.equal(validateRuntimeSnapshot({ ...snap, workspaceId: "../evil" }).ok, false);
  assert.equal(validateRuntimeSnapshot({ ...snap, model: "bad model!" }).ok, false);
  assert.equal(validateRuntimeSnapshot({ ...snap, version: 99 }).ok, false);
  assert.equal(validateRuntimeSnapshot(null).ok, false);
});

test("UI pill maps offline / blocked / setup / ready honestly", () => {
  assert.equal(runtimePill({ daemonUp: false }).state, "offline");
  const blocked = runtimePill({ daemonUp: true, error: "Docker missing", runtime: { errors: [{ recovery: "Install Docker" }] } });
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.recovery, "Install Docker");
  assert.equal(runtimePill({ daemonUp: true, vm: "off", ollamaOnline: false }).state, "setup");
  assert.equal(runtimePill({ daemonUp: true, vm: "running", ollamaOnline: true, modelPulled: false }).state, "setup");
  assert.equal(runtimePill({ daemonUp: true, vm: "off", ollamaOnline: true, modelPulled: true }).state, "setup");
  const ready = runtimePill({ daemonUp: true, vm: "running", ollamaOnline: true, modelPulled: true });
  assert.equal(ready.state, "ready");
  assert.equal(ready.recovery, null);
});

/* ───────────────────────── Ollama progress events ───────────────────────── */

test("parsePullProgress reads Ollama NDJSON progress lines", () => {
  const events = parsePullProgress('{"status":"pulling manifest"}\n{"status":"downloading","digest":"sha256:abc","total":100,"completed":25}\nnoise\n');
  assert.equal(events.length, 2);
  assert.equal(events[1].pct, 25);
  assert.equal(events[1].digest, "sha256:abc");
});

test("ensureOllama emits detect/download/extract/serve/pull/ready progress events", async () => {
  const prefix = tmp("winkit-runtime-events-");
  const seen = [];
  let up = false;
  const exec = (cmd, args) => {
    if (cmd === "ollama") return { ok: false, stdout: "", stderr: "not found" };
    if (cmd === "curl") { fs.writeFileSync(args[args.indexOf("-o") + 1], "archive"); return { ok: true, stdout: "" }; }
    if (cmd === "tar") {
      const bin = path.join(prefix, "ollama", "bin", "ollama");
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.writeFileSync(bin, "#!/bin/sh\n");
      return { ok: true, stdout: "" };
    }
    if (args[0] === "pull") return { ok: true, stdout: '{"status":"downloading","total":100,"completed":50}\n' };
    return { ok: true, stdout: "" };
  };
  const spawn = () => { up = true; return { pid: 424243, unref() {} }; };
  const fetchFn = async () => { if (!up) throw new Error("down"); return { ok: true, json: async () => ({ models: [] }) }; };
  await ensureOllama({
    prefix, model: "qwen3:8b", platform: "linux", arch: "x64",
    onEvent: (ev) => seen.push(ev),
    deps: { exec, spawn, fetch: fetchFn, pollMs: 1, quiet: true },
  });
  const phases = seen.map((e) => e.phase);
  for (const p of ["detect", "download", "extract", "serve", "pull", "ready"]) assert.ok(phases.includes(p), `missing ${p}: ${phases.join(",")}`);
  assert.ok(seen.some((e) => e.phase === "pull" && e.pct === 50), "pull progress forwarded");
  assert.ok(seen.every((e) => e.type === "ollama" && typeof e.at === "number"));
});

/* ───────────────────────── runtime status / snapshot / resume ───────────────────────── */

test("runtimeStatus builds the UI pill payload with injected probes (ready + offline)", async () => {
  const prefix = tmp("winkit-runtime-status-");
  const tools = { hasDocker: true, dockerUp: true, hasColima: true, hasPodman: false, hasWsl: false, hasAgentCli: true };
  const fetchOk = async (url, opts) => {
    if (String(url).endsWith("/health")) return { ok: true, json: async () => ({ ok: true, version: "0.3.0", mode: "vm" }) };
    if (String(url).endsWith("/state")) {
      assert.equal(opts.headers.authorization, "Bearer tok");
      return { ok: true, json: async () => ({ vm: "running", workspaceId: "default" }) };
    }
    if (String(url).endsWith("/api/tags")) return { ok: true, json: async () => ({ models: [{ name: "qwen3:8b" }] }) };
    return { ok: false, json: async () => null };
  };
  const status = await runtimeStatus({
    prefix, daemonUrl: "http://127.0.0.1:7777", token: "tok", fetchFn: fetchOk,
    platform: "darwin", arch: "arm64", tools, probeTools: true, host: { platform: "darwin", arch: "arm64", cores: 10, ramGb: 32, diskFreeGb: 200, gpu: null },
    helperState: { model: "qwen3:8b", ollamaHost: "http://127.0.0.1:11434", vm: { cpus: 4, memGb: 4, diskGb: 20 } },
    snapshot: buildRuntimeSnapshot({ workspaceId: "default", model: "qwen3:8b", vm: { cpus: 4, memGb: 4, diskGb: 20 } }),
  });
  assert.equal(status.pill.state, "ready");
  assert.equal(typeof status.t, "number");
  assert.equal(status.os.os, "macos");
  assert.equal(status.runtime.selected.id, "docker");
  assert.equal(status.ollama.modelPulled, true);
  assert.equal(status.vm.state, "running");
  assert.ok(status.caps.cpus >= 1 && status.caps.memGb >= 1);
  assert.equal(status.egress.policy, "allowlist");
  assert.equal(status.snapshot.workspaceId, "default");

  const offline = await runtimeStatus({
    prefix, daemonUrl: "http://127.0.0.1:7777", fetchFn: async () => { throw new Error("ECONNREFUSED"); },
    platform: "linux", arch: "x64", tools: { hasDocker: false, hasPodman: false, hasWsl: false },
    probeTools: true, helperState: null, snapshot: null,
    host: { platform: "linux", arch: "x64", cores: 4, ramGb: 8, diskFreeGb: 50, gpu: null },
  });
  assert.equal(offline.pill.state, "offline");
  assert.equal(offline.ollama.online, false);
  assert.ok(offline.recovery.length > 0);
});

test("snapshot -> resume restarts model + VM via daemon /vm/start with saved caps; no token in snapshot", async () => {
  const prefix = tmp("winkit-runtime-resume-");
  fs.writeFileSync(path.join(prefix, "token"), "operator-secret-token\n", { mode: 0o600 });
  fs.writeFileSync(path.join(prefix, "helper.json"), JSON.stringify({
    format: "winkit-helper", version: 1, installedAt: "2026-12-20T00:00:00Z",
    model: "qwen3:8b", ollamaHost: "http://127.0.0.1:11434",
    hardware: { platform: "linux", arch: "x64", cores: 8, ramGb: 16 },
    vm: { id: "medium", cpus: 4, memGb: 4, diskGb: 20 },
  }));
  assert.equal(readOperatorToken(prefix), "operator-secret-token");
  const snap = await snapshotRuntime({ prefix });
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.model, "qwen3:8b");
  assert.equal(snap.snapshot.compute.cpus, 4);
  assert.ok(!JSON.stringify(snap.snapshot).includes("operator-secret-token"));
  assert.equal(readRuntimeSnapshot(prefix).workspaceId, "default");

  let seenBody = null;
  let seenAuth = null;
  const events = [];
  const fetchFn = async (url, opts) => {
    assert.ok(String(url).endsWith("/vm/start"));
    seenAuth = opts.headers.authorization;
    seenBody = JSON.parse(opts.body);
    return { ok: true, text: async () => '{"type":"log","line":"starting"}\n{"type":"ready","action":"created"}\n' };
  };
  const r = await resumeRuntime({
    prefix, fetchFn, platform: "linux", arch: "x64",
    ensureOllama: async ({ onEvent, model }) => {
      onEvent?.({ type: "ollama", phase: "pull", model, pct: 100 });
      return { steps: [{ id: "model", status: "ok" }] };
    },
    onEvent: (ev) => events.push(ev),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seenAuth, "Bearer operator-secret-token");
  assert.deepEqual(seenBody.compute, { auto: false, cpus: 4, memGb: 4, diskGb: 20 });
  assert.equal(seenBody.workspaceId, "default");
  assert.ok(events.some((e) => e.phase === "done" && e.ok === true));
  assert.ok(events.some((e) => e.type === "ollama" && e.phase === "pull"));

  // Honest failure: daemon error surfaces with recovery, no fake success.
  const bad = await resumeRuntime({
    prefix, platform: "linux", arch: "x64",
    ensureOllama: async () => ({ steps: [] }),
    fetchFn: async () => ({ ok: true, text: async () => '{"type":"error","message":"docker engine down"}\n' }),
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /VM step failed/);
  assert.match(bad.recovery, /Start Docker\/Podman/);

  const none = await resumeRuntime({ prefix: tmp("winkit-runtime-empty-"), fetchFn: async () => { throw new Error("unused"); } });
  assert.equal(none.code, "NO_SNAPSHOT");
});

/* ───────────────────────── daemon integration ───────────────────────── */

test("daemon createArgs adds --restart unless-stopped only when WINKIT_VM_PERSIST=1", () => {
  const w = { id: "default", name: "winkit-vm-default", work: "/tmp/work", homeDir: "/tmp/home", runDir: "/tmp/run", proxyTransport: "unix" };
  const applied = { cpus: 4, memGb: 4, memoryReservationMb: 1024, swapGb: 4, shmMb: 256 };
  const gpu = { args: [], env: {}, backend: "cpu" };
  const prev = process.env.WINKIT_VM_PERSIST;
  try {
    delete process.env.WINKIT_VM_PERSIST;
    assert.ok(!daemon.createArgs(w, applied, gpu, "hash").includes("--restart"));
    process.env.WINKIT_VM_PERSIST = "1";
    const args = daemon.createArgs(w, applied, gpu, "hash");
    const i = args.indexOf("--restart");
    assert.ok(i > 0);
    assert.equal(args[i + 1], "unless-stopped");
  } finally {
    if (prev === undefined) delete process.env.WINKIT_VM_PERSIST; else process.env.WINKIT_VM_PERSIST = prev;
  }
});

test("daemon runtimeStatusPayload serves the pill payload and snapshot files stay private", async () => {
  const home = process.env.WINKIT_HOME;
  fs.writeFileSync(path.join(home, "helper.json"), JSON.stringify({
    format: "winkit-helper", version: 1, installedAt: "2026-12-20T00:00:00Z",
    model: "qwen3:8b", ollamaHost: "http://127.0.0.1:11434",
    hardware: { platform: "linux", arch: "x64", cores: 8, ramGb: 16, diskFreeGb: 100 },
    vm: { id: "medium", cpus: 4, memGb: 4, diskGb: 20 },
  }));
  const w = { id: "default", vm: "running", busy: null, applied: null };
  const fetchFn = async (url) => {
    if (String(url).endsWith("/api/tags")) return { ok: true, json: async () => ({ models: [{ name: "qwen3:8b" }] }) };
    throw new Error("unexpected");
  };
  const payload = await daemon.runtimeStatusPayload({
    w, env: { WINKIT_HOST_PLATFORM: "linux" }, fetchFn,
    probe: { hasDocker: true, dockerUp: true, hasPodman: false, hasWsl: false, hasAgentCli: true, snapshot: null },
  });
  assert.equal(payload.ok, true);
  assert.equal(payload.pill.state, "ready");
  assert.equal(payload.ollama.modelPulled, true);
  assert.equal(payload.runtime.selected.id, "docker");
  assert.equal(payload.os.os, "linux");

  const snap = buildRuntimeSnapshot({ workspaceId: "default", model: "qwen3:8b", compute: { cpus: 4, memGb: 4, diskGb: 20 } });
  const file = daemon.writeRuntimeSnapshotFile(home, snap);
  assert.equal(daemon.readRuntimeSnapshotFile(home).model, "qwen3:8b");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "snapshot file is private");
});
