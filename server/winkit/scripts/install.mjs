#!/usr/bin/env node
// One-command local install for Winkit (macOS / Linux).
//
//   curl -fsSL .../scripts/install.sh | bash
//   node scripts/install.mjs                 # from a checkout
//   node scripts/install.mjs --dry-run       # plan only, changes nothing
//   node scripts/install.mjs --runner        # headless runner (VPS): no VM
//
// Installs under ~/.winkit (override with --prefix or WINKIT_PREFIX):
//   app/      source checkout (skipped when installing from an existing checkout)
//   logs/     daemon + web logs
//   service/  pid files (never inside the daemon's own run/ dir)
//   bin/winkit  start/stop/status/logs/doctor launcher
// The daemon's WINKIT_HOME is the prefix itself, so an existing ~/.winkit
// (vault, goals, workspaces) is reused rather than shadowed.
//
// This script never reads or prints provider keys. The daemon owns the vault.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { INSTALL_FORMAT, INSTALL_VERSION, readInstallConfig, scrubEnv } from "./lib/install-config.mjs";
import { describeHardware, detectHardware, ensureOllama, startVmViaDaemon, writeHelperState } from "./lib/helper.mjs";
import { OLLAMA_DEFAULT_HOST, VM_SIZE_IDS, recommendSetup } from "../shared/hardware.mjs";
import { writeFileAtomicSync } from "./lib/atomic-write.mjs";
import { createClock, elapsed, roundMs } from "./lib/timing.mjs";

export { INSTALL_FORMAT, INSTALL_VERSION, readInstallConfig, scrubEnv };

export const MIN_NODE_MAJOR = 22;
export const DEFAULT_REPO = "https://github.com/yaegerbomb42/winkit";
export const DEFAULT_REF = "winkit-source";
export const DEFAULT_PORT = 7777;
export const DEFAULT_WEB_PORT = 3000;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

/* ───────────────────────── args ───────────────────────── */

export function parseArgs(argv = []) {
  const out = {
    prefix: process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"),
    repo: null,
    ref: null,
    source: null,
    runner: false,
    start: true,
    web: null, // null = default (web unless --runner); --web/--no-web pin it
    skipDeps: false,
    skipBuild: false,
    dryRun: false,
    json: false,
    force: false,
    help: false,
    ollama: null, // null = default (on for local installs, off for --runner)
    model: null,
    vmSize: "auto",
    uninstall: false,
    purge: false,
    yes: false,
    open: null, // null = open the pairing link when stdout is a TTY
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--prefix") out.prefix = val();
    else if (a === "--repo") out.repo = val();
    else if (a === "--ref") out.ref = val();
    else if (a === "--source") out.source = val();
    else if (a === "--runner") out.runner = true;
    else if (a === "--no-start") out.start = false;
    else if (a === "--web") out.web = true;
    else if (a === "--no-web") out.web = false;
    else if (a === "--skip-deps") out.skipDeps = true;
    else if (a === "--skip-build") out.skipBuild = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--json") out.json = true;
    else if (a === "--force") out.force = true;
    else if (a === "--ollama") out.ollama = true;
    else if (a === "--no-ollama" || a === "--byo-key") out.ollama = false;
    else if (a === "--model") out.model = val();
    else if (a === "--vm-size") out.vmSize = val();
    else if (a === "--no-vm") out.vmSize = "none";
    else if (a === "--uninstall") out.uninstall = true;
    else if (a === "--purge") out.purge = true;
    else if (a === "--yes") out.yes = true;
    else if (a === "--open") out.open = true;
    else if (a === "--no-open") out.open = false;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  out.prefix = path.resolve(out.prefix.replace(/^~(?=$|\/)/, os.homedir()));
  if (out.source) out.source = path.resolve(out.source.replace(/^~(?=$|\/)/, os.homedir()));
  const bad = validateInstallInputs(out);
  if (bad) throw new Error(bad);
  return out;
}

/* ───────────────────────── probes ───────────────────────── */

export function commandExists(cmd) {
  const r = spawnSync(cmd, ["--version"], { stdio: "ignore" });
  return r.status === 0;
}

export function isCheckout(dir) {
  try {
    return fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "public", "winkit.mjs")) && fs.existsSync(path.join(dir, "scripts", "local-service.mjs"));
  } catch {
    return false;
  }
}

function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/* ───────────────────────── input guards ───────────────────────── */

const SYSTEM_PREFIXES = ["/", "/bin", "/boot", "/dev", "/etc", "/lib", "/proc", "/root", "/sbin", "/sys", "/usr", "/var"];

