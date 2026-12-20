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
