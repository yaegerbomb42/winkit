// Famous-job wire (lane/famous-job-wire-1452): daemon/runs/famous-job.mjs
// was orphaned — tested library, no import, no route, apps copy absent.
// Wire: byte-identical apps copy (daemon-mirror strict tree guards it),
// authenticated operator-only POST /famous-job in BOTH public/winkit.mjs
// mirrors (route block byte-identical), workspace-jailed dir only
// (absolute/.. /symlink escape rejected), one-at-a-time concurrency cap
// with honest 429, bounded timeouts, idempotency-key replay, honest
// result passthrough (success/failureCategory/checks/browserRendered).
// No GitHub-clone leg exists in either daemon, so repoUrl is rejected
// honestly instead of faking a clone; dir is a workspace-relative path.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-famous-wire-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

function workspaceWith(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-famous-ws-"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

test("apps daemon/runs/famous-job.mjs byte-identical to server, no noop catch", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const serverFile = path.join(serverRoot, "daemon/runs/famous-job.mjs");
  const appsFile = path.join(appsRoot, "daemon/runs/famous-job.mjs");
  assert.ok(fs.existsSync(appsFile), "apps famous-job.mjs present");
  assert.ok(fs.readFileSync(serverFile).equals(fs.readFileSync(appsFile)), "famous-job.mjs byte-identical");
  const src = fs.readFileSync(appsFile, "utf8");
  assert.ok(!/catch \{\}/.test(src) && !/catch \{ \/\*/.test(src) && !/\.catch\(\(\) => \{\}\)/.test(src),
    "famous-job carries no noop catch (apps catchgate)");
  assert.ok(!src.includes("...process.env"), "preview/install children never inherit daemon env (secrets stay host-side)");
});

test("famous-job route block + import byte-identical in both public mirrors", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const importLine = 'import { runFamousJob } from "../daemon/runs/famous-job.mjs";';
  assert.ok(server.includes(importLine), "server imports runFamousJob");
  assert.ok(apps.includes(importLine), "apps imports runFamousJob");
  const block = sliceBetween(server, "/* ── famous job", "/* ───────────────────────── 05:");
  assert.ok(apps.includes(block), "apps famous-job block byte-identical to server");
  assert.ok(!/catch \{\}/.test(block), "route block carries no noop catch (apps catchgate)");
  for (const name of ["resolveFamousJobDir", "runFamousJobRoute", "famousJobBusy"])
    assert.ok(block.includes(name), `helper present: ${name}`);
  const route = 'if (sub === "/famous-job" && req.method === "POST")';
  assert.ok(server.includes(route), "server mounts POST /famous-job");
  assert.ok(apps.includes(route), "apps mounts POST /famous-job");
  // Operator-only: repo code executes on the daemon host, so a bound
  // tenant session must never reach it.
  assert.ok(server.includes("famous job executes repo code on the daemon host"), "server operator gate reason");
  assert.ok(apps.includes("famous job executes repo code on the daemon host"), "apps operator gate reason");
});

test("resolveFamousJobDir jails to workspace: absolute, traversal, symlink escape rejected", () => {
  assert.equal(typeof daemon.resolveFamousJobDir, "function", "resolveFamousJobDir exported");
  const root = workspaceWith({ "myrepo/index.html": "<h1>Hi</h1>", "index.html": "<h1>Root</h1>" });
  assert.equal(daemon.resolveFamousJobDir(root, "myrepo").rel, "myrepo");
  assert.equal(daemon.resolveFamousJobDir(root, ".").rel, ".");
  assert.equal(daemon.resolveFamousJobDir(root, undefined).rel, ".");
  for (const bad of ["/etc", "../outside", "myrepo/../../outside", "..%2foutside", "%2e%2e/outside",
    "myrepo\\..\\outside", ".winkit", "node_modules/x", "missing-dir", "index.html", ""]) {
    assert.throws(() => daemon.resolveFamousJobDir(root, bad),
      (e) => e.status === 400 || e.status === 404, `rejected: ${JSON.stringify(bad)}`);
  }
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-famous-outside-"));
  fs.writeFileSync(path.join(outside, "index.html"), "<h1>Outside</h1>");
  fs.symlinkSync(outside, path.join(root, "escape-link"));
  assert.throws(() => daemon.resolveFamousJobDir(root, "escape-link"),
    (e) => e.status === 400 || e.status === 404, "symlink escape rejected");
});