/** Refuse prefixes that would chmod/delete somewhere catastrophic (home itself, system dirs). */
export function validatePrefix(prefix, home = os.homedir()) {
  const p = path.resolve(String(prefix || ""));
  if (!p || p === path.parse(p).root) return "--prefix must not be the filesystem root";
  if (p === path.resolve(home)) return "--prefix must not be your home directory itself (use ~/.winkit)";
  if (path.resolve(home).startsWith(p + path.sep)) return "--prefix must not be an ancestor of your home directory";
  const sysPrefix = SYSTEM_PREFIXES.find((s) => p === s || p.startsWith(s + "/"));
  if (sysPrefix) return `--prefix must not be inside ${sysPrefix}`;
  try {
    if (fs.lstatSync(p).isSymbolicLink()) return "--prefix must not be a symlink";
  } catch { /* does not exist yet: fine */ }
  return null;
}

/** Git option-injection / transport guards for --repo and --ref. */
export function validateRepoRef(repo, ref) {
  if (repo != null) {
    const r = String(repo);
    if (/^ext::/i.test(r) || r.includes("::")) return "--repo transport must not use git remote-helper syntax (ext:: etc.)";
    if (!r || r.startsWith("-") || /[\s\u0000-\u001f]/.test(r)) return "--repo must not start with '-' or contain whitespace";
  }
  if (ref != null) {
    const r = String(ref);
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(r) || r.includes("..") || r.endsWith("/") || r.endsWith(".lock") || r.includes("//"))
      return "--ref must be a plain branch/tag name (no leading '-', '..' or shell/git options)";
  }
  return null;
}

