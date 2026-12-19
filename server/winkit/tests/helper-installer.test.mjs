// P0 helper installer: hardware parsing fixtures (mac/linux/win), model
// recommendation matrix, pairing token flow, dry-run purity, uninstall.
// Everything runs on injected seams — no real Ollama, VM, or network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseMeminfo, parseLscpu, parseNvidiaSmi, parseDfK, parseMacDisplays, parseWindowsCim, detectHardware } from "../scripts/lib/hardware.mjs";
import { HELPER_OLLAMA_CATALOG as OLLAMA_CATALOG, recommendModel, recommendVmSize } from "../shared/ollama-catalog.mjs"; // union seam: helper subset
import { parseHelperArgs, planHelper, pairingDeepLink, ollamaInstallCommand, runHelper, runUninstall } from "../scripts/helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpPrefix = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-helper-"));

/* ── hardware fixtures ── */

test("linux fixtures: meminfo, lscpu, nvidia-smi, df", () => {
  assert.equal(parseMeminfo("MemTotal:       32768000 kB\nMemFree: 1 kB\n"), 31.3);
  assert.deepEqual(parseLscpu("Architecture: x86_64\nCPU(s): 16\nModel name: AMD Ryzen 9 7950X\n"), { cpuModel: "AMD Ryzen 9 7950X", cpuCores: 16 });
  assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 4070, 12282\n"), [{ name: "NVIDIA GeForce RTX 4070", vramGb: 12 }]);
  assert.equal(parseDfK("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 500000000 100000000 400000000 20% /\n"), 381.5);
  assert.equal(parseMeminfo("garbage"), 0);
  assert.deepEqual(parseNvidiaSmi(""), []);
});

test("mac fixtures: Apple silicon unified + discrete VRAM", () => {
  const apple = `Graphics/Displays:\n\n    Apple M3 Pro:\n\n      Chipset Model: Apple M3 Pro\n      Type: GPU\n      Metal Support: Metal 3\n`;
  assert.deepEqual(parseMacDisplays(apple), [{ name: "Apple M3 Pro", vramGb: 0 }]);
  const intel = `    Radeon Pro 5500M:\n      Chipset Model: Radeon Pro 5500M\n      VRAM (Total): 8 GB\n`;
  assert.deepEqual(parseMacDisplays(intel), [{ name: "Radeon Pro 5500M", vramGb: 8 }]);
});

test("windows fixture: CIM JSON incl. saturated AdapterRAM floor flag", () => {
  const parsed = parseWindowsCim(JSON.stringify({
    cpuModel: "Intel(R) Core(TM) i7-13700K", cpuCores: 24, ramBytes: 34359738368,
    gpus: [{ name: "NVIDIA GeForce RTX 4090", adapterRamBytes: 4293918720 }],
    diskFreeBytes: 536870912000,
  }));
  assert.equal(parsed.ramGb, 32);
  assert.equal(parsed.cpuCores, 24);
  assert.equal(parsed.gpus[0].vramIsFloor, true);
  assert.equal(parsed.diskFreeGb, 500);
  assert.equal(parseWindowsCim("not json"), null);
});

test("detectHardware composes per-platform probes (injected)", () => {
  const mac = detectHardware({
    platform: "darwin", arch: "arm64", cpuCount: 12, totalMemBytes: 36 * 1024 ** 3, homeDir: "/Users/x",
    exec: (cmd, args) => ({
      ok: true,
      stdout: cmd === "sysctl" && args[1].includes("brand") ? "Apple M3 Pro\n"
        : cmd === "sysctl" && args[1].includes("memsize") ? String(36 * 1024 ** 3)
        : cmd === "sysctl" ? "12"
        : cmd === "system_profiler" ? "Chipset Model: Apple M3 Pro\n"
        : "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3 1000000000 1 500000000 1% /\n",
    }),
  });
  assert.equal(mac.unifiedMemory, true);
  assert.equal(mac.ramGb, 36);
  assert.equal(mac.vramGb, 0);
  assert.ok(mac.diskFreeGb > 400);
});

/* ── recommendation matrix ── */

