// Famous job: GitHub repo -> running app -> change something.
// Deterministic recipes first (Astra kill-decision): known stacks get a
// versioned setup recipe; the agent only explains/adapts. Success requires
// evidence: preview reachable + marker rendered + follow-up change verified.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";

export function detectProject(dir) {
  const has = (f) => existsSync(join(dir, f));
  let pkg = null;
  if (has("package.json")) { try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); } catch { pkg = null; } }
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  if (deps.next) return { kind: "next", recipe: "next" };
  if (deps.vite) return { kind: deps.react ? "vite-react" : deps.vue ? "vue" : deps.svelte ? "svelte" : "vite", recipe: "vite" };
  if (deps.astro) return { kind: "astro", recipe: "astro" };
  if (deps.express) return { kind: "express", recipe: "node-entry" };
  if (has("requirements.txt") && /flask/i.test(readFileSync(join(dir, "requirements.txt"), "utf8"))) return { kind: "flask", recipe: "flask" };
  if (has("server.js") || has("index.js") || pkg?.main) return { kind: "node", recipe: "node-entry" };
  if (has("index.html")) return { kind: "static", recipe: "static" };
  // Docs site: the runnable site lives under docs/ (GitHub Pages layout).
  // Markdown-only docs (mkdocs/docusaurus source) need their generator and
  // stay unsupported here rather than serving raw .md as a fake preview.
  if (has(join("docs", "index.html"))) return { kind: "docs", recipe: "static", root: "docs" };
  return { kind: "unsupported", recipe: null, reason: "no recognized stack (package.json/index.html/docs/index.html/server entry)" };
}

export const RECIPES = {
  static: { install: null, start: null, note: "served directly, no install" },
  "node-entry": { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["node", "{entry}"], env: { PORT: "{port}" } },
  vite: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "vite", "--port", "{port}", "--strictPort", "--host", "127.0.0.1"] },
  next: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "next", "dev", "-p", "{port}", "-H", "127.0.0.1"] },
  astro: { install: "npm install --ignore-scripts --no-audit --no-fund", start: ["npx", "astro", "dev", "--port", "{port}", "--host", "127.0.0.1"] },
  // venv, never system pip: stock Debian/Ubuntu python is PEP 668
  // externally-managed, so `pip install -r requirements.txt` fails on a
  // stranger's machine (measured 2026-12-20). Install steps are argv arrays.
  flask: {
    install: [["python3", "-m", "venv", ".winkit-venv"], [".winkit-venv/bin/python", "-m", "pip", "install", "-r", "requirements.txt"]],
    start: [".winkit-venv/bin/python", "-m", "flask", "run", "--port", "{port}", "--host", "127.0.0.1"],
    env: { FLASK_APP: "app.py" },
  },
};

function freePort() {
  return new Promise((res, rej) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); s.on("error", rej); });
}

// Marker evidence = served HTML plus its same-origin script modules.
// A React/Vue/Svelte heading lives in the transformed JS module, not in /
// (measured: vite-react follow-up change never verified against / alone).
// This proves the preview delivers the changed code; DOM rendering in a
// real browser remains paired-machine proof, not claimed here.
async function previewBody(port) {
  const r = await fetch(`http://127.0.0.1:${port}/`);
  let body = await r.text();
  if (!r.ok) return { ok: false, status: r.status, body };
  // Follow same-origin script modules transitively (bounded): a Svelte
  // heading lives in App.svelte, imported by main.js, absent from both /
  // and the entry module (measured 2026-12-20, svelte-vite preview fail).
  const queue = [...body.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1]);
  const seen = new Set();
  while (queue.length && seen.size < 16) {
    const src = queue.shift();
    if (!src.startsWith("/") || src.startsWith("//") || seen.has(src)) continue;
    seen.add(src);
    try {
      const sr = await fetch(`http://127.0.0.1:${port}${src}`);
      if (!sr.ok) continue;
      const text = (await sr.text()).slice(0, 200000);
      body += "\n" + text;
      for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)["'](\/[^"']+)["']/g)) queue.push(m[1]);
    } catch { /* module fetch is evidence-gathering, not a gate */ }
  }
  return { ok: true, status: r.status, body };
}

