#!/usr/bin/env node
/**
 * smoke.mjs — zero-dependency smoke test for the Infinite Worlds pod.
 *
 * Phases:
 *   1. syntax   node --check every js/*.js plus the inline bridge + bundle
 *               extracted from index.html (same approach as the README).
 *   2. dump     headless Chrome --dump-dom against a local static server, run
 *               twice with different virtual-time budgets; asserts the plus
 *               layer shell, ARIA wiring and no uncaught errors on stderr.
 *   3. ui       (when Node has a global WebSocket) drives Chrome over the
 *               DevTools protocol and exercises the plus-layer entry points:
 *               welcome, journal/together/menu tabs, live settings, photo
 *               mode, toasts, pings, journal badge and an empty room-code join.
 *               Needs WebGL: Chrome is started with SwiftShader so it works
 *               headless. If WebGL is unavailable the phase fails with a hint
 *               (use --dump for the shell-only pass).
 *
 * Usage (from the worktree root):
 *   node apps/world/smoke/smoke.mjs
 *   node apps/world/smoke/smoke.mjs --dump        # skip the interactive phase
 *   node apps/world/smoke/smoke.mjs --verbose     # forward Chrome stderr
 *
 * Chrome is discovered from $CHROME, the macOS install path or PATH. When no
 * Chrome is available the browser phases are skipped (exit 0); syntax checks
 * still run.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORLD_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(WORLD_DIR, "..", "..");
const INDEX_HTML = join(WORLD_DIR, "index.html");
const PAGE_PATH = "/apps/world/?seed=SMOKE-0001-TEST";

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
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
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
  const jsDir = join(WORLD_DIR, "js");
  for (const file of readdirSync(jsDir).filter((f) => f.endsWith(".js")).sort()) {
    const r = await run(process.execPath, ["--check", join(jsDir, file)]);
    check(`js/${file} parses`, r.code === 0, (r.stderr || "").trim().split("\n").slice(0, 3).join(" "));
  }

  const html = readFileSync(INDEX_HTML, "utf8");
  const inline = [];
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(m[1])) continue;
    inline.push({ attrs: m[1], body: m[2] });
  }
  const bridge = inline[0];
  const bundle = inline.reduce((a, b) => (b.body.length > a.body.length ? b : a), inline[0] || { body: "" });
  const dir = mkdtempSync(join(tmpdir(), "world-syntax-"));
  try {
    if (bridge) {
      const file = join(dir, "bridge.js");
      writeFileSync(file, bridge.body);
      const r = await run(process.execPath, ["--check", file]);
      check("inline YAEGER_API_BRIDGE parses", r.code === 0, (r.stderr || "").trim().split("\n").slice(0, 3).join(" "));
    } else {
      check("inline YAEGER_API_BRIDGE parses", false, "bridge script not found");
    }
    const file = join(dir, "bundle.mjs");
    writeFileSync(file, bundle.body);
    const r = await run(process.execPath, ["--check", file], { timeout: 120000 });
    check(`inline bundle parses (${Math.round(bundle.body.length / 1024)} KB)`, r.code === 0, (r.stderr || "").trim().split("\n").slice(0, 3).join(" "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* ================= phase 2: dump-dom ================= */

