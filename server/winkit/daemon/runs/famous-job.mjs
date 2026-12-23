// Famous job: GitHub repo -> running app -> change something.
// Deterministic recipes first (Astra kill-decision): known stacks get a
// versioned setup recipe; the agent only explains/adapts. Success requires
// evidence: preview reachable + marker verified in served HTML/scripts +
// referenced assets delivered + follow-up change verified (new present,
// old absent). No browser is opened, so no "browser-rendered" check is
// ever claimed (browserRendered:false). Logic adopted 2026-12-21 from
// evals/famous-job/recipes (daemon gaps 1-6 in its README): jailed static
// file serving (broken assets fail, not masked), package.json main/start
// entry, static app.js not misdetected as Node, flask app discovery,
// categorized failures with reason+nextStep, preview stderr captured,
// setup-skipped-by-caller never reported as setup-complete.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import { createServer } from "node:http";

// Logging-only helper for previously silent catches (apps catchgate:
// no noop catches). Messages only, never secret values.
function logCatch(tag, err) {
  if (["ENOENT", "ENOTDIR", "ESRCH"].includes(err?.code)) return;
  console.error(`[winkit:famous-job:${tag}] ${err?.code ? err.code + " " : ""}${String(err?.message || err || "").slice(0, 300)}`);
}

// Repo code (install scripts are --ignore-scripts, but the app itself
// runs) must never inherit the daemon environment: provider keys and
// operator tokens live there. Allowlist only what toolchains need.
const CHILD_ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TERM", "TMPDIR", "NODE_ENV", "SystemRoot", "WINDIR", "USERPROFILE", "APPDATA", "LOCALAPPDATA"];
function childEnv(extra = {}) {
  const env = {};
  for (const k of CHILD_ENV_KEYS) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...extra };
}

export const RECIPES = {
  static: { install: null, start: null, note: "served directly, no install" },
  "node-entry": { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["node", "{entry}"], env: { PORT: "{port}" } },
  vite: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "vite", "--port", "{port}", "--strictPort", "--host", "127.0.0.1"] },
  next: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "next", "dev", "-p", "{port}", "-H", "127.0.0.1"] },
  astro: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "astro", "dev", "--port", "{port}", "--host", "127.0.0.1"] },
  flask: {
    install: [["python3", "-m", "venv", ".winkit-venv"], [".winkit-venv/bin/python", "-m", "pip", "install", "-r", "requirements.txt"]],
    start: [".winkit-venv/bin/python", "-m", "flask", "run", "--port", "{port}", "--host", "127.0.0.1"],
    env: { FLASK_APP: "app.py" },
  },
};

function readPackageJson(dir, has) {
  if (!has("package.json")) return null;
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch (e) {
    if (!(e instanceof SyntaxError)) logCatch("detect:package-json", e);
    return null;
  }
}

function detectFramework(deps) {
  if (deps.next) return { kind: "next", recipe: "next" };
  if (deps.vite) {
    let kind = "vite";
    if (deps.react) kind = "vite-react";
    else if (deps.vue) kind = "vue";
    else if (deps.svelte) kind = "svelte";
    return { kind, recipe: "vite" };
  }
  if (deps.astro) return { kind: "astro", recipe: "astro" };
  return null;
}

function detectNodeEntry(pkg, deps, has) {
  const candidates = (pkg || !has("index.html") ? [pkg?.main, "server.js", "index.js", "app.js"] : [])
    .filter((f) => typeof f === "string" && f && !f.startsWith("/") && !f.split("/").some((s) => s === ".." || s === ""));
  let entry = candidates.find((f) => has(f)) || null;
  if (!entry && typeof pkg?.scripts?.start === "string") {
    const m = pkg.scripts.start.trim().match(/^node\s+([\w./-]+)$/);
    if (m && has(m[1])) entry = m[1];
  }
  if (!deps.express && !entry) return null;
  const kind = deps.express ? "express" : "node";
  if (!entry) {
    return { kind, recipe: null, reason: `no runnable entry: package.json main/conventional files absent and start script ${JSON.stringify(pkg?.scripts?.start ?? null)} is not a plain "node <file>"` };
  }
  return { kind, recipe: "node-entry", entry };
}

function detectFlask(has, dir) {
  if (!has("requirements.txt")) return null;
  if (!/flask/i.test(readFileSync(join(dir, "requirements.txt"), "utf8"))) return null;
  const flaskApp = ["app.py", "wsgi.py", "main.py"].find((f) => has(f)) || null;
  if (!flaskApp) return { kind: "flask", recipe: null, reason: "flask in requirements.txt but no app.py/wsgi.py/main.py to run" };
  return { kind: "flask", recipe: "flask", flaskApp };
}

