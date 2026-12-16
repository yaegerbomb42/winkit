#!/usr/bin/env node
// 05-vm-doctor — WINKIT VM/daemon doctor + control CLI prototype (BUILDER-05).
//
// Pure Node builtins only (node:* + global fetch). No dependencies, no installs.
//
//   node scripts/vm-doctor.mjs doctor            # pass/warn/fail table (default)
//   node scripts/vm-doctor.mjs status            # daemon health summary (tolerates "down")
//   node scripts/vm-doctor.mjs heal              # DRY-RUN plan (default): safe fixes only
//   node scripts/vm-doctor.mjs heal --apply      # apply the safe set (see below)
//   node scripts/vm-doctor.mjs doctor --json     # machine-readable rows for a supervisor
//
// Read-only by default. The ONLY mutating path is `heal --apply`, and only for:
//   1. `docker rm <name>` (never -f, never -v) on containers named winkit-vm[-{id}]
//      whose Docker state is `exited`/`dead` — re-checked immediately before removal.
//   2. Unlinking *stale* *.pid / *.lock / *.sock files under ~/.winkit/run/** (and
//      ~/.winkit/*.pid|*.lock) when the daemon is NOT answering /ping and the pid in
//      the file is verifiably dead (or the unix socket refuses connections).
// It NEVER deletes workspaces, checkpoints, run journals, vault/session data, or
// anything under ~/.winkit/workspaces/**. It never starts/stops/pauses a container,
// never kills a process, and never runs a VM image just to probe it (a `docker exec`
// version probe is sent only to a container that is already running).
//
// Env: WINKIT_HOME (~/.winkit), WINKIT_PORT (7777), WINKIT_APP (http://localhost:3000).
// Exit codes: doctor -> 1 if any FAIL row; heal -> 1 if an --apply action failed;
//             status -> 0 even when the daemon is down (down is data, not a tool error);
//             usage errors -> 2.

import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

/* ───────────────────────── config (mirrors winkit.mjs) ───────────────────────── */

const HOME = path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
const DAEMON_PORT = Number(process.env.WINKIT_PORT || 7777);
const APP_URL = process.env.WINKIT_APP || "http://localhost:3000";
const APP_PORT = (() => { try { return Number(new URL(APP_URL).port) || 80; } catch { return 3000; } })();
// Host-side ports worth probing. Note 8787 is normally IN-VM only (secret bridge on
// 127.0.0.1 inside winkit-vm-{id}); on the host it should be free.
const PROBE_PORTS = [...new Set([APP_PORT, DAEMON_PORT, 8787])];
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.dirname(SCRIPT_DIR); // sprint/ lives inside apps/winkit

const VM_NAME_RE = /^winkit-vm(-[a-z0-9][a-z0-9_-]{1,47})?$/; // daemon containerName() + legacy "winkit-vm"
const STALE_EXT_RE = /\.(pid|lock|sock)$/i;
const PID_EXT_RE = /\.(pid|lock)$/i;

/* ───────────────────────── small helpers ───────────────────────── */

function runCmd(cmd, args, { timeout = 8000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 1 << 22 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
        out: String(stdout || "").trim(),
        err: String(stderr || "").trim(),
        enoent: !!(err && err.code === "ENOENT"),
      });
    });
  });
}

const firstLine = (s) => String(s || "").split("\n")[0].trim();

/** TCP connect probe: { open:true } | { open:false, error }. Never throws. */
function probeTcpPort(port, host = "127.0.0.1", timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done({ port, open: true }));
    sock.once("timeout", () => done({ port, open: false, error: "timeout" }));
    sock.once("error", (e) => done({ port, open: false, error: e.code || e.message }));
  });
}

/** Unix-socket connect probe (stale-socket detection). Never throws. */
function probeUnixSocket(sockPath, timeoutMs = 300) {
  return new Promise((resolve) => {
    const sock = net.createConnection(sockPath);
    const done = (r) => { sock.destroy(); resolve(r); };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done({ open: true }));
    sock.once("timeout", () => done({ open: false, error: "timeout" }));
    sock.once("error", (e) => done({ open: false, error: e.code || e.message }));
  });
}

