import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectProject, runFamousJob } from "../daemon/runs/famous-job.mjs";

// static fixture: repo -> running -> change heading -> verified
const a = mkdtempSync(join(tmpdir(), "fj-static-"));
writeFileSync(join(a, "index.html"), "<h1>Hello Winkit</h1>");
assert.equal(detectProject(a).kind, "static");
const r1 = await runFamousJob({ dir: a, marker: "Hello Winkit", change: { file: "index.html", from: "Hello Winkit", to: "Changed by Winkit" } });
assert.equal(r1.success, true, JSON.stringify(r1));
assert.ok(r1.checks.includes("followup-change-verified"));

// node fixture
const b = mkdtempSync(join(tmpdir(), "fj-node-"));
writeFileSync(join(b, "package.json"), JSON.stringify({ name: "x", main: "server.js" }));
writeFileSync(join(b, "server.js"), "require('http').createServer((q,s)=>s.end('<h1>Node App</h1>')).listen(process.env.PORT,'127.0.0.1')");
const r2 = await runFamousJob({ dir: b, marker: "Node App", skipInstall: true, change: { file: "server.js", from: "Node App", to: "Node App v2" } });
assert.equal(r2.success, true, JSON.stringify(r2));

// unsupported is honest, never fake success
const c = mkdtempSync(join(tmpdir(), "fj-none-"));
const r3 = await runFamousJob({ dir: c });
assert.equal(r3.success, false);
assert.equal(r3.failureCategory, "unsupported");

// vite detection
const d = mkdtempSync(join(tmpdir(), "fj-vite-"));
writeFileSync(join(d, "package.json"), JSON.stringify({ dependencies: { vite: "^5", react: "^18" } }));
assert.equal(detectProject(d).kind, "vite-react");

console.log("famous-job.test.mjs OK static+node e2e, unsupported honest, detection");

// ── expanded 2026-12-20: detection for every corpus kind, docs e2e,
// script-module marker evidence, flask venv recipe ──
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { RECIPES } from "../daemon/runs/famous-job.mjs";

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "fj-det-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
const pkg = (deps) => JSON.stringify({ dependencies: deps });
const detection = [
  [{ "package.json": pkg({ next: "14", react: "18" }) }, "next"],
  [{ "package.json": pkg({ vite: "5", react: "18" }) }, "vite-react"],
  [{ "package.json": pkg({ vite: "5", vue: "3" }) }, "vue"],
  [{ "package.json": pkg({ vite: "5", svelte: "4" }) }, "svelte"],
  [{ "package.json": pkg({ astro: "4" }) }, "astro"],
  [{ "package.json": pkg({ express: "4" }), "server.js": "" }, "express"],
  [{ "requirements.txt": "flask>=3\n", "app.py": "" }, "flask"],
  [{ "server.js": "" }, "node"],
  [{ "index.html": "<h1>x</h1>" }, "static"],
  [{ "docs/index.html": "<h1>x</h1>", "README.md": "# x" }, "docs"],
  // markdown-only docs need their generator: honest unsupported, no fake preview
  [{ "docs/index.md": "# x", "mkdocs.yml": "site_name: x" }, "unsupported"],
  [{ "main.rs": "fn main(){}" }, "unsupported"],
  // malformed package.json must not crash detection; static fallback wins
  [{ "package.json": "{nope", "index.html": "<h1>x</h1>" }, "static"],
];
for (const [files, kind] of detection) {
  assert.equal(detectProject(fixture(files)).kind, kind, JSON.stringify(files));
}

// docs-site e2e: repo -> docs/ preview -> change -> verified
const docsDir = fixture({ "README.md": "# x", "docs/index.html": "<h1>Docs Hello</h1>" });
const rDocs = await runFamousJob({ dir: docsDir, marker: "Docs Hello", change: { file: "docs/index.html", from: "Docs Hello", to: "Docs Changed" } });
assert.equal(rDocs.success, true, JSON.stringify(rDocs));
assert.equal(rDocs.kind, "docs");

// script-module marker: heading lives in the JS module, not in /
// (the vite-react follow-up bug: change verified against / alone never passes)
const spaDir = fixture({
  "package.json": JSON.stringify({ name: "spa", main: "server.js" }),
  "server.js": "const fs=require('fs');require('http').createServer((q,s)=>{if(q.url==='/app.js')return s.end(fs.readFileSync('app.js'));s.end('<div id=root></div><script type=\"module\" src=\"/app.js\"></script>')}).listen(process.env.PORT,'127.0.0.1')",
  "app.js": "document.getElementById('root').textContent='Spa Hello';",
});
const rSpa = await runFamousJob({ dir: spaDir, marker: "Spa Hello", skipInstall: true, change: { file: "app.js", from: "Spa Hello", to: "Spa Changed" } });
assert.equal(rSpa.success, true, JSON.stringify(rSpa));
assert.ok(rSpa.checks.includes("followup-change-verified"));