export function detectProject(dir) {
  const has = (f) => existsSync(join(dir, f));
  const pkg = readPackageJson(dir, has);
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const detected = detectFramework(deps) || detectNodeEntry(pkg, deps, has) || detectFlask(has, dir);
  if (detected) return detected;
  if (has("index.html")) return { kind: "static", recipe: "static", root: "." };
  if (has(join("docs", "index.html"))) return { kind: "docs", recipe: "static", root: "docs" };
  return { kind: "unsupported", recipe: null, reason: "no recognized stack (package.json entry/index.html/docs/index.html/flask requirements)" };
}

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
    s.on("error", rej);
  });
}

const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

function staticServer(rootDir) {
  const root = resolve(rootDir);
  return createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
      let file = resolve(join(root, "." + urlPath));
      if (file !== root && !file.startsWith(root + "/")) { res.statusCode = 403; return res.end("forbidden"); }
      // Dotfiles/dotdirs (.env, .git, .winkit) are never preview assets.
      if (urlPath.split("/").some((s) => s.length > 1 && s.startsWith("."))) { res.statusCode = 403; return res.end("forbidden"); }
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      if (!existsSync(file)) { res.statusCode = 404; return res.end("not found"); }
      res.setHeader("content-type", MIME[extname(file)] || "application/octet-stream");
      res.end(readFileSync(file));
    } catch (e) { logCatch("static-serve", e); res.statusCode = 500; res.end("error"); }
  });
}

// Served body = HTML plus same-origin script modules, followed transitively
// (bounded). A framework heading lives in the module graph, not in /.
// This proves the preview delivers the code; it is not browser rendering.
const SCRIPT_EXTS = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"];
const isScriptPath = (path) => SCRIPT_EXTS.some((ext) => path.split("?")[0].endsWith(ext));
const lastLine = (text) => text.trim().split("\n").findLast(Boolean) || "no output";
const moduleRefs = (text) => [...text.matchAll(/["'](\/[\w./-]+)["']/g)].map((m) => m[1]).filter(isScriptPath);

async function fetchAsset(port, ref) {
  const path = ref.startsWith("/") ? ref : "/" + ref.replace(/^\.\//, "");
  try {
    const ar = await fetch(`http://127.0.0.1:${port}${path}`);
    let text = "";
    if (ar.ok && isScriptPath(path)) text = "\n" + (await ar.text()).slice(0, 200000);
    else await ar.arrayBuffer().catch((e) => logCatch("fetch-asset-drain", e));
    return { asset: { path, status: ar.status }, text };
  } catch (e) {
    return { asset: { path, status: 0, error: String(e.cause?.code || e.message) }, text: "" };
  }
}

async function transitiveModules(port, body, seen) {
  const queue = moduleRefs(body);
  let extra = "";
  while (queue.length && seen.size < 32) {
    const src = queue.shift();
    if (seen.has(src)) continue;
    seen.add(src);
    try {
      const sr = await fetch(`http://127.0.0.1:${port}${src}`);
      if (!sr.ok) continue;
      const text = (await sr.text()).slice(0, 200000);
      extra += "\n" + text;
      queue.push(...moduleRefs(text));
    } catch (e) { logCatch("transitive-module", e); /* evidence-gathering only */ }
  }
  return extra;
}

async function previewBody(port) {
  const r = await fetch(`http://127.0.0.1:${port}/`);
  let body = await r.text();
  if (!r.ok) return { ok: false, status: r.status, body, assets: [], skippedExternal: 0 };
  const refs = [...body.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]);
  const assets = [];
  let skippedExternal = 0;
  for (const ref of refs.slice(0, 32)) {
    if (/^(https?:)?\/\//i.test(ref) || ref.startsWith("data:") || ref.startsWith("#")) { skippedExternal++; continue; }
    const { asset, text } = await fetchAsset(port, ref);
    assets.push(asset);
    body += text;
  }
  body += await transitiveModules(port, body, new Set(assets.map((a) => a.path)));
  return { ok: true, status: r.status, body, assets, skippedExternal };
}

const NEXT_STEP = {
  unsupported: "tell the user this stack is not supported yet and name what was found; do not fake a preview",
  install: "show the install error tail and let the user fix dependencies or pick another repo",
  "install-timeout": "retry once with a longer budget or report the registry/network as the blocker",
  preview: "show the process exit/stderr tail; the app did not come up on the assigned port",
  "marker-missing": "the app responded but not with the expected content; ask the user what the homepage should show",
  "asset-broken": "the page references files the server cannot deliver; name the missing asset",
  "change-file-missing": "the file to change does not exist in this repo; re-plan the change against real files",
  "followup-target-missing": "the text to change was not found; re-read the file before editing",
  "followup-not-rendered": "the edit was made but the served output did not change; check caching/build step",
  unverified: "no marker was supplied, so success cannot be verified; supply an expected marker",
};

async function runInstallStep(dir, cmd, args, installTimeoutMs) {
  return new Promise((res) => {
    const proc = spawn(cmd, args, { cwd: dir, env: childEnv() });
    let tail = "";
    const timer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch (e) { logCatch("install-kill", e); } res({ code: "timeout", tail: tail.trim() }); }, installTimeoutMs);
    proc.stderr?.on("data", (d) => { tail = (tail + d).slice(-1000); });
    proc.stdout?.on("data", (d) => { tail = (tail + d).slice(-1000); });
    proc.on("close", (code) => { clearTimeout(timer); res({ code, tail: tail.trim() }); });
    proc.on("error", (e) => { clearTimeout(timer); res({ code: -1, tail: String(e.message) }); });
  });
}

/** Returns a failure descriptor or null; pushes the honest setup check. */
async function runSetup({ dir, det, skipInstall, installTimeoutMs, ev, checks }) {
  if (!det.install.length) { checks.push("setup-complete"); return null; }
  if (skipInstall) {
    checks.push("setup-skipped-by-caller");
    ev("install-skipped", "caller set skipInstall; setup NOT proven");
    return null;
  }
  for (const [cmd, ...args] of det.install) {
    ev("install", [cmd, ...args].join(" "));
    const r = await runInstallStep(dir, cmd, args, installTimeoutMs);
    if (r.code === "timeout") return { category: "install-timeout", reason: `${cmd} exceeded ${installTimeoutMs}ms` };
    if (r.code !== 0) return { category: "install", reason: `${cmd} exited ${r.code}: ${lastLine(r.tail)}` };
  }
  checks.push("setup-complete");
  return null;
}


async function waitForMarker({ port, timeoutMs, want, reject, getProcState }) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const { procExit, procTail } = getProcState();
    if (procExit !== null) return { ok: false, category: "preview", error: `process exited ${procExit}: ${lastLine(procTail)}` };
    try {
      const preview = await previewBody(port);
      if (!preview.ok) last = `HTTP ${preview.status}`;
      else if (!preview.body.includes(want)) last = `marker ${JSON.stringify(want)} not in served HTML/scripts (HTTP ${preview.status})`;
      else if (reject && preview.body.includes(reject)) last = `old marker ${JSON.stringify(reject)} still served`;
      else return { ok: true, preview };
    } catch (e) { last = String(e.cause?.code || e.message); }
    await new Promise((r) => setTimeout(r, 250));
  }
  const category = last.startsWith("marker") || last.startsWith("old marker") ? "marker-missing" : "preview";
  return { ok: false, category, error: last };
}

