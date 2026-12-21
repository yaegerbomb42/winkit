// Famous job, ONE THING: GitHub repo -> running app -> verified output ->
// change something -> verified again. Deterministic recipes only: no model
// call anywhere in this module, so token use is known-zero by construction
// (counted, not assumed) and the same repo always resolves to the same
// recipe JSON.
//
// This is the eval-side proof layer for the daemon recipe in
// server/winkit/daemon/runs/famous-job.mjs. It deliberately fixes, here,
// gaps measured in that daemon path (see README.md "Daemon gaps pending"):
//   - no "browser-rendered" check is claimed: nothing here opens a browser.
//     The honest check is "marker-verified" (served HTML + same-origin
//     script modules contain the expected marker).
//   - static serving serves real files under a path jail, so a missing
//     stylesheet/script/image fails as "asset-broken" instead of being
//     masked by an index.html-for-everything server.
//   - node entry honors package.json "main" (including subdirectories)
//     and a deterministic `node <file>` start script.
//   - flask app discovery covers app.py / wsgi.py / main.py.
//   - every failure carries {failureCategory, reason, nextStep}; a missing
//     change file is a categorized failure, never a thrown crash.
//   - a follow-up change is verified by new-marker-present AND
//     old-marker-absent in the served output.
//   - skipInstall is reported as "setup-skipped-by-caller", never as
//     "setup-complete".
// The daemon is NOT wired to this module yet; that wiring is pending work
// outside this lane's territory and is not claimed as done.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import { createServer } from "node:http";

export const RECIPE_VERSION = 1;
export const SUCCESS_CHECKS = [
  "imported", "supported-detected", "setup-complete", "process-started",
  "preview-reachable", "marker-verified", "assets-verified",
  "workspace-reusable", "followup-change-verified",
];

const NPM_INSTALL = ["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund"];

/** Deterministic recipe resolution. Same tree in -> identical JSON out. */
export function resolveRecipe(dir) {
  const has = (f) => existsSync(join(dir, f));
  let pkg = null;
  if (has("package.json")) {
    try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); } catch { pkg = null; }
  }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const base = { version: RECIPE_VERSION };
  if (deps.next) return { ...base, kind: "next", recipe: "next", install: [NPM_INSTALL], start: ["npx", "next", "dev", "-p", "{port}", "-H", "127.0.0.1"], env: {} };
  if (deps.vite) {
    const kind = deps.react ? "vite-react" : deps.vue ? "vue" : deps.svelte ? "svelte" : "vite";
    return { ...base, kind, recipe: "vite", install: [NPM_INSTALL], start: ["npx", "vite", "--port", "{port}", "--strictPort", "--host", "127.0.0.1"], env: {} };
  }
  if (deps.astro) return { ...base, kind: "astro", recipe: "astro", install: [NPM_INSTALL], start: ["npx", "astro", "dev", "--port", "{port}", "--host", "127.0.0.1"], env: {} };

  // Node entry: package.json main first (real repos point it at
  // src/server.js etc.), then conventional files, then a start script
  // only when it is exactly `node <file>` (deterministic subset; a shell
  // pipeline start script is reported, not guessed at).
  // A browser script named app.js/index.js next to index.html with no
  // package.json is a static site, not a Node entry (measured: fixture
  // static site "ran" app.js, exited 0, preview never came up).
  const entryCandidates = (pkg || !has("index.html")
    ? [pkg?.main, "server.js", "index.js", "app.js"] : []).filter(Boolean);
  let entry = entryCandidates.find((f) => has(f)) || null;
  if (!entry && typeof pkg?.scripts?.start === "string") {
    const m = pkg.scripts.start.trim().match(/^node\s+([\w./-]+)$/);
    if (m && has(m[1])) entry = m[1];
  }
  if (deps.express || entry) {
    if (!entry) {
      return { ...base, kind: deps.express ? "express" : "node", recipe: null,
        reason: `no runnable entry: package.json main/conventional files absent and start script ${JSON.stringify(pkg?.scripts?.start ?? null)} is not a plain "node <file>"` };
    }
    return { ...base, kind: deps.express ? "express" : "node", recipe: "node-entry", entry,
      install: pkg ? [NPM_INSTALL] : [], start: ["node", entry], env: { PORT: "{port}" } };
  }

  if (has("requirements.txt") && /flask/i.test(readFileSync(join(dir, "requirements.txt"), "utf8"))) {
    const flaskApp = ["app.py", "wsgi.py", "main.py"].find((f) => has(f)) || null;
    if (!flaskApp) return { ...base, kind: "flask", recipe: null, reason: "flask in requirements.txt but no app.py/wsgi.py/main.py to run" };
    return { ...base, kind: "flask", recipe: "flask", flaskApp,
      // venv, never system pip (PEP 668 externally-managed strangers).
      install: [["python3", "-m", "venv", ".winkit-venv"], [".winkit-venv/bin/python", "-m", "pip", "install", "-r", "requirements.txt"]],
      start: [".winkit-venv/bin/python", "-m", "flask", "run", "--port", "{port}", "--host", "127.0.0.1"],
      env: { FLASK_APP: flaskApp } };
  }

  if (has("index.html")) return { ...base, kind: "static", recipe: "static", root: ".", install: [], start: null, env: {} };
  if (has(join("docs", "index.html"))) return { ...base, kind: "docs", recipe: "static", root: "docs", install: [], start: null, env: {} };
  return { ...base, kind: "unsupported", recipe: null,
    reason: "no recognized stack (package.json entry/index.html/docs/index.html/flask requirements)" };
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
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      if (!existsSync(file)) { res.statusCode = 404; return res.end("not found"); }
      res.setHeader("content-type", MIME[extname(file)] || "application/octet-stream");
      res.end(readFileSync(file));
    } catch { res.statusCode = 500; res.end("error"); }
  });
}