// flask recipe must use a venv, never system pip (PEP 668 strangers)
const flaskInstall = JSON.stringify(RECIPES.flask.install);
assert.ok(flaskInstall.includes("venv") && flaskInstall.includes(".winkit-venv"), flaskInstall);
assert.ok(!RECIPES.flask.start.join(" ").startsWith("python3 "), "flask start uses venv python");

console.log("famous-job.test.mjs OK detection x13, docs e2e, script-module marker, flask venv recipe");

// transitive module marker: heading in an imported component (svelte shape)
const compDir = fixture({
  "package.json": JSON.stringify({ name: "comp", main: "server.js" }),
  "server.js": "const fs=require('fs');require('http').createServer((q,s)=>{if(q.url==='/main.js')return s.end(\"import '/component.js'\");if(q.url==='/component.js')return s.end(fs.readFileSync('component.js'));s.end('<script type=\"module\" src=\"/main.js\"></script>')}).listen(process.env.PORT,'127.0.0.1')",
  "component.js": "document.body.textContent='Comp Hello';",
});
const rComp = await runFamousJob({ dir: compDir, marker: "Comp Hello", skipInstall: true, change: { file: "component.js", from: "Comp Hello", to: "Comp Changed" } });
assert.equal(rComp.success, true, JSON.stringify(rComp));
console.log("famous-job.test.mjs OK transitive component marker");

// ── 2026-12-21 daemon gaps 1-6 (evals/famous-job/recipes/README.md) ──
// 1+2: no browser-rendered claim; broken asset fails, not masked by index
const brokenDir = fixture({ "index.html": '<h1>Broken Hello</h1><link rel="stylesheet" href="/missing.css">' });
const rBroken = await runFamousJob({ dir: brokenDir, marker: "Broken Hello" });
assert.equal(rBroken.success, false, JSON.stringify(rBroken));
assert.equal(rBroken.failureCategory, "asset-broken");
assert.ok(rBroken.reason && rBroken.nextStep);
// static site with browser app.js is static, not Node (gap 3)
const staticApp = fixture({ "index.html": '<h1>Static App</h1><script src="/app.js"></script>', "app.js": "console.log('hi')" });
assert.equal(detectProject(staticApp).kind, "static");
const rStaticApp = await runFamousJob({ dir: staticApp, marker: "Static App", change: { file: "index.html", from: "Static App", to: "Static Changed" } });
assert.equal(rStaticApp.success, true, JSON.stringify(rStaticApp));
assert.ok(!rStaticApp.checks.includes("browser-rendered"), "never claim browser rendering");
assert.equal(rStaticApp.browserRendered, false);
assert.ok(rStaticApp.checks.includes("marker-verified") && rStaticApp.checks.includes("assets-verified"));
// package.json main in subdirectory + skipInstall honesty (gaps 3+6)
const subMain = fixture({
  "package.json": JSON.stringify({ name: "x", main: "src/server.js" }),
  "src/server.js": "require('http').createServer((q,s)=>s.end('<h1>Sub Main</h1>')).listen(process.env.PORT,'127.0.0.1')",
});
assert.equal(detectProject(subMain).entry, "src/server.js");
const rSub = await runFamousJob({ dir: subMain, marker: "Sub Main", skipInstall: true });
assert.equal(rSub.success, true, JSON.stringify(rSub));
assert.ok(rSub.checks.includes("setup-skipped-by-caller") && !rSub.checks.includes("setup-complete"));
// flask discovery beyond app.py (gap 4)
const flaskWsgi = fixture({ "requirements.txt": "flask>=3\n", "wsgi.py": "" });
assert.equal(detectProject(flaskWsgi).flaskApp, "wsgi.py");
// categorized follow-up failures with reason+nextStep (gap 5)
const rNoFile = await runFamousJob({ dir: fixture({ "index.html": "<h1>Hi There</h1>" }), marker: "Hi There", change: { file: "nope.html", from: "Hi", to: "Bye" } });
assert.equal(rNoFile.failureCategory, "change-file-missing");
assert.ok(rNoFile.reason && rNoFile.nextStep);
const rNoTarget = await runFamousJob({ dir: fixture({ "index.html": "<h1>Hi There</h1>" }), marker: "Hi There", change: { file: "index.html", from: "Absent", to: "Bye" } });
assert.equal(rNoTarget.failureCategory, "followup-target-missing");
assert.ok(rNoTarget.reason && rNoTarget.nextStep);
// preview failure carries process stderr (gap 5)
const crashDir = fixture({ "package.json": JSON.stringify({ main: "server.js" }), "server.js": "console.error('boom-crash-marker');process.exit(3)" });
const rCrash = await runFamousJob({ dir: crashDir, marker: "Never", skipInstall: true, timeoutMs: 5000 });
assert.equal(rCrash.success, false);
assert.ok(String(rCrash.reason).includes("boom-crash-marker"), JSON.stringify(rCrash));
console.log("famous-job.test.mjs OK daemon gaps 1-6 regressions");
