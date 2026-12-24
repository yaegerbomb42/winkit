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
import { MODEL_CATALOG, recommendSetup } from "../shared/hardware.mjs";
import { parseHelperArgs, planHelper, pairingDeepLink, ollamaInstallCommand, runHelper, runUninstall, DEFAULT_WEB_URL } from "../scripts/helper.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// macOS os.tmpdir() is under /var/folders, which validatePrefix refuses (see tests/helpers.mjs).
const tmpPrefix = () => fs.mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "winkit-helper-"));

/* Hardware parsing, tier recommendation, detectHardware and ensureOllama are
 * covered by helper-installer-focus.test.mjs against the one implementation
 * (shared/hardware.mjs + scripts/lib/helper.mjs). This file covers the
 * helper orchestration: plan, pairing, dry-run purity, uninstall. */

test("install.ps1 RAM thresholds cannot drift from the shared catalog", () => {
  const ps1 = fs.readFileSync(path.join(ROOT, "scripts/install.ps1"), "utf8");
  const entries = [...ps1.matchAll(/MinRamGb = (\d+);\s+Model = '([^']+)'/g)].map((m) => ({ min: Number(m[1]), id: m[2] }));
  assert.equal(entries.length, MODEL_CATALOG.length);
  for (const e of entries) {
    const model = MODEL_CATALOG.find((m) => m.id === e.id);
    assert.ok(model, `${e.id} missing from shared catalog`);
    assert.equal(model.minRamGb, e.min, `${e.id} threshold drifted`);
  }
});

/* ── planning / fail-closed ── */

test("planHelper: ollama states and fail-closed installers", () => {
  const hw = { platform: "linux", arch: "x64", cpuModel: "x", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 100 };
  const online = planHelper({ platform: "linux", hardware: hw, ollama: { binary: true, online: true, models: ["qwen3:8b"] } });
  assert.equal(online.ok, true);
  assert.equal(online.model.id, "qwen3:8b"); // shared/hardware tier for 16 GB
  assert.equal(online.steps.find((s) => s.id === "pull").status, "skip"); // idempotent
  assert.match(online.steps.find((s) => s.id === "pair").detail, /winkit\.live\/#pair=/);
  // macOS/Linux install Ollama user-locally: no Homebrew requirement anymore
  const macFresh = planHelper({ platform: "darwin", hardware: hw, ollama: { binary: false, online: false, models: [] } });
  assert.equal(macFresh.ok, true);
  assert.match(macFresh.steps.find((s) => s.id === "ollama").detail, /user-locally/);
  const win = planHelper({ platform: "win32", hardware: hw, ollama: { binary: false, online: false, models: [] }, hasWinget: true });
  assert.equal(win.ok, true);
  assert.equal(win.steps.find((s) => s.id === "vm").status, "skip");
  const winNoWinget = planHelper({ platform: "win32", hardware: hw, ollama: { binary: false, online: false, models: [] }, hasWinget: false });
  assert.equal(winNoWinget.ok, false);
  assert.equal(ollamaInstallCommand("linux"), null); // user-local path instead
  assert.equal(ollamaInstallCommand("darwin", {}), null);
  assert.equal(ollamaInstallCommand("win32", { hasWinget: true }).cmd, "winget");
  // preflight: missing Docker is named before any download
  const noDocker = planHelper({ platform: "linux", hardware: hw, ollama: { binary: true, online: true, models: [] }, hasDocker: false });
  assert.match(noDocker.steps.find((s) => s.id === "vm-prereq").detail, /--no-vm/);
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
      hardware: { platform: "linux", arch: "x64", cpuModel: "Fixture CPU", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 200 },
      ollama: { binary: true, online: true, models: [] },
      ensureOllama: async ({ model }) => { calls.push(`ensureOllama ${model}`); return { steps: [{ id: "model", status: "ok", detail: `${model} pulled` }], installedByHelper: false, pulledByHelper: true }; },
      installWinkit: async () => ({ code: 0 }),
      startVm: async () => ({ action: "created" }),
      requestPairCode: async () => {
        fs.appendFileSync(path.join(prefix, "logs", "daemon.log"), "pairing code, valid 2 min:\n  http://localhost:3000/#pair=fixturecode123\n");
      },
      openBrowser: (url) => { opened = url; },
    },
  );
  assert.equal(r.code, 0, JSON.stringify(r.result));
  assert.ok(calls.some((c) => c === "ensureOllama qwen3:8b"), calls.join(";"));
  assert.equal(opened, `${DEFAULT_WEB_URL}/#pair=fixturecode123`);
  const state = JSON.parse(fs.readFileSync(path.join(prefix, "helper.json"), "utf8"));
  assert.equal(state.model, "qwen3:8b");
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
      hardware: { platform: "linux", arch: "x64", cpuModel: "x", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 200 },
      ollama: { binary: true, online: true, models: [] },
      ensureOllama: async () => { throw new Error("pulling qwen3:8b failed: boom"); },
    },
  );
  assert.equal(r.code, 1);
  assert.equal(r.result.failedStep, "ollama");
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
      hardware: { platform: "linux", arch: "x64", cpuModel: "x", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 200 },
      ollama: { binary: false, online: false, models: [] },
      hasWinget: false,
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
  const files = ["scripts/helper.mjs", "scripts/lib/helper.mjs", "shared/hardware.mjs", "shared/free-providers.mjs", "scripts/install.sh", "scripts/install.ps1"];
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
  const hw = { platform: "linux", arch: "x64", cpuModel: "x", cores: 8, ramGb: 16, gpu: null, diskFreeGb: 100 };
  const plan = planHelper({ platform: "linux", hardware: hw, ollama: { binary: true, online: true, models: [] }, keepAlive: true });
  assert.equal(plan.steps.find((s) => s.id === "keep-alive").status, "plan");
  assert.equal(parseHelperArgs(["--keep-alive"]).keepAlive, true);
});