function resolveDet(det0) {
  const recipeDef = RECIPES[det0.recipe];
  let install = [];
  if (Array.isArray(recipeDef.install)) install = recipeDef.install;
  else if (recipeDef.install) install = [recipeDef.install.split(" ")];
  const env = { ...recipeDef.env };
  if (det0.flaskApp) env.FLASK_APP = det0.flaskApp;
  return { ...det0, install, env,
    start: recipeDef.start ? recipeDef.start.map((a) => a.replace("{entry}", det0.entry || "index.js")) : null };
}

/** Preview process/server lifecycle for one famous job. */
function makePreview({ dir, det, port }) {
  let proc = null, server = null, procExit = null, procTail = "";
  const stop = () => {
    // closeAllConnections: fetch keep-alive sockets otherwise hold the
    // process open long after the job is done (measured: test hang).
    if (server) { server.close(); server.closeAllConnections?.(); server = null; }
    if (proc) {
      try { process.kill(-proc.pid, "SIGTERM"); } catch (e) {
        logCatch("preview-group-kill", e);
        try { proc.kill("SIGTERM"); } catch (error_) { logCatch("preview-kill", error_); }
      }
      proc = null;
    }
  };
  const start = async () => {
    procExit = null; procTail = "";
    if (det.recipe === "static") {
      server = staticServer(join(dir, det.root || "."));
      await new Promise((r) => server.listen(port, "127.0.0.1", r));
      return;
    }
    const argv = det.start.map((a) => a.replace("{port}", String(port)));
    const env = childEnv({ PORT: String(port) });
    for (const [k, v] of Object.entries(det.env || {})) env[k] = v.replace("{port}", String(port));
    proc = spawn(argv[0], argv.slice(1), { cwd: dir, env, detached: true });
    proc.stdout?.on("data", (d) => { procTail = (procTail + d).slice(-1000); });
    proc.stderr?.on("data", (d) => { procTail = (procTail + d).slice(-1000); });
    proc.on("exit", (code) => { procExit = code; });
    proc.on("error", (e) => { procExit = -1; procTail += String(e.message); });
  };
  return { start, stop, state: () => ({ procExit, procTail }) };
}