export function validateInstallInputs({ prefix, repo, ref, model, vmSize } = {}) {
  if (model != null && !/^[A-Za-z0-9][A-Za-z0-9._/-]*(:[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(String(model)))
    return "--model must be an Ollama model id like qwen3:8b";
  if (vmSize != null && vmSize !== "auto" && vmSize !== "none" && !VM_SIZE_IDS.includes(vmSize))
    return `--vm-size must be auto, ${VM_SIZE_IDS.join(", ")} or none`;
  return validatePrefix(prefix) || validateRepoRef(repo, ref);
}

/* ───────────────────────── planning ───────────────────────── */

/**
 * Pure install plan. Inputs are probes (platform, node version, tool presence,
 * paths) so tests can drive every branch without touching the machine.
 */
export function planInstall(input = {}) {
  const platform = input.platform || process.platform;
  const arch = input.arch || process.arch;
  const nodeVersion = input.nodeVersion || process.versions.node;
  const prefix = path.resolve(input.prefix || path.join(os.homedir(), ".winkit"));
  const repo = input.repo || DEFAULT_REPO;
  const ref = input.ref || DEFAULT_REF;
  const source = input.source ? path.resolve(input.source) : null;
  const dryRun = !!input.dryRun;
  // --runner is headless: no web build/start unless --web was explicit.
  const wantsWeb = input.web === true ? true : input.web === false ? false : !input.runner;
  const wantsStart = input.start !== false;
  const steps = [];
  const add = (id, status, label, detail, hint) => steps.push({ id, status, label, detail, ...(hint ? { hint } : {}) });

  const supported = platform === "darwin" || platform === "linux";
  add(
    "platform",
    supported ? "ok" : "fail",
    "platform",
    `${platform} ${arch}`,
    supported ? undefined : "Winkit installs on macOS and Linux. On Windows use WSL2 and run the Linux install inside it.",
  );

  const major = Number(String(nodeVersion).split(".")[0]);
  add(
    "node",
    major >= MIN_NODE_MAJOR ? "ok" : "fail",
    "node",
    major >= MIN_NODE_MAJOR ? `v${nodeVersion} (>= ${MIN_NODE_MAJOR})` : `v${nodeVersion} is too old (need >= ${MIN_NODE_MAJOR})`,
    major >= MIN_NODE_MAJOR ? undefined : "Install Node 22 or newer from https://nodejs.org and re-run.",
  );

  const useCheckout = source || isCheckout(REPO_ROOT);
  const sourceDir = source || (useCheckout ? REPO_ROOT : path.join(prefix, "app"));
  add(
    "source",
    source ? (isCheckout(source) ? "ok" : "fail") : useCheckout ? "ok" : "plan",
    "source",
    source ? sourceDir : useCheckout ? `${sourceDir} (existing checkout)` : `clone ${repo}#${ref} into ${sourceDir}`,
    source && !isCheckout(source) ? "--source must point at a Winkit checkout (package.json, public/winkit.mjs)." : undefined,
  );

  if (!useCheckout) {
    add("git", input.hasGit ? "ok" : "fail", "git", input.hasGit ? "git available" : "git is required to download Winkit", input.hasGit ? undefined : "Install git (or pass --source <checkout>) and re-run.");
  } else {
    add("git", "skip", "git", "not needed (installing from a local checkout)");
  }

  add(
    "docker",
    input.hasDocker ? "ok" : "warn",
    "docker",
    input.hasDocker ? "Docker found (optional)" : "Docker not found (optional)",
    input.hasDocker ? "The computer-use VM can use it; runner mode never needs it." : "Everything works without it. Docker Desktop / Colima is only needed for the computer-use VM; runner mode never needs it.",
  );

  // Helper lane: local Ollama model + sized VM. On by default for local
  // installs; --runner (VPS) never powers a model/VM unless --ollama is
  // explicit, and --byo-key/--no-ollama skips it entirely.
  const helperEnabled = input.ollama === true ? true : input.ollama === false ? false : !input.runner;
  const vmSize = input.runner && input.ollama !== true ? "none" : input.vmSize || "auto";
  let setup = null;
  if (helperEnabled) {
    if (input.hardware) {
      setup = recommendSetup(input.hardware, { vmSize, modelId: input.model || null });
      add("hardware", "ok", "hardware", describeHardware(setup.hardware));
      add("model", "plan", "model", `ensure Ollama at ${OLLAMA_DEFAULT_HOST} and pull ${setup.model.id}${setup.model.downloadGb ? ` (~${setup.model.downloadGb} GB download)` : ""} — ${setup.modelReason}`,
        setup.warnings.length ? setup.warnings.join(" ") : undefined);
      if (setup.vm) add("vm", input.hasDocker ? "plan" : "warn", "vm",
        `create VM ${setup.vm.label.toLowerCase()} (${setup.vm.cpus} vCPU / ${setup.vm.memGb} GB / ${setup.vm.diskGb} GB disk) via the daemon — ${setup.vmReason}`,
        input.hasDocker ? undefined : "Docker not found: the size is recorded and the VM is created on first open once Docker Desktop/Colima/OrbStack is installed.");
      else add("vm", "skip", "vm", setup.vmReason);
    } else {
      add("hardware", "plan", "hardware", "detect CPU/RAM/GPU and pick a local model + VM size (shared/hardware.mjs tiers)");
      add("model", "plan", "model", input.model ? `ensure Ollama and pull ${input.model}` : "ensure Ollama (user-local, no sudo) and pull the model your hardware tier recommends");
      add("vm", vmSize === "none" ? "skip" : "plan", "vm", vmSize === "none" ? "skipped (--no-vm)" : "create a hardware-sized VM via the daemon (needs Docker)");
    }
  } else {
    add("model", "skip", "model", input.runner ? "runner mode: no local model/VM on a VPS" : "skipped (--byo-key): bring your own provider key in the web app");
  }

  const inputProblem = validateInstallInputs({ prefix, repo: input.repo, ref: input.ref, model: input.model, vmSize: input.vmSize });
  if (inputProblem) add("inputs", "fail", "inputs", inputProblem, "Fix the option above and re-run; nothing was changed.");
  add("prefix", "plan", "prefix", `create ${prefix} (mode 0700) with logs/ and service/`);
  add(
    "deps",
    input.skipDeps || (input.depsInstalled && !input.force) ? "skip" : "plan",
    "deps",
    input.skipDeps ? "skipped (--skip-deps)" : input.depsInstalled && !input.force ? "already installed (node_modules present)" : `npm ci in ${sourceDir}`,
  );
  if (wantsWeb && !input.skipBuild) add("build", "plan", "build", `npm run build in ${sourceDir} (production web app)`);
  add("config", "plan", "config", `write ${path.join(prefix, "install.json")} (no secrets)`);
  add("launcher", "plan", "launcher", `write ${path.join(prefix, "bin", "winkit")}`);
  if (wantsStart) {
    add("start", "plan", "start", `start daemon on http://127.0.0.1:${input.port || DEFAULT_PORT}${input.runner ? " (runner mode)" : ""}${wantsWeb ? ` and web on http://127.0.0.1:${input.webPort || DEFAULT_WEB_PORT}` : ""}`);
  } else {
    add("start", "skip", "start", "skipped (--no-start)");
  }

  const ok = !steps.some((s) => s.status === "fail");
  return {
    ok,
    dryRun,
    steps,
    config: {
      prefix,
      sourceDir,
      repo,
      ref,
      port: Number(input.port || DEFAULT_PORT),
      webPort: Number(input.webPort || DEFAULT_WEB_PORT),
      runner: !!input.runner,
      web: wantsWeb,
      start: wantsStart,
      dataHome: prefix,
      helper: helperEnabled
        ? { enabled: true, ollamaHost: OLLAMA_DEFAULT_HOST, model: setup ? setup.model.id : input.model || null, vmSize, vm: setup ? setup.vm : null, hardware: setup ? setup.hardware : null }
        : { enabled: false },
    },
  };
}

function hasFail(plan) {
  return plan.steps.some((s) => s.status === "fail");
}

function printPlan(plan, json) {
  if (json) return;
  console.log(`\nWinkit local install${plan.dryRun ? " (dry run)" : ""}\n`);
  console.log(`  prefix  ${plan.config.prefix}`);
  console.log(`  source  ${plan.config.sourceDir}`);
  console.log(`  daemon  http://127.0.0.1:${plan.config.port}${plan.config.runner ? "  (runner mode)" : ""}`);
  if (plan.config.web) console.log(`  web     http://127.0.0.1:${plan.config.webPort}`);
  console.log("");
  const width = Math.max(...plan.steps.map((s) => s.label.length));
  for (const s of plan.steps) {
    const tag = s.status === "ok" ? "ok  " : s.status === "warn" ? "warn" : s.status === "fail" ? "FAIL" : s.status === "skip" ? "skip" : plan.dryRun ? "plan" : "do  ";
    console.log(`  [${tag}] ${s.label.padEnd(width)}  ${s.detail}`);
    if (s.hint) console.log(`         ${" ".repeat(width)}  → ${s.hint}`);
  }
  console.log("");
}

/* ───────────────────────── execution ───────────────────────── */

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts, env: scrubEnv(opts.env || process.env) });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error ? String(r.error.message) : null };
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function writePrivate(file, text) {
  writeFileAtomicSync(file, text, { mode: 0o600, dirMode: 0o700 });
}

