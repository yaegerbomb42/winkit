// Helper installer (focus plan lane 1): hardware tiers, model catalog,
// VM sizing, Ollama ensure, daemon VM start, install integration and
// uninstall — all with mock hardware/probes. No Ollama, GPU or Docker is
// present in CI; nothing here touches the network or a real prefix.
//
// Run with: node --test tests/helper-installer.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MODEL_CATALOG,
  fitVmSize,
  parseLspciGpu,
  parseMeminfoGb,
  parseNvidiaSmi,
  parseSystemProfilerDisplays,
  recommendModel,
  recommendSetup,
} from "../shared/hardware.mjs";
import { detectHardware, ensureOllama, ollamaDownload, startVmViaDaemon } from "../scripts/lib/helper.mjs";
import * as install from "../scripts/install.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// macOS os.tmpdir() is under /var/folders, which validatePrefix refuses (see tests/helpers.mjs).
const tmp = (label) => fs.mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), label));
const hw = (over = {}) => ({ platform: "linux", arch: "x64", cores: 8, ramGb: 16, diskFreeGb: 200, gpu: null, ...over });

/* ───────────────────────── model tiers ───────────────────────── */

test("model tier follows RAM: 16 GB -> 8B class, 32 GB+ -> 32B class", () => {
  const cases = [[8, "llama3.2:3b"], [12, "qwen3:4b"], [16, "qwen3:8b"], [24, "qwen3:14b"], [32, "qwen3:32b"], [64, "qwen3:32b"]];
  for (const [ramGb, id] of cases) assert.equal(recommendModel(hw({ ramGb })).model.id, id, `${ramGb} GB`);
  for (const m of MODEL_CATALOG) assert.ok(m.downloadGb > 0 && m.runtimeGb >= m.downloadGb, m.id);
});

test("below-minimum RAM and low disk warn honestly instead of promising", () => {
  const low = recommendModel(hw({ ramGb: 4 }));
  assert.equal(low.model.id, "llama3.2:3b");
  assert.match(low.warnings.join(" "), /below the 8 GB recommended minimum/);
  const disk = recommendModel(hw({ ramGb: 16, diskFreeGb: 6 }));
  assert.match(disk.warnings.join(" "), /disk free/);
});

test("discrete VRAM can raise the tier; small VRAM warns about CPU spill", () => {
  const raised = recommendModel(hw({ ramGb: 16, gpu: { vendor: "nvidia", model: "RTX 4090", vramGb: 24, unified: false } }));
  assert.equal(raised.model.id, "qwen3:32b");
  assert.equal(raised.basis, "vram");
  const spill = recommendModel(hw({ ramGb: 32, gpu: { vendor: "nvidia", model: "RTX 4060", vramGb: 8, unified: false } }));
  assert.equal(spill.model.id, "qwen3:32b");
  assert.match(spill.warnings.join(" "), /part of it will run on CPU/);
  const unified = recommendModel(hw({ platform: "darwin", arch: "arm64", ramGb: 32, gpu: { vendor: "apple", model: "Apple M3", vramGb: 32, unified: true } }));
  assert.equal(unified.basis, "ram", "unified memory is RAM, not a VRAM bonus");
});

/* ───────────────────────── VM sizing ───────────────────────── */

test("VM auto-size reserves OS + model memory; requested sizes scale down", () => {
  // 16 GB, 8B model resident ~6.2 GB, Linux OS reserve 3 -> budget 6.5 GB.
  const setup = recommendSetup(hw({ ramGb: 16 }));
  assert.equal(setup.vm.id, "medium");
  assert.equal(setup.vm.memGb, 4);
  // Model on GPU frees RAM for a large VM.
  const gpuSetup = recommendSetup(hw({ ramGb: 32, gpu: { vendor: "nvidia", model: "RTX 4090", vramGb: 24, unified: false } }));
  assert.equal(gpuSetup.vm.id, "large");
  // Requested large on a small machine is scaled, never honored blindly.
  const scaled = fitVmSize(hw({ ramGb: 8, cores: 4 }), { requested: "large", model: MODEL_CATALOG[0] });
  assert.equal(scaled.size.scaled, true);
  assert.ok(scaled.size.memGb <= 2.5 && scaled.size.cpus <= 2);
  assert.equal(recommendSetup(hw(), { vmSize: "none" }).vm, null);
  const custom = recommendSetup(hw({ ramGb: 64 }), { modelId: "qwen3:8b" });
  assert.equal(custom.model.id, "qwen3:8b");
  assert.equal(custom.modelBasis, "custom");
});

