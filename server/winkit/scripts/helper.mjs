#!/usr/bin/env node
// Winkit helper installer (P0): one command from landing page to working agent.
//
//   curl -fsSL .../scripts/install.sh | bash -s -- --helper
//   node scripts/helper.mjs [--dry-run] [--check] [--uninstall [--purge]]
//
// What it does, in order, idempotently and fail-closed:
//   1. detects OS/arch/CPU/GPU/RAM/disk        (scripts/lib/helper.mjs)
//   2. recommends an Ollama model + VM size     (shared/hardware.mjs — the
//      ONE tier table, derived from shared/ollama-catalog.mjs; the plain
//      installer uses the same code, there is no second recommender)
//   3. installs Ollama user-locally if missing (no sudo), starts it, pulls
//      the recommended model (scripts/lib/helper.mjs ensureOllama)
//   4. installs/starts the daemon via the existing installer
//      (scripts/install.mjs with ollama/vm off — this helper owns those
//      steps, so nothing runs twice; no local web build by default)
//   5. creates/starts the VM through the daemon's /vm/start when Docker is
//      present (host-mode; the daemon owns Docker and all compute clamping
//      — invariants untouched). No Docker = preflight stop naming the fix,
//      or re-run with --no-vm; the VM is optional, never silently faked.
//   6. auto-pairs: requests a fresh one-time pairing code and opens
//      https://winkit.live/#pair=<code> — no manual copy/paste
//      (--web-url overrides, e.g. a local web build)
// State lands in <prefix>/helper.json (no secrets; the operator token is read
// from <prefix>/token to call the local daemon and is never printed).
//
// Honest limits: on Windows the daemon runs in WSL2, so the helper installs
// Ollama + model natively and hands off the exact WSL command for steps 4-6.
// Real Ollama installs and VM boots happen on the user's hardware and cannot
// be live-verified from CI; --dry-run prints the exact plan instead.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detectHardware, describeHardware, ensureOllama, writeHelperState as writeHelperStateFile } from "./lib/helper.mjs";
import { recommendSetup } from "../shared/hardware.mjs";
import { runtimeMatrix, clampRuntimeCaps } from "../shared/runtime-matrix.mjs";
import { snapshotRuntime } from "./lib/runtime.mjs";
import { pairingLinkFromLog, validatePrefix, DEFAULT_PORT } from "./install.mjs";
import { createClock, elapsed, roundMs } from "./lib/timing.mjs";
import { installKeepAlive, removeKeepAlive, serviceUnitPath } from "./lib/service-unit.mjs";

export const OLLAMA_HOST = "http://127.0.0.1:11434";
/** The v2 bar lives on the hosted page; the daemon stays on this machine. */
export const DEFAULT_WEB_URL = "https://winkit.live";
export const OLLAMA_INSTALL_URLS = {
  linux: "https://ollama.com/install.sh",
  darwin: "https://ollama.com/download/mac",
  win32: "https://ollama.com/download/windows",
};

/* ───────────────────────── args ───────────────────────── */

