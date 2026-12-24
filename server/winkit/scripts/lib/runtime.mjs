// Runtime status / snapshot / resume for the one-click local VM + Ollama lane.
//
// Pure decisions live in shared/runtime-matrix.mjs; this module does the I/O
// with injectable seams (fetch / exec / ensureOllama) so the OS matrix and
// stranger flow can be smoke-tested without Docker, Ollama or a GPU.
//
// Honesty rules:
//  - no secrets are written to snapshot files or printed (operator token is
//    read from <prefix>/token only for loopback daemon calls);
//  - the snapshot stores the workspace id, model and compute caps, never host
//    paths or credentials;
//  - resume only calls the existing daemon /vm/start (daemon clamping and
//    container hardening remain authoritative).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { writeFileAtomicSync } from "./atomic-write.mjs";
import { OLLAMA_DEFAULT_HOST } from "../../shared/hardware.mjs";
import {
  buildRuntimeSnapshot,
  clampRuntimeCaps,
  detectOsHost,
  runtimeEgress,
  runtimeMatrix,
  runtimePill,
  validateRuntimeSnapshot,
} from "../../shared/runtime-matrix.mjs";
import { detectHardware, ensureOllama as ensureOllamaImpl, readHelperState } from "./helper.mjs";

export const RUNTIME_DIR = "runtime";
export const RUNTIME_SNAPSHOT_FILE = "snapshot.json";

export function runtimePaths(prefix) {
  const dir = path.join(prefix, RUNTIME_DIR);
  return { dir, snapshot: path.join(dir, RUNTIME_SNAPSHOT_FILE) };
}

export function readRuntimeSnapshot(prefix) {
  try {
    const file = runtimePaths(prefix).snapshot;
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return validateRuntimeSnapshot(raw).ok ? raw : null;
  } catch {
    return null;
  }
}

