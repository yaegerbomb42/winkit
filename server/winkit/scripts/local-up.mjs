#!/usr/bin/env node
// Winkit LOCAL stack in one command: `make winkit-local` (repo root) / `npm run local` here.
//
// Why host processes, not compose: local VM powering (computer-use) needs the
// daemon on the HOST — the containerized runner has no Docker CLI/socket by
// design and can never start your VM. So the easy local path is:
//   host daemon (public/winkit.mjs, Docker deferred until /vm/start)
//   + host Next.js dev server (scripts/dev.mjs handles both, with WINKIT_LOCAL_AUTOPAIR=1)
//   + your Docker engine (Colima / Docker Desktop / OrbStack) only when the VM starts.
// The browser auto-boot then starts the VM; the always-on Oracle VPS runner
// (https://147-224-158-118.sslip.io/winkit/health) stays the hosted-24/7 option
// via the in-UI Compute toggle (admin + configured VPS only).
//
//   node scripts/local-up.mjs [--vm] [--docker] [--no-open] [--takeover] [--down]
//
//   (default)  preflight (ports, Docker engine size) -> npm ci if needed -> scripts/dev.mjs
//   --vm       also ensure the Docker engine is UP before dev starts (VM prewarm is
//              then one click in the UI; engine-size guidance is stricter)
//   --docker   legacy container stack (deploy/selfhost compose; NO local VM powering)
//   --takeover kill whatever currently listens on 3000/7777 (explicit opt-in only)
//   --down     --docker: compose down. host mode: stop with Ctrl-C in the dev terminal.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const args = new Set(process.argv.slice(2));
const WEB_PORT = Number(process.env.PORT || 3000);
const DAEMON_PORT = Number(process.env.WINKIT_DAEMON_PORT || process.env.WINKIT_PORT || 7777);
const useVm = args.has("--vm");
const useDockerMode = args.has("--docker");
const noOpen = args.has("--no-open");
const takeover = args.has("--takeover");
const down = args.has("--down");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sh(cmd, cmdArgs, opts = {}) {
  return spawnSync(cmd, cmdArgs, { encoding: "utf8", timeout: 20000, ...opts });
}
function dockerInfo() {
  const r = sh("docker", ["info", "--format", "{{.NCPU}}|{{.MemTotal}}|{{.Name}}"]);
  if (r.status !== 0) return null;
  const [cpus, mem, name] = String(r.stdout || "").trim().split("|");
  return { cpus: Number(cpus) || 0, memBytes: Number(mem) || 0, name: name || "", context: String(sh("docker", ["context", "show"]).stdout || "").trim() };
}
function portOwners(port) {
  if (process.platform === "linux") {
    const r = sh("ss", ["-ltnp", `sport = :${port}`]);
    const pids = [...new Set([...String(r.stdout || "").matchAll(/pid=(\d+)/g)].map((m) => m[1]))];
    return pids.map((pid) => ({ pid, cmd: String(sh("ps", ["-p", pid, "-o", "command="]).stdout || "").trim() }));
  }
  if (process.platform === "darwin") {
    const r = sh("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
    const pids = [...new Set(String(r.stdout || "").split(/\s+/).map((s) => s.trim()).filter(Boolean))];
    return pids.map((pid) => {
      const cmd = String(sh("ps", ["-p", pid, "-o", "command="]).stdout || "").trim();
      return { pid, cmd };
    });
  }
  return [];
}
function openBrowser(url) {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(opener, [url], { stdio: "ignore", detached: true }).unref();
}
async function fetchOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "manual" });
    return res.status >= 200 && res.status < 400;
  } catch { return false; }
}