/** Applies the follow-up change and verifies it served. Returns a
 *  failure descriptor {category, reason} or null on verified success. */
async function applyFollowupChange({ dir, det, change, preview, waitFor, ev, checks }) {
  const target = resolve(join(dir, change.file));
  if (target !== resolve(dir) && !target.startsWith(resolve(dir) + "/")) {
    return { category: "change-file-missing", reason: `change target ${change.file} escapes the repo directory` };
  }
  if (!existsSync(target)) {
    return { category: "change-file-missing", reason: `change target ${change.file} does not exist in this repo` };
  }
  const before = readFileSync(target, "utf8");
  if (!before.includes(change.from)) {
    return { category: "followup-target-missing", reason: `${JSON.stringify(change.from)} not found in ${change.file}` };
  }
  writeFileSync(target, before.replace(change.from, change.to));
  ev("followup-change", `${change.file}: ${change.from} -> ${change.to}`);
  if (det.recipe !== "static") {
    preview.stop();
    await new Promise((r) => setTimeout(r, 300));
    await preview.start();
    ev("restarted", "follow-up change applied");
  }
  // Old-absent is only checkable when the old text is not a substring
  // of the new text ("N" -> "N2" would otherwise wait forever).
  const reject = change.from !== change.to && !change.to.includes(change.from) ? change.from : null;
  const after = await waitFor(change.to, reject);
  if (!after.ok) {
    return { category: after.category === "preview" ? "preview" : "followup-not-rendered", reason: after.error };
  }
  checks.push("followup-change-verified");
  ev("followup-verified", change.to);
  return null;
}

export async function runFamousJob({ dir, marker = null, change = null, timeoutMs = 60000, installTimeoutMs = 240000, skipInstall = false }) {
  const started = Date.now();
  const checks = [];
  const events = [];
  const ev = (type, detail) => events.push({ type, detail, ts: new Date().toISOString() });
  // No model is invoked anywhere below; counted here so coverage is a
  // measurement of this path, not an assumption about it.
  const tokens = { known: true, total: 0, modelCalls: 0, source: "deterministic-recipe-no-model-call" };
  const fail = (failureCategory, reason, extra = {}) => ({
    success: false, failureCategory, reason, nextStep: NEXT_STEP[failureCategory] || "report the failure verbatim",
    checks, events, tokens, durationMs: Date.now() - started, ...extra,
  });

  const det0 = detectProject(dir);
  ev("detected", `${det0.kind}/${det0.recipe ?? "none"}`);
  if (!det0.recipe) return fail("unsupported", det0.reason, { kind: det0.kind });
  if (!marker) return fail("unverified", "no expected marker supplied; a bare HTTP 200 does not prove the right app is running", { kind: det0.kind });
  const det = resolveDet(det0);
  checks.push("imported", "supported-detected");

  const setupFailure = await runSetup({ dir, det, skipInstall, installTimeoutMs, ev, checks });
  if (setupFailure) return fail(setupFailure.category, setupFailure.reason, { kind: det.kind, recipe: det.recipe });

  const port = await freePort();
  const preview = makePreview({ dir, det, port });
  const waitFor = (want, reject) => waitForMarker({ port, timeoutMs, want, reject, getProcState: preview.state });

  try {
    await preview.start();
    ev("started", `port ${port}`);
    const first = await waitFor(marker, null);
    if (!first.ok) return fail(first.category, first.error, { kind: det.kind, recipe: det.recipe });
    const broken = first.preview.assets.filter((a) => a.status !== 200);
    if (broken.length) {
      const brokenList = broken.map((a) => a.path + " -> " + (a.status || a.error)).join(", ");
      return fail("asset-broken", "referenced asset(s) not delivered: " + brokenList,
        { kind: det.kind, recipe: det.recipe, assets: first.preview.assets, skippedExternalAssets: first.preview.skippedExternal });
    }
    checks.push("process-started", "preview-reachable", "marker-verified", "assets-verified", "workspace-reusable");
    ev("preview-verified", `HTTP ${first.preview.status}, assets ${first.preview.assets.length} ok, external skipped ${first.preview.skippedExternal}`);

    if (change) {
      const changeFailure = await applyFollowupChange({ dir, det, change, preview, waitFor, ev, checks });
      if (changeFailure) return fail(changeFailure.category, changeFailure.reason, { kind: det.kind, recipe: det.recipe });
    }
    return {
      success: true, kind: det.kind, recipe: det.recipe, port, checks, events, tokens,
      assets: first.preview.assets, skippedExternalAssets: first.preview.skippedExternal,
      browserRendered: false, // never claimed by this layer
      durationMs: Date.now() - started,
    };
  } finally { preview.stop(); }
}


export function listWorkspace(dir) { return readdirSync(dir).slice(0, 50); }