/** HTTP probe with hard timeout. Returns { ok, status, body, error } — never throws. */
async function httpProbe(url, timeoutMs = 1500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    const text = await res.text().catch(() => "");
    let body = null;
    try { body = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, body, text: text.slice(0, 300) };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e.cause?.code || e.code || e.message || String(e) };
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false; // not a pid at all -> not alive
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === "EPERM"; } // EPERM = exists, owned by someone else
}

function withinHome(p) {
  const abs = path.resolve(p);
  return abs === HOME || abs.startsWith(HOME + path.sep);
}

/* ───────────────────────── docker (read-only) ───────────────────────── */

async function dockerVersion() {
  const r = await runCmd("docker", ["--version"], { timeout: 5000 });
  return { present: !r.enoent && (r.ok || r.out.length > 0), enoent: r.enoent, version: firstLine(r.out || r.err) };
}

/** Lists winkit-vm{,-{id}} containers. Read-only (`docker ps -a`). */
async function listVmContainers() {
  const r = await runCmd("docker", ["ps", "-a", "--filter", "name=winkit-vm", "--format", "{{json .}}"], { timeout: 10000 });
  if (r.enoent) return { ok: false, enoent: true, containers: [], error: "docker CLI not found on PATH" };
  if (!r.ok) return { ok: false, containers: [], error: firstLine(r.err) || "docker ps failed" };
  const containers = [];
  for (const line of r.out.split("\n")) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      const name = String(j.Names || j.Name || "").replace(/^\//, "");
      if (!VM_NAME_RE.test(name)) continue; // strict client-side filter (substring --filter is loose)
      containers.push({
        name,
        id: String(j.ID || "").slice(0, 12),
        image: String(j.Image || ""),
        state: String(j.State || "").toLowerCase(), // running|exited|paused|created|dead|restarting
        status: String(j.Status || ""),
        ports: String(j.Ports || ""),
      });
    } catch { /* skip unparseable line */ }
  }
  containers.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, containers };
}

