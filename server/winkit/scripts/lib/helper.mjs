// Helper-installer orchestration (focus plan lane 1): hardware detection,
// user-local Ollama install/start/model pull, and VM creation through the
// daemon's existing /vm/start. Pure decisions live in shared/hardware.mjs;
// everything here is I/O with injectable seams (exec / fetch / spawn) so
// tests drive every branch with mock hardware and no Ollama/GPU present.
//
// Rules: never sudo, never touch a system Ollama install we did not create,
// never read/print provider keys. The operator token is read only to call
// the loopback daemon (same precedent as scripts/doctor.mjs) and is never
// logged or written anywhere.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { writeFileAtomicSync } from "./atomic-write.mjs";
import {
  OLLAMA_DEFAULT_HOST,
  normalizeHardware,
  parseLspciGpu,
  parseMeminfoGb,
  parseNvidiaSmi,
  parseSystemProfilerDisplays,
  recommendSetup,
} from "../../shared/hardware.mjs";
import { scrubEnv } from "./install-config.mjs";
import { createClock, elapsed, roundMs } from "./timing.mjs";

export { recommendSetup };

export const HELPER_FORMAT = "winkit-helper";
export const HELPER_VERSION = 1;

/* ───────────────────────── hardware detection ───────────────────────── */

function defaultExec(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 20_000, env: scrubEnv(process.env) });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function freeDiskGb(dir) {
  try {
    const st = fs.statfsSync(dir);
    return Math.round(((st.bavail * st.bsize) / 1024 ** 3) * 10) / 10;
  } catch {
    return null;
  }
}

/**
 * Probe this machine. All probes are best-effort: a missing tool degrades
 * to "unknown GPU" rather than failing the install. `deps` injects
 * platform/arch/cpus/totalMem/exec/readFile for fixture tests.
 */