test("recommendation matrix by RAM / VRAM / disk", () => {
  const cases = [
    [{ ramGb: 8, diskFreeGb: 100 }, "qwen2.5-coder:3b"],
    [{ ramGb: 16, diskFreeGb: 100 }, "qwen2.5-coder:7b"],
    [{ ramGb: 24, diskFreeGb: 100 }, "qwen2.5-coder:14b"],
    [{ ramGb: 32, unifiedMemory: true, diskFreeGb: 200 }, "qwen2.5-coder:32b"],
    [{ ramGb: 64, diskFreeGb: 500 }, "llama3.3:70b"],
    [{ ramGb: 16, vramGb: 24, diskFreeGb: 200 }, "qwen2.5-coder:32b"], // GPU budget wins
    [{ ramGb: 16, vramGb: 8, diskFreeGb: 200 }, "qwen2.5-coder:7b"],
    [{ ramGb: 64, diskFreeGb: 12 }, "qwen2.5-coder:7b"], // disk constrains
  ];
  for (const [hw, id] of cases) {
    const rec = recommendModel(hw);
    assert.equal(rec.model.id, id, `${JSON.stringify(hw)} -> ${rec.model.id}, want ${id}`);
    assert.equal(rec.fits, true);
  }
  const tiny = recommendModel({ ramGb: 4, diskFreeGb: 100 });
  assert.equal(tiny.fits, false);
  assert.match(tiny.warnings.join(" "), /below the 6GB floor/);
  const unknown = recommendModel({});
  assert.equal(unknown.model.id, "qwen2.5-coder:3b");
  assert.match(unknown.warnings.join(" "), /could not be detected/);
});

test("VM size is constrained by host RAM/CPU/disk", () => {
  assert.equal(recommendVmSize({ ramGb: 16, cpuCores: 8, diskFreeGb: 200 }).preset.id, "medium");
  assert.equal(recommendVmSize({ ramGb: 64, cpuCores: 16, diskFreeGb: 500 }).preset.id, "large");
  assert.equal(recommendVmSize({ ramGb: 8, cpuCores: 4, diskFreeGb: 60 }).preset.id, "small");
  assert.equal(recommendVmSize({ ramGb: 8, cpuCores: 4, diskFreeGb: 30 }).preset.fits, false);
});

test("install.ps1 RAM thresholds cannot drift from the shared catalog", () => {
  const ps1 = fs.readFileSync(path.join(ROOT, "scripts/install.ps1"), "utf8");
  const entries = [...ps1.matchAll(/MinRamGb = (\d+);\s+Model = '([^']+)'/g)].map((m) => ({ min: Number(m[1]), id: m[2] }));
  assert.ok(entries.length >= 5);
  for (const e of entries) {
    const model = OLLAMA_CATALOG.find((m) => m.id === e.id);
    assert.ok(model, `${e.id} missing from shared catalog`);
    assert.equal(model.minRamGb, e.min, `${e.id} threshold drifted`);
  }
});

/* ── planning / fail-closed ── */

test("planHelper: ollama states and fail-closed installers", () => {
  const hw = { cpuModel: "x", cpuCores: 8, ramGb: 16, gpus: [], diskFreeGb: 100 };
  const online = planHelper({ platform: "linux", hardware: hw, ollama: { binary: true, online: true, models: ["qwen2.5-coder:7b"] } });
  assert.equal(online.ok, true);
  assert.equal(online.steps.find((s) => s.id === "pull").status, "skip"); // idempotent
  const macNoBrew = planHelper({ platform: "darwin", hardware: hw, ollama: { binary: false, online: false, models: [] }, hasBrew: false });
  assert.equal(macNoBrew.ok, false);
  assert.match(macNoBrew.steps.find((s) => s.id === "ollama").detail, /ollama\.com\/download\/mac/);
  const win = planHelper({ platform: "win32", hardware: hw, ollama: { binary: false, online: false, models: [] }, hasWinget: true });
  assert.equal(win.ok, true);
  assert.equal(win.steps.find((s) => s.id === "vm").status, "skip");
  assert.equal(ollamaInstallCommand("linux").cmd, "sh");
  assert.equal(ollamaInstallCommand("darwin", {}), null);
});

test("parseHelperArgs rejects bad model/prefix/urls", () => {
  assert.throws(() => parseHelperArgs(["--model", "x; rm -rf /"]), /plain Ollama model id/);
  assert.throws(() => parseHelperArgs(["--prefix", "/"]), /filesystem root/);
  assert.throws(() => parseHelperArgs(["--web-url", "ftp://x"]), /http\(s\) URL/);
  assert.throws(() => parseHelperArgs(["--nope"]), /unknown option/);
});

/* ── pairing token flow + full run on seams ── */

test("pairingDeepLink extracts code, rejects junk", () => {
  assert.equal(pairingDeepLink("http://127.0.0.1:3000/", "http://localhost:3000/#pair=abc12345XYZ_-"), "http://127.0.0.1:3000/#pair=abc12345XYZ_-");
  assert.equal(pairingDeepLink("http://x", "#pair=short"), null);
  assert.equal(pairingDeepLink("http://x", ""), null);
});