/* ───────────────────────── probe parsers ───────────────────────── */

test("probe parsers handle real-shaped fixtures", () => {
  assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 4070, 12282\n"), { vendor: "nvidia", model: "NVIDIA GeForce RTX 4070", vramGb: 12, unified: false });
  assert.equal(parseNvidiaSmi(""), null);
  const mac = parseSystemProfilerDisplays(JSON.stringify({ SPDisplaysDataType: [{ sppci_model: "Apple M3 Pro", sppci_vendor: "sppci_vendor_Apple" }] }));
  assert.deepEqual(mac, { vendor: "apple", model: "Apple M3 Pro", vramGb: 0, unified: true });
  const macAmd = parseSystemProfilerDisplays(JSON.stringify({ SPDisplaysDataType: [{ sppci_model: "AMD Radeon Pro 5500M", spdisplays_vram: "8 GB" }] }));
  assert.equal(macAmd.vendor, "amd");
  assert.equal(macAmd.vramGb, 8);
  assert.equal(parseLspciGpu("01:00.0 VGA compatible controller: NVIDIA Corporation GA104 [GeForce RTX 3070]").vendor, "nvidia");
  assert.equal(parseLspciGpu("00:02.0 Host bridge: Intel"), null);
  assert.equal(parseMeminfoGb("MemTotal:       16384000 kB\nMemFree: 1 kB"), 15.6);
});

test("detectHardware composes injected probes (Linux+NVIDIA, macOS unified)", () => {
  const linux = detectHardware({
    platform: "linux", arch: "x64", cpus: [{ model: "Ryzen" }, {}, {}, {}], totalMemBytes: 16 * 1024 ** 3, diskFreeGb: 100,
    readFile: () => "MemTotal: 16777216 kB",
    exec: (cmd) => cmd === "nvidia-smi" ? { ok: true, stdout: "NVIDIA RTX 4070, 12282" } : { ok: false, stdout: "" },
  });
  assert.equal(linux.ramGb, 16);
  assert.equal(linux.cores, 4);
  assert.equal(linux.gpu.vramGb, 12);
  const mac = detectHardware({
    platform: "darwin", arch: "arm64", cpus: Array(10).fill({ model: "Apple M3" }), totalMemBytes: 32 * 1024 ** 3, diskFreeGb: 300,
    exec: (cmd, args) => {
      if (cmd === "sysctl" && args[1] === "machdep.cpu.brand_string") return { ok: true, stdout: "Apple M3 Pro\n" };
      if (cmd === "sysctl") return { ok: true, stdout: String(32 * 1024 ** 3) };
      if (cmd === "system_profiler") return { ok: true, stdout: JSON.stringify({ SPDisplaysDataType: [{ sppci_model: "Apple M3 Pro", sppci_vendor: "sppci_vendor_Apple" }] }) };
      return { ok: false, stdout: "" };
    },
  });
  assert.equal(mac.gpu.unified, true);
  assert.equal(mac.gpu.vramGb, 32);
  assert.equal(mac.cpuModel, "Apple M3 Pro");
});

/* ───────────────────────── Ollama ensure ───────────────────────── */

const tagsFetch = (models) => async () => ({ ok: true, json: async () => ({ models: models.map((name) => ({ name })) }) });
const downFetch = async () => { throw new Error("ECONNREFUSED"); };

test("ensureOllama is idempotent when Ollama runs and the model is pulled", async () => {
  const prefix = tmp("winkit-helper-idem-");
  let execCalls = 0;
  const r = await ensureOllama({
    prefix, model: "qwen3:8b",
    deps: { fetch: tagsFetch(["qwen3:8b"]), exec: () => { execCalls++; return { ok: true, stdout: "" }; } },
  });
  assert.equal(execCalls, 0, "no download/pull when everything is present");
  assert.equal(r.steps.find((s) => s.id === "model").status, "skip");
  assert.equal(fs.existsSync(path.join(prefix, "ollama")), false);
});

