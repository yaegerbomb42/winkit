#!/usr/bin/env node
/**
 * smoke.mjs — zero-dependency smoke test for the Dweebs World pod
 * (apps/dweebs-orig/world/).
 *
 * Phases:
 *   1. syntax    node --check worldgen.js + game.js and the inline
 *                YAEGER_API_BRIDGE extracted from index.html.
 *   2. dump      headless Chrome --dump-dom against a local static server
 *                (served from the repo root so /assets/wonder-mp.js resolves
 *                like production); asserts the pod shell (canvas, HUD,
 *                export/import buttons) and no uncaught errors.
 *   3. ui       (when Node has a global WebSocket) drives Chrome over the
 *                DevTools protocol and, in the live page, exercises the
 *                world model the pod uses: deterministic-seed hash gate,
 *                programmatic block place/remove, and a world-gen perf note.
 *
 * Usage (from the worktree root):
 *   node apps/dweebs-orig/world/smoke/smoke.mjs
 *   node apps/dweebs-orig/world/smoke/smoke.mjs --dump   # skip interactive phase
 *   node apps/dweebs-orig/world/smoke/smoke.mjs --verbose # forward Chrome stderr
 *
 * Chrome is discovered from $CHROME, the macOS install path or PATH. When no
 * Chrome is available the browser phases are skipped (exit 0); syntax checks
 * still run.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORLD_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(WORLD_DIR, "..", "..", "..");
const INDEX_HTML = join(WORLD_DIR, "index.html");
const PAGE_PATH = "/apps/dweebs-orig/world/?seed=SMOKE-0001-TEST";

const args = new Set(process.argv.slice(2));
const DUMP_ONLY = args.has("--dump");
const VERBOSE = args.has("--verbose");

let checks = 0;
let failures = 0;

function check(name, ok, detail) {
  checks++;
  if (ok) {
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.error(`  FAIL  ${name}${detail ? `  (${detail})` : ""}`);
  }
  return ok;
}

function section(title) {
  console.log(`\n${title}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ================= process helpers ================= */

function killTree(child) {
  if (!child || child.exitCode != null) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

function run(cmd, cmdArgs, { timeout = 60000, cwd } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, cmdArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeout);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, stdout, stderr: String(err), timedOut });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr, timedOut });
    });
  });
}

/* ================= static server ================= */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function serve(root) {
  const rootWithSep = resolve(root) + sep;
  const server = createServer((req, res) => {
    let file;
    try {
      const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
      file = resolve(join(root, pathname));
      if (file !== resolve(root) && !file.startsWith(rootWithSep)) {
        res.writeHead(403).end("forbidden");
        return;
      }
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      const body = readFileSync(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => done({ server, port: server.address().port }));
  });
}

/* ================= phase 1: syntax ================= */

async function syntaxPhase() {
  section("[1/3] syntax");
  for (const f of ["worldgen.js", "game.js"]) {
    const r = await run(process.execPath, ["--check", join(WORLD_DIR, f)]);
    check(`${f} parses`, r.code === 0, (r.stderr || "").trim().split("\n").slice(0, 3).join(" "));
  }
  const html = readFileSync(INDEX_HTML, "utf8");
  const bridge = html.match(/<script>([\s\S]*?)<\/script>/);
  const dir = mkdtempSync(join(tmpdir(), "dweebsworld-syntax-"));
  try {
    if (bridge) {
      const file = join(dir, "bridge.js");
      writeFileSync(file, bridge[1]);
      const r = await run(process.execPath, ["--check", file]);
      check("inline YAEGER_API_BRIDGE parses", r.code === 0, (r.stderr || "").trim().split("\n").slice(0, 3).join(" "));
    } else {
      check("inline YAEGER_API_BRIDGE parses", false, "bridge script not found");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* ================= phase 2: dump-dom ================= */

function findChrome() {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

async function dumpPhase(chrome, baseUrl) {
  section("[2/3] dump-dom");
  const profile = mkdtempSync(join(tmpdir(), "dweebsworld-dump-"));
  const url = baseUrl + PAGE_PATH;
  const r = await run(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      `--user-data-dir=${profile}`,
      "--enable-logging=stderr",
      "--v=0",
      "--dump-dom",
      url,
    ],
    { timeout: 66000 }
  );
  rmSync(profile, { recursive: true, force: true });
  if (VERBOSE && r.stderr) process.stderr.write(r.stderr);
  const label = "dump 6000ms";
  if (!check(`${label}: Chrome exited cleanly`, !r.timedOut && r.code === 0, r.timedOut ? "timed out" : `code ${r.code}`)) {
    return;
  }
  check(`${label}: canvas #c exists`, /<canvas id="c"/.test(r.stdout));
  check(`${label}: status HUD exists`, /id="status"/.test(r.stdout));
  check(`${label}: hotbar exists`, /id="hotbar"/.test(r.stdout));
  check(`${label}: export button exists`, /id="exportBtn"/.test(r.stdout));
  check(`${label}: import button exists`, /id="importBtn"/.test(r.stdout));
  check(`${label}: overlay (click-to-play) exists`, /id="overlay"/.test(r.stdout));
  check(`${label}: no uncaught errors`, !/uncaught/i.test(r.stderr), (r.stderr.match(/.*uncaught.*/i) || [""])[0].slice(0, 300));
}

/* ================= phase 3: interactive UI (CDP) ================= */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data || ""}`.trim()));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    };
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((done, fail) => {
      ws.onopen = done;
      ws.onerror = () => fail(new Error("DevTools websocket failed"));
    });
    return new Cdp(ws);
  }

  send(method, params = {}, timeout = 20000) {
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeout}ms`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  async evaluate(expression) {
    const out = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (out.exceptionDetails) {
      const d = out.exceptionDetails;
      throw new Error(`${d.text} ${d.exception && d.exception.description ? d.exception.description : ""}`.trim());
    }
    return out.result ? out.result.value : undefined;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(cdp, expression, timeoutMs, interval = 250) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.evaluate(expression)) return true;
    } catch {
      /* page may still be navigating */
    }
    await sleep(interval);
  }
  return false;
}

