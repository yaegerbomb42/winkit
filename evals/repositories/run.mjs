#!/usr/bin/env node
// Run famous-job eval: real local fixtures, real installs where the recipe
// installs (express/flask/vite-react), never fake passes. Corpus kinds with
// no fixture here stay PENDING in report.mjs until run against real repos
// on a paired machine.
//
// Usage:
//   node evals/repositories/run.mjs              # every runnable fixture
//   node evals/repositories/run.mjs static-html node-http docs-site
//                                                # fast subset (CI)
//   node evals/repositories/run.mjs --keep       # keep fixture dirs
// Fixtures live under os.tmpdir() (TMPDIR honored) and are deleted after
// each run unless --keep: installs are tens of MB each.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { runFamousJob } from "../../server/winkit/daemon/runs/famous-job.mjs";

const FIXTURES = [
  {
    id: "static-html",
    files: { "index.html": "<h1>Static Hello</h1>" },
    marker: "Static Hello",
    change: { file: "index.html", from: "Static Hello", to: "Static Changed" },
  },
  {
    id: "node-http",
    files: {
      "package.json": JSON.stringify({ name: "x", main: "server.js" }),
      "server.js": "require('http').createServer((q,s)=>s.end('<h1>Node Hello</h1>')).listen(process.env.PORT,'127.0.0.1')",
    },
    marker: "Node Hello",
    skipInstall: true,
    change: { file: "server.js", from: "Node Hello", to: "Node Changed" },
  },
  {
    id: "docs-site",
    files: { "README.md": "# docs fixture", "docs/index.html": "<h1>Docs Hello</h1>" },
    marker: "Docs Hello",
    change: { file: "docs/index.html", from: "Docs Hello", to: "Docs Changed" },
  },
  {
    id: "express-hello",
    files: {
      "package.json": JSON.stringify({ name: "express-hello", main: "server.js", dependencies: { express: "^4.21.2" } }),
      "server.js": "const express=require('express');const app=express();app.get('/',(q,s)=>s.send('<h1>Express Hello</h1>'));app.get('/health',(q,s)=>s.json({ok:true}));app.listen(process.env.PORT,'127.0.0.1');",
    },
    marker: "Express Hello",
    change: { file: "server.js", from: "Express Hello", to: "Express Changed" },
  },
  {
    id: "python-flask",
    files: {
      "requirements.txt": "flask>=3,<4\n",
      "app.py": "from flask import Flask\napp = Flask(__name__)\n@app.route('/')\ndef home():\n    return '<h1>Flask Hello</h1>'\n",
    },
    marker: "Flask Hello",
    change: { file: "app.py", from: "Flask Hello", to: "Flask Changed" },
  },
  {
    id: "vite-react-hello",
    files: {
      "package.json": JSON.stringify({
        name: "vite-react-hello", type: "module",
        dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" },
        devDependencies: { vite: "^5.4.0", "@vitejs/plugin-react": "^4.3.0" },
      }),
      "vite.config.js": "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()] });\n",
      "index.html": '<!doctype html><html><head><title>vite fixture</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      "src/main.jsx": "import React from 'react';\nimport { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(<h1>Vite React Hello</h1>);\n",
    },
    marker: "Vite React Hello",
    change: { file: "src/main.jsx", from: "Vite React Hello", to: "Vite React Changed" },
  },
  {
    id: "vue-vite",
    files: {
      "package.json": JSON.stringify({
        name: "vue-vite", type: "module",
        dependencies: { vue: "^3.5.0" },
        devDependencies: { vite: "^5.4.0", "@vitejs/plugin-vue": "^5.1.0" },
      }),
      "vite.config.js": "import { defineConfig } from 'vite';\nimport vue from '@vitejs/plugin-vue';\nexport default defineConfig({ plugins: [vue()] });\n",
      "index.html": '<!doctype html><html><head><title>vue fixture</title></head><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>',
      "src/main.js": "import { createApp, h } from 'vue';\ncreateApp({ render: () => h('h1', 'Vue Hello') }).mount('#app');\n",
    },
    marker: "Vue Hello",
    change: { file: "src/main.js", from: "Vue Hello", to: "Vue Changed" },
  },
  {
    id: "svelte-vite",
    files: {
      "package.json": JSON.stringify({
        name: "svelte-vite", type: "module",
        devDependencies: { vite: "^5.4.0", svelte: "^4.2.0", "@sveltejs/vite-plugin-svelte": "^3.1.0" },
      }),
      "vite.config.js": "import { defineConfig } from 'vite';\nimport { svelte } from '@sveltejs/vite-plugin-svelte';\nexport default defineConfig({ plugins: [svelte()] });\n",
      "index.html": '<!doctype html><html><head><title>svelte fixture</title></head><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>',
      "src/App.svelte": "<h1>Svelte Hello</h1>\n",
      "src/main.js": "import App from './App.svelte';\nnew App({ target: document.getElementById('app') });\n",
    },
    marker: "Svelte Hello",
    change: { file: "src/App.svelte", from: "Svelte Hello", to: "Svelte Changed" },
  },
  {
    id: "astro-static",
    files: {
      "package.json": JSON.stringify({ name: "astro-static", type: "module", dependencies: { astro: "^4.16.0" } }),
      "src/pages/index.astro": "<html><head><title>Astro</title></head><body><h1>Astro Hello</h1></body></html>\n",
    },
    marker: "Astro Hello",
    change: { file: "src/pages/index.astro", from: "Astro Hello", to: "Astro Changed" },
  },
  {
    id: "next-static",
    files: {
      "package.json": JSON.stringify({ name: "next-static", dependencies: { next: "^14.2.0", react: "^18.3.1", "react-dom": "^18.3.1" } }),
      "app/page.js": "export default function Page(){return <h1>Next Hello</h1>}\n",
      "app/layout.js": "export default function Layout({children}){return <html><body>{children}</body></html>}\n",
    },
    marker: "Next Hello",
    change: { file: "app/page.js", from: "Next Hello", to: "Next Changed" },
  },
];

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const wanted = args.filter((a) => !a.startsWith("--"));
const selected = wanted.length ? FIXTURES.filter((f) => wanted.includes(f.id)) : FIXTURES;
if (wanted.length && selected.length !== wanted.length) {
  console.error(`unknown fixture id(s): ${wanted.filter((w) => !FIXTURES.some((f) => f.id === w)).join(", ")}`);
  console.error(`runnable: ${FIXTURES.map((f) => f.id).join(" ")}`);
  process.exit(2);
}