test("ensureOllama downloads user-locally, starts serve, pulls the model", async () => {
  const prefix = tmp("winkit-helper-dl-");
  const calls = [];
  let up = false;
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "ollama") return { ok: false, stdout: "", stderr: "not found" };
    if (cmd === "curl") { fs.writeFileSync(args[args.indexOf("-o") + 1], "archive"); return { ok: true, stdout: "" }; }
    if (cmd === "tar") {
      const bin = path.join(prefix, "ollama", "bin", "ollama");
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.writeFileSync(bin, "#!/bin/sh\n");
      return { ok: true, stdout: "" };
    }
    if (args[0] === "pull") return { ok: true, stdout: "" };
    return { ok: true, stdout: "" };
  };
  const spawn = (bin, args) => { calls.push(["spawn", bin, ...args]); up = true; return { pid: 424242, unref() {} }; };
  const fetchFn = async () => { if (!up) throw new Error("down"); return { ok: true, json: async () => ({ models: [] }) }; };
  const r = await ensureOllama({ prefix, model: "qwen3:8b", platform: "linux", arch: "x64", deps: { exec, spawn, fetch: fetchFn, pollMs: 1, quiet: true } });
  assert.equal(r.installedByHelper, true);
  assert.equal(r.pulledByHelper, true);
  assert.ok(calls.some((c) => c[0] === "curl" && c.includes("https://ollama.com/download/ollama-linux-amd64.tar.zst")));
  assert.ok(calls.some((c) => c[0] === "tar" && c.includes("--zstd")), "linux archive extracts as tar.zst");
  assert.ok(calls.some((c) => c[0] === "spawn" && c[2] === "serve"));
  assert.ok(calls.some((c) => c.includes("pull") && c.includes("qwen3:8b")));
  const pid = JSON.parse(fs.readFileSync(path.join(prefix, "service", "ollama.pid"), "utf8"));
  assert.equal(pid.pid, 424242);
});

test("ensureOllama fails honestly: bad platform, failed pull", async () => {
  assert.equal(ollamaDownload("win32", "x64"), null);
  await assert.rejects(
    ensureOllama({ prefix: tmp("winkit-helper-win-"), model: "qwen3:8b", platform: "win32", arch: "x64", deps: { fetch: downFetch, exec: () => ({ ok: false, stdout: "", stderr: "" }) } }),
    /no user-local Ollama download.*--byo-key/,
  );
  await assert.rejects(
    ensureOllama({
      prefix: tmp("winkit-helper-pull-"), model: "qwen3:8b",
      deps: { fetch: tagsFetch([]), exec: () => ({ ok: false, stdout: "", stderr: "no space left on device" }) },
    }),
    /pulling qwen3:8b failed.*no space/,
  );
});

/* ───────────────────────── VM via daemon ───────────────────────── */