async function dockerDaemonUp() {
  const r = await runCmd("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 6000 });
  return { up: r.ok && r.out.length > 0, server: firstLine(r.out), error: firstLine(r.err) };
}

/** Local winkit-vm:* image tags (read-only). */
async function listVmImages() {
  const r = await runCmd("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], { timeout: 8000 });
  if (!r.ok) return [];
  return r.out.split("\n").filter((s) => /^winkit-vm:/.test(s)).sort();
}

/* ───────────────────────── daemon probes ───────────────────────── */

/** GET /ping — the daemon's unauthenticated health route ({ winkit:true, version }). */
async function probeDaemonPing(port = DAEMON_PORT, timeoutMs = 1500) {
  const r = await httpProbe(`http://127.0.0.1:${port}/ping`, timeoutMs);
  const isWinkit = !!(r.body && r.body.winkit === true);
  return { ...r, port, isWinkit, version: r.body?.version || null };
}

/** GET /state — authenticated in the daemon; 401 here still proves the daemon is up. */
async function probeDaemonState(port = DAEMON_PORT) {
  return httpProbe(`http://127.0.0.1:${port}/state`, 1500);
}

/* ───────────────────────── ~/.winkit dirs ───────────────────────── */

// Dirs the daemon creates at boot via ensurePrivateDir() (HOME, image, run,
// checkpoints, workspaces, runs). All daemon-managed; missing = will-be-created.
const EXPECTED_DIRS = [
  { rel: "", label: "~/.winkit (WINKIT_HOME)" },
  { rel: "image", label: "~/.winkit/image (build context)" },
  { rel: "workspaces", label: "~/.winkit/workspaces" },
  { rel: "run", label: "~/.winkit/run (per-workspace runtime)" },
  { rel: "checkpoints", label: "~/.winkit/checkpoints (shadow git)" },
  { rel: "runs", label: "~/.winkit/runs (run journals)" },
];

function checkDir(rel, label) {
  const abs = rel ? path.join(HOME, rel) : HOME;
  let st = null;
  try { st = fs.lstatSync(abs); } catch {}
  if (!st) return { level: "warn", check: label, detail: "missing", fix: "daemon creates it (0700) on boot; or mkdir -p " + abs };
  if (st.isSymbolicLink()) return { level: "fail", check: label, detail: "is a symlink", fix: "daemon refuses symlinked dirs — replace with a real directory or unset WINKIT_HOME" };
  if (!st.isDirectory()) return { level: "fail", check: label, detail: "exists but is not a directory", fix: "move it aside, then restart the daemon (it recreates the dir)" };
  const mode = st.mode & 0o777;
  if (mode & 0o077) return { level: "warn", check: label, detail: `dir exists, mode 0${mode.toString(8)} (group/other accessible)`, fix: "chmod 700 " + abs + "  # daemon may tighten it on boot (ensurePrivateDir)" };
  return { level: "pass", check: label, detail: "dir exists (0700)", fix: "—" };
}

/* ───────────────────────── Claude Code hint ───────────────────────── */

// The daemon generates a Dockerfile that installs Claude Code globally
// (`npm install -g @anthropic-ai/claude-code`, winkit.mjs DOCKERFILE) — the binary
// lives in the VM image, not on the host. Doctor therefore reports a HINT:
// static evidence from the daemon source + local image tags, upgraded to a real
// probe only when a VM happens to be already running (docker exec, read-only
// `command -v claude && claude --version`). Doctor never starts a container.
function findDaemonSource() {
  const candidates = [
    path.join(APP_DIR, "public", "winkit.mjs"),
    path.join(APP_DIR, "winkit.mjs"),
    path.join(APP_DIR, "src", "lib", "winkit.mjs"),
  ];
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch {} }
  return null;
}

async function claudeHintRow(containers) {
  const name = "Claude Code in VM image";
  const src = findDaemonSource();
  let installsClaude = false;
  if (src) {
    try { installsClaude = fs.readFileSync(src, "utf8").includes("@anthropic-ai/claude-code"); } catch (e) { console.error(`[vm-doctor] claudeHintRow: daemon source unreadable: ${src} (${e.code || e.message})`); }
  }
  const running = (containers || []).find((c) => c.state === "running");

  if (running) {
    const r = await runCmd("docker", ["exec", running.name, "sh", "-c", "command -v claude && claude --version 2>/dev/null | head -1"], { timeout: 10000 });
    if (r.ok && /claude/i.test(r.out)) {
      return { level: "pass", check: name, detail: `${firstLine(r.out.split("\n").filter(Boolean)[0] || "")} — ${firstLine(r.out.split("\n").pop() || "")} (in running ${running.name})`.trim(), fix: "—" };
    }
    return { level: "fail", check: name, detail: `running ${running.name} has no working \`claude\` on PATH`, fix: "rebuild the VM image (daemon build) so @anthropic-ai/claude-code is installed; check the image build log" };
  }

  const images = await listVmImages().catch(() => []);
  if (installsClaude && images.length) {
    return {
      level: "warn", check: name,
      detail: `daemon Dockerfile installs @anthropic-ai/claude-code globally; ${images.length} local image(s): ${images.join(", ")} — not probed (no running VM)`,
      fix: "start a VM (`POST /vm/start` / UI) and re-run doctor for a live `claude --version` probe; doctor never starts containers",
    };
  }
  if (installsClaude) {
    return { level: "warn", check: name, detail: "daemon Dockerfile installs @anthropic-ai/claude-code, but no local winkit-vm:* image found", fix: "build/pull the VM image once (daemon does this on first VM start), then re-run doctor" };
  }
  return { level: "warn", check: name, detail: "could not confirm claude-code install (daemon source not found near scripts/)", fix: "run from apps/winkit/scripts/; the image build should `npm install -g @anthropic-ai/claude-code`" };
}

/* ───────────────────────── doctor ───────────────────────── */

async function collectDoctorRows() {
  const rows = [];

  // Node version — daemon + Next.js app need a modern Node (>=20; fetch, AbortSignal.timeout).
  const major = Number((process.versions.node.split(".")[0] || "0"));
  rows.push(major >= 20
    ? { level: "pass", check: "Node.js version", detail: `v${process.versions.node}`, fix: "—" }
    : major >= 18
      ? { level: "warn", check: "Node.js version", detail: `v${process.versions.node} (daemon may run; web app wants >=20)`, fix: "upgrade to Node 20+ (nvm install 22)" }
      : { level: "fail", check: "Node.js version", detail: `v${process.versions.node} is too old`, fix: "install Node 20+ and re-run" });

  // Docker present?
  const dv = await dockerVersion();
  rows.push(dv.present
    ? { level: "pass", check: "Docker CLI present", detail: dv.version || "docker found", fix: "—" }
    : { level: "fail", check: "Docker CLI present", detail: "no `docker` on PATH", fix: "install Docker Desktop (macOS/Windows) or docker-ce (Linux), then re-run doctor" });

  // Docker daemon running?
  let containers = [];
  if (dv.present) {
    const up = await dockerDaemonUp();
    if (up.up) {
      rows.push({ level: "pass", check: "Docker daemon running", detail: `server ${up.server}`, fix: "—" });
      const listed = await listVmContainers();
      if (listed.ok) {
        containers = listed.containers;
        const byState = {};
        for (const c of containers) byState[c.state || "unknown"] = (byState[c.state || "unknown"] || 0) + 1;
        const summary = containers.length
          ? containers.map((c) => `${c.name} [${c.state}] ${c.image}`).join("; ")
          : "none";
        const dead = containers.filter((c) => c.state === "exited" || c.state === "dead");
        rows.push({
          level: dead.length ? "warn" : "pass",
          check: "winkit-vm-* containers",
          detail: `${containers.length} found (${Object.entries(byState).map(([k, v]) => `${k}:${v}`).join(", ") || "—"}): ${summary}`,
          fix: dead.length ? `prune exited ones with: node scripts/vm-doctor.mjs heal --apply   (never touches workspaces/)` : "—",
        });
      } else {
        rows.push({ level: "warn", check: "winkit-vm-* containers", detail: `could not list: ${listed.error}`, fix: "check `docker ps` manually; do not prune by hand with -f/-v" });
      }
    } else {
      rows.push({ level: "fail", check: "Docker daemon running", detail: up.error ? `not reachable: ${up.error}` : "not reachable", fix: "start Docker Desktop / `sudo systemctl start docker`, then re-run doctor" });
    }
  } else {
    rows.push({ level: "warn", check: "winkit-vm-* containers", detail: "skipped (no Docker CLI)", fix: "install Docker, then re-run doctor" });
  }

  // Ports 3000 / 7777 / 8787 — free or owned? (probe only; never bind/kill)
  const ping = await probeDaemonPing();
  for (const port of PROBE_PORTS) {
    const p = await probeTcpPort(port);
    if (!p.open) {
      const role = port === DAEMON_PORT ? "daemon port free (daemon down)" : port === APP_PORT ? "web app port free (UI down)" : "host port free (expected: 8787 is in-VM only)";
      rows.push({ level: "pass", check: `port ${port}`, detail: `free — ${role}`, fix: "—" });
      continue;
    }
    if (port === DAEMON_PORT && ping.isWinkit) {
      rows.push({ level: "pass", check: `port ${port}`, detail: `owned by winkit daemon (v${ping.version || "?"})`, fix: "—" });
    } else if (port === DAEMON_PORT) {
      rows.push({ level: "fail", check: `port ${port}`, detail: "occupied by a non-winkit process (/ping did not answer as winkit)", fix: `stop the other process, or run the daemon with WINKIT_PORT=<free> and point the UI at it` });
    } else if (port === APP_PORT) {
      rows.push({ level: "warn", check: `port ${port}`, detail: "occupied (expected if the winkit web UI is running)", fix: "if this is not the winkit UI: stop it or run the web app on another PORT" });
    } else {
      rows.push({ level: "warn", check: `port ${port}`, detail: "occupied on the HOST (8787 is the in-VM secret-bridge port; the host proxy uses an ephemeral port / unix socket)", fix: "identify the host listener (`lsof -i :8787`); it does not break the VM bridge, but it is not winkit" });
    }
  }

  // ~/.winkit dirs
  for (const d of EXPECTED_DIRS) rows.push(checkDir(d.rel, d.label));
  // Legacy workspace dir is optional data, never a problem.
  try {
    if (fs.existsSync(path.join(HOME, "workspace"))) {
      rows.push({ level: "pass", check: "~/.winkit/workspace (legacy)", detail: "present (default workspace still uses it)", fix: "—" });
    }
  } catch {}

  // Claude Code hint (see claudeHintRow — never starts a container)
  rows.push(await claudeHintRow(containers));

  return { rows, containers, ping };
}

/* ───────────────────────── status ───────────────────────── */

async function collectStatus() {
  const [ping, listed] = await Promise.all([probeDaemonPing(), listVmContainers().catch(() => ({ ok: false, containers: [], error: "list failed" }))]);
  const stateProbe = ping.ok || ping.status === 401 ? await probeDaemonState() : null;
  const appProbe = await httpProbe(APP_URL.endsWith("/") ? APP_URL : APP_URL + "/", 1200).catch(() => null);

  let runCount = null, newestRun = null;
  try {
    const files = fs.readdirSync(path.join(HOME, "runs")).filter((f) => f.endsWith(".ndjson"));
    runCount = files.length;
    let best = 0;
    for (const f of files) { try { const m = fs.statSync(path.join(HOME, "runs", f)).mtimeMs; if (m > best) { best = m; newestRun = f; } } catch {} }
  } catch {}

  return {
    generatedAt: new Date().toISOString(),
    home: HOME,
    daemon: {
      port: DAEMON_PORT,
      up: ping.ok || ping.status === 401 || ping.isWinkit,
      ping: ping.isWinkit ? `winkit v${ping.version || "?"} at 127.0.0.1:${DAEMON_PORT}/ping` : ping.status ? `HTTP ${ping.status} (not winkit /ping)` : `connection refused (${ping.error || "down"}) — daemon is not running`,
      state: stateProbe ? (stateProbe.status === 200 ? "GET /state 200 (authenticated)" : `GET /state ${stateProbe.status} (daemon is live; needs a paired session token)`) : "not probed (daemon down)",
    },
    app: { url: APP_URL, up: !!(appProbe && (appProbe.ok || appProbe.status > 0)), detail: appProbe ? (appProbe.error || `HTTP ${appProbe.status}`) : "not probed" },
    containers: listed.ok
      ? listed.containers.map((c) => `${c.name} [${c.state}] ${c.image}`)
      : [`unavailable: ${listed.error || "docker not reachable"}`],
    runJournals: runCount === null ? "unavailable (no ~/.winkit/runs)" : `${runCount} journal(s) in ~/.winkit/runs${newestRun ? ", newest: " + newestRun : ""}`,
  };
}

/* ───────────────────────── heal ───────────────────────── */

// Bounded stale-file scan. NEVER descends into workspaces/, checkpoints/, runs/,
// or any data dir — only ~/.winkit/run/** (depth<=3) and ~/.winkit/*.{pid,lock}.
function scanStaleCandidates() {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (!withinHome(abs)) continue;
      if (e.isDirectory()) { if (depth < 3) walk(abs, depth + 1); continue; }
      if (e.isSymbolicLink()) continue; // suspicious: leave for a human
      if (STALE_EXT_RE.test(e.name)) out.push(abs);
    }
  };
  walk(path.join(HOME, "run"), 0);
  try {
    for (const e of fs.readdirSync(HOME, { withFileTypes: true })) {
      if (e.isFile() && PID_EXT_RE.test(e.name)) out.push(path.join(HOME, e.name));
    }
  } catch {}
  return [...new Set(out)].sort();
}

