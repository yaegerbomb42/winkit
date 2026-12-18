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
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { INSTALL_FORMAT, INSTALL_VERSION, readInstallConfig, scrubEnv } from "./lib/install-config.mjs";

export { INSTALL_FORMAT, INSTALL_VERSION, readInstallConfig, scrubEnv };

export const MIN_NODE_MAJOR = 22;
export const DEFAULT_REPO = "https://github.com/yaegerbomb42/yaegerbomb42.github.io";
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
  if (SYSTEM_PREFIXES.some((s) => p === s || p.startsWith(s + "/"))) return `--prefix must not be inside ${p.split("/").slice(0, 2).join("/")}`;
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

export function validateInstallInputs({ prefix, repo, ref } = {}) {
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

  const inputProblem = validateInstallInputs({ prefix, repo: input.repo, ref: input.ref });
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
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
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
  const plan = planInstall({ ...opts, hasGit, hasDocker, depsInstalled });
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
  const steps = [];
  const record = (id, status, detail) => steps.push({ id, status, detail });
  try {
    for (const dir of [prefix, path.join(prefix, "logs"), path.join(prefix, "service"), path.join(prefix, "bin")]) {
      try { if (fs.lstatSync(dir).isSymbolicLink()) throw new Error(`refusing symlinked install dir ${dir}`); } catch (e) { if (e.code !== "ENOENT") throw e; }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
    }
    record("prefix", "ok", prefix);

    const sourceDir = plan.config.sourceDir;
    // A managed clone is <prefix>/app; only it may be
    // fetched/checked out in place. An existing checkout elsewhere is never mutated.
    const managed = sourceDir === path.join(prefix, "app");
    if (managed && dirExists(path.join(sourceDir, ".git"))) {
      const remote = exec("git", ["-C", sourceDir, "remote", "get-url", "origin"]);
      if (!remote.ok || normalizeRemote(remote.stdout) !== normalizeRemote(plan.config.repo))
        throw new Error(`refusing to upgrade ${sourceDir}: its origin (${(remote.stdout || "").trim() || "unreadable"}) does not match ${plan.config.repo}`);
      const fetch = exec("git", ["-C", sourceDir, "fetch", "--depth", "1", "origin", plan.config.ref]);
      if (!fetch.ok) throw new Error(`git fetch failed: ${fetch.stderr || fetch.error || ""}`.trim());
      const checkout = exec("git", ["-C", sourceDir, "checkout", "-f", "FETCH_HEAD"]);
      if (!checkout.ok) throw new Error(`git checkout failed: ${checkout.stderr || checkout.error || ""}`.trim());
      if (!isCheckout(sourceDir)) throw new Error(`${sourceDir} is not a Winkit checkout after checkout of ${plan.config.ref}`);
      record("source", "ok", `upgraded ${plan.config.repo}#${plan.config.ref}`);
    } else if (!isCheckout(sourceDir)) {
      if (!managed) throw new Error(`--source ${sourceDir} is not a Winkit checkout`);
      fs.mkdirSync(path.dirname(sourceDir), { recursive: true, mode: 0o700 });
      if (fs.existsSync(sourceDir)) {
        const st = fs.lstatSync(sourceDir);
        const empty = st.isDirectory() && !st.isSymbolicLink() && fs.readdirSync(sourceDir).length === 0;
        if (!empty) throw new Error(`refusing to delete existing non-checkout ${sourceDir}; move it aside or pass --source`);
        fs.rmdirSync(sourceDir);
      }
      const clone = exec("git", ["clone", "--depth", "1", "--branch", plan.config.ref, "--", plan.config.repo, sourceDir]);
      if (!clone.ok) throw new Error(`git clone failed: ${clone.stderr || clone.error || ""}`.trim());
      if (!isCheckout(sourceDir)) throw new Error(`cloned ${plan.config.repo}#${plan.config.ref} but it is not a Winkit checkout`);
      record("source", "ok", `checked out ${plan.config.repo}#${plan.config.ref}`);
    } else {
      record("source", "ok", sourceDir);
    }

    if (!opts.skipDeps && (opts.force || !fs.existsSync(path.join(sourceDir, "node_modules", "next")))) {
      const npm = exec("npm", ["ci", "--no-audit", "--no-fund"], { cwd: sourceDir });
      if (!npm.ok) throw new Error(`npm ci failed: ${(npm.stderr || npm.stdout || npm.error || "").slice(-800)}`.trim());
      record("deps", "ok", "npm ci");
    } else {
      record("deps", "skip", opts.skipDeps ? "--skip-deps" : "node_modules already present");
    }

    if (plan.config.web && !opts.skipBuild) {
      const build = exec("npm", ["run", "build"], { cwd: sourceDir });
      if (!build.ok) throw new Error(`npm run build failed: ${(build.stderr || build.stdout || build.error || "").slice(-1200)}`.trim());
      record("build", "ok", "production web build");
    } else {
      record("build", "skip", plan.config.web ? "--skip-build" : "--no-web");
    }

    const config = {
      format: INSTALL_FORMAT,
      version: INSTALL_VERSION,
      installedAt: new Date().toISOString(),
      prefix,
      sourceDir,
      repo: plan.config.repo,
      ref: plan.config.ref,
      runner: plan.config.runner,
      daemonUrl: `http://127.0.0.1:${plan.config.port}`,
      webUrl: plan.config.web ? `http://127.0.0.1:${plan.config.webPort}` : null,
      daemonPort: plan.config.port,
      webPort: plan.config.webPort,
      node: process.version,
    };
    writePrivate(path.join(prefix, "install.json"), JSON.stringify(config, null, 2) + "\n");
    record("config", "ok", path.join(prefix, "install.json"));

    const launcher = `#!/bin/sh\nset -eu\nexec node ${shellQuote(path.join(sourceDir, "scripts", "local-service.mjs"))} --prefix ${shellQuote(prefix)} "$@"\n`;
    writePrivate(path.join(prefix, "bin", "winkit"), launcher);
    fs.chmodSync(path.join(prefix, "bin", "winkit"), 0o755);
    record("launcher", "ok", path.join(prefix, "bin", "winkit"));

    let started = null;
    const daemonLogOffset = logSize(path.join(prefix, "logs", "daemon.log"));
    if (plan.config.start) {
      const { startServices } = deps.startServices ? { startServices: deps.startServices } : await import("./local-service.mjs");
      started = await startServices({ prefix, quiet: json });
      record("start", started.ok ? "ok" : "fail", started.ok ? started.summary : started.summary);
    } else {
      record("start", "skip", "--no-start");
    }

    const pairLink = plan.config.start ? pairingLinkFromLog(path.join(prefix, "logs", "daemon.log"), { sinceOffset: daemonLogOffset }) : null;
    const next = {
      web: config.webUrl,
      daemon: config.daemonUrl,
      pairing: pairLink ? `pairing link (one use, expires in ~2 min): ${pairLink}` : "open the web app on this machine (local pairing), or restart the daemon for a fresh pairing link",
      stop: `${path.join(prefix, "bin", "winkit")} stop`,
      doctor: `${path.join(prefix, "bin", "winkit")} doctor`,
      logs: path.join(prefix, "logs"),
    };
    if (!json) {
      console.log("Winkit is installed.\n");
      if (next.web) console.log(`  web      ${next.web}`);
      console.log(`  daemon   ${next.daemon}`);
      console.log(`  pairing  ${next.pairing}`);
      console.log(`  stop     ${next.stop}`);
      console.log(`  doctor   ${next.doctor}`);
      console.log(`  logs     ${next.logs}\n`);
    }
    const result = { ok: !steps.some((s) => s.status === "fail"), dryRun: false, steps, config, next };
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
  const r = await runInstall(opts);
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