export function parseHelperArgs(argv = []) {
  const out = {
    prefix: process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"),
    model: null, vm: true, open: true, dryRun: false, check: false,
    uninstall: false, purge: false, json: false, help: false,
    webUrl: process.env.WINKIT_WEB_URL || null, daemonUrl: null,
    skipOllamaInstall: false, keepAlive: false, events: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--prefix") out.prefix = val();
    else if (a === "--model") out.model = val();
    else if (a === "--web-url") out.webUrl = val();
    else if (a === "--daemon-url") out.daemonUrl = val();
    else if (a === "--no-vm") out.vm = false;
    else if (a === "--no-open") out.open = false;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--check") out.check = true;
    else if (a === "--uninstall") out.uninstall = true;
    else if (a === "--purge") out.purge = true;
    else if (a === "--skip-ollama-install") out.skipOllamaInstall = true;
    else if (a === "--keep-alive") out.keepAlive = true;
    else if (a === "--events") out.events = true;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  out.prefix = path.resolve(out.prefix.replace(/^~(?=$|\/)/, os.homedir()));
  const bad = validatePrefix(out.prefix);
  if (bad) throw new Error(bad);
  if (out.model && !/^[A-Za-z0-9][A-Za-z0-9._/-]*(:[A-Za-z0-9._-]+)?$/.test(out.model))
    throw new Error("--model must be a plain Ollama model id (e.g. qwen2.5-coder:7b)");
  for (const [k, v] of [["--web-url", out.webUrl], ["--daemon-url", out.daemonUrl]]) {
    if (v && !/^https?:\/\/[^\s]+$/.test(v)) throw new Error(`${k} must be an http(s) URL`);
  }
  return out;
}

/* ───────────────────────── pure planning ───────────────────────── */

/** Windows-only Ollama install command. macOS/Linux use the user-local
 * ensureOllama path (scripts/lib/helper.mjs, no sudo, no curl|sh), so this
 * returns null there by design. */
export function ollamaInstallCommand(platform, { hasWinget = false } = {}) {
  if (platform === "win32" && hasWinget) return { cmd: "winget", args: ["install", "--id", "Ollama.Ollama", "-e", "--accept-source-agreements", "--accept-package-agreements"], label: "winget install Ollama.Ollama" };
  return null;
}

/**
 * Pure helper plan from probes, so tests drive every branch.
 * input: { platform, hardware, ollama: {binary, online, models[]},
 *          model (explicit id|null), vm, hasWinget, hasDocker, hasAgentCli, skipOllamaInstall }
 */
export function planHelper(input = {}) {
  const platform = input.platform || process.platform;
  const hardware = input.hardware || {};
  const ollama = input.ollama || { binary: false, online: false, models: [] };
  const setup = recommendSetup(hardware, { vmSize: input.vm === false ? "none" : "auto", modelId: input.model || null });
  const rec = { model: setup.model, reason: setup.modelReason, warnings: setup.warnings, fits: !(setup.warnings || []).some((w) => /below the 8 GB/.test(w)) };
  const vmSize = { preset: setup.vm, reason: setup.vmReason };
  const chosen = setup.model;
  const steps = [];
  const add = (id, status, label, detail) => steps.push({ id, status, label, detail });

  add("hardware", "ok", "hardware", describeHardware(setup.hardware));
  add("model", rec.fits || input.model ? "ok" : "warn", "model",
    setup.modelBasis === "custom" ? `${chosen.id} — ${setup.modelReason}` : `${chosen.id} — ${rec.reason}`);
  for (const w of rec.warnings) add("model-warning", "warn", "model", w);

  // OS/runtime fallback matrix (only when the caller supplied tool probes;
  // dry-run planning without probes must not guess Docker is missing).
  const matrix = input.tools || input.hasDocker !== undefined || input.hasPodman !== undefined || input.hasWsl !== undefined
    ? runtimeMatrix({
        platform, arch: input.arch || process.arch, vm: input.vm !== false,
        ...(input.tools || {}),
        ...Object.fromEntries(["hasDocker", "hasPodman", "hasWsl", "hasColima", "hasOrbStack", "hasDockerDesktop", "hasAgentCli", "dockerUp", "podmanUp"]
          .filter((k) => input[k] !== undefined).map((k) => [k, input[k]])),
      })
    : null;
  if (matrix) {
    add("runtime", matrix.ok && matrix.selected ? "ok" : matrix.ok ? "warn" : "fail", "runtime",
      matrix.selected ? `${matrix.selected.label} (${matrix.selected.kind}) — ${matrix.selected.detail}` : `no runtime selected on ${matrix.os}`);
    for (const e of matrix.errors) add("runtime-error", "fail", "runtime", `${e.message} — ${e.recovery}`);
    for (const w of matrix.warnings) add("runtime-warning", "warn", "runtime", w);
  }

  if (ollama.online) add("ollama", "ok", "ollama", `running at ${OLLAMA_HOST}`);
  else if (ollama.binary) add("ollama", "plan", "ollama", "installed but not responding; will start `ollama serve`");
  else if (input.skipOllamaInstall) add("ollama", "fail", "ollama", `not installed and --skip-ollama-install set; install from ${OLLAMA_INSTALL_URLS[platform] || "https://ollama.com"}`);
  else if (platform === "win32") {
    const install = ollamaInstallCommand(platform, input);
    if (install) add("ollama", "plan", "ollama", `not installed; will install via ${install.label}, then start it`);
    else add("ollama", "fail", "ollama", `not installed and winget was not found; install from ${OLLAMA_INSTALL_URLS.win32} and re-run`);
  } else if (platform === "darwin" || platform === "linux") {
    add("ollama", "plan", "ollama", "not installed; will install user-locally under the Winkit prefix (no sudo, no system service), then start it");
  } else {
    add("ollama", "fail", "ollama", `unsupported platform ${platform}; install Ollama from https://ollama.com/download and re-run`);
  }

  const haveModel = (ollama.models || []).some((m) => m === chosen.id || m === `${chosen.id}:latest` || chosen.id === `${m}:latest`);
  add("pull", haveModel ? "skip" : "plan", "model pull",
    haveModel ? `${chosen.id} already downloaded` : `ollama pull ${chosen.id}${chosen.downloadGb ? ` (~${chosen.downloadGb}GB)` : ""}`);

  // Fail fast on prerequisites a stranger would otherwise discover only
  // after a multi-GB model download: disk for the pull, Docker for the VM,
  // or the agent CLI for runner (--no-vm) mode. Only judged when probed
  // (undefined = unknown, e.g. pure-plan tests), never guessed.
  if (!haveModel && Number.isFinite(hardware.diskFreeGb) && chosen.downloadGb) {
    const needGb = chosen.downloadGb + 1;
    if (hardware.diskFreeGb < needGb)
      add("disk", "warn", "disk", `only ${hardware.diskFreeGb}GB free; ${chosen.id} needs ~${needGb}GB — free space or pick a smaller --model, then re-run`);
  }
  if (platform !== "win32" && input.vm !== false && (input.hasDocker === false || (matrix && matrix.selected && matrix.selected.kind === "native")) && !(matrix && matrix.selected && matrix.selected.kind !== "native"))
    add("vm-prereq", "warn", "vm", "Docker not found, and the VM needs it — install Docker Desktop (or Colima on macOS), or re-run with --no-vm for runner mode (needs the agent CLI on PATH)");
  if (platform !== "win32" && input.vm === false && input.hasAgentCli === false)
    add("agent-cli", "warn", "agent", "runner mode (--no-vm) runs the agent CLI on this machine and none was found on PATH — install Claude Code, set WINKIT_CLAUDE_BIN, or drop --no-vm to use the VM");

  if (platform === "win32") {
    add("winkit", "warn", "winkit", "daemon runs in WSL2 on Windows; helper finishes Ollama here and prints the WSL command for Winkit + VM + pairing");
    add("vm", "skip", "vm", "created from inside WSL2 (see printed command)");
    add("pair", "skip", "pairing", "auto-pair happens in the WSL run");
  } else {
    add("winkit", "plan", "winkit", "install/update + start the daemon (existing installer, idempotent; web bar is hosted, no local web build unless --web-url is given)");
    add("vm", input.vm === false ? "skip" : "plan", "vm",
      input.vm === false ? "skipped (--no-vm)" : `create/start ${vmSize.preset.label} VM (${vmSize.preset.cpus} CPU, ${vmSize.preset.memGb}GB RAM, ${vmSize.preset.diskGb}GB disk) via the daemon`);
    add("pair", "plan", "pairing", `request a fresh one-time code and open ${DEFAULT_WEB_URL}/#pair=<code> already paired`);
    if (input.keepAlive) {
      const unit = serviceUnitPath(platform);
      add("keep-alive", unit ? "plan" : "fail", "keep-alive",
        unit ? `install per-user service (${unit}) so the daemon restarts at login/after crashes — Persistent Mode continuity`
             : `keep-alive service unsupported on ${platform}`);
    }
  }
  return { ok: !steps.some((s) => s.status === "fail"), platform, hardware: setup.hardware, recommendation: rec, vmSize, model: chosen, steps, runtime: matrix ? { os: matrix.os, selected: matrix.selected, candidates: matrix.candidates, errors: matrix.errors, warnings: matrix.warnings } : null };
}

/** Deep link that pairs the web app with no manual copy. */
export function pairingDeepLink(webUrl, pairLinkOrCode) {
  const code = String(pairLinkOrCode || "").match(/#pair=([A-Za-z0-9._~-]+)/)?.[1] || String(pairLinkOrCode || "").trim();
  if (!/^[A-Za-z0-9._~-]{8,}$/.test(code)) return null;
  return `${String(webUrl).replace(/\/+$/, "")}/#pair=${code}`;
}

/* ───────────────────────── execution ───────────────────────── */

function defaultExec(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: opts.timeoutMs || 0, stdio: opts.inherit ? "inherit" : "pipe" });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", error: r.error ? String(r.error.message) : null };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ollamaStatus(fetchFn, exec) {
  let online = false, models = [];
  try {
    const res = await fetchFn(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      online = true;
      const j = await res.json().catch(() => ({}));
      models = (j.models || []).map((m) => m.name || m.model).filter(Boolean);
    }
  } catch { /* offline is a state, not an error */ }
  const binary = online || exec("ollama", ["--version"], { timeoutMs: 10_000 }).ok ||
    (process.platform === "darwin" && fs.existsSync("/Applications/Ollama.app"));
  return { binary, online, models };
}