function pidFromFile(abs) {
  try {
    const txt = fs.readFileSync(abs, "utf8").trim();
    const m = txt.match(/^\d+/);
    return m ? Number(m[0]) : null;
  } catch { return null; }
}

/** Builds the heal plan. Purely observational — executes nothing. */
async function collectHealPlan() {
  const actions = [];
  const notes = [];

  const listed = await listVmContainers().catch(() => ({ ok: false, containers: [], error: "docker unavailable" }));
  if (listed.ok) {
    for (const c of listed.containers) {
      if (c.state === "exited" || c.state === "dead") {
        actions.push({ kind: "docker-rm", name: c.name, detail: `${c.name} is ${c.state} (${c.image}) — \`docker rm ${c.name}\` (no -f/-v)` });
      }
    }
    if (!actions.some((a) => a.kind === "docker-rm")) notes.push("no exited/dead winkit-vm containers to prune");
  } else {
    notes.push(`container prune skipped: ${listed.error || "docker unavailable"}`);
  }

  const ping = await probeDaemonPing();
  const daemonAlive = ping.ok || ping.status === 401 || ping.isWinkit;
  if (daemonAlive) {
    notes.push("daemon is answering /ping — stale pid/lock/sock cleanup SKIPPED (files may be live; never unlink under a live daemon)");
  } else {
    for (const abs of scanStaleCandidates()) {
      if (abs.endsWith(".sock")) {
        const probe = await probeUnixSocket(abs);
        if (!probe.open) actions.push({ kind: "unlink", path: abs, detail: `stale socket (connect: ${probe.error || "refused"}; daemon down)` });
        continue;
      }
      const pid = pidFromFile(abs);
      if (pid !== null && pid !== process.pid && !pidAlive(pid)) {
        actions.push({ kind: "unlink", path: abs, detail: `pid ${pid} in ${path.basename(abs)} is dead (daemon down)` });
      } else if (pid === null) {
        // Lock file without a pid: only call it stale when old + daemon down.
        try {
          const ageMs = Date.now() - fs.statSync(abs).mtimeMs;
          if (ageMs > 24 * 60 * 60 * 1000) actions.push({ kind: "unlink", path: abs, detail: `pid-less lock older than 24h (daemon down)` });
        } catch {}
      }
    }
    if (!actions.some((a) => a.kind === "unlink")) notes.push("no verifiably-stale pid/lock/sock files found");
  }

  notes.push("never touched: ~/.winkit/workspaces/**, ~/.winkit/checkpoints/**, ~/.winkit/runs/**, vault/sessions/auth data, running/paused containers");
  return { actions, notes, daemonAlive };
}