test("runHelper end-to-end on seams: pull, install, VM, auto-pair open", async () => {
  const prefix = tmpPrefix();
  fs.mkdirSync(path.join(prefix, "logs"), { recursive: true });
  fs.writeFileSync(path.join(prefix, "token"), "operator-token-fixture\n", { mode: 0o600 });
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args].join(" ")); return { ok: true, status: 0, stdout: "", stderr: "" }; };
  let opened = null;
  const r = await runHelper(
    { prefix, model: null, vm: true, open: true, dryRun: false, check: false, json: true, skipOllamaInstall: false },
    {
      platform: "linux", exec, log: () => {}, sleep: async () => {},
      hardware: { platform: "linux", cpuModel: "Fixture CPU", cpuCores: 8, ramGb: 16, gpus: [], vramGb: 0, unifiedMemory: false, diskFreeGb: 200 },
      ollama: { binary: true, online: true, models: [] },
      installWinkit: async () => ({ code: 0 }),
      startVm: async () => ({ action: "created" }),
      requestPairCode: async () => {
        fs.appendFileSync(path.join(prefix, "logs", "daemon.log"), "pairing code, valid 2 min:\n  http://localhost:3000/#pair=fixturecode123\n");
      },
      openBrowser: (url) => { opened = url; },
    },
  );
  assert.equal(r.code, 0, JSON.stringify(r.result));
  assert.ok(calls.some((c) => c === "ollama pull qwen2.5-coder:7b"), calls.join(";"));
  assert.equal(opened, "http://127.0.0.1:3000/#pair=fixturecode123");
  const state = JSON.parse(fs.readFileSync(path.join(prefix, "helper.json"), "utf8"));
  assert.equal(state.model, "qwen2.5-coder:7b");
  assert.ok(!JSON.stringify(state).includes("operator-token"), "state must never hold secrets");
  fs.rmSync(prefix, { recursive: true, force: true });
});

test("runHelper failure stops at the failed step and names it", async () => {
  const prefix = tmpPrefix();
  const r = await runHelper(
    { prefix, model: null, vm: true, open: false, dryRun: false, check: false, json: true, skipOllamaInstall: false },
    {
      platform: "linux", log: () => {}, sleep: async () => {},
      exec: () => ({ ok: false, status: 1, stdout: "", stderr: "boom" }),
      hardware: { cpuModel: "x", cpuCores: 8, ramGb: 16, gpus: [], diskFreeGb: 200 },
      ollama: { binary: true, online: true, models: [] },
    },
  );
  assert.equal(r.code, 1);
  assert.equal(r.result.failedStep, "pull");
  fs.rmSync(prefix, { recursive: true, force: true });
});

test("dry-run changes nothing (no exec mutations, no files)", async () => {
  const prefix = path.join(tmpPrefix(), ".winkit");
  const execCalls = [];
  const r = await runHelper(
    { prefix, model: null, vm: true, open: true, dryRun: true, check: false, json: true, skipOllamaInstall: false },
    {
      platform: "linux", log: () => {},
      exec: (cmd, args) => { execCalls.push(cmd); return { ok: true, status: 0, stdout: "", stderr: "" }; },
      hardware: { cpuModel: "x", cpuCores: 8, ramGb: 16, gpus: [], diskFreeGb: 200 },
      ollama: { binary: false, online: false, models: [] },
      hasBrew: false, hasWinget: false,
    },
  );
  assert.equal(r.code, 0);
  assert.equal(fs.existsSync(prefix), false);
  assert.ok(!execCalls.includes("ollama"), `dry-run exec'd: ${execCalls}`);
});

/* ── uninstall ── */

