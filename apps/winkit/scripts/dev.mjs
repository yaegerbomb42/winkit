#!/usr/bin/env node
// Single-command local dev launcher: `npm run dev`.
//
// Starts the local Winkit daemon (if one is not already listening) and the Next.js dev server
// together, streams both logs with prefixes, and shuts both down on Ctrl+C.
//
// The daemon is started with WINKIT_DEFER_DOCKER_START=1, so launching dev does NOT boot
// Colima/Docker. Docker and the workspace VM start only when the web app is in Local VM mode and
// asks the daemon to start the VM. In Hosted VPS mode nothing local is started.
//
// Extra arguments are forwarded to `next dev`, e.g. `npm run dev -- --port 3001`.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

// Batch-3 (builder-62): minimal local logCatch (logging-only; Batch-1 daemon semantics).
function logCatch(tag, err) {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:dev:${tag}] ${err && err.code ? err.code + " " : ""}${msg}`);
}


const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const DAEMON = path.join(ROOT, "public", "winkit.mjs");

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? "\x1b[" + code + "m" + s + "\x1b[0m" : s);
const TAGS = { dev: paint("36", "[dev]"), daemon: paint("35", "[daemon]"), web: paint("32", "[web]") };
const log = (tag, line) => process.stdout.write(TAGS[tag] + " " + line + "\n");

/** Minimal .env loader matching Next.js precedence for the values the launcher itself needs. */
function loadEnvFiles() {
  const loaded = {};
  for (const name of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(ROOT, name), "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, "");
      if (!(m[1] in loaded)) loaded[m[1]] = v;
    }
  }
  return loaded;
}

const fileEnv = loadEnvFiles();
const envOf = (k) => process.env[k] ?? fileEnv[k];

const passthrough = process.argv.slice(2);

function argValue(names) {
  for (let i = 0; i < passthrough.length; i++) {
    const a = passthrough[i];
    for (const n of names) {
      if (a === n) return passthrough[i + 1];
      if (a.startsWith(n + "=")) return a.slice(n.length + 1);
    }
  }
  return undefined;
}

const webPort = Number(argValue(["--port", "-p"]) || envOf("PORT") || 3000);
const daemonPort = Number(envOf("WINKIT_DAEMON_PORT") || envOf("WINKIT_PORT") || 7777);
const appOrigin = "http://localhost:" + webPort;
const hasHostname = argValue(["--hostname", "-H"]) !== undefined;

function portOpen(port, host = "127.0.0.1", timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

async function winkitDaemonAlive() {
  try {
    const r = await fetch("http://127.0.0.1:" + daemonPort + "/ping", { signal: AbortSignal.timeout(1500) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j && j.winkit === true;
  } catch {
    return false;
  }
}

function pipeLines(stream, tag, onLine) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      onLine?.(line);
      process.stdout.write(TAGS[tag] + " " + line + "\n");
    }
  });
  stream.on("end", () => {
    if (buf) process.stdout.write(TAGS[tag] + " " + buf + "\n");
    buf = "";
  });
}

const children = new Map(); // name -> child (only processes this launcher started)
let shuttingDown = false;

function startChild(name, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  children.set(name, child);
  pipeLines(child.stdout, name);
  pipeLines(child.stderr, name);
  child.on("exit", (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;
    log("dev", name + " exited (" + (signal || "code " + code) + "); shutting down");
    shutdown(code && code !== 0 ? code : 1);
  });
  child.on("error", (e) => {
    log("dev", "could not start " + name + ": " + e.message);
    shutdown(1);
  });
  return child;
}

function killTree(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch (e) { logCatch("killTree", e); }
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (children.size) log("dev", "stopping " + [...children.keys()].join(" + ") + "...");
  for (const child of children.values()) killTree(child, "SIGTERM");
  const deadline = Date.now() + 5000;
  const wait = () => {
    if (![...children.values()].some((c) => c.exitCode === null && !c.signalCode) || Date.now() > deadline) {
      for (const child of children.values()) killTree(child, "SIGKILL");
      process.exit(code);
    }
    setTimeout(wait, 100);
  };
  wait();
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => shutdown(0));

async function main() {
  if (!fs.existsSync(NEXT_BIN)) {
    log("dev", "Next.js is not installed; run npm install first");
    process.exit(1);
  }

  const daemonEnv = {
    ...fileEnv,
    ...process.env,
    WINKIT_PORT: String(daemonPort),
    WINKIT_APP: appOrigin,
    // Keep boot lightweight: Docker/Colima starts only when a Local VM session needs it.
    WINKIT_DEFER_DOCKER_START: "1",
  };

  if (await winkitDaemonAlive()) {
    log("dev", "local daemon already running on 127.0.0.1:" + daemonPort + " (leaving it as is)");
  } else if (await portOpen(daemonPort)) {
    log("dev", "port " + daemonPort + " is in use by something that is not the Winkit daemon; not starting a local daemon");
  } else {
    log("dev", "starting local daemon on 127.0.0.1:" + daemonPort + " (Docker/Colima starts on demand in Local VM mode)");
    startChild("daemon", [DAEMON, appOrigin, "--no-open"], daemonEnv);
    const until = Date.now() + 15_000;
    while (Date.now() < until && !(await winkitDaemonAlive())) await new Promise((r) => setTimeout(r, 200));
    if (!(await winkitDaemonAlive())) log("dev", "local daemon did not answer /ping yet; continuing");
  }

  const webArgs = [NEXT_BIN, "dev", ...passthrough];
  // Bind to loopback by default so the dev server (and silent local pairing) is not exposed to the LAN.
  if (!hasHostname && envOf("WINKIT_DEV_EXPOSE") !== "1") webArgs.push("--hostname", "127.0.0.1");
  const webEnv = { ...process.env, WINKIT_LOCAL_AUTOPAIR: process.env.WINKIT_LOCAL_AUTOPAIR ?? "1" };
  log("dev", "starting web app: " + appOrigin);
  startChild("web", webArgs, webEnv);
}

if (IS_MAIN) main().catch((e) => {
  log("dev", String(e && e.stack ? e.stack : e));
  shutdown(1);
});