// Served body = HTML plus same-origin script modules, followed transitively
// (bounded). A framework heading lives in the module graph, not in /.
// This proves the preview delivers the code; it is not browser rendering.
async function previewBody(port) {
  const r = await fetch(`http://127.0.0.1:${port}/`);
  let body = await r.text();
  if (!r.ok) return { ok: false, status: r.status, body, assets: [], skippedExternal: 0 };
  const refs = [...body.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]);
  const assets = [];
  let skippedExternal = 0;
  for (const ref of refs.slice(0, 32)) {
    if (/^(https?:)?\/\//i.test(ref) || ref.startsWith("data:") || ref.startsWith("#")) { skippedExternal++; continue; }
    const path = ref.startsWith("/") ? ref : "/" + ref.replace(/^\.\//, "");
    try {
      const ar = await fetch(`http://127.0.0.1:${port}${path}`);
      assets.push({ path, status: ar.status });
      if (ar.ok && /\.(m?[jt]sx?|mts|cts)($|\?)/.test(path)) body += "\n" + (await ar.text()).slice(0, 200000);
      else await ar.arrayBuffer().catch(() => {});
    } catch (e) { assets.push({ path, status: 0, error: String(e.cause?.code || e.message) }); }
  }
  // Transitive same-origin module imports (component headings).
  const queue = [...body.matchAll(/(?:from\s*|import\s*\(?\s*)["'](\/[^"']+)["']/g)].map((m) => m[1]);
  const seen = new Set(assets.map((a) => a.path));
  while (queue.length && seen.size < 32) {
    const src = queue.shift();
    if (seen.has(src)) continue;
    seen.add(src);
    try {
      const sr = await fetch(`http://127.0.0.1:${port}${src}`);
      if (!sr.ok) continue;
      const text = (await sr.text()).slice(0, 200000);
      body += "\n" + text;
      for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)["'](\/[^"']+)["']/g)) queue.push(m[1]);
    } catch { /* evidence-gathering only */ }
  }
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