test("uninstall keeps data by default, purge removes all, refuses strangers", async () => {
  const prefix = tmpPrefix();
  for (const rel of ["bin/winkit", "logs/daemon.log", "service/daemon.pid", "vault.enc", "workspaces/w1/notes.txt"]) {
    fs.mkdirSync(path.dirname(path.join(prefix, rel)), { recursive: true });
    fs.writeFileSync(path.join(prefix, rel), "x");
  }
  fs.writeFileSync(path.join(prefix, "install.json"), "{}");
  fs.writeFileSync(path.join(prefix, "helper.json"), "{}");
  const stopped = [];
  const r = await runUninstall({ prefix, purge: false, dryRun: false, json: true },
    { log: () => {}, stopServices: async () => stopped.push(1) });
  assert.equal(r.code, 0);
  assert.equal(stopped.length, 1);
  assert.equal(fs.existsSync(path.join(prefix, "bin")), false);
  assert.equal(fs.existsSync(path.join(prefix, "vault.enc")), true, "data kept");
  assert.equal(fs.existsSync(path.join(prefix, "workspaces/w1/notes.txt")), true);

  // idempotent second run
  assert.equal((await runUninstall({ prefix, purge: false, dryRun: false, json: true }, { log: () => {}, stopServices: async () => {} })).code, 0);

  // purge refuses an unrecognized prefix
  const stranger = tmpPrefix();
  fs.writeFileSync(path.join(stranger, "important.txt"), "x");
  await assert.rejects(() => runUninstall({ prefix: stranger, purge: true, dryRun: false, json: true }, { log: () => {} }), /does not look like a Winkit prefix/);
  assert.equal(fs.existsSync(path.join(stranger, "important.txt")), true);

  // purge on a recognized prefix removes everything; dry-run removes nothing
  fs.writeFileSync(path.join(prefix, "helper.json"), "{}");
  await runUninstall({ prefix, purge: true, dryRun: true, json: true }, { log: () => {} });
  assert.equal(fs.existsSync(prefix), true);
  await runUninstall({ prefix, purge: true, dryRun: false, json: true }, { log: () => {}, stopServices: async () => {} });
  assert.equal(fs.existsSync(prefix), false);
  fs.rmSync(stranger, { recursive: true, force: true });
});

/* ── entrypoints ── */

test("install.sh --helper --dry-run routes to helper and changes nothing", () => {
  const home = tmpPrefix();
  const r = spawnSync("bash", [path.join(ROOT, "scripts/install.sh"), "--helper", "--dry-run"], {
    encoding: "utf8", env: { ...process.env, HOME: home }, timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Winkit helper \(dry run/);
  assert.match(r.stdout, /ollama pull/);
  assert.deepEqual(fs.readdirSync(home), []);
  fs.rmSync(home, { recursive: true, force: true });
});

test("no forbidden terms in helper files", () => {
  const files = ["scripts/helper.mjs", "scripts/lib/hardware.mjs", "shared/ollama-catalog.mjs", "scripts/install.sh", "scripts/install.ps1"];
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.doesNotMatch(text, /swarmconnect|swarmagents/i, f);
  }
});

/* ── Persistent Mode continuity prerequisites (helper support only) ── */
import { launchdPlist, systemdUnit, serviceUnitPath, installKeepAlive, removeKeepAlive } from "../scripts/lib/service-unit.mjs";

test("keep-alive units: launchd + systemd restart the installed launcher", () => {
  const plist = launchdPlist({ prefix: "/Users/x/.winkit" });
  assert.match(plist, /com\.winkit\.daemon/);
  assert.match(plist, /RunAtLoad/);
  assert.match(plist, /\/Users\/x\/\.winkit\/bin\/winkit/);
  const unit = systemdUnit({ prefix: "/home/x/.winkit" });
  assert.match(unit, /WantedBy=default\.target/);
  assert.match(unit, /ExecStart=.*\/home\/x\/\.winkit\/bin\/winkit start/);
  assert.equal(serviceUnitPath("win32", "/home/x"), null);
  assert.match(serviceUnitPath("linux", "/home/x"), /\.config\/systemd\/user\/winkit\.service$/);
});

test("keep-alive install/remove on seams is idempotent; uninstall removes unit", async () => {
  const home = tmpPrefix();
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args].join(" ")); return { ok: true, status: 0, stdout: "", stderr: "" }; };
  const r = installKeepAlive({ prefix: path.join(home, ".winkit") }, { platform: "linux", homeDir: home, exec });
  assert.equal(fs.existsSync(r.unitPath), true);
  installKeepAlive({ prefix: path.join(home, ".winkit") }, { platform: "linux", homeDir: home, exec }); // again: fine
  assert.ok(calls.some((c) => c.includes("enable --now winkit.service")));
  const removed = removeKeepAlive({ platform: "linux", homeDir: home, exec });
  assert.equal(removed.removed, r.unitPath);
  assert.equal(fs.existsSync(r.unitPath), false);
  assert.equal(removeKeepAlive({ platform: "linux", homeDir: home, exec }).removed, null);
  assert.throws(() => installKeepAlive({ prefix: "/x" }, { platform: "win32", homeDir: home, exec }), /WSL2/);
  fs.rmSync(home, { recursive: true, force: true });
});

test("planHelper --keep-alive step; helper dry-run shows it", () => {
  const hw = { cpuModel: "x", cpuCores: 8, ramGb: 16, gpus: [], diskFreeGb: 100 };
  const plan = planHelper({ platform: "linux", hardware: hw, ollama: { binary: true, online: true, models: [] }, keepAlive: true });
  assert.equal(plan.steps.find((s) => s.id === "keep-alive").status, "plan");
  assert.equal(parseHelperArgs(["--keep-alive"]).keepAlive, true);
});