export function detectHardware(deps = {}) {
  const platform = deps.platform || process.platform;
  const arch = deps.arch || process.arch;
  const exec = deps.exec || defaultExec;
  const readFile = deps.readFile || ((p) => fs.readFileSync(p, "utf8"));
  const cpus = deps.cpus || os.cpus();
  const cores = Array.isArray(cpus) ? cpus.length : Number(cpus) || 1;
  let cpuModel = Array.isArray(cpus) && cpus[0] ? String(cpus[0].model || "").trim() : "";
  let ramGb = Math.round(((deps.totalMemBytes ?? os.totalmem()) / 1024 ** 3) * 10) / 10;
  let gpu = null;

  const tryExec = (cmd, args) => {
    try {
      const r = exec(cmd, args);
      return r && r.ok ? String(r.stdout || "") : "";
    } catch {
      return "";
    }
  };

  if (platform === "darwin") {
    cpuModel = tryExec("sysctl", ["-n", "machdep.cpu.brand_string"]).trim() || cpuModel;
    const memsize = Number(tryExec("sysctl", ["-n", "hw.memsize"]).trim());
    if (memsize > 0) ramGb = Math.round((memsize / 1024 ** 3) * 10) / 10;
    gpu = parseSystemProfilerDisplays(tryExec("system_profiler", ["SPDisplaysDataType", "-json"]));
    if (gpu && gpu.unified) gpu = { ...gpu, vramGb: ramGb };
  } else if (platform === "linux") {
    try {
      const fromMeminfo = parseMeminfoGb(readFile("/proc/meminfo"));
      if (fromMeminfo > 0) ramGb = fromMeminfo;
    } catch { /* os.totalmem() already filled ramGb */ }
    gpu = parseNvidiaSmi(tryExec("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]));
    if (!gpu) {
      // AMD VRAM via sysfs (bytes) when the driver exposes it.
      try {
        const cards = deps.amdCards || fs.readdirSync("/sys/class/drm").filter((d) => /^card\d+$/.test(d));
        for (const card of cards) {
          const bytes = Number(String(readFile(`/sys/class/drm/${card}/device/mem_info_vram_total`)).trim());
          if (bytes > 0) {
            gpu = { vendor: "amd", model: "AMD GPU", vramGb: Math.round((bytes / 1024 ** 3) * 10) / 10, unified: false };
            break;
          }
        }
      } catch { /* no AMD sysfs */ }
    }
    if (!gpu) gpu = parseLspciGpu(tryExec("lspci", []));
  }

  return normalizeHardware({
    platform,
    arch,
    cpuModel,
    cores,
    ramGb,
    diskFreeGb: deps.diskFreeGb !== undefined ? deps.diskFreeGb : freeDiskGb(deps.diskDir || os.homedir()),
    gpu,
  });
}

export function describeHardware(hw) {
  const h = normalizeHardware(hw);
  const gpu = h.gpu
    ? `${h.gpu.model || h.gpu.vendor}${h.gpu.unified ? " (unified memory)" : h.gpu.vramGb ? ` (${h.gpu.vramGb} GB VRAM)` : ""}`
    : "no discrete GPU detected (CPU inference)";
  return `${h.platform} ${h.arch} · ${h.cores} cores${h.cpuModel ? ` (${h.cpuModel})` : ""} · ${h.ramGb} GB RAM · ${gpu}${h.diskFreeGb != null ? ` · ${h.diskFreeGb} GB disk free` : ""}`;
}

/* ───────────────────────── Ollama ───────────────────────── */

/** Official user-local download (no sudo, no system service).
 * Linux archives are .tar.zst (the old .tgz names 404 — verified against
 * ollama.com/download, which redirects to the latest GitHub release). */
export function ollamaDownload(platform, arch) {
  if (platform === "darwin") return { url: "https://ollama.com/download/Ollama-darwin.zip", kind: "zip" };
  if (platform === "linux" && (arch === "x64" || arch === "amd64")) return { url: "https://ollama.com/download/ollama-linux-amd64.tar.zst", kind: "tar.zst" };
  if (platform === "linux" && (arch === "arm64" || arch === "aarch64")) return { url: "https://ollama.com/download/ollama-linux-arm64.tar.zst", kind: "tar.zst" };
  return null;
}

/** Where a helper-installed Ollama lives under the prefix. */
export function helperOllamaPaths(prefix, platform = process.platform) {
  const dir = path.join(prefix, "ollama");
  const bin = platform === "darwin"
    ? path.join(dir, "Ollama.app", "Contents", "Resources", "ollama")
    : path.join(dir, "bin", "ollama");
  return { dir, bin };
}

async function fetchJson(fetchFn, url, opts = {}, timeoutMs = 3000) {
  try {
    const res = await fetchFn(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

/** Installed model ids from /api/tags, or null when Ollama is unreachable. */
export async function ollamaInstalledModels(host, fetchFn = fetch) {
  const j = await fetchJson(fetchFn, `${host}/api/tags`);
  if (!j || !Array.isArray(j.models)) return null;
  return j.models.map((m) => String(m.name || m.model || "")).filter(Boolean);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Ensure Ollama is installed, running, and has `model` pulled.
 * Idempotent: a reachable API, an existing binary, and an already-pulled
 * model are all reused. Returns step records; throws only on hard failure
 * with an honest, actionable message.
 */
/** Parse Ollama pull NDJSON progress lines into {status, pct, ...} events. */
export function parsePullProgress(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      const j = JSON.parse(t);
      if (!j || typeof j !== "object") continue;
      const total = Number(j.total) || null;
      const completed = Number(j.completed) || null;
      out.push({
        status: String(j.status || j.digest || "pulling"),
        digest: j.digest ? String(j.digest) : null,
        total,
        completed,
        pct: total && completed != null ? Math.min(100, Math.round((completed / total) * 100)) : null,
      });
    } catch { /* non-JSON progress noise */ }
  }
  return out;
}

export async function ensureOllama({ prefix, model, host = OLLAMA_DEFAULT_HOST, platform = process.platform, arch = process.arch, gpuVendor = "", onEvent = null, deps = {} }) {
  const emit = (event) => {
    const sink = onEvent || deps.onEvent || null;
    if (!sink) return;
    try { sink({ type: "ollama", at: Date.now(), ...event }); } catch { /* progress is best-effort */ }
  };
  const exec = deps.exec || ((cmd, args, opts) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", env: scrubEnv(process.env), ...opts });
    return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
  });
  const fetchFn = deps.fetch || fetch;
  const spawnFn = deps.spawn || spawn;
  const clock = deps.clock || createClock();
  const steps = [];
  const record = (id, status, detail, ms = null) => steps.push({ id, status, detail, ms });

  emit({ phase: "detect", host, model });
  const probeStart = clock.now();
  let installed = await ollamaInstalledModels(host, fetchFn);
  let bin = null;
  let installedByHelper = false;

  if (installed) {
    emit({ phase: "detect", host, online: true, models: installed.length });
    record("ollama", "ok", `Ollama already running at ${host}`, roundMs(elapsed(probeStart, clock)));
  } else {
    emit({ phase: "detect", host, online: false });
    const installStart = clock.now();
    const paths = helperOllamaPaths(prefix, platform);
    if (fs.existsSync(paths.bin)) bin = paths.bin;
    else if (exec("ollama", ["--version"]).ok) bin = "ollama";

    if (!bin) {
      const dl = ollamaDownload(platform, arch);
      if (!dl) throw new Error(`no user-local Ollama download for ${platform}/${arch}; install Ollama from https://ollama.com/download and re-run, or use --byo-key`);
      emit({ phase: "download", url: dl.url, kind: dl.kind, pct: 0 });
      fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
      const archive = path.join(paths.dir, path.basename(new URL(dl.url).pathname));
      const got = exec("curl", ["-fsSL", dl.url, "-o", archive], { stdio: deps.quiet ? "pipe" : "inherit" });
      if (!got.ok) throw new Error(`downloading Ollama failed (${dl.url}): ${(got.stderr || "").slice(-300) || "curl error"} — check your connection and re-run, or install from https://ollama.com/download`);
      emit({ phase: "download", url: dl.url, kind: dl.kind, pct: 100 });
      emit({ phase: "extract", kind: dl.kind });
      const extract = dl.kind === "zip"
        ? exec("ditto", ["-x", "-k", archive, paths.dir])
        : exec("tar", ["--zstd", "-xf", archive, "-C", paths.dir]);
      if (!extract.ok) throw new Error(`extracting Ollama failed: ${(extract.stderr || "").slice(-300)}${dl.kind === "tar.zst" ? " — the Linux archive needs zstd (install the zstd package), or install Ollama from https://ollama.com/download and re-run" : ""}`);
      fs.rmSync(archive, { force: true });
      if (platform === "linux" && gpuVendor === "amd" && arch !== "arm64") {
        // ROCm runtime is a separate overlay package; failure is a warning,
        // CPU inference still works.
        const rocm = path.join(paths.dir, "ollama-linux-amd64-rocm.tar.zst");
        const rocmStart = clock.now();
        const gotRocm = exec("curl", ["-fsSL", "https://ollama.com/download/ollama-linux-amd64-rocm.tar.zst", "-o", rocm]);
        if (gotRocm.ok) exec("tar", ["--zstd", "-xf", rocm, "-C", paths.dir]);
        fs.rmSync(rocm, { force: true });
        record("ollama-rocm", gotRocm.ok ? "ok" : "warn", gotRocm.ok ? "ROCm overlay installed for AMD GPU" : "ROCm overlay download failed; Ollama will run on CPU", roundMs(elapsed(rocmStart, clock)));
      }
      if (!fs.existsSync(paths.bin)) throw new Error(`Ollama archive extracted but ${paths.bin} is missing; install manually from https://ollama.com/download`);
      bin = paths.bin;
      installedByHelper = true;
      record("ollama", "ok", `Ollama installed user-locally under ${paths.dir} (no sudo)`, roundMs(elapsed(installStart, clock)));
    } else {
      record("ollama", "ok", `Ollama binary found (${bin === "ollama" ? "on PATH" : bin})`, roundMs(elapsed(installStart, clock)));
    }

    emit({ phase: "serve", host, binary: bin === "ollama" ? "ollama" : bin });
    // Start `ollama serve` detached, owned by the helper pid file so
    // uninstall/stop only ever signals a process we started.
    const serveStart = clock.now();
    const logDir = path.join(prefix, "logs");
    const svcDir = path.join(prefix, "service");
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(svcDir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(path.join(logDir, "ollama.log"), "a", 0o600);
    const child = spawnFn(bin, ["serve"], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...scrubEnv(process.env), OLLAMA_HOST: new URL(host).host },
    });
    child.unref?.();
    fs.closeSync(fd);
    fs.writeFileSync(path.join(svcDir, "ollama.pid"), JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), cmd: "ollama", script: bin }) + "\n", { mode: 0o600 });
    const deadline = Date.now() + (deps.startTimeoutMs ?? 30_000);
    while (!installed && Date.now() < deadline) {
      await sleep(deps.pollMs ?? 500);
      installed = await ollamaInstalledModels(host, fetchFn);
    }
    if (!installed) throw new Error(`Ollama did not answer at ${host} within 30s (see ${path.join(logDir, "ollama.log")}); if port 11434 is taken by something else, stop it and re-run`);
    emit({ phase: "serve", host, ready: true });
    record("ollama-serve", "ok", `Ollama serving at ${host}`, roundMs(elapsed(serveStart, clock)));
  }

  let pulledByHelper = false;
  if (installed.includes(model) || installed.some((m) => m === `${model}:latest`)) {
    emit({ phase: "pull", model, status: "already-pulled", pct: 100 });
    record("model", "skip", `${model} already pulled`);
  } else {
    const pullStart = clock.now();
    const pullBin = bin || (fs.existsSync(helperOllamaPaths(prefix, platform).bin) ? helperOllamaPaths(prefix, platform).bin : "ollama");
    emit({ phase: "pull", model, status: "starting", pct: 0 });
    const pull = exec(pullBin, ["pull", model], { stdio: deps.quiet ? "pipe" : "inherit", env: { ...scrubEnv(process.env), OLLAMA_HOST: new URL(host).host } });
    if (!pull.ok) throw new Error(`pulling ${model} failed: ${(pull.stderr || pull.stdout || "").slice(-400)} — check disk space/connection and re-run (the pull resumes)`);
    for (const ev of parsePullProgress(pull.stdout || "")) emit({ phase: "pull", model, ...ev });
    emit({ phase: "pull", model, status: "done", pct: 100 });
    pulledByHelper = true;
    record("model", "ok", `${model} pulled`, roundMs(elapsed(pullStart, clock)));
  }
  emit({ phase: "ready", host, model });
  return { steps, installedByHelper, pulledByHelper, host, model };
}