function readOperatorToken(prefix) {
  try {
    const f = path.join(prefix, "token");
    if (fs.lstatSync(f).isSymbolicLink()) return "";
    return fs.readFileSync(f, "utf8").trim();
  } catch { return ""; }
}

export async function runHelper(opts, deps = {}) {
  const log = deps.log || ((s) => { if (!opts.json) console.log(s); });
  const clock = deps.clock || createClock();
  // Wall time of the run (the plan/dry-run path is not timed).
  const phaseStart = clock.now();
  const exec = deps.exec || defaultExec;
  const fetchFn = deps.fetch || fetch;
  const platform = deps.platform || process.platform;
  const hardware = deps.hardware || detectHardware({ platform });
  const ollama = deps.ollama || (await ollamaStatus(fetchFn, exec));
  const events = [];
  const emitEvent = (ev) => {
    const e = { at: Date.now(), ...ev };
    events.push(e);
    if (deps.onEvent) { try { deps.onEvent(e); } catch { /* progress best-effort */ } }
    else if (opts.events) console.log(JSON.stringify(e));
  };
  // Tool probes: injected callers supply deps.tools/has* explicitly (tests);
  // real runs probe the machine so the OS fallback matrix is truthful.
  const realTools = deps.tools || (deps.exec ? null : {
    hasDocker: (deps.hasDocker ?? exec("docker", ["--version"], { timeoutMs: 10_000 }).ok),
    dockerUp: exec("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 10_000 }).ok,
    hasPodman: exec("podman", ["--version"], { timeoutMs: 10_000 }).ok,
    hasWsl: platform === "win32" ? exec("wsl.exe", ["--status"], { timeoutMs: 10_000 }).ok : false,
    hasColima: exec("colima", ["--version"], { timeoutMs: 10_000 }).ok,
    hasOrbStack: platform === "darwin" && (exec("orb", ["--version"], { timeoutMs: 10_000 }).ok || fs.existsSync("/Applications/OrbStack.app")),
    hasDockerDesktop: platform === "darwin" ? fs.existsSync("/Applications/Docker.app") : false,
    hasAgentCli: (deps.hasAgentCli ?? exec(process.env.WINKIT_CLAUDE_BIN || "claude", ["--version"], { timeoutMs: 10_000 }).ok),
  });
  const plan = planHelper({
    platform, arch: deps.arch || process.arch, hardware, ollama, model: opts.model, vm: opts.vm,
    keepAlive: opts.keepAlive,
    tools: deps.tools || undefined,
    hasWinget: deps.hasWinget ?? exec("winget", ["--version"], { timeoutMs: 10_000 }).ok,
    // Injected-exec callers control their environment explicitly: only
    // probe prerequisites for real when running against the real machine.
    ...(realTools || {}),
    hasDocker: deps.hasDocker ?? realTools?.hasDocker,
    hasAgentCli: deps.hasAgentCli ?? realTools?.hasAgentCli,
    skipOllamaInstall: opts.skipOllamaInstall,
  });
  emitEvent({ type: "runtime", phase: "plan", model: plan.model.id, platform, runtime: plan.runtime?.selected?.id || null });
  log(`\nWinkit helper${opts.dryRun || opts.check ? " (dry run: no changes)" : ""}\n`);
  for (const s of plan.steps) log(`  [${s.status.padEnd(4)}] ${s.label.padEnd(8)} ${s.detail}`);
  log("");
  if (!plan.ok) {
    if (opts.json) console.log(JSON.stringify({ ok: false, plan }, null, 2));
    return { code: 2, plan };
  }
  if (opts.dryRun || opts.check) {
    if (opts.json) console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    else log("No changes were made. Re-run without --dry-run to set everything up.\n");
    return { code: 0, plan };
  }

  const results = [];
  const step = async (id, label, fn) => {
    log(`→ ${label}…`);
    const stepStart = clock.now();
    try {
      const detail = await fn();
      results.push({ id, status: "ok", detail, ms: roundMs(elapsed(stepStart, clock)) });
      log(`  ✓ ${detail}`);
      return detail;
    } catch (e) {
      const detail = String(e?.message || e);
      results.push({ id, status: "fail", detail, ms: roundMs(elapsed(stepStart, clock)) });
      log(`  ✗ ${detail}`);
      throw Object.assign(new Error(detail), { stepId: id });
    }
  };

  try {
    // Preflight warnings become hard stops on a real run, before any
    // download: a stranger missing Docker/disk/agent-CLI learns it in
    // seconds with the fix named, not after pulling a model.
    for (const id of ["disk", "vm-prereq", "agent-cli", "runtime-error"]) {
      const warn = plan.steps.find((s) => s.id === id && s.status === "warn");
      if (warn) await step(id, "Checking prerequisites", () => { throw new Error(warn.detail); });
    }
    // Ollama: ONE implementation (scripts/lib/helper.mjs ensureOllama —
    // user-local install, no sudo; start; pull). Each sub-step is a no-op
    // when already satisfied, so re-running the helper is safe. Windows has
    // no user-local archive path, so it keeps the winget + exec route.
    let ollamaInstalledByUs = false;
    if (platform === "win32") {
      if (!ollama.binary) {
        const install = ollamaInstallCommand(platform, { hasWinget: deps.hasWinget ?? exec("winget", ["--version"], { timeoutMs: 10_000 }).ok });
        await step("ollama-install", `Installing Ollama (${install.label})`, () => {
          const r = exec(install.cmd, install.args, { inherit: !opts.json, timeoutMs: 600_000 });
          if (!r.ok) throw new Error(`Ollama install failed (${install.label}); install manually from ${OLLAMA_INSTALL_URLS.win32} and re-run`);
          ollamaInstalledByUs = true;
          return "Ollama installed";
        });
      }
      const haveModel = plan.steps.find((s) => s.id === "pull")?.status === "skip";
      if (!haveModel) {
        await step("pull", `Downloading ${plan.model.id}${plan.model.downloadGb ? ` (~${plan.model.downloadGb}GB, first run only)` : ""}`, () => {
          const r = exec("ollama", ["pull", plan.model.id], { inherit: !opts.json, timeoutMs: 3_600_000 });
          if (!r.ok) throw new Error(`ollama pull ${plan.model.id} failed; check your connection and re-run (the pull resumes)`);
          return `${plan.model.id} ready`;
        });
      } else results.push({ id: "pull", status: "skip", detail: "already downloaded", ms: null });
    } else {
      await step("ollama", `Ensuring Ollama + ${plan.model.id}${plan.model.downloadGb ? ` (~${plan.model.downloadGb}GB download if not already pulled)` : ""}`, async () => {
        const ensure = deps.ensureOllama || ensureOllama;
        const r = await ensure({
          prefix: opts.prefix, model: plan.model.id, platform,
          arch: deps.arch || process.arch, gpuVendor: plan.hardware.gpu?.vendor || "",
          onEvent: (ev) => emitEvent({ ...ev, step: "ollama" }),
          deps: { exec, fetch: fetchFn, spawn: deps.spawn, quiet: opts.json },
        });
        ollamaInstalledByUs = !!r.installedByHelper;
        // Surface the sub-step records (each with its own ms) alongside
        // the step's own summary.
        for (const st of r.steps) results.push({ id: st.id, status: st.status, detail: st.detail, ms: st.ms });
        return r.steps.map((x) => x.detail).join("; ") || `${plan.model.id} ready`;
      });
    }

    if (platform === "win32") {
      const cmd = `wsl bash -lc "curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --helper --model ${plan.model.id}"`;
      log(`\nOllama + model are ready on Windows. Winkit's daemon runs in WSL2 — one more command:\n\n  ${cmd}\n`);
      writeHelperState(opts.prefix, plan, { ollamaInstalledByUs, windowsHandoff: cmd });
      const result = { ok: true, plan, results, next: { wslCommand: cmd } };
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      return { code: 0, plan, result };
    }

    // Winkit itself: the existing installer owns clone/deps/start. Ollama
    // and the VM are this helper's steps (ollama:false / vmSize:"none"), so
    // they never run twice. The web bar is hosted by default; a local web
    // build only happens when the user explicitly passes --web-url.
    const daemonUrl = opts.daemonUrl || `http://127.0.0.1:${DEFAULT_PORT}`;
    const webUrl = opts.webUrl || DEFAULT_WEB_URL;
    await step("winkit", "Installing/starting the Winkit daemon", async () => {
      const installWinkit = deps.installWinkit || (async (o) => (await import("./install.mjs")).runInstall(o));
      const r = await installWinkit({ prefix: opts.prefix, json: opts.json, start: true, web: !!opts.webUrl, runner: false, dryRun: false, ollama: false, vmSize: "none" });
      if (r.code !== 0) throw new Error("Winkit install/start failed (see output above); re-running the helper resumes safely");
      // Surface the nested install's steps (each with its own ms) so the
      // helper's results carry the install's timing too.
      for (const st of (r.result ? r.result.steps : [])) results.push({ id: st.id, status: st.status, detail: st.detail, ms: st.ms });
      return `daemon ${daemonUrl} · web ${webUrl}`;
    });

    if (opts.keepAlive) {
      await step("keep-alive", "Installing daemon keep-alive service (Persistent Mode continuity)", () => {
        const r = (deps.installKeepAlive || installKeepAlive)({ prefix: opts.prefix }, { platform, homeDir: deps.homeDir, exec });
        return `daemon restarts at login/after crashes (${r.unitPath}); plug in and disable sleep for long runs`;
      });
    }

    // VM through the daemon (host-mode). Operator token stays on this machine.
    if (opts.vm) {
      await step("vm", `Creating/starting your ${plan.vmSize.preset.label} VM`, async () => {
        const token = readOperatorToken(opts.prefix);
        if (!token) throw new Error(`daemon operator token not found under ${opts.prefix}; is the daemon running? Try: ${path.join(opts.prefix, "bin", "winkit")} status`);
        const startVm = deps.startVm || (async () => {
          const res = await fetchFn(`${daemonUrl}/vm/start`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify({ compute: { cpus: plan.vmSize.preset.cpus, memGb: plan.vmSize.preset.memGb, diskGb: plan.vmSize.preset.diskGb } }),
            signal: AbortSignal.timeout(900_000),
          });
          const text = await res.text();
          const lines = text.trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
          const err = lines.find((l) => l.type === "error");
          if (!res.ok || err) throw new Error(err?.message || `daemon /vm/start returned ${res.status}`);
          return lines.find((l) => l.type === "ready");
        });
        emitEvent({ type: "runtime", phase: "vm-start", cpus: plan.vmSize.preset.cpus, memGb: plan.vmSize.preset.memGb });
        const ready = await startVm();
        const caps = clampRuntimeCaps({ requested: plan.vmSize.preset, host: { platform, cores: plan.hardware.cores, memGb: plan.hardware.ramGb, diskFreeGb: plan.hardware.diskFreeGb } });
        emitEvent({ type: "runtime", phase: "vm-ready", action: ready?.action || "ready", caps });
        return `VM ${ready?.action || "ready"} (${caps.cpus} CPU, ${caps.memGb}GB RAM, ${caps.diskGb}GB disk)`;
      });
    } else results.push({ id: "vm", status: "skip", detail: "--no-vm", ms: null });

    // Auto-pair: fresh one-time code from the daemon, opened as a deep link.
    let deepLink = null;
    await step("pair", "Pairing this browser with your daemon", async () => {
      const token = readOperatorToken(opts.prefix);
      const logFile = path.join(opts.prefix, "logs", "daemon.log");
      const offset = (() => { try { return fs.statSync(logFile).size; } catch { return 0; } })();
      const requestCode = deps.requestPairCode || (async () => {
        const res = await fetchFn(`${daemonUrl}/auth/pair/new`, {
          method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`daemon refused a pairing code (${res.status})`);
      });
      await requestCode();
      for (let i = 0; i < 20 && !deepLink; i++) {
        deepLink = pairingDeepLink(webUrl, pairingLinkFromLog(logFile, { sinceOffset: offset }));
        if (!deepLink) await (deps.sleep || sleep)(250);
      }
      if (!deepLink) throw new Error("pairing code was issued but could not be read from the daemon log; open the web app on this machine (local auto-pair) instead");
      if (opts.open) (deps.openBrowser || openBrowser)(deepLink);
      return opts.open ? "opened the web app already paired (code is one-time, ~2 min)" : `pairing link ready: ${deepLink}`;
    });

    writeHelperState(opts.prefix, plan, { ollamaInstalledByUs, keepAlive: !!opts.keepAlive, persist: true });
    try {
      await snapshotRuntime({ prefix: opts.prefix, workspaceId: "default", model: plan.model.id, vm: plan.vmSize.preset || null, persist: true });
    } catch { /* snapshot is resume metadata; setup already succeeded */ }
    emitEvent({ type: "runtime", phase: "done", ok: true, model: plan.model.id });
    log(`\nDone. Winkit is running with ${plan.model.id} on your machine.`);
    log(`  web      ${webUrl}`);
    log(`  stop     ${path.join(opts.prefix, "bin", "winkit")} stop`);
    log(`  remove   node scripts/helper.mjs --uninstall   (keeps your data; --purge removes it)\n`);
    const result = { ok: true, plan, results, ...(opts.events ? { events } : {}), timing: { totalMs: roundMs(elapsed(phaseStart, clock)) }, next: { web: webUrl, daemon: daemonUrl, pairing: deepLink, model: plan.model.id } };
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    return { code: 0, plan, result };
  } catch (e) {
    emitEvent({ type: "runtime", phase: "error", step: e?.stepId || null, message: String(e?.message || e) });
    const result = { ok: false, plan, results, ...(opts.events ? { events } : {}), timing: { totalMs: roundMs(elapsed(phaseStart, clock)) }, error: String(e?.message || e), failedStep: e?.stepId || null };
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else log(`\nHelper stopped at "${result.failedStep || "setup"}": ${result.error}\nNothing is half-configured silently — fix the step above and re-run; completed steps are skipped.\n`);
    return { code: 1, plan, result };
  }
}

function openBrowser(url) {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try { spawn(opener, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* link was printed */ }
}

function writeHelperState(prefix, plan, extra = {}) {
  try {
    writeHelperStateFile(prefix, {
      installedAt: new Date().toISOString(),
      model: plan.model.id, vmPreset: plan.vmSize.preset?.id || null,
      vm: plan.vmSize.preset ? { id: plan.vmSize.preset.id || null, cpus: plan.vmSize.preset.cpus, memGb: plan.vmSize.preset.memGb, diskGb: plan.vmSize.preset.diskGb } : null,
      ollamaHost: OLLAMA_HOST,
      hardware: { platform: plan.hardware.platform, arch: plan.hardware.arch, cpuModel: plan.hardware.cpuModel, cores: plan.hardware.cores, ramGb: plan.hardware.ramGb, gpu: plan.hardware.gpu },
      ...extra,
    });
  } catch { /* state is bookkeeping, never a reason to fail setup */ }
}

/* ───────────────────────── uninstall ───────────────────────── */

/**
 * Remove the helper/Winkit install. Default keeps user data (vault,
 * workspaces, goals, source checkout) and Ollama + models (shared software);
 * --purge removes the whole prefix. Fail-closed: refuses symlinked or
 * unrecognized prefixes, and never touches anything outside the prefix.
 */
export async function runUninstall(opts, deps = {}) {
  const log = deps.log || ((s) => { if (!opts.json) console.log(s); });
  const prefix = opts.prefix;
  const bad = validatePrefix(prefix);
  if (bad) throw new Error(bad);
  let st;
  try { st = fs.lstatSync(prefix); } catch { log(`Nothing to uninstall: ${prefix} does not exist.`); return { code: 0, removed: [] }; }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`refusing to uninstall ${prefix}: not a real directory`);
  const recognized = fs.existsSync(path.join(prefix, "install.json")) || fs.existsSync(path.join(prefix, "helper.json"));
  if (!recognized && opts.purge) throw new Error(`refusing --purge on ${prefix}: no install.json/helper.json, so this does not look like a Winkit prefix`);

  const plan = opts.purge
    ? [`stop daemon + web`, `delete ${prefix} entirely (including vault, workspaces, goals)`]
    : [`stop daemon + web`, `remove launcher, install/helper state, logs and pid files under ${prefix}`, `keep your data, source checkout, Ollama and downloaded models`];
  log(`\nWinkit uninstall${opts.dryRun ? " (dry run: no changes)" : ""}\n`);
  for (const p of plan) log(`  - ${p}`);
  if (opts.dryRun) {
    if (opts.json) console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return { code: 0, plan };
  }
  const stop = deps.stopServices || (async (o) => (await import("./local-service.mjs")).stopServices(o));
  await stop({ prefix, quiet: opts.json }).catch(() => {});
  const unit = (deps.removeKeepAlive || removeKeepAlive)({ platform: deps.platform, homeDir: deps.homeDir, exec: deps.exec });
  if (unit.removed) log(`  removed keep-alive service ${unit.removed}`);
  const removed = [];
  if (opts.purge) {
    fs.rmSync(prefix, { recursive: true, force: true });
    removed.push(prefix);
  } else {
    for (const rel of ["bin", "logs", "service", "install.json", "helper.json"]) {
      const target = path.join(prefix, rel);
      try {
        if (fs.lstatSync(target).isSymbolicLink()) continue; // never follow
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      } catch { /* already gone: idempotent */ }
    }
  }
  log(`\nRemoved. ${opts.purge ? "All Winkit data under the prefix is gone." : `Your data remains in ${prefix} (re-run the helper to reinstall, or --purge to delete it).`}`);
  log("Ollama and its models were left alone (shared software). Remove a model with: ollama rm <model>\n");
  if (opts.json) console.log(JSON.stringify({ ok: true, removed }, null, 2));
  return { code: 0, removed };
}

/* ───────────────────────── CLI ───────────────────────── */

const HELP = `Winkit helper installer — hardware-matched Ollama + VM + auto-pair

Usage: node scripts/helper.mjs [options]
       curl -fsSL .../scripts/install.sh | bash -s -- --helper

Options:
  --check / --dry-run   Detect hardware, recommend model + VM size, print the
                        exact plan; change nothing
  --model <id>          Use this Ollama model instead of the recommendation
  --no-vm               Skip VM creation (daemon + model only)
  --no-open             Print the pairing link instead of opening the browser
  --skip-ollama-install Fail instead of installing Ollama when it is missing
  --keep-alive          Install a per-user service (launchd/systemd) so the
                        daemon restarts at login/after crashes — the daemon
                        continuity Persistent Mode long runs need
  --prefix <dir>        Install root (default: ~/.winkit)
  --web-url <url>       Web app base for the pairing deep link
                        (default: https://winkit.live; passing a
                        local URL also builds/starts the local web app)
  --daemon-url <url>    Daemon base (default: http://127.0.0.1:${DEFAULT_PORT})
  --uninstall           Stop Winkit and remove the install (keeps your data)
  --purge               With --uninstall: also delete all data under the prefix
  --json                Machine-readable output
  -h, --help            This help
`;

async function main() {
  let opts;
  try { opts = parseHelperArgs(process.argv.slice(2)); }
  catch (e) { console.error(String(e.message || e)); process.exitCode = 2; return; }
  if (opts.help) { console.log(HELP); return; }
  try {
    const r = opts.uninstall ? await runUninstall(opts) : await runHelper(opts);
    process.exitCode = r.code;
  } catch (e) {
    console.error(`helper failed: ${String(e?.message || e)}`);
    process.exitCode = 1;
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}
if (invokedDirectly()) await main();
