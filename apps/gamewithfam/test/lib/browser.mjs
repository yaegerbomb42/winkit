// Shared headless-browser helpers for GameWithFam browser smoke tests.
//
// Serves the repo root (so /assets/wonder-mp.js and other site-root refs
// resolve exactly like production), launches headless Chrome with SwiftShader
// WebGL, and drives pages over the DevTools protocol. Collects console
// errors + uncaught exceptions per page.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const OUR_DIR = dirname(fileURLToPath(import.meta.url));
export const APP_DIR = resolve(OUR_DIR, "..", ".."); // apps/gamewithfam
export const REPO_ROOT = resolve(APP_DIR, "..", ".."); // repo root

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------- Chrome discovery ------------------------- */

export function findChrome() {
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

/* ------------------------- static server ------------------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

export function serve(root) {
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

/* ------------------------- CDP client ------------------------- */

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
    this.consoleErrors = [];
    this.exceptions = [];
    this.failedRequests = [];
    this.requestUrls = new Map();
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
        if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
          this.consoleErrors.push(msg.params);
        } else if (msg.method === "Runtime.exceptionThrown") {
          this.exceptions.push(msg.params);
        } else if (msg.method === "Network.requestWillBeSent" && msg.params) {
          if (msg.params.requestId && msg.params.request) this.requestUrls.set(msg.params.requestId, msg.params.request.url);
        } else if (msg.method === "Network.loadingFailed" && msg.params) {
          const reqId = msg.params.requestId;
          const type = msg.params.type || "";
          const err = msg.params.errorText || "";
          // Ignore benign cancellation (redirects, AbortError from page logic).
          if (type === "Document" || err === "net::ERR_ABORTED") return;
          const url = this.requestUrls.get(reqId) || reqId;
          this.failedRequests.push(`${type} ${err} ${url}`);
        }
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

export async function waitFor(cdp, expression, timeoutMs, interval = 200) {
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

/* ------------------------- Chrome launch ------------------------- */

function killTree(child) {
  if (!child || child.exitCode != null) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

export async function launchChrome(chrome, { verbose = false } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "gwf-browser-"));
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
    if (verbose) process.stderr.write(d);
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
  return { child, cdp, cleanup: () => { cdp.close(); killTree(child); rmSync(profile, { recursive: true, force: true }); } };
}

/* ------------------------- page driver ------------------------- */

// Loads `path` (relative to repo root) and runs `harness` (a function
// serialised into the page). Returns { checks, consoleErrors, exceptions }.
// `harness` must be self-contained (no closures over the outer scope).
export async function auditPage(cdp, baseUrl, path, harness, { settleMs = 1500 } = {}) {
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Network.enable");
  // Snapshot per-page: clear errors collected on prior pages.
  cdp.consoleErrors.length = 0;
  cdp.exceptions.length = 0;
  cdp.failedRequests.length = 0;
  cdp.requestUrls.clear();
  await cdp.send("Page.navigate", { url: baseUrl + path });

  const loaded = await waitFor(cdp, 'document.readyState === "complete"', 30000);
  await sleep(settleMs);
  if (!loaded) return { ok: false, reason: "page did not reach readyState=complete", checks: [] };

  const result = await cdp.evaluate(`(${harness.toString()})()`);
  return {
    ok: true,
    checks: result.checks || [],
    perf: result.perf || null,
    failedRequests: [...cdp.failedRequests],
    consoleErrors: cdp.consoleErrors.map((p) => {
      const parts = (p.args || []).map((arg) =>
        arg.value !== undefined ? String(arg.value) : (arg.description !== undefined ? arg.description : arg.type)
      );
      return parts.join(" | ") || "(empty console error)";
    }),
    exceptions: cdp.exceptions.map((e) => {
      const d = e.exceptionDetails || {};
      const stack = d.stackTrace ? d.stackTrace.callFrames.slice(0, 2).map((f) => `${f.functionName || "(anon)"}@${f.url}:${f.lineNumber}`).join(" ") : "";
      return `${d.text || ""} ${stack}`.trim();
    }),
  };
}