export function writeRuntimeSnapshot(prefix, snapshot) {
  const paths = runtimePaths(prefix);
  try { if (fs.lstatSync(paths.dir).isSymbolicLink()) throw new Error("refusing symlinked runtime dir"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  writeFileAtomicSync(paths.snapshot, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600, dirMode: 0o700 });
  return paths.snapshot;
}

/** Egress policy for status/snapshot: a bad env value is reported, never a crash. */
export function safeRuntimeEgress(env = process.env) {
  try { return runtimeEgress(env); }
  catch (e) { return { policy: "invalid", allowlist: [], enforcedFor: "none", workspaceVm: "unknown", error: String(e?.message || e) }; }
}

/* ───────────────────────── probes ───────────────────────── */

export async function probeDaemon(daemonUrl, { fetchFn = fetch, token = null } = {}) {
  const out = { up: false, url: daemonUrl, version: null, mode: null, vm: "off", workspaceId: "default" };
  if (!/^https?:\/\//.test(String(daemonUrl || ""))) return out;
  daemonUrl = String(daemonUrl).replace(/\/+$/, "");
  try {
    const r = await fetchFn(`${daemonUrl}/health`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return out;
    const j = await r.json().catch(() => null);
    if (!j || j.ok !== true) return out;
    out.up = true;
    out.version = j.version || null;
    out.mode = j.mode || null;
  } catch {
    return out;
  }
  if (token && isLoopbackUrl(daemonUrl)) {
    try {
      const r = await fetchFn(`${daemonUrl}/state`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2500),
      });
      if (r.ok) {
        const st = await r.json().catch(() => null);
        if (st && typeof st === "object") {
          out.vm = st.vm || "off";
          out.workspaceId = st.workspaceId || "default";
        }
      }
    } catch { /* status is best-effort; pill says daemon up */ }
  }
  return out;
}

export async function probeOllama({ host = OLLAMA_DEFAULT_HOST, model = null, fetchFn = fetch } = {}) {
  try {
    const url = new URL(String(host || OLLAMA_DEFAULT_HOST));
    const loopback = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i.test(url.hostname);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.protocol === "http:" && !loopback)) {
      return { host, online: false, models: [], modelPulled: false, error: "Ollama host must use https unless it is loopback" };
    }
    host = url.origin;
    const r = await fetchFn(`${host}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { host, online: false, models: [], modelPulled: false };
    const j = await r.json().catch(() => ({}));
    const models = (j.models || []).map((m) => String(m.name || m.model || "")).filter(Boolean);
    const pulled = !!model && (models.includes(model) || models.includes(`${model}:latest`));
    return { host, online: true, models, modelPulled: pulled };
  } catch {
    return { host, online: false, models: [], modelPulled: false };
  }
}

/** Probe host tools for the runtime matrix (injectable exec for tests). */
export function probeRuntimeTools({ platform = process.platform, exec = null, tools = null } = {}) {
  if (tools) return { platform, ...tools };
  const run = exec || ((cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 8000 });
    return { ok: r.status === 0, stdout: r.stdout || "", stderr: r.stderr || "" };
  });
  const has = (cmd, args = ["--version"]) => {
    try { return run(cmd, args).ok; } catch { return false; }
  };
  const hasDocker = has("docker");
  const hasPodman = has("podman");
  const dockerUp = hasDocker && (() => { try { return run("docker", ["info", "--format", "{{.ServerVersion}}"]).ok; } catch { return false; } })();
  const podmanUp = hasPodman && (() => { try { return run("podman", ["info"]).ok; } catch { return false; } })();
  const hasWsl = platform === "win32" ? has("wsl.exe", ["--status"]) : false;
  return {
    platform,
    hasDocker,
    dockerUp,
    hasPodman,
    podmanUp,
    hasWsl,
    hasColima: has("colima"),
    hasOrbStack: platform === "darwin" ? (has("orb") || fs.existsSync("/Applications/OrbStack.app")) : false,
    hasDockerDesktop: platform === "darwin" ? fs.existsSync("/Applications/Docker.app") : hasDocker,
    hasAgentCli: has(process.env.WINKIT_CLAUDE_BIN || "claude"),
  };
}

/* ───────────────────────── status pill ───────────────────────── */

/**
 * Build the full runtime status payload used by the UI pill and CLI.
 * All probes are injectable so tests drive macOS/Linux/Windows, online/offline
 * daemon and Ollama states without touching the real machine.
 */
export async function runtimeStatus({
  prefix = path.join(os.homedir(), ".winkit"),
  daemonUrl = "http://127.0.0.1:7777",
  token = null,
  fetchFn = fetch,
  platform = process.platform,
  arch = process.arch,
  host = null,
  tools = null,
  helperState = undefined,
  snapshot = undefined,
  probeTools = true,
  now = Date.now,
} = {}) {
  const osInfo = detectOsHost({ platform, arch });
  const hw = host || detectHardware({ platform, arch });
  const toolProbe = probeTools
    ? probeRuntimeTools({ platform, tools })
    : { platform, hasDocker: false, hasPodman: false, hasWsl: false };
  const matrix = runtimeMatrix({ ...toolProbe, arch, vm: true });
  const daemon = await probeDaemon(daemonUrl, { fetchFn, token });
  const helper = helperState !== undefined ? helperState : readHelperState(prefix);
  const ollamaHost = helper?.ollamaHost || OLLAMA_DEFAULT_HOST;
  const model = helper?.model || null;
  const ollama = await probeOllama({ host: ollamaHost, model, fetchFn });
  const snap = snapshot !== undefined ? snapshot : readRuntimeSnapshot(prefix);
  let error = null;
  if (daemon.mode === "runner" && !matrix.ok) error = matrix.errors[0]?.message || null;
  if (!daemon.up) error = null; // offline pill wins
  const pill = runtimePill({
    daemonUp: daemon.up,
    vm: daemon.vm,
    ollamaOnline: ollama.online,
    modelPulled: ollama.modelPulled,
    runtime: matrix,
    error,
  });
  const caps = clampRuntimeCaps({
    requested: snap?.compute || helper?.vm || {},
    host: { platform, cores: hw.cores, memGb: hw.ramGb, diskFreeGb: hw.diskFreeGb ?? 0 },
  });
  return {
    ok: true,
    t: now(),
    pill,
    os: osInfo,
    runtime: {
      selected: matrix.selected ? { id: matrix.selected.id, kind: matrix.selected.kind, runtime: matrix.selected.runtime, label: matrix.selected.label, ready: matrix.selected.ready } : null,
      candidates: matrix.candidates,
      errors: matrix.errors,
      warnings: matrix.warnings,
    },
    daemon,
    ollama: { ...ollama, model },
    vm: { state: daemon.vm, workspaceId: daemon.workspaceId },
    hardware: { platform: hw.platform, arch: hw.arch, cores: hw.cores, ramGb: hw.ramGb, diskFreeGb: hw.diskFreeGb, gpu: hw.gpu },
    helper: helper ? { installedAt: helper.installedAt || null, model: helper.model || null, vm: helper.vm || null } : null,
    caps,
    egress: safeRuntimeEgress(),
    snapshot: snap ? { savedAt: snap.savedAt, workspaceId: snap.workspaceId, model: snap.model, compute: snap.compute, persist: snap.persist } : null,
    recovery: [...matrix.errors.map((e) => e.recovery), ...(pill.recovery ? [pill.recovery] : [])].filter(Boolean),
  };
}

/* ───────────────────────── snapshot / resume ───────────────────────── */

export async function snapshotRuntime({
  prefix,
  workspaceId = "default",
  model = null,
  vm = null,
  compute = null,
  egress = null,
  persist = true,
  savedAt = new Date().toISOString(),
} = {}) {
  if (!prefix) throw new Error("snapshotRuntime needs a prefix");
  const helper = readHelperState(prefix);
  const chosenModel = model || helper?.model || null;
  const chosenVm = vm || helper?.vm || null;
  const chosenCompute = compute || (chosenVm ? { cpus: chosenVm.cpus, memGb: chosenVm.memGb, diskGb: chosenVm.diskGb } : null);
  const snapshot = buildRuntimeSnapshot({
    workspaceId, model: chosenModel, vm: chosenVm, compute: chosenCompute,
    egress: egress || safeRuntimeEgress(), persist, savedAt,
  });
  const file = writeRuntimeSnapshot(prefix, snapshot);
  return { ok: true, file, snapshot };
}

export function readOperatorToken(prefix) {
  try {
    const f = path.join(prefix, "token");
    const st = fs.lstatSync(f);
    if (st.isSymbolicLink() || !st.isFile()) return "";
    return fs.readFileSync(f, "utf8").trim();
  } catch {
    return "";
  }
}

function isLoopbackUrl(u) {
  try {
    const h = new URL(u).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Resume a saved runtime snapshot: ensure the model is present (reusing
 * ensureOllama — no sudo, resumes a partial pull) and ask the loopback daemon
 * to start the workspace VM with the saved compute caps.
 */
export async function resumeRuntime({
  prefix,
  daemonUrl = "http://127.0.0.1:7777",
  token = null,
  fetchFn = fetch,
  platform = process.platform,
  arch = process.arch,
  ensureOllama = null,
  onEvent = null,
  deps = {},
} = {}) {
  const emit = (ev) => { if (onEvent) { try { onEvent(ev); } catch { /* best-effort */ } } };
  const snapshot = readRuntimeSnapshot(prefix);
  if (!snapshot) {
    return { ok: false, code: "NO_SNAPSHOT", error: "no runtime snapshot found", recovery: "Run the helper first (or `runtime snapshot`), then resume." };
  }
  const check = validateRuntimeSnapshot(snapshot);
  if (!check.ok) return { ok: false, code: "BAD_SNAPSHOT", error: check.error, recovery: "Take a fresh snapshot with `runtime snapshot`." };
  const events = [];
  const push = (ev) => { const e = { at: Date.now(), ...ev }; events.push(e); emit(e); };

  let modelOk = true;
  let modelError = null;
  if (snapshot.model) {
    push({ type: "runtime", phase: "resume", step: "model", model: snapshot.model });
    try {
      const ensure = ensureOllama || ensureOllamaImpl;
      await ensure({
        prefix, model: snapshot.model, platform, arch, deps: { ...deps, fetch: fetchFn },
        onEvent: (ev) => push({ ...ev, step: "model" }),
      });
    } catch (e) {
      modelOk = false;
      modelError = String(e?.message || e);
      push({ type: "runtime", phase: "error", step: "model", message: modelError });
    }
  }

  let vmResult = { ok: true, skipped: true, detail: snapshot.vm ? "VM resume skipped" : "no VM in snapshot" };
  if (snapshot.vm) {
    push({ type: "runtime", phase: "resume", step: "vm", compute: snapshot.compute });
    if (!isLoopbackUrl(daemonUrl)) {
      vmResult = { ok: false, detail: `refusing to send the operator token to non-loopback daemon ${daemonUrl}` };
    } else {
      const opToken = token || readOperatorToken(prefix);
      if (!opToken) {
        vmResult = { ok: false, detail: "daemon operator token not found; start the daemon first (winkit start)" };
      } else {
        try {
          const res = await fetchFn(`${daemonUrl}/vm/start`, {
            method: "POST",
            headers: { authorization: `Bearer ${opToken}`, "content-type": "application/json" },
            body: JSON.stringify({
              workspaceId: snapshot.workspaceId,
              compute: snapshot.compute?.cpus && snapshot.compute?.memGb ? {
                auto: false,
                cpus: snapshot.compute.cpus,
                memGb: snapshot.compute.memGb,
                ...(snapshot.compute.diskGb ? { diskGb: snapshot.compute.diskGb } : {}),
              } : undefined,
            }),
            signal: AbortSignal.timeout(deps.timeoutMs ?? 600_000),
          });
          const text = await res.text();
          let err = null;
          for (const line of String(text || "").split("\n")) {
            if (!line.trim()) continue;
            try {
              const ev = JSON.parse(line);
              if (ev.type === "error") err = String(ev.message || "VM start failed");
              if (ev.type === "ready") push({ type: "runtime", phase: "resume", step: "vm", ready: true, action: ev.action || null });
            } catch { /* non-JSON log line */ }
          }
          if (!res.ok || err) vmResult = { ok: false, detail: err || `daemon /vm/start returned ${res.status}` };
          else vmResult = { ok: true, detail: "VM resumed via daemon /vm/start" };
        } catch (e) {
          vmResult = { ok: false, detail: `could not reach daemon for VM resume: ${String(e?.message || e)}` };
        }
      }
    }
    if (!vmResult.ok) push({ type: "runtime", phase: "error", step: "vm", message: vmResult.detail });
  }

  const ok = modelOk && vmResult.ok;
  const recovery = !ok
    ? (!modelOk ? `Model step failed: ${modelError}. Check disk/connection and re-run resume (the pull resumes).`
      : `VM step failed: ${vmResult.detail}. Start Docker/Podman or run POST /vm/start from the app.`)
    : null;
  push({ type: "runtime", phase: "done", ok, modelOk, vmOk: vmResult.ok });
  return {
    ok,
    snapshot,
    model: { ok: modelOk, error: modelError },
    vm: vmResult,
    events,
    ...(recovery ? { error: recovery, recovery } : {}),
  };
}

/* ───────────────────────── CLI ───────────────────────── */

export async function runRuntimeCli(argv = [], deps = {}) {
  const out = deps.log || ((s) => { if (!deps.json) console.log(String(s).replace(/[\r\n]+/g, " ")); });
  const opts = {
    prefix: process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"),
    daemonUrl: "http://127.0.0.1:7777",
    json: false,
    command: null,
    workspace: "default",
    model: null,
    open: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--prefix") opts.prefix = val();
    else if (a === "--daemon-url") opts.daemonUrl = val();
    else if (a === "--workspace") opts.workspace = val();
    else if (a === "--model") opts.model = val();
    else if (a === "--json") opts.json = true;
    else if (a === "--open") opts.open = true;
    else if (a === "--help" || a === "-h") opts.command = "help";
    else if (!a.startsWith("-") && !opts.command) opts.command = a;
    else throw new Error(`unknown option ${a}`);
  }
  opts.prefix = path.resolve(opts.prefix.replace(/^~(?=$|\/)/, os.homedir()));
  const help = `Winkit runtime\n\nUsage: node scripts/runtime.mjs [options] <status|snapshot|resume>\n\n  status     Show the UI pill payload (daemon, VM, Ollama model, caps, egress, recovery)\n  snapshot   Save the runtime manifest (<prefix>/runtime/snapshot.json; no secrets)\n  resume     Start the model + VM from the saved snapshot\n\nOptions:\n  --prefix <dir>       Install root (default: ~/.winkit)\n  --daemon-url <url>   Daemon base (default: http://127.0.0.1:7777)\n  --workspace <id>     Workspace id for snapshot/resume (default: default)\n  --model <id>         Model override for snapshot/resume\n  --json               Machine-readable output\n  -h, --help           This help\n`;
  if (!opts.command || opts.command === "help") { console.log(help); return { code: 0 }; }
  const token = deps.token ?? readOperatorToken(opts.prefix);
  if (opts.command === "status") {
    const status = await runtimeStatus({ prefix: opts.prefix, daemonUrl: opts.daemonUrl, token, fetchFn: deps.fetch, platform: deps.platform, tools: deps.tools, host: deps.host, probeTools: deps.probeTools });
    if (opts.json) console.log(JSON.stringify(status, null, 2));
    else {
      out(`\nRuntime pill: [${status.pill.state}] ${status.pill.label} — ${status.pill.detail}\n`);
      out(`  os      ${status.os.label}`);
      out(`  runtime ${status.runtime.selected ? `${status.runtime.selected.label} (${status.runtime.selected.kind})` : "none"}`);
      out(`  daemon  ${status.daemon.up ? `up (${status.daemon.version || "version unknown"})` : "offline"}  vm=${status.vm.state}`);
      out(`  model   ${status.ollama.model || "none"}  ollama=${status.ollama.online ? "online" : "offline"}  pulled=${status.ollama.modelPulled}`);
      out(`  caps    ${status.caps.cpus} CPU / ${status.caps.memGb} GB RAM / ${status.caps.diskGb} GB disk`);
      out(`  egress  ${status.egress.policy} (${status.egress.allowlist.length} hosts)\n`);
      for (const r of status.recovery) out(`  fix     ${r}`);
    }
    return { code: 0, status };
  }
  if (opts.command === "snapshot") {
    const r = await snapshotRuntime({ prefix: opts.prefix, workspaceId: opts.workspace, model: opts.model });
    if (opts.json) console.log(JSON.stringify(r, null, 2));
    else out(`\nSnapshot saved: ${r.file}\n  workspace ${r.snapshot.workspaceId} · model ${r.snapshot.model || "none"} · vm ${r.snapshot.vm ? `${r.snapshot.vm.cpus} CPU / ${r.snapshot.vm.memGb} GB` : "none"}\n`);
    return { code: 0, ...r };
  }
  if (opts.command === "resume") {
    const events = [];
    const r = await resumeRuntime({
      prefix: opts.prefix, daemonUrl: opts.daemonUrl, token, fetchFn: deps.fetch,
      platform: deps.platform, deps: deps.deps,
      ensureOllama: deps.ensureOllama,
      onEvent: (ev) => { events.push(ev); if (!opts.json && ev.type === "runtime") out(`  ${ev.phase}${ev.step ? `/${ev.step}` : ""}${ev.message ? `: ${ev.message}` : ""}${ev.ok !== undefined ? ` ok=${ev.ok}` : ""}`); },
    });
    if (opts.json) console.log(JSON.stringify({ ...r, events }, null, 2));
    else if (r.ok) out("\nRuntime resumed: model ready, VM started.\n");
    else out(`\nResume stopped: ${r.error}\n  fix: ${r.recovery}\n`);
    return { code: r.ok ? 0 : 1, ...r, events };
  }
  console.error(`unknown runtime command ${opts.command}; try --help`);
  return { code: 2 };
}