/** Executes one plan action, re-validating immediately before mutating. */
async function applyHealAction(action) {
  if (action.kind === "docker-rm") {
    if (!VM_NAME_RE.test(action.name)) return { ok: false, skipped: true, msg: "name failed safety regex — skipped" };
    const listed = await listVmContainers();
    const cur = listed.containers.find((c) => c.name === action.name);
    if (!cur) return { ok: true, skipped: true, msg: "already gone" };
    if (cur.state !== "exited" && cur.state !== "dead") return { ok: false, skipped: true, msg: `state changed to ${cur.state} — skipped (re-validated at apply time)` };
    const r = await runCmd("docker", ["rm", action.name], { timeout: 15000 }); // NO -f, NO -v, ever
    return { ok: r.ok, msg: r.ok ? `removed ${action.name}` : `docker rm failed: ${firstLine(r.err)}` };
  }
  if (action.kind === "unlink") {
    if (!withinHome(action.path)) return { ok: false, skipped: true, msg: "path outside WINKIT_HOME — skipped" };
    if (action.path.includes(`${path.sep}workspaces${path.sep}`) || action.path.includes(`${path.sep}checkpoints${path.sep}`)) {
      return { ok: false, skipped: true, msg: "data dir — skipped (heal never deletes workspaces/checkpoints)" };
    }
    // Re-validate liveness right before unlinking (pid-reuse / race guard).
    if (!action.path.endsWith(".sock")) {
      const pid = pidFromFile(action.path);
      if (pid !== null && (pid === process.pid || pidAlive(pid))) return { ok: false, skipped: true, msg: `pid ${pid} is alive now — skipped` };
    } else {
      const probe = await probeUnixSocket(action.path);
      if (probe.open) return { ok: false, skipped: true, msg: "socket accepts connections now — skipped" };
    }
    try { fs.unlinkSync(action.path); return { ok: true, msg: `unlinked ${action.path}` }; }
    catch (e) { return { ok: false, msg: `unlink failed: ${e.code || e.message}` }; }
  }
  return { ok: false, msg: `unknown action kind ${action.kind}` };
}