test("startVmViaDaemon: loopback-only, token never leaks, ndjson errors surface", async () => {
  const prefix = tmp("winkit-helper-vm-");
  const vm = { cpus: 4, memGb: 4, diskGb: 20, label: "Medium" };
  assert.match((await startVmViaDaemon({ prefix, daemonUrl: "https://example.com", vm, deps: { token: "t" } })).detail, /non-loopback/);
  assert.match((await startVmViaDaemon({ prefix, daemonUrl: "http://127.0.0.1:7777", vm })).detail, /no operator token/);
  let seenBody = null;
  const ok = await startVmViaDaemon({
    prefix, daemonUrl: "http://127.0.0.1:7777", vm,
    deps: { token: "secret-token", fetch: async (url, opts) => { seenBody = JSON.parse(opts.body); assert.equal(opts.headers.authorization, "Bearer secret-token"); return { ok: true, text: async () => '{"type":"log","line":"building"}\n{"type":"ready"}\n' }; } },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(seenBody.compute, { auto: false, cpus: 4, memGb: 4, diskGb: 20 });
  assert.doesNotMatch(ok.detail, /secret-token/);
  const err = await startVmViaDaemon({
    prefix, daemonUrl: "http://127.0.0.1:7777", vm,
    deps: { token: "t", fetch: async () => ({ ok: true, text: async () => '{"type":"error","message":"docker engine down"}\n' }) },
  });
  assert.equal(err.ok, false);
  assert.match(err.detail, /docker engine down/);
});

/* ───────────────────────── install integration ───────────────────────── */

test("install plan: helper on locally, off for runner and --byo-key", () => {
  const base = { platform: "linux", arch: "x64", nodeVersion: "22.0.0", hasGit: true, hasDocker: true, prefix: path.join(tmp("winkit-plan-"), "p"), hardware: hw() };
  const local = install.planInstall(base);
  assert.equal(local.config.helper.enabled, true);
  assert.equal(local.config.helper.model, "qwen3:8b");
  assert.equal(local.config.helper.vm.id, "medium");
  assert.equal(install.planInstall({ ...base, runner: true }).config.helper.enabled, false);
  assert.equal(install.planInstall({ ...base, ollama: false }).config.helper.enabled, false);
  assert.throws(() => install.parseArgs(["--model", "../evil"]), /--model/);
  assert.throws(() => install.parseArgs(["--vm-size", "huge"]), /--vm-size/);
  assert.equal(install.parseArgs(["--byo-key"]).ollama, false);
  assert.equal(install.parseArgs(["--no-vm"]).vmSize, "none");
});

test("runInstall wires helper state end-to-end and re-runs idempotently", async () => {
  const prefix = path.join(tmp("winkit-helper-install-"), "prefix");
  let ensureCalls = 0;
  const deps = {
    hasGit: true, hasDocker: false, hardware: hw(),
    ensureOllama: async ({ model }) => { ensureCalls++; return { steps: [{ id: "ollama", status: "ok", detail: "fake" }, { id: "model", status: ensureCalls > 1 ? "skip" : "ok", detail: model }], installedByHelper: true, pulledByHelper: ensureCalls === 1 }; },
    startServices: async () => ({ ok: true, summary: "daemon: up" }),
    openUrl: () => { throw new Error("must not open in tests"); },
  };
  const opts = { prefix, source: ROOT, web: false, skipDeps: true, skipBuild: true, json: true, open: false };
  const first = await install.runInstall(opts, deps);
  assert.equal(first.code, 0);
  const helper = JSON.parse(fs.readFileSync(path.join(prefix, "helper.json"), "utf8"));
  assert.equal(helper.format, "winkit-helper");
  assert.equal(helper.model, "qwen3:8b");
  assert.equal(helper.vm.id, "medium");
  assert.equal(helper.hardware.ramGb, 16);
  const cfg = JSON.parse(fs.readFileSync(path.join(prefix, "install.json"), "utf8"));
  assert.equal(cfg.helper.model, "qwen3:8b");
  assert.ok(first.result.steps.some((s) => s.id === "vm" && s.status === "warn"), "no Docker -> honest VM warning, not failure");
  const second = await install.runInstall(opts, deps);
  assert.equal(second.code, 0);
  assert.equal(ensureCalls, 2, "re-run re-checks (and the fake reports the model already present)");
});

test("runInstall records helper failure without losing the base install", async () => {
  const prefix = path.join(tmp("winkit-helper-fail-"), "prefix");
  const r = await install.runInstall(
    { prefix, source: ROOT, web: false, skipDeps: true, skipBuild: true, json: true, open: false },
    {
      hasGit: true, hasDocker: false, hardware: hw(),
      ensureOllama: async () => { throw new Error("downloading Ollama failed: offline"); },
      startServices: async () => ({ ok: true, summary: "daemon: up" }),
    },
  );
  assert.equal(r.code, 1, "helper failure fails the exit code");
  assert.match(r.result.helperError, /offline/);
  assert.ok(fs.existsSync(path.join(prefix, "install.json")), "base install still written");
  assert.match(JSON.parse(fs.readFileSync(path.join(prefix, "helper.json"), "utf8")).error, /offline/);
});

/* ───────────────────────── uninstall ───────────────────────── */

test("uninstall removes artifacts, keeps user data, purge needs --yes", async () => {
  const prefix = path.join(tmp("winkit-uninstall-"), "prefix");
  for (const d of ["app", "ollama", "bin", "logs", "service", "workspaces"]) fs.mkdirSync(path.join(prefix, d), { recursive: true });
  fs.writeFileSync(path.join(prefix, "install.json"), "{}");
  fs.writeFileSync(path.join(prefix, "helper.json"), "{}");
  fs.writeFileSync(path.join(prefix, "vault.enc"), "keep-me");
  const deps = { stopServices: async () => ({ ok: true }) };

  const dry = await install.runUninstall({ prefix, dryRun: true, json: true }, deps);
  assert.equal(dry.code, 0);
  assert.ok(fs.existsSync(path.join(prefix, "app")), "dry-run removes nothing");

  const refused = await install.runUninstall({ prefix, purge: true, json: true }, deps);
  assert.equal(refused.code, 2);
  assert.ok(fs.existsSync(path.join(prefix, "vault.enc")));

  const r = await install.runUninstall({ prefix, json: true }, deps);
  assert.equal(r.code, 0);
  for (const gone of ["app", "ollama", "bin", "logs", "service", "install.json", "helper.json"])
    assert.equal(fs.existsSync(path.join(prefix, gone)), false, gone);
  assert.equal(fs.readFileSync(path.join(prefix, "vault.enc"), "utf8"), "keep-me");
  assert.ok(fs.existsSync(path.join(prefix, "workspaces")));

  const again = await install.runUninstall({ prefix, json: true }, deps);
  assert.equal(again.code, 0, "second uninstall is a no-op success");
  assert.deepEqual(again.removed, []);
});