// Pure decision helpers (unit-tested in tests/winkit-local.test.mjs via dynamic import guard).
export function assessEngine(info, { vm = false } = {}) {
  const wantCpus = vm ? 6 : 4;
  const wantMemGiB = vm ? 12 : 8;
  const haveGiB = info ? info.memBytes / 1024 ** 3 : 0;
  const problems = [];
  if (!info) problems.push("unreachable");
  else {
    if (info.cpus < wantCpus) problems.push(`cpus ${info.cpus} < ${wantCpus}`);
    if (haveGiB < wantMemGiB) problems.push(`memory ${haveGiB.toFixed(1)}GiB < ${wantMemGiB}GiB`);
  }
  return { ok: problems.length === 0, wantCpus, wantMemGiB, haveGiB, problems };
}
export function resizeHint(info) {
  if (info?.context === "colima") {
    return "colima stop && colima start --cpu 6 --memory 12 --disk 60   # keeps your existing VM images; containers stop while resizing";
  }
  return "Increase CPU/memory for your Docker engine (Docker Desktop: Settings → Resources; OrbStack: Settings → Resources), then restart it.";
}

async function ensureDocker({ required }) {
  let info = dockerInfo();
  if (info) return info;
  if (!required) {
    console.log("Docker engine not reachable right now — the VM will start it on demand when you click into Winkit (ensureDockerRunning in the daemon).");
    return null;
  }
  console.log("Docker engine is down — starting it…");
  const provider = process.env.WINKIT_DOCKER_PROVIDER || "";
  if (provider === "colima" || (!provider && sh("which", ["colima"]).status === 0 && String(sh("docker", ["context", "show"]).stdout || "").includes("colima"))) {
    spawnSync("colima", ["start"], { stdio: "inherit", timeout: 300000 });
  } else if (process.platform === "darwin" && fs.existsSync("/Applications/Docker.app")) {
    spawn("open", ["-g", "-a", "Docker"], { stdio: "ignore", detached: true }).unref();
  } else if (sh("which", ["colima"]).status === 0) {
    spawnSync("colima", ["start"], { stdio: "inherit", timeout: 300000 });
  } else {
    const podman = sh("which", ["podman"]).status === 0;
    console.error(podman
      ? "Podman found, but the Winkit VM drives a Docker-compatible engine. Start its Docker socket (podman machine start + podman system service / DOCKER_HOST), or install Colima/Docker, then re-run. Nothing was auto-installed."
      : "No Docker engine found. Install Colima (macOS, license-clean) or Docker, then re-run. Nothing was auto-installed.");
    process.exit(1);
  }
  const deadline = Date.now() + 240_000;
  while (!dockerInfo()) {
    if (Date.now() > deadline) { console.error("Docker did not come up within 4 minutes. Open your Docker app once, then re-run."); process.exit(1); }
    await sleep(3000);
  }
  info = dockerInfo();
  console.log("Docker is up. ✓");
  return info;
}

function preflightPorts() {
  for (const port of [WEB_PORT, DAEMON_PORT]) {
    const owners = portOwners(port);
    if (!owners.length) continue;
    console.log(`Port ${port} is already in use by:`);
    for (const o of owners) console.log(`  PID ${o.pid}: ${o.cmd.slice(0, 180)}`);
    if (!takeover) {
      console.error(`\nRefusing to adopt/shadow a foreign process on :${port}. Stop it yourself, or re-run with --takeover to kill it explicitly.`);
      console.error("(A stale Winkit from another checkout is fine to kill — but only you should decide that.)");
      process.exit(1);
    }
    console.log(`--takeover: killing PID(s) ${owners.map((o) => o.pid).join(", ")} on :${port}`);
    for (const o of owners) { try { process.kill(Number(o.pid), "SIGTERM"); } catch {} }
  }
}

