// Fixture tests for scripts/pagesguard.mjs — run: node --test tests/pagesguard.test.mjs
// Builds a temp app tree mimicking the committed-export shape:
//   <root>/.nojekyll
//   <root>/apps/winkit/{index.html,404.html,next.config.ts,_next/static/chunks/*,src/index.ts}
// git-init + commit (freshness uses tracked src only), mtimes controlled via utimes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pagesguard.mjs");
const T_SRC = new Date("2021-01-01T00:00:00Z");
const T_EXPORT = new Date("2021-01-02T00:00:00Z");

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}
function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pagesguard-fixture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "apps", "winkit");
  const chunks = path.join(app, "_next", "static", "chunks");
  fs.mkdirSync(chunks, { recursive: true });
  fs.mkdirSync(path.join(app, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, ".nojekyll"), "");
  fs.writeFileSync(path.join(chunks, "a.js"), "console.log(1);\n");
  fs.writeFileSync(path.join(chunks, "b.css"), "body{}\n");
  const html = (extra) => `<!doctype html><html><head><link href="/apps/winkit/_next/static/chunks/b.css" rel="stylesheet">${extra}</head><body><script src="/apps/winkit/_next/static/chunks/a.js"></script></body></html>`;
  fs.writeFileSync(path.join(app, "index.html"), html(""));
  fs.writeFileSync(path.join(app, "404.html"), html(""));
  fs.writeFileSync(path.join(app, "next.config.ts"), 'const c = { output: "export", basePath: "/apps/winkit" };\nexport default c;\n');
  fs.writeFileSync(path.join(app, "src", "index.ts"), "export const x = 1;\n");
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-qm", "fixture"]);
  // freshness baseline: src older than export
  fs.utimesSync(path.join(app, "src", "index.ts"), T_SRC, T_SRC);
  for (const f of ["index.html", "404.html", "_next/static/chunks/a.js", "_next/static/chunks/b.css"]) {
    fs.utimesSync(path.join(app, ...f.split("/")), T_EXPORT, T_EXPORT);
  }
  const run = (args) => spawnSync(process.execPath, [TOOL, ...args, "--repo", root, "--app", "apps/winkit"], { encoding: "utf8", timeout: 30_000 });
  const runAuditJson = () => {
    const r = run(["audit", "--json"]);
    return { r, json: JSON.parse(r.stdout) };
  };
  return { root, app, chunks, run, runAuditJson };
}

test("complete export PASSes (refs exist, basePath ok, fresh, no stale)", (t) => {
  const fx = makeFixture(t);
  const { r, json } = fx.runAuditJson();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(json.ok, true);
  assert.equal(json.referencedCount, 2);
  assert.equal(json.missing.length, 0);
  assert.deepEqual(json.staleCandidates, []);
  assert.equal(json.trackedNext.count, 2);
  assert.equal(json.nojekyll, true);
  assert.equal(json.basePath, "/apps/winkit");
  assert.equal(json.freshness.verdict, "fresh");
});

test("deleted referenced chunk FAILs naming it", (t) => {
  const fx = makeFixture(t);
  fs.rmSync(path.join(fx.chunks, "a.js"));
  const text = fx.run(["audit"]);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /MISSING/);
  assert.match(text.stdout, /a\.js/);
  const { json } = fx.runAuditJson();
  assert.equal(json.ok, false);
  assert.ok(json.missing.some((m) => m.path.endsWith("_next/static/chunks/a.js")), JSON.stringify(json.missing));
  assert.ok(json.fails.some((f) => f.check === "asset.missing"));
});

test("src newer than export by >60s WARNs stale-export naming the src file", (t) => {
  const fx = makeFixture(t);
  const srcFile = path.join(fx.app, "src", "index.ts");
  const newer = new Date(T_EXPORT.getTime() + 7200_000);
  fs.utimesSync(srcFile, newer, newer);
  const { r, json } = fx.runAuditJson();
  assert.equal(r.status, 0, "WARN must not fail the gate");
  assert.equal(json.freshness.verdict, "stale");
  assert.ok(json.freshness.deltaSeconds > 60);
  const w = json.warns.find((x) => x.check === "freshness.stale-export");
  assert.ok(w, JSON.stringify(json.warns));
  assert.match(w.detail, /src\/index\.ts/);
});

test("basePath mismatch FAILs", (t) => {
  const fx = makeFixture(t);
  fs.writeFileSync(path.join(fx.app, "next.config.ts"), 'const c = { output: "export", basePath: "/apps/other" };\nexport default c;\n');
  const { r, json } = fx.runAuditJson();
  assert.equal(r.status, 1);
  assert.ok(json.fails.some((f) => f.check.startsWith("basepath")), JSON.stringify(json.fails));
});

test("snapshot -> verify OK; tamper one byte -> verify MISMATCH (exit 1)", (t) => {
  const fx = makeFixture(t);
  const manifest = path.join(fx.root, "manifest.json");
  const snap = fx.run(["snapshot", "--out", manifest]);
  assert.equal(snap.status, 0, snap.stdout + snap.stderr);
  const data = JSON.parse(fs.readFileSync(manifest, "utf8"));
  assert.equal(data.app, "apps/winkit");
  assert.equal(data.assets.length, 2);
  assert.ok(data.assets.every((a) => /^[0-9a-f]{64}$/.test(a.sha256)));
  const okRun = fx.run(["verify", "--manifest", manifest]);
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);
  assert.match(okRun.stdout, /PASS/);
  // tamper one byte in a referenced chunk
  const css = path.join(fx.chunks, "b.css");
  fs.appendFileSync(css, "x");
  const bad = fx.run(["verify", "--manifest", manifest]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /MISMATCH/);
  assert.match(bad.stdout, /b\.css/);
});