/**
 * Runs inside the page. Must stay self-contained: it is serialised with
 * Function.prototype.toString and evaluated over CDP. Exercises the world
 * model the pod uses (window.DweebsWorld) plus the export/import JSON path.
 */
async function uiHarness() {
  const q = (s) => document.querySelector(s);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });

  add("DweebsWorld module loaded", !!(window.DweebsWorld && window.DweebsWorld.createWorld));
  add("THREE loaded", !!window.THREE);

  const W = window.DweebsWorld;
  const SEED = "dweebs-smoke-seed";
  const a = W.createWorld(SEED);
  const b = W.createWorld(SEED);

  // Deterministic-seed gate: same seed -> same world hash.
  add("worldHash is a function", typeof a.worldHash === "function");
  const h1 = a.worldHash();
  const h2 = b.worldHash();
  add("same seed -> same world hash", typeof h1 === "string" && h1 === h2, `${h1} vs ${h2}`);

  // Programmatic block place/remove.
  const x = 6, z = 6;
  const height = a.heightAt(x, z);
  const surface = a.get(x, height, z);
  add("surface block readable", !!surface, surface);
  const y = height + 3; // empty air cell above the surface
  const placed = a.set(x, y, z, surface);
  add("programmatically place a block", placed === true, `set(${x},${y},${z},${surface})`);
  const got = a.get(x, y, z);
  add("placed block is present", got === surface, got);
  const removed = a.set(x, y, z, null);
  add("programmatically remove the block", removed === true);
  add("removed block is gone", a.get(x, y, z) === null);

  // Save format: round-trip through serialize / parseSave.
  const save = a.serialize({ mode: "creative" });
  const parsed = W.parseSave(save);
  add("serialize -> parseSave round-trips", !!parsed && parsed.v === 1 && parsed.seed === SEED);

  // Export/import UI present and wired.
  add("export button in DOM", !!q("#exportBtn"));
  add("import button in DOM", !!q("#importBtn"));
  add("hidden import file input in DOM", !!q("#importFile"));

  // Perf note: world generation time (seeded 64x64 world) and a short frame
  // sample from the running pod.
  const t0 = performance.now();
  const perfWorld = W.createWorld("dweebs-perf-seed", 64);
  const genMs = +(performance.now() - t0).toFixed(2);

  // Warm up: let the pod finish its initial worldgen + mesh rebuild and run
  // a few frames (under software WebGL the very first frames are heavy).
  await new Promise((r) => setTimeout(r, 1500));

  const frames = [];
  const sampleFrames = (n, done) => {
    let last = performance.now();
    let count = 0;
    const tick = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      count++;
      if (count < n) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  };
  await new Promise((done) => sampleFrames(30, done));
  const avg = frames.reduce((s, v) => s + v, 0) / frames.length;
  const p95 = [...frames].sort((p, r) => p - r)[Math.floor(frames.length * 0.95)];

  // Perf note (not a hard gate): the pod renders in software WebGL here, so
  // absolute frame times are indicative, not representative of a real GPU.
  checks.push({ name: "world gen 64x64 (ms)", ok: genMs > 0 && genMs < 3000, detail: `${genMs} ms` });
  checks.push({ name: "avg frame time (ms)", ok: avg < 500, detail: `${avg.toFixed(2)} ms over ${frames.length} frames (software WebGL)` });
  checks.push({ name: "p95 frame time (ms)", ok: p95 < 1000, detail: `${p95.toFixed(2)} ms (software WebGL)` });

  return { checks, perf: { genMs, avgMs: +avg.toFixed(2), p95Ms: +p95.toFixed(2) } };
}