/**
 * Pairing codes live ~2 minutes and are single-use, so a link scraped from an
 * old log is worse than none. Only consider bytes appended after `sinceOffset`
 * (captured before start); without an offset, require a fresh log mtime.
 */
export function pairingLinkFromLog(logFile, { sinceOffset = null, now = Date.now(), maxAgeMs = 110_000 } = {}) {
  try {
    const st = fs.lstatSync(logFile);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    let text;
    if (sinceOffset != null) {
      if (st.size <= sinceOffset) return null;
      const fd = fs.openSync(logFile, "r");
      try {
        const buf = Buffer.alloc(st.size - sinceOffset);
        fs.readSync(fd, buf, 0, buf.length, sinceOffset);
        text = buf.toString("utf8");
      } finally { fs.closeSync(fd); }
    } else {
      if (now - st.mtimeMs > maxAgeMs) return null;
      text = fs.readFileSync(logFile, "utf8");
    }
    const full = [...text.matchAll(/https?:\/\/[^\s"'<>]+#pair=[A-Za-z0-9._~-]+/g)];
    if (full.length) return full[full.length - 1][0];
    const fragment = [...text.matchAll(/#pair=[A-Za-z0-9._~-]+/g)];
    return fragment.length ? fragment[fragment.length - 1][0] : null;
  } catch {
    return null;
  }
}

function logSize(file) {
  try { const st = fs.lstatSync(file); return st.isFile() && !st.isSymbolicLink() ? st.size : 0; } catch { return 0; }
}

const normalizeRemote = (u) => String(u || "").trim().replace(/\/$/, "").replace(/\.git$/, "");

/**
 * Execute an install plan. Network/process steps are injectable (`exec`,
 * `startServices`) so tests can prove the dry-run path touches nothing.
 */
export async function runInstall(opts, deps = {}) {
  const dryRun = !!opts.dryRun;
  const json = !!opts.json;
  const hasGit = deps.hasGit ?? commandExists("git");
  const hasDocker = deps.hasDocker ?? commandExists("docker");
  const probeSource = opts.source || (isCheckout(REPO_ROOT) ? REPO_ROOT : path.join(opts.prefix, "app"));
  const depsInstalled = fs.existsSync(path.join(probeSource, "node_modules", "next"));
  const helperWanted = opts.ollama === true ? true : opts.ollama === false ? false : !opts.runner;
  const hardware = helperWanted ? deps.hardware || detectHardware({ diskDir: opts.prefix }) : null;
  const plan = planInstall({ ...opts, hasGit, hasDocker, depsInstalled, hardware });
  printPlan(plan, json);
  if (hasFail(plan)) {
    if (json) console.log(JSON.stringify({ ok: false, dryRun, steps: plan.steps, config: plan.config }, null, 2));
    return { code: 2, plan };
  }
  if (dryRun) {
    if (!json) console.log("No changes were made. Re-run without --dry-run to install.\n");
    else console.log(JSON.stringify({ ok: true, dryRun: true, steps: plan.steps, config: plan.config }, null, 2));
    return { code: 0, plan };
  }

  const prefix = plan.config.prefix;
  const exec = deps.exec || ((cmd, args, o) => run(cmd, args, json ? { stdio: "pipe" } : { stdio: "inherit", ...o }));
  const clock = deps.clock || createClock();
  // Wall time of the execution phase (the plan/dry-run path is not timed).
  const phaseStart = clock.now();
  const steps = [];
  // Every executed step carries its wall time in `ms` (null for skips
  // and plan steps). Tests inject deps.clock.
  const record = (id, status, detail, ms = null) => steps.push({ id, status, detail, ms });
  try {
    const prefixStart = clock.now();
    for (const dir of [prefix, path.join(prefix, "logs"), path.join(prefix, "service"), path.join(prefix, "bin")]) {
      try { if (fs.lstatSync(dir).isSymbolicLink()) throw new Error(`refusing symlinked install dir ${dir}`); } catch (e) { if (e.code !== "ENOENT") throw e; }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
    }
    record("prefix", "ok", prefix, roundMs(elapsed(prefixStart, clock)));

    const sourceDir = plan.config.sourceDir;
    // A managed clone is <prefix>/app; only it may be
    // fetched/checked out in place. An existing checkout elsewhere is never mutated.
    const managed = sourceDir === path.join(prefix, "app");
    const sourceStart = clock.now();
    if (managed && dirExists(path.join(sourceDir, ".git"))) {
      const remote = exec("git", ["-C", sourceDir, "remote", "get-url", "origin"]);
      if (!remote.ok || normalizeRemote(remote.stdout) !== normalizeRemote(plan.config.repo))
        throw new Error(`refusing to upgrade ${sourceDir}: its origin (${(remote.stdout || "").trim() || "unreadable"}) does not match ${plan.config.repo}`);
      const fetch = exec("git", ["-C", sourceDir, "fetch", "--depth", "1", "origin", plan.config.ref]);
      if (!fetch.ok) throw new Error(`git fetch failed: ${fetch.stderr || fetch.error || ""}`.trim());
      const checkout = exec("git", ["-C", sourceDir, "checkout", "-f", "FETCH_HEAD"]);
      if (!checkout.ok) throw new Error(`git checkout failed: ${checkout.stderr || checkout.error || ""}`.trim());
      if (!isCheckout(sourceDir)) throw new Error(`${sourceDir} is not a Winkit checkout after checkout of ${plan.config.ref} (package.json, public/winkit.mjs, scripts/local-service.mjs)`);
      record("source", "ok", `upgraded ${plan.config.repo}#${plan.config.ref}`, roundMs(elapsed(sourceStart, clock)));
    } else if (!isCheckout(sourceDir)) {
      if (!managed) throw new Error(`--source ${sourceDir} is not a Winkit checkout (package.json, public/winkit.mjs, scripts/local-service.mjs); fix --source or drop it`);
      fs.mkdirSync(path.dirname(sourceDir), { recursive: true, mode: 0o700 });
      if (fs.existsSync(sourceDir)) {
        const st = fs.lstatSync(sourceDir);
        const empty = st.isDirectory() && !st.isSymbolicLink() && fs.readdirSync(sourceDir).length === 0;
        if (!empty) throw new Error(`refusing to delete existing non-checkout ${sourceDir}; move it aside or pass --source`);
        fs.rmdirSync(sourceDir);
      }
      const clone = exec("git", ["clone", "--depth", "1", "--branch", plan.config.ref, "--", plan.config.repo, sourceDir]);
      if (!clone.ok) throw new Error(`git clone failed: ${clone.stderr || clone.error || ""}`.trim());
      if (!isCheckout(sourceDir)) throw new Error(`cloned ${plan.config.repo}#${plan.config.ref} but it is not a Winkit checkout (package.json, public/winkit.mjs, scripts/local-service.mjs)`);
      record("source", "ok", `checked out ${plan.config.repo}#${plan.config.ref}`, roundMs(elapsed(sourceStart, clock)));
    } else {
      record("source", "ok", sourceDir, roundMs(elapsed(sourceStart, clock)));
    }

    const depsStart = clock.now();
    if (!opts.skipDeps && (opts.force || !fs.existsSync(path.join(sourceDir, "node_modules", "next")))) {
      if (!commandExists("npm")) throw new Error("npm is required to install dependencies (npm ships with Node 22+; install Node 22+ from https://nodejs.org and re-run)");
      const npm = exec("npm", ["ci", "--no-audit", "--no-fund"], { cwd: sourceDir });
      if (!npm.ok) throw new Error(`npm ci failed: ${(npm.stderr || npm.stdout || npm.error || "").slice(-800)}`.trim());
      record("deps", "ok", "npm ci", roundMs(elapsed(depsStart, clock)));
    } else {
      record("deps", "skip", opts.skipDeps ? "--skip-deps" : "node_modules already present");
    }

    const buildStart = clock.now();
    if (plan.config.web && !opts.skipBuild) {
      const build = exec("npm", ["run", "build"], { cwd: sourceDir });
      if (!build.ok) throw new Error(`npm run build failed: ${(build.stderr || build.stdout || build.error || "").slice(-1200)}`.trim());
      record("build", "ok", "production web build", roundMs(elapsed(buildStart, clock)));
    } else {
      record("build", "skip", plan.config.web ? "--skip-build" : "--no-web");
    }

    const configStart = clock.now();
    const config = {
      format: INSTALL_FORMAT,
      version: INSTALL_VERSION,
      installedAt: new Date().toISOString(),
      prefix,
      sourceDir,
      repo: plan.config.repo,
      ref: plan.config.ref,
      runner: plan.config.runner,
      persist: !plan.config.runner,
      daemonUrl: `http://127.0.0.1:${plan.config.port}`,
      webUrl: plan.config.web ? `http://127.0.0.1:${plan.config.webPort}` : null,
      daemonPort: plan.config.port,
      webPort: plan.config.webPort,
      node: process.version,
    };
    writePrivate(path.join(prefix, "install.json"), JSON.stringify(config, null, 2) + "\n");
    record("config", "ok", path.join(prefix, "install.json"), roundMs(elapsed(configStart, clock)));

    const launcherStart = clock.now();
    const launcher = `#!/bin/sh\nset -eu\nexec node ${shellQuote(path.join(sourceDir, "scripts", "local-service.mjs"))} --prefix ${shellQuote(prefix)} "$@"\n`;
    writePrivate(path.join(prefix, "bin", "winkit"), launcher);
    fs.chmodSync(path.join(prefix, "bin", "winkit"), 0o755);
    record("launcher", "ok", path.join(prefix, "bin", "winkit"), roundMs(elapsed(launcherStart, clock)));

    // Helper lane: Ollama + model (before start, so first open is ready),
    // VM after the daemon is up. Failures are recorded, not fatal to the
    // base install — the user still gets a working daemon/web and an
    // honest next step — but they do fail the overall exit code.
    let helperState = null;
    let helperError = null;
    if (plan.config.helper.enabled) {
      const setup = recommendSetup(hardware, { vmSize: plan.config.helper.vmSize, modelId: opts.model || null });
      const modelStart = clock.now();
      try {
        const ensure = deps.ensureOllama || ensureOllama;
        const r = await ensure({ prefix, model: setup.model.id, host: OLLAMA_DEFAULT_HOST, gpuVendor: setup.hardware.gpu?.vendor || "", deps: { quiet: json } });
        for (const st of r.steps) record(st.id, st.status, st.detail, st.ms);
        helperState = {
          installedAt: new Date().toISOString(),
          hardware: setup.hardware,
          model: setup.model.id,
          modelLabel: setup.model.label,
          modelBasis: setup.modelBasis,
          ollamaHost: OLLAMA_DEFAULT_HOST,
          ollamaInstalledByHelper: !!r.installedByHelper,
          modelPulledByHelper: !!r.pulledByHelper,
          vm: setup.vm,
          vmReason: setup.vmReason,
          warnings: setup.warnings,
        };
      } catch (e) {
        helperError = String(e && e.message ? e.message : e);
        record("model", "fail", helperError, roundMs(elapsed(modelStart, clock)));
        helperState = { installedAt: new Date().toISOString(), hardware: setup.hardware, model: setup.model.id, ollamaHost: OLLAMA_DEFAULT_HOST, vm: setup.vm, error: helperError };
      }
      writeHelperState(prefix, helperState);
      config.helper = { enabled: true, model: helperState.model, ollamaHost: OLLAMA_DEFAULT_HOST, vm: helperState.vm, ...(helperError ? { error: helperError } : {}) };
      writePrivate(path.join(prefix, "install.json"), JSON.stringify(config, null, 2) + "\n");
      if (!json && !helperError) {
        console.log(`  hardware ${describeHardware(setup.hardware)}`);
        console.log(`  model    ${setup.model.id} — ${setup.modelReason}`);
        for (const w of setup.warnings) console.log(`  warning  ${w}`);
      }
    }

    let started = null;
    const daemonLogOffset = logSize(path.join(prefix, "logs", "daemon.log"));
    const startStart = clock.now();
    if (plan.config.start) {
      const { startServices } = deps.startServices ? { startServices: deps.startServices } : await import("./local-service.mjs");
      started = await startServices({ prefix, quiet: json });
      record("start", started.ok ? "ok" : "fail", started.ok ? started.summary : started.summary, roundMs(elapsed(startStart, clock)));
    } else {
      record("start", "skip", "--no-start");
    }

    const vmStart = clock.now();
    if (helperState && helperState.vm && plan.config.start && started && started.ok) {
      if (hasDocker) {
        const startVm = deps.startVm || startVmViaDaemon;
        const vm = await startVm({ prefix, daemonUrl: config.daemonUrl, vm: helperState.vm });
        record("vm", vm.ok ? "ok" : "warn", vm.detail, roundMs(elapsed(vmStart, clock)));
        helperState.vmStarted = vm.ok;
        writeHelperState(prefix, helperState);
      } else {
        record("vm", "warn", "Docker not found: VM size recorded in helper.json; install Docker Desktop/Colima/OrbStack and the VM is created on first open", roundMs(elapsed(vmStart, clock)));
      }
    }

    const pairLink = plan.config.start ? pairingLinkFromLog(path.join(prefix, "logs", "daemon.log"), { sinceOffset: daemonLogOffset }) : null;
    const next = {
      web: config.webUrl,
      daemon: config.daemonUrl,
      pairing: pairLink ? `pairing link (one use, expires in ~2 min): ${pairLink}` : "open the web app on this machine (local pairing), or restart the daemon for a fresh pairing link",
      stop: `${path.join(prefix, "bin", "winkit")} stop`,
      doctor: `${path.join(prefix, "bin", "winkit")} doctor`,
      uninstall: `node ${path.join(sourceDir, "scripts", "install.mjs")} --uninstall --prefix ${prefix}`,
      ...(helperState ? { model: `${helperState.model} via Ollama at ${OLLAMA_DEFAULT_HOST}`, vm: helperState.vm ? `${helperState.vm.label} ${helperState.vm.cpus} vCPU / ${helperState.vm.memGb} GB / ${helperState.vm.diskGb} GB disk` : "none" } : {}),
      logs: path.join(prefix, "logs"),
    };
    const timing = { totalMs: roundMs(elapsed(phaseStart, clock)) };
    if (!json) {
      const failedSteps = steps.filter((st) => st.status === "fail");
      if (failedSteps.length) {
        console.log(`Winkit install finished with ${failedSteps.length} failed step(s). Nothing was claimed as installed.\n`);
        for (const f of failedSteps) console.log(`  ${f.id}: ${f.detail}`);
        console.log(`  next     open ${path.join(sourceDir, "scripts", "install.mjs")} --uninstall --prefix ${prefix} to remove this install, or re-run the install to retry the failed step.`);
      } else {
        console.log("Winkit is installed.\n");
        if (next.web) console.log(`  web      ${next.web}`);
        console.log(`  daemon   ${next.daemon}`);
        console.log(`  pairing  ${next.pairing}`);
        if (next.model) console.log(`  model    ${next.model}`);
        if (next.vm) console.log(`  vm       ${next.vm}`);
        console.log(`  stop     ${next.stop}`);
        console.log(`  doctor   ${next.doctor}`);
        console.log(`  remove   ${next.uninstall}`);
        console.log(`  logs     ${next.logs}`);
      }
      console.log(`  total    ${(timing.totalMs / 1000).toFixed(2)}s (measured install steps)\n`);
    }
    const shouldOpen = opts.open === true || (opts.open == null && process.stdout.isTTY && !json);
    if (shouldOpen && plan.config.start && (pairLink || next.web)) {
      const url = pairLink && pairLink.startsWith("http") ? pairLink : next.web;
      if (url) {
        const opener = deps.openUrl || ((u) => { spawn(process.platform === "darwin" ? "open" : "xdg-open", [u], { stdio: "ignore", detached: true }).unref(); });
        try { opener(url); } catch { /* printing the link above is the fallback */ }
      }
    }
    const result = { ok: !steps.some((s) => s.status === "fail"), dryRun: false, steps, config, next, timing, ...(helperError ? { helperError } : {}) };
    if (json) console.log(JSON.stringify(result, null, 2));
    return { code: result.ok ? 0 : 1, plan, result };
  } catch (e) {
    const message = String(e && e.message ? e.message : e);
    record("error", "fail", message);
    if (json) console.log(JSON.stringify({ ok: false, dryRun: false, steps, config: plan.config, error: message }, null, 2));
    else console.error(`\ninstall failed: ${message}\n`);
    return { code: 1, plan, error: message };
  }
}


/* ───────────────────────── uninstall ───────────────────────── */

// Install artifacts the helper/installer owns. User data in the prefix
// (vault, workspaces, goals, token) is NOT in this list: removing it
// needs --purge --yes. Ollama installed by the helper lives under
// <prefix>/ollama and is removed with it; any system-wide Ollama (not
// under the prefix) is left untouched.
export const UNINSTALL_ARTIFACTS = ["app", "ollama", "bin", "logs", "service", "install.json", "helper.json"];

export function planUninstall({ prefix, purge = false, exists = (p) => fs.existsSync(p) } = {}) {
  const root = path.resolve(prefix || path.join(os.homedir(), ".winkit"));
  const problem = validatePrefix(root);
  if (problem) return { ok: false, prefix: root, error: problem, remove: [], keep: [] };
  if (purge) {
    const recognized = exists(path.join(root, "install.json")) || exists(path.join(root, "helper.json"));
    if (!recognized) return { ok: false, prefix: root, purge: true, remove: [], keep: [], error: `--purge only removes a Winkit prefix; no install.json or helper.json under ${root}` };
    return { ok: true, prefix: root, purge: true, remove: [root], keep: [] };
  }
  const remove = UNINSTALL_ARTIFACTS.map((a) => path.join(root, a)).filter(exists);
  let keep = [];
  try { keep = fs.readdirSync(root).filter((e) => !UNINSTALL_ARTIFACTS.includes(e)).sort(); } catch { /* no prefix */ }
  return { ok: true, prefix: root, purge: false, remove, keep };
}

export async function runUninstall(opts, deps = {}) {
  const json = !!opts.json;
  const plan = planUninstall({ prefix: opts.prefix, purge: !!opts.purge });
  if (!plan.ok) {
    if (json) console.log(JSON.stringify({ ok: false, error: plan.error }, null, 2));
    else console.error(`uninstall refused: ${plan.error}`);
    return { code: 2, plan };
  }
  if (opts.purge && !opts.yes && !opts.dryRun) {
    const msg = "--purge deletes ALL Winkit data in the prefix (vault, workspaces, goals). Re-run with --purge --yes if that is really what you want, or plain --uninstall to keep your data.";
    if (json) console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    else console.error(msg);
    return { code: 2, plan, error: msg };
  }
  if (!json) {
    console.log(`\nWinkit uninstall${opts.dryRun ? " (dry run)" : ""}\n`);
    console.log(`  prefix  ${plan.prefix}`);
    for (const r of plan.remove) console.log(`  remove  ${r}`);
    if (!plan.remove.length) console.log("  nothing to remove (already uninstalled?)");
    if (plan.keep.length) console.log(`  keep    ${plan.keep.join(", ")}  (your data; --purge --yes deletes it too)`);
    console.log("  note    Ollama installed under the prefix is removed; any system-wide Ollama is left untouched\n");
  }
  if (opts.dryRun) {
    if (json) console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return { code: 0, plan };
  }
  // Stop what we started: daemon/web via the supervisor, helper Ollama via
  // its identity-checked pid file. A foreign Ollama is never signalled.
  try {
    const stop = deps.stopServices || (await import("./local-service.mjs")).stopServices;
    await stop({ prefix: plan.prefix, quiet: json });
  } catch { /* not installed / already stopped */ }
  try {
    const svc = await import("./local-service.mjs");
    const rec = JSON.parse(fs.readFileSync(path.join(plan.prefix, "service", "ollama.pid"), "utf8"));
    if (svc.verifyPidIdentity(rec).ok) {
      process.kill(rec.pid, "SIGTERM");
      if (!json) console.log(`  stopped helper Ollama (pid ${rec.pid})`);
    }
  } catch { /* no helper Ollama running */ }
  const removed = [];
  for (const target of plan.remove) {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink()) throw new Error(`refusing to delete symlinked ${target}`);
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(target);
  }
  if (json) console.log(JSON.stringify({ ok: true, dryRun: false, removed, kept: plan.keep }, null, 2));
  else console.log(removed.length ? "Winkit uninstalled.\n" : "Nothing was removed.\n");
  return { code: 0, plan, removed };
}

/* ───────────────────────── CLI ───────────────────────── */

const HELP = `Winkit local install

Usage: install.sh [options]
       node scripts/install.mjs [options]

Options:
  --prefix <dir>   Install root (default: ~/.winkit, or $WINKIT_PREFIX)
  --source <dir>   Use an existing checkout instead of cloning
  --repo <url>     Source repository (default: ${DEFAULT_REPO})
  --ref <branch>   Git ref to install (default: ${DEFAULT_REF})
  --runner         Start a headless runner daemon (VPS; no VM, no Docker, no web unless --web)
  --web            Build/start the web app even with --runner
  --no-web         Do not build/start the web app
  --no-start       Prepare the install but start nothing
  --skip-deps      Do not run npm ci
  --skip-build     Do not build the web app
  --force          Re-run dependency install and rebuild even when present
  --ollama         Set up local Ollama + recommended model + sized VM (default for local installs)
  --no-ollama      Skip Ollama/model/VM setup (alias: --byo-key, bring your own provider key)
  --model <id>     Pull this Ollama model instead of the hardware-tier pick (e.g. qwen3:8b)
  --vm-size <s>    VM size: auto (default), small, medium, large, none (alias: --no-vm)
  --open/--no-open Open the pairing link in your browser (default: when run in a terminal)
  --uninstall      Stop services and remove install artifacts (keeps your data; see --purge)
  --purge --yes    With --uninstall: also delete all Winkit data in the prefix
  --dry-run        Print the plan; change nothing
  --json           Machine-readable output
  -h, --help       This help
`;

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const r = opts.uninstall ? await runUninstall(opts) : await runInstall(opts);
  process.exitCode = r.code;
}

// Symlink-safe self-invocation check: Node loads the module through the
// resolved path (/var -> /private/var on macOS) while argv[1] keeps the
// symlinked one, so compare real paths and fall back to resolve().
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (invokedDirectly()) {
  await main();
}