test("runFamousJobRoute: static repo end to end, honest passthrough, change verified", async () => {
  assert.equal(typeof daemon.runFamousJobRoute, "function", "runFamousJobRoute exported");
  const root = workspaceWith({ "site/index.html": "<h1>Hello Famous</h1>" });
  const r = await daemon.runFamousJobRoute({
    workRoot: root,
    body: { dir: "site", marker: "Hello Famous", change: { file: "index.html", from: "Hello Famous", to: "Changed Famous" } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.success, true, JSON.stringify(r.body));
  assert.equal(r.body.browserRendered, false, "never claims browser rendering");
  assert.ok(r.body.checks.includes("marker-verified") && r.body.checks.includes("followup-change-verified"));
  assert.equal(r.body.dir, "site");
  assert.ok(!JSON.stringify(r.body).includes(root), "host path never leaked in result");
});

test("runFamousJobRoute: unsupported + unverified stay honest failures, repoUrl rejected", async () => {
  const root = workspaceWith({ "empty/readme.txt": "nothing runnable", "site/index.html": "<h1>Hi</h1>" });
  const unsupported = await daemon.runFamousJobRoute({ workRoot: root, body: { dir: "empty", marker: "x" } });
  assert.equal(unsupported.status, 200);
  assert.equal(unsupported.body.success, false);
  assert.equal(unsupported.body.failureCategory, "unsupported");
  assert.ok(unsupported.body.reason && unsupported.body.nextStep);
  const unverified = await daemon.runFamousJobRoute({ workRoot: root, body: { dir: "site" } });
  assert.equal(unverified.body.success, false);
  assert.equal(unverified.body.failureCategory, "unverified");
  const clone = await daemon.runFamousJobRoute({ workRoot: root, body: { repoUrl: "https://github.com/example/repo", marker: "x" } });
  assert.equal(clone.status, 400);
  assert.match(clone.body.error, /repoUrl/);
  const escape = await daemon.runFamousJobRoute({ workRoot: root, body: { dir: "../outside", marker: "x" } });
  assert.ok(escape.status === 400 || escape.status === 404, "traversal rejected before any run");
  const changeEscape = await daemon.runFamousJobRoute({
    workRoot: root,
    body: { dir: "site", marker: "Hi", change: { file: "../secret.txt", from: "a", to: "b" } },
  });
  assert.equal(changeEscape.status, 400, "change.file traversal rejected");
});

test("runFamousJobRoute: one at a time (honest 429), idempotency-key replay, timeout clamp", async () => {
  const root = workspaceWith({ "site/index.html": "<h1>Hi</h1>" });
  let release;
  const gate = new Promise((res) => { release = res; });
  let seenOpts = null;
  const slowRunner = async (opts) => {
    seenOpts = opts;
    await gate;
    return { success: true, kind: "static", recipe: "static", checks: ["marker-verified"], browserRendered: false };
  };
  const first = daemon.runFamousJobRoute({
    workRoot: root, runner: slowRunner,
    body: { dir: "site", marker: "Hi", timeoutMs: 999999999, installTimeoutMs: 1, idempotencyKey: "fj-key-1" },
  });
  // Let the first call claim the slot before racing the second.
  await new Promise((res) => setImmediate(res));
  const busy = await daemon.runFamousJobRoute({ workRoot: root, runner: slowRunner, body: { dir: "site", marker: "Hi" } });
  assert.equal(busy.status, 429, JSON.stringify(busy.body));
  assert.equal(busy.body.success, false);
  assert.equal(busy.body.failureCategory, "busy");
  release();
  const done = await first;
  assert.equal(done.status, 200);
  assert.equal(done.body.success, true);
  assert.ok(seenOpts.timeoutMs <= 120000, `timeoutMs clamped, got ${seenOpts.timeoutMs}`);
  assert.ok(seenOpts.installTimeoutMs >= 1000, `installTimeoutMs floored, got ${seenOpts.installTimeoutMs}`);
  let reran = false;
  const replay = await daemon.runFamousJobRoute({
    workRoot: root,
    runner: async () => { reran = true; return { success: false }; },
    body: { dir: "site", marker: "Hi", idempotencyKey: "fj-key-1" },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.success, true, "replay returns the recorded result");
  assert.equal(replay.body.deduped, true);
  assert.equal(reran, false, "idempotent replay never re-executes repo code");
});