function findChrome() {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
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

function dumpAssertions(dom, label) {
  for (const id of ["iw-ui", "iw-panel", "iw-welcome", "iw-presence", "iw-toasts", "iw-dock"]) {
    check(`${label}: #${id} exists`, dom.includes(`id="${id}"`));
  }
  check(
    `${label}: dock is a labelled toolbar`,
    /id="iw-dock"[^>]*role="toolbar"/.test(dom) && /id="iw-dock"[^>]*aria-label="World tools"/.test(dom)
  );
  check(`${label}: toasts are aria-live=polite`, /id="iw-toasts"[^>]*aria-live="polite"/.test(dom));
  check(`${label}: panel is labelled and starts hidden`, /id="iw-panel"[^>]*aria-label="World panel"[^>]*hidden/.test(dom));
  check(`${label}: panel has a tablist with 3 tabs`, /role="tablist"/.test(dom) && (dom.match(/data-iw-tab="/g) || []).length >= 3);
  for (const pane of ["journal", "together", "menu"]) {
    check(`${label}: pane ${pane} exists`, dom.includes(`data-iw-pane="${pane}"`));
  }
  check(`${label}: 5 dock buttons`, (dom.match(/class="iw-dock-btn"/g) || []).length === 5);
}

async function dumpPhase(chrome, baseUrl) {
  section("[2/3] dump-dom");
  const budgets = [3000, 8000];
  let firstIds = null;
  for (const budget of budgets) {
    const profile = mkdtempSync(join(tmpdir(), "world-dump-"));
    const url = baseUrl + PAGE_PATH;
    const r = await run(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${profile}`,
        `--virtual-time-budget=${budget}`,
        "--enable-logging=stderr",
        "--v=0",
        "--dump-dom",
        url,
      ],
      { timeout: budget + 60000 }
    );
    rmSync(profile, { recursive: true, force: true });
    if (VERBOSE && r.stderr) process.stderr.write(r.stderr);
    const label = `dump ${budget}ms`;
    if (!check(`${label}: Chrome exited cleanly`, !r.timedOut && r.code === 0, r.timedOut ? "timed out" : `code ${r.code}`)) continue;
    dumpAssertions(r.stdout, label);
    check(`${label}: no uncaught errors`, !/uncaught/i.test(r.stderr), (r.stderr.match(/.*uncaught.*/i) || [""])[0].slice(0, 300));
    const ids = ["iw-ui", "iw-panel", "iw-welcome", "iw-presence", "iw-toasts", "iw-dock"].filter((id) => r.stdout.includes(`id="${id}"`)).join(",");
    if (firstIds == null) firstIds = ids;
    else check(`${label}: same plus-layer shell as the shorter budget`, ids === firstIds, `${ids} != ${firstIds}`);
  }
}

/* ================= phase 3: interactive (CDP) ================= */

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
 * Function.prototype.toString and evaluated over CDP.
 */
async function uiHarness() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const qa = (s) => Array.from(document.querySelectorAll(s));
  const text = (s) => (q(s) ? q(s).textContent : "");
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const engine = window.IW && IW.engine ? IW.engine() : null;

  add("IW namespace loaded", !!window.IW && typeof IW.version === "string", window.IW && IW.version);
  add("engine discovered", !!engine, window.__IW_ENGINE__ ? "exposed on window.__IW_ENGINE__" : "not found");
  add("engine ready", !!(IW.ready && IW.ready()));

  // ---------- shell ----------
  for (const id of ["iw-ui", "iw-panel", "iw-welcome", "iw-presence", "iw-toasts", "iw-dock"]) {
    add(`#${id} exists`, !!document.getElementById(id));
  }
  const dock = q("#iw-dock");
  add("dock is a toolbar", dock && dock.getAttribute("role") === "toolbar", dock && dock.getAttribute("role"));
  add("dock has 5 entries", qa("#iw-dock .iw-dock-btn").length === 5, qa("#iw-dock .iw-dock-btn").length);
  add("dock entries are named", qa("#iw-dock .iw-dock-btn").every((b) => (b.getAttribute("aria-label") || "").trim()));
  add("toasts are polite live region", q("#iw-toasts") && q("#iw-toasts").getAttribute("aria-live") === "polite");
  add("panel labelled", q("#iw-panel") && q("#iw-panel").getAttribute("aria-label") === "World panel");

  // ---------- welcome ----------
  let welcomeShown = false;
  for (let i = 0; i < 30 && !welcomeShown; i++) {
    welcomeShown = !q("#iw-welcome").hidden;
    if (!welcomeShown) await wait(150);
  }
  add("welcome appears", welcomeShown);
  add("welcome names the world", text("#iw-welcome").indexOf(IW.seed()) >= 0, IW.seed());
  add("welcome has a start button", !!q('[data-welcome="explore"]'));
  if (q('[data-welcome="explore"]')) q('[data-welcome="explore"]').click();
  await wait(250);
  add("welcome dismisses", q("#iw-welcome").hidden);
  add("welcome choice is remembered", !!(IW.store.get("iw:welcome:v1", null) || {}).seen);

  // ---------- tabs ----------
  q('#iw-dock [data-iw-tab="journal"]').click();
  await wait(200);
  add("journal tab opens panel", !q("#iw-panel").hidden);
  add("journal pane renders", /Field Journal/.test(text('[data-iw-pane="journal"]')));
  add("journal tab is selected", q('#iw-panel [data-iw-tab="journal"]').getAttribute("aria-selected") === "true");
  add("journal dock button active", q('#iw-dock [data-iw-tab="journal"]').classList.contains("is-active"));

  q('[data-iw-tab="together"]').click();
  await wait(200);
  add("together pane renders", /Explore together/.test(text('[data-iw-pane="together"]')));
  add("together has name field", !!q('[data-mp="name"]'));
  add("together has create/join", !!q('[data-mp="create"]') && !!q('[data-mp="join"]'));

  q('[data-iw-tab="menu"]').click();
  await wait(200);
  const sections = qa('[data-iw-pane="menu"] .iw-sec h3').map((e) => e.textContent);
  for (const name of ["View", "Controls", "Performance", "This world", "Local data", "Help"]) {
    add(`menu section ${name}`, sections.indexOf(name) >= 0, sections.join(","));
  }

  // ---------- live settings ----------
  const fov = q('[data-set="fov"]');
  if (fov) {
    fov.value = "80";
    fov.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(150);
    add("fov slider updates camera", !!engine && Math.abs(engine.camera.fov - 80) < 0.01, engine && engine.camera.fov);
    add("fov readout updates", text("[data-fov-out]").indexOf("80") === 0, text("[data-fov-out]"));
  }
  const invert = q('[data-toggle="invertY"]');
  if (invert) {
    const before = !!IW.settings.invertY;
    invert.click();
    await wait(150);
    add("invert toggle flips setting", !!IW.settings.invertY === !before);
    add("invert wraps controller.look", !!engine && engine.controller.__iwLookWrapped === true);
    q('[data-toggle="invertY"]').click(); // restore
    await wait(100);
  }
  const low = q('[data-quality="low"]');
  if (low) {
    low.click();
    await wait(150);
    add("quality button applies", !!engine && engine.quality === "low", engine && engine.quality);
  }
  const adaptive = q('[data-toggle="adaptive"]');
  if (adaptive) {
    adaptive.click();
    await wait(150);
    add("adaptive toggle applies", !!engine && engine.autoQuality === true, engine && engine.autoQuality);
  }
  q("[data-iw-close]").click();
  await wait(150);
  add("close button hides panel", q("#iw-panel").hidden);

  // ---------- photo ----------
  IW.photo.toggle();
  await wait(250);
  add("photo mode enters", IW.photo.isActive());
  add("photo bar visible", !!q(".iw-photobar.is-visible"));
  add("photo class on body", document.body.classList.contains("iw-photo"));
  const photoExit = q('[data-photo="exit"]');
  if (photoExit) photoExit.click();
  await wait(200);
  add("photo mode exits", !IW.photo.isActive());

  // ---------- toasts / ping / journal ----------
  IW.toast("smoke toast");
  await wait(100);
  add("toast renders", qa("#iw-toasts .iw-toast").some((t) => /smoke toast/.test(t.textContent)));

  IW.mp.placePing();
  await wait(150);
  add("ping renders", qa("#iw-presence .iw-ping").length >= 1, qa("#iw-presence .iw-ping").length);

  const before = IW.journal.count();
  const added = IW.journal.add({ key: "smoke:" + Date.now(), kind: "spire", name: "Smoke Spire", x: 1, z: 2 });
  await wait(150);
  add("journal records a discovery", added && IW.journal.count() === before + 1, `${before} -> ${IW.journal.count()}`);
  const badge = q("[data-jbadge]");
  add("journal badge updates", badge && !badge.hidden && badge.textContent === String(IW.journal.count()), badge && badge.textContent);

  // ---------- multiplayer panel, no network ----------
  q('#iw-dock [data-iw-tab="together"]').click();
  await wait(200);
  const join = q('[data-mp="join"]');
  if (join) {
    join.click();
    await wait(200);
    add("empty room code warns", qa("#iw-toasts .iw-toast").some((t) => /Enter a room code/.test(t.textContent)));
  }

  // ---------- a11y ----------
  add("all plus-layer buttons are named", qa("#iw-ui button").every((b) => ((b.getAttribute("aria-label") || b.textContent || "").trim().length > 0)));

  return { checks, seed: IW.seed(), fps: IW.perf && IW.perf.fps };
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
  section("[3/3] interactive UI");
  const profile = mkdtempSync(join(tmpdir(), "world-ui-"));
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
    const ready = await waitFor(cdp, "!!(window.IW && IW.ready && IW.ready())", 45000);
    check("engine becomes ready (plus layer boots)", ready, ready ? "" : "no engine within 45s - WebGL unavailable? try --dump");
    if (!ready) return;

    const result = await cdp.evaluate(`(${uiHarness.toString()})()`);
    for (const c of result.checks) check(`ui: ${c.name}`, c.ok, c.detail);

    const exceptions = cdp.events.filter((e) => e.method === "Runtime.exceptionThrown");
    check(
      "no uncaught exceptions",
      exceptions.length === 0,
      exceptions.map((e) => e.params.exceptionDetails.text).join("; ").slice(0, 400)
    );
    const consoleErrors = cdp.events.filter(
      (e) => e.method === "Runtime.consoleAPICalled" && e.params.type === "error"
    );
    if (consoleErrors.length) {
      console.log(`  note  ${consoleErrors.length} console error(s), first: ${JSON.stringify(consoleErrors[0].params.args && consoleErrors[0].params.args[0] && consoleErrors[0].params.args[0].value).slice(0, 200)}`);
    }
    cdp.close();
  } finally {
    if (conn) killTree(conn.child);
    rmSync(profile, { recursive: true, force: true });
  }
}

/* ================= main ================= */

const chrome = findChrome();
console.log(`world smoke · ${REPO_ROOT}`);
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
        section("[3/3] interactive UI");
        console.log(`  skip  this Node (${process.version}) has no global WebSocket - dump-dom checks only`);
      }
    }
  } finally {
    server.close();
  }
}

console.log(`\n${failures ? "FAIL" : "PASS"}: ${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