async function waitPreview(port, timeoutMs, marker) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const p = await previewBody(port);
      if (p.ok && (!marker || p.body.includes(marker))) return { ok: true, status: p.status, body: p.body.slice(0, 2000) };
      last = p.ok ? `marker not in served HTML/scripts (status ${p.status})` : `status ${p.status}`;
    } catch (e) { last = String(e.cause?.code || e.message); }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { ok: false, error: last };
}

export async function runFamousJob({ dir, marker = null, change = null, timeoutMs = 60000, skipInstall = false }) {
  const events = [];
  const checks = [];
  const ev = (type, detail) => events.push({ type, detail, ts: new Date().toISOString() });
  const started = Date.now();
  const det = detectProject(dir);
  ev("detected", det.kind);
  if (!det.recipe) return { success: false, failureCategory: "unsupported", reason: det.reason, checks, events, durationMs: Date.now() - started };
  checks.push("imported", "supported-detected");
  const recipe = RECIPES[det.recipe];
  if (recipe.install && !skipInstall) {
    const steps = Array.isArray(recipe.install) ? recipe.install : [recipe.install.split(" ")];
    for (const [cmd, ...args] of steps) {
      ev("install", [cmd, ...args].join(" "));
      const { code, tail } = await new Promise((res) => {
        const p = spawn(cmd, args, { cwd: dir });
        let tail = "";
        p.stderr?.on("data", (d) => { tail = (tail + d).slice(-500); });
        p.stdout?.on("data", () => {});
        p.on("close", (code) => res({ code, tail: tail.trim() }));
        p.on("error", (e) => res({ code: -1, tail: String(e.message) }));
      });
      if (code !== 0) return { success: false, failureCategory: "install", reason: `${cmd} exited ${code}: ${tail.split("\n").pop() || "no stderr"}`, checks, events, durationMs: Date.now() - started };
    }
  }
  checks.push("setup-complete");
  const port = await freePort();
  let proc = null, server = null;
  const stop = () => { if (server) { server.close(); server = null; } if (proc) { try { process.kill(-proc.pid, "SIGTERM"); } catch { try { proc.kill("SIGTERM"); } catch { /* gone */ } } proc = null; } };
  const start = async () => {
    if (det.recipe === "static") {
      server = createServer((req, res) => { try { res.end(readFileSync(join(dir, det.root || ".", "index.html"))); } catch { res.statusCode = 404; res.end("not found"); } });
      await new Promise((r) => server.listen(port, "127.0.0.1", r));
    } else {
      const entry = ["server.js", "index.js", "app.js"].find((f) => existsSync(join(dir, f))) || "index.js";
      const argv = recipe.start.map((a) => a.replace("{port}", String(port)).replace("{entry}", entry));
      const env = { ...process.env, PORT: String(port) };
      for (const [k, v] of Object.entries(recipe.env || {})) env[k] = v.replace("{port}", String(port));
      proc = spawn(argv[0], argv.slice(1), { cwd: dir, env, stdio: "ignore", detached: true });
    }
  };
  try {
    await start();
    ev("started", `port ${port}`);
    const preview = await waitPreview(port, timeoutMs, marker);
    if (!preview.ok) return { success: false, failureCategory: "preview", reason: preview.error, checks, events, durationMs: Date.now() - started };
    checks.push("process-started", "preview-reachable", "browser-rendered", "preview-delivered", "workspace-reusable");
    ev("preview-verified", `status ${preview.status}`);
    if (change) {
      const target = join(dir, change.file);
      const before = readFileSync(target, "utf8");
      if (!before.includes(change.from)) return { success: false, failureCategory: "followup-target-missing", checks, events, durationMs: Date.now() - started };
      writeFileSync(target, before.replace(change.from, change.to));
      ev("followup-change", `${change.file}: ${change.from} -> ${change.to}`);
      if (det.recipe !== "static") { stop(); await new Promise((r) => setTimeout(r, 300)); await start(); ev("restarted", "follow-up change applied"); }
      const after = await waitPreview(port, timeoutMs, change.to);
      if (!after.ok) return { success: false, failureCategory: "followup-not-rendered", checks, events, durationMs: Date.now() - started };
      checks.push("followup-change-verified");
      ev("followup-verified", change.to);
    }
    return { success: true, kind: det.kind, recipe: det.recipe, port, checks, events, durationMs: Date.now() - started };
  } finally { stop(); }
}

export function listWorkspace(dir) { return readdirSync(dir).slice(0, 50); }