/* ───────────────────────── output ───────────────────────── */

const LEVEL_LABEL = { pass: "PASS", warn: "WARN", fail: "FAIL" };

function printTable(rows) {
  const lvlW = 4, checkW = Math.min(38, Math.max(...rows.map((r) => r.check.length), 5));
  const detailW = 46;
  const line = (lvl, check, detail, fix) =>
    `${lvl.padEnd(lvlW)}  ${String(check).padEnd(checkW)}  ${String(detail).padEnd(detailW)}  ${fix}`;
  console.log(line("STATUS", "CHECK", "DETAIL", "FIX"));
  console.log("-".repeat(lvlW + checkW + detailW + 30));
  for (const r of rows) console.log(line(LEVEL_LABEL[r.level] || r.level, r.check, r.detail, r.fix));
  const n = { pass: 0, warn: 0, fail: 0 };
  for (const r of rows) n[r.level] = (n[r.level] || 0) + 1;
  console.log("-".repeat(lvlW + checkW + detailW + 30));
  console.log(`${n.pass || 0} pass, ${n.warn || 0} warn, ${n.fail || 0} fail`);
}

const USAGE = `Usage:
  node scripts/vm-doctor.mjs doctor [--json]
  node scripts/vm-doctor.mjs status [--json]
  node scripts/vm-doctor.mjs heal [--apply] [--json]   (default: --dry-run)

Env: WINKIT_HOME (default ~/.winkit), WINKIT_PORT (default 7777), WINKIT_APP (default http://localhost:3000)
heal --apply only: docker rm (no -f/-v) exited winkit-vm[-{id}] containers + verifiably-stale
pid/lock/sock files under ~/.winkit/run when the daemon is down. Never deletes workspaces/data.`;