const results = [];
for (const f of selected) {
  const dir = mkdtempSync(join(tmpdir(), `eval-${f.id}-`));
  try {
    for (const [rel, content] of Object.entries(f.files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    const r = await runFamousJob({ dir, marker: f.marker, change: f.change, skipInstall: !!f.skipInstall, timeoutMs: 90000 });
    results.push({ id: f.id, success: r.success, checks: r.checks, durationMs: r.durationMs, failureCategory: r.failureCategory, reason: r.reason, ranAt: new Date().toISOString() });
    console.log(r.success ? `PASS ${f.id} ${r.durationMs}ms checks=${r.checks.length}` : `FAIL ${f.id} ${r.failureCategory}: ${r.reason || ""}`);
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
    else console.log(`kept ${dir}`);
  }
}

// Merge into results.json by id so a fast-subset CI run does not erase
// heavy-fixture results; ranAt on each entry exposes staleness in report.
const resultsUrl = new URL("./results.json", import.meta.url);
let prior = [];
if (existsSync(resultsUrl)) { try { prior = JSON.parse(readFileSync(resultsUrl, "utf8")); } catch { prior = []; } }
const byId = new Map(prior.map((r) => [r.id, r]));
for (const r of results) byId.set(r.id, r);
writeFileSync(resultsUrl, JSON.stringify([...byId.values()], null, 2) + "\n");
console.log("fixtures are minimal local repos; real GitHub repos on a paired machine remain the unclaimed proof (see report.mjs)");
if (results.some((r) => !r.success)) process.exitCode = 1;