async function runDockerMode() {
  const compose = ["compose", "-f", path.join(root, "deploy/selfhost/docker-compose.yml")];
  if (down) {
    spawnSync("docker", [...compose, "down"], { cwd: root, stdio: "inherit" });
    console.log("Local container stack stopped (volumes kept). Note: this mode cannot power a local VM.");
    return;
  }
  const envPath = path.join(root, "deploy/selfhost/.env");
  const envExample = path.join(root, "deploy/selfhost/.env.example");
  if (!fs.existsSync(envPath) && fs.existsSync(envExample)) fs.copyFileSync(envExample, envPath);
  console.log("Building + starting container stack (web :3000 + runner :7777)…");
  const r = spawnSync("docker", [...compose, "up", "-d", "--build"], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) { console.error("docker compose failed."); process.exit(1); }
  for (const [url, label] of [["http://127.0.0.1:7777/health", "runner"], [`http://127.0.0.1:${WEB_PORT}/api/health`, "web"]]) {
    let ok = false;
    for (let i = 0; i < 45 && !ok; i++) { ok = await fetchOk(url); if (!ok) await sleep(2000); }
    console.log(ok ? `${label} healthy. ✓` : `${label} not healthy yet — docker compose -f deploy/selfhost/docker-compose.yml logs ${label}`);
  }
  console.log("\nWinkit (container mode, no local VM): http://127.0.0.1:3000");
  console.log("For local VM powering use the default host mode: npm run local");
  if (!noOpen) openBrowser(`http://127.0.0.1:${WEB_PORT}`);
}

async function runHostMode() {
  // Deps first (minutes on first run, then instant).
  if (!fs.existsSync(path.join(root, "node_modules/next"))) {
    console.log("node_modules/next missing — running `npm ci` (first run only, a few minutes)…");
    const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" });
    if (r.status !== 0) { console.error("npm ci failed."); process.exit(1); }
  }

  preflightPorts();

  const info = await ensureDocker({ required: useVm });
  if (info) {
    const a = assessEngine(info, { vm: useVm });
    console.log(`Docker: context=${info.context || "?"} ${info.cpus} CPU, ${(info.memBytes / 1024 ** 3).toFixed(1)} GiB.` + (useVm ? " (VM mode)" : ""));
    if (!a.ok) {
      console.log(`⚠ Engine is undersized for ${useVm ? "VM powering" : "comfortable VM use"}: ${a.problems.join("; ")} (want ≥${a.wantCpus} CPU / ≥${a.wantMemGiB} GiB).`);
      console.log(`  Resize: ${resizeHint(info)}`);
      console.log("  Continuing anyway — the web + daemon work fine; only the VM gets clamped to the engine size.");
    }
  }

  console.log("\nStarting Winkit (host daemon + Next dev, auto-pair on) — Ctrl-C stops both.");
  console.log(`Web: http://127.0.0.1:${WEB_PORT} · Daemon: http://127.0.0.1:${DAEMON_PORT}/health`);
  console.log("Hosted 24/7 alternative: Oracle VPS runner via the in-UI Compute toggle (admins).");
  if (useVm) console.log("VM: engine is up; the web app auto-boots your local VM container on first paint (one click to stop/resize in the UI).");
  const child = spawn("node", ["scripts/dev.mjs"], { cwd: root, stdio: "inherit" });
  // dev.mjs owns daemon+web; if it exits (or Ctrl-C), mirror its code.
  const stop = () => { try { child.kill("SIGINT"); } catch {} };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (!noOpen) {
    (async () => {
      for (let i = 0; i < 90; i++) {
        if (await fetchOk(`http://127.0.0.1:${WEB_PORT}/`)) { console.log("Web is up — opening browser. ✓"); openBrowser(`http://127.0.0.1:${WEB_PORT}`); return; }
        await sleep(2000);
      }
    })();
  }
  child.on("exit", (code) => process.exit(code ?? 0));
}

// Symlink-safe self-invocation (see install.mjs invokedDirectly).
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();
if (isMain) {
  console.log("Winkit local" + (useVm ? " + VM" : "") + (useDockerMode ? " (container mode)" : " (host mode)") + "\n");
  (useDockerMode ? runDockerMode() : runHostMode()).catch((e) => { console.error(e); process.exit(1); });
}