/* ───────────────────────── main ───────────────────────── */

async function main(argv) {
  const args = argv.slice(2);
  const cmd = args.find((a) => !a.startsWith("-")) || "doctor";
  const json = args.includes("--json");
  const apply = args.includes("--apply");
  if (args.includes("--help") || args.includes("-h")) { console.log(USAGE); return 0; }
  if (!["doctor", "status", "heal"].includes(cmd)) { console.error(`unknown command: ${cmd}\n\n${USAGE}`); return 2; }

  if (cmd === "doctor") {
    const { rows, ping } = await collectDoctorRows();
    if (json) {
      console.log(JSON.stringify({ command: "doctor", home: HOME, generatedAt: new Date().toISOString(), daemonPort: DAEMON_PORT, appPort: APP_PORT, daemonUp: !!(ping.ok || ping.status === 401 || ping.isWinkit), rows }, null, 2));
    } else {
      console.log(`winkit vm-doctor — home ${HOME} — daemon :${DAEMON_PORT}, app :${APP_PORT}, probe ports ${PROBE_PORTS.join(", ")}\n`);
      printTable(rows);
    }
    return rows.some((r) => r.level === "fail") ? 1 : 0;
  }

  if (cmd === "status") {
    const s = await collectStatus();
    if (json) { console.log(JSON.stringify({ command: "status", ...s }, null, 2)); return 0; }
    console.log(`winkit vm-doctor status — ${s.generatedAt}`);
    console.log(`  home        ${s.home}`);
    console.log(`  daemon      ${s.daemon.up ? "UP" : "DOWN"} — :${s.daemon.port} ${s.daemon.ping}`);
    console.log(`              state: ${s.daemon.state}`);
    console.log(`  web app     ${s.app.up ? "UP" : "down"} — ${s.app.url} (${s.app.detail})`);
    console.log(`  containers  ${s.containers.length ? s.containers.join("; ") : "none"}`);
    console.log(`  run journals ${s.runJournals}`);
    if (!s.daemon.up) {
      const src = findDaemonSource();
      console.log(`\n  daemon is down (connection refused is expected and tolerated). Start it with:`);
      console.log(`    node ${src ? path.relative(process.cwd(), src) : "public/winkit.mjs"} ${APP_URL} --no-open`);
    }
    return 0;
  }

  // heal
  const plan = await collectHealPlan();
  if (json && !apply) {
    console.log(JSON.stringify({ command: "heal", mode: "dry-run", ...plan }, null, 2));
    return 0;
  }
  console.log(`winkit vm-doctor heal — ${apply ? "APPLY" : "DRY-RUN (default; pass --apply to execute)"}`);
  if (!plan.actions.length) {
    console.log("  nothing to do:");
  } else {
    console.log(`  plan (${plan.actions.length} action(s)):`);
    for (const a of plan.actions) console.log(`    [${a.kind}] ${a.detail}`);
  }
  for (const n of plan.notes) console.log(`  note: ${n}`);
  if (!apply) {
    console.log("\n  dry-run only — nothing was changed. Re-run with --apply to execute the plan above.");
    return 0;
  }
  let failed = 0;
  for (const a of plan.actions) {
    const r = await applyHealAction(a);
    if (!r.ok && !r.skipped) failed++;
    console.log(`  ${r.ok ? "done" : r.skipped ? "skip" : "FAIL"}  ${r.msg}`);
  }
  if (json) console.log(JSON.stringify({ command: "heal", mode: "apply", planned: plan.actions.length, failed }, null, 2));
  console.log(failed ? `\n  heal finished with ${failed} failure(s) — see above.` : "\n  heal complete (idempotent: re-running finds nothing to do).");
  return failed ? 1 : 0;
}

if (IS_MAIN) main(process.argv).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("vm-doctor error:", e && e.message ? e.message : e); process.exit(1); },
);