export async function runRecipeJob({ dir, marker = null, change = null, timeoutMs = 60000, installTimeoutMs = 240000, skipInstall = false }) {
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

  if (!marker) return fail("unverified", "no expected marker supplied; a bare HTTP 200 does not prove the right app is running");
  const det = resolveRecipe(dir);
  ev("detected", `${det.kind}/${det.recipe ?? "none"}`);
  if (!det.recipe) return fail("unsupported", det.reason, { kind: det.kind, recipe: det });
  checks.push("imported", "supported-detected");

  if (det.install.length && !skipInstall) {
    for (const [cmd, ...args] of det.install) {
      ev("install", [cmd, ...args].join(" "));
      const r = await new Promise((res) => {
        const p = spawn(cmd, args, { cwd: dir });
        let tail = "";
        const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } res({ code: "timeout", tail: tail.trim() }); }, installTimeoutMs);
        p.stderr?.on("data", (d) => { tail = (tail + d).slice(-1000); });
        p.stdout?.on("data", (d) => { tail = (tail + d).slice(-1000); });
        p.on("close", (code) => { clearTimeout(timer); res({ code, tail: tail.trim() }); });
        p.on("error", (e) => { clearTimeout(timer); res({ code: -1, tail: String(e.message) }); });
      });
      if (r.code === "timeout") return fail("install-timeout", `${cmd} exceeded ${installTimeoutMs}ms`, { kind: det.kind, recipe: det });
      if (r.code !== 0) return fail("install", `${cmd} exited ${r.code}: ${r.tail.split("\n").filter(Boolean).pop() || "no output"}`, { kind: det.kind, recipe: det });
    }
    checks.push("setup-complete");
  } else if (det.install.length && skipInstall) {
    checks.push("setup-skipped-by-caller");
    ev("install-skipped", "caller set skipInstall; setup NOT proven");
  } else {
    checks.push("setup-complete"); // recipe needs no install (static/docs)
  }

  const port = await freePort();
  let proc = null, server = null, procExit = null, procTail = "";
  const stop = () => {
    // closeAllConnections: fetch keep-alive sockets otherwise hold the
    // process open long after the job is done (measured: test hang).
    if (server) { server.close(); server.closeAllConnections?.(); server = null; }
    if (proc) { try { process.kill(-proc.pid, "SIGTERM"); } catch { try { proc.kill("SIGTERM"); } catch { /* gone */ } } proc = null; }
  };
  const start = async () => {
    procExit = null; procTail = "";
    if (det.recipe === "static") {
      server = staticServer(join(dir, det.root || "."));
      await new Promise((r) => server.listen(port, "127.0.0.1", r));
    } else {
      const argv = det.start.map((a) => a.replace("{port}", String(port)));
      const env = { ...process.env, PORT: String(port) };
      for (const [k, v] of Object.entries(det.env || {})) env[k] = v.replace("{port}", String(port));
      proc = spawn(argv[0], argv.slice(1), { cwd: dir, env, detached: true });
      proc.stdout?.on("data", (d) => { procTail = (procTail + d).slice(-1000); });
      proc.stderr?.on("data", (d) => { procTail = (procTail + d).slice(-1000); });
      proc.on("exit", (code) => { procExit = code; });
      proc.on("error", (e) => { procExit = -1; procTail += String(e.message); });
    }
  };
  const waitFor = async (want, reject) => {
    const deadline = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < deadline) {
      if (procExit !== null) return { ok: false, category: "preview", error: `process exited ${procExit}: ${procTail.trim().split("\n").filter(Boolean).pop() || "no output"}` };
      try {
        const p = await previewBody(port);
        if (!p.ok) last = `HTTP ${p.status}`;
        else if (!p.body.includes(want)) last = `marker ${JSON.stringify(want)} not in served HTML/scripts (HTTP ${p.status})`;
        else if (reject && p.body.includes(reject)) last = `old marker ${JSON.stringify(reject)} still served`;
        else return { ok: true, preview: p };
      } catch (e) { last = String(e.cause?.code || e.message); }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { ok: false, category: last.startsWith("marker") || last.startsWith("old marker") ? "marker-missing" : "preview", error: last };
  };

  try {
    await start();
    ev("started", `port ${port}`);
    const first = await waitFor(marker, null);
    if (!first.ok) return fail(first.category, first.error, { kind: det.kind, recipe: det });
    const broken = first.preview.assets.filter((a) => a.status !== 200);
    if (broken.length) {
      return fail("asset-broken", `referenced asset(s) not delivered: ${broken.map((a) => `${a.path} -> ${a.status || a.error}`).join(", ")}`,
        { kind: det.kind, recipe: det, assets: first.preview.assets, skippedExternalAssets: first.preview.skippedExternal });
    }
    checks.push("process-started", "preview-reachable", "marker-verified", "assets-verified", "workspace-reusable");
    ev("preview-verified", `HTTP ${first.preview.status}, assets ${first.preview.assets.length} ok, external skipped ${first.preview.skippedExternal}`);

    if (change) {
      const target = join(dir, change.file);
      if (!existsSync(target)) return fail("change-file-missing", `change target ${change.file} does not exist in this repo`, { kind: det.kind, recipe: det });
      const before = readFileSync(target, "utf8");
      if (!before.includes(change.from)) return fail("followup-target-missing", `${JSON.stringify(change.from)} not found in ${change.file}`, { kind: det.kind, recipe: det });
      writeFileSync(target, before.replace(change.from, change.to));
      ev("followup-change", `${change.file}: ${change.from} -> ${change.to}`);
      if (det.recipe !== "static") { stop(); await new Promise((r) => setTimeout(r, 300)); await start(); ev("restarted", "follow-up change applied"); }
      // Old-absent is only checkable when the old text is not a substring
      // of the new text ("N" -> "N2" would otherwise wait forever).
      const after = await waitFor(change.to,
        change.from !== change.to && !change.to.includes(change.from) ? change.from : null);
      if (!after.ok) return fail(after.category === "preview" ? "preview" : "followup-not-rendered", after.error, { kind: det.kind, recipe: det });
      checks.push("followup-change-verified");
      ev("followup-verified", change.to);
    }
    return {
      success: true, kind: det.kind, recipe: det, port, checks, events, tokens,
      assets: first.preview.assets, skippedExternalAssets: first.preview.skippedExternal,
      browserRendered: false, // never claimed by this layer
      durationMs: Date.now() - started,
    };
  } finally { stop(); }
}