async function connectChrome(chrome, profile) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" }
  );
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
    if (VERBOSE) process.stderr.write(d);
  });
  const portFile = join(profile, "DevToolsActivePort");
  let port = 0;
  for (let i = 0; i < 150 && !port && child.exitCode == null; i++) {
    await sleep(100);
    if (existsSync(portFile)) {
      const lines = readFileSync(portFile, "utf8").trim().split("\n");
      port = Number(lines[0]) || 0;
    }
  }
  if (!port) {
    killTree(child);
    throw new Error(`Chrome did not expose a DevTools port.\n${stderr.slice(-1200)}`);
  }
  const targets = await (async () => {
    for (let i = 0; i < 30; i++) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list.some((t) => t.type === "page")) return list;
      await sleep(100);
    }
    return [];
  })();
  const page = targets.find((t) => t.type === "page");
  if (!page) {
    killTree(child);
    throw new Error("Chrome has no page target");
  }
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  return { child, cdp, stderr: () => stderr };
}

async function uiPhase(chrome, baseUrl) {
  section("[3/3] interactive world model (CDP)");
  const profile = mkdtempSync(join(tmpdir(), "dweebsworld-ui-"));
  let conn = null;
  try {
    conn = await connectChrome(chrome, profile);
    const { cdp } = conn;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.navigate", { url: baseUrl + PAGE_PATH });

    const loaded = await waitFor(cdp, 'document.readyState === "complete"', 30000);
    check("page loads", loaded);
    const ready = await waitFor(cdp, "!!(window.DweebsWorld)", 30000);
    check("DweebsWorld becomes available", ready, ready ? "" : "module not loaded");
    if (!ready) return;

    const result = await cdp.evaluate(`(${uiHarness.toString()})()`);
    for (const c of result.checks) check(`ui: ${c.name}`, c.ok, c.detail);
    console.log(`  note  perf → worldgen ${result.perf.genMs} ms · avg frame ${result.perf.avgMs} ms · p95 ${result.perf.p95Ms} ms`);

    const exceptions = cdp.events.filter((e) => e.method === "Runtime.exceptionThrown");
    check(
      "no uncaught exceptions",
      exceptions.length === 0,
      exceptions.map((e) => e.params.exceptionDetails.text).join("; ").slice(0, 400)
    );
    cdp.close();
  } finally {
    if (conn) killTree(conn.child);
    rmSync(profile, { recursive: true, force: true });
  }
}

/* ================= main ================= */

const chrome = findChrome();
console.log(`dweebs-world smoke · ${REPO_ROOT}`);
console.log(`chrome: ${chrome || "not found (browser phases will be skipped)"}`);

await syntaxPhase();

if (!chrome) {
  section("browser phases");
  console.log("  skip  Chrome not found - set $CHROME or install Chrome to run the DOM/UI checks");
} else {
  const { server, port } = await serve(REPO_ROOT);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await dumpPhase(chrome, baseUrl);
    if (!DUMP_ONLY) {
      if (typeof WebSocket === "function") {
        await uiPhase(chrome, baseUrl);
      } else {
        section("[3/3] interactive world model");
        console.log(`  skip  this Node (${process.version}) has no global WebSocket - dump-dom checks only`);
      }
    }
  } finally {
    server.close();
  }
}

console.log(`\n${failures ? "FAIL" : "PASS"}: ${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