/* ───────────────────────── VM via daemon ───────────────────────── */

function isLoopbackUrl(u) {
  try {
    const h = new URL(u).hostname;
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Create/start the sized VM through the daemon's existing /vm/start
 * (daemon clampCompute stays authoritative). Loopback only; the operator
 * token is read from <prefix>/token and never logged. Non-fatal by
 * design: returns {ok:false, detail} so the caller can record a warning
 * and let the web app create the VM on first open instead.
 */
export async function startVmViaDaemon({ prefix, daemonUrl, vm, deps = {} }) {
  if (!vm) return { ok: false, skipped: true, detail: "VM skipped" };
  if (!isLoopbackUrl(daemonUrl)) return { ok: false, detail: `refusing to send the operator token to non-loopback daemon ${daemonUrl}` };
  const fetchFn = deps.fetch || fetch;
  let token = deps.token ?? null;
  if (token == null) {
    try { token = fs.readFileSync(path.join(prefix, "token"), "utf8").trim(); } catch { token = ""; }
  }
  if (!token) return { ok: false, detail: "no operator token yet; the VM will be created on first open in the web app" };
  try {
    const res = await fetchFn(`${daemonUrl}/vm/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ compute: { auto: false, cpus: vm.cpus, memGb: vm.memGb, diskGb: vm.diskGb } }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 600_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = JSON.parse(text).error || msg; } catch { /* keep status */ }
      return { ok: false, detail: `daemon refused VM start: ${msg}` };
    }
    let error = null;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === "error") error = String(ev.message || "VM start failed");
      } catch { /* non-JSON log line */ }
    }
    return error
      ? { ok: false, detail: `VM start failed: ${error}` }
      : { ok: true, detail: `VM created/started at ${vm.cpus} vCPU / ${vm.memGb} GB / ${vm.diskGb} GB disk` };
  } catch (e) {
    return { ok: false, detail: `could not reach daemon for VM start (${String(e.message || e)}); the VM will be created on first open in the web app` };
  }
}

/* ───────────────────────── helper state ───────────────────────── */

/** <prefix>/helper.json — the contract other lanes/UI read. No secrets. */
export function writeHelperState(prefix, state) {
  const file = path.join(prefix, "helper.json");
  writeFileAtomicSync(file, JSON.stringify({ format: HELPER_FORMAT, version: HELPER_VERSION, ...state }, null, 2) + "\n", { mode: 0o600, dirMode: 0o700 });
  return file;
}

export function readHelperState(prefix) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(prefix, "helper.json"), "utf8"));
    return j && j.format === HELPER_FORMAT ? j : null;
  } catch {
    return null;
  }
}