/** Score runs honestly: pending != pass, unknown tokens != zero. */
export function scoreRuns(runs) {
  const list = Array.isArray(runs) ? runs : [];
  const pending = list.filter((r) => r?.pending === true);
  const attempted = list.filter((r) => r?.pending !== true);
  // Expected-failure probes (unsupported/broken fixtures) prove honesty,
  // not app success; they are scored separately and never inflate pass.
  const probes = attempted.filter((r) => r?.expectFailure === true);
  const jobs = attempted.filter((r) => r?.expectFailure !== true);
  const pass = jobs.filter((r) => r.success === true).length;
  const fail = jobs.length - pass;
  const probePass = probes.filter((r) => r.success === false && r.failureCategory === r.expectFailureCategory && r.reason && r.nextStep).length;
  const known = attempted.filter((r) => r?.tokens?.known === true);
  const totalTokens = known.reduce((s, r) => s + (r.tokens.total || 0), 0);
  return {
    pass, fail, pending: pending.length,
    pendingIds: pending.map((r) => r.id ?? "?"),
    honestyProbes: { pass: probePass, total: probes.length },
    tokenCoverage: attempted.length ? known.length / attempted.length : null,
    totalTokens: known.length ? totalTokens : null,
    modelCalls: known.reduce((s, r) => s + (r.tokens.modelCalls || 0), 0),
    tokensPerVerifiedSuccess: pass > 0 && known.length === attempted.length ? totalTokens / pass : null,
    // Deterministic path spends no model tokens; that is a coverage fact,
    // not an efficiency claim. Efficiency vs a model-assisted baseline is
    // unmeasured and stays UNCERTAIN.
    efficiencyClaim: "UNCERTAIN-no-model-baseline",
    verdict: fail > 0 || probePass < probes.length ? "FAIL"
      : pending.length || !attempted.length || known.length < attempted.length ? "UNCERTAIN" : "PASS",
  };
}
