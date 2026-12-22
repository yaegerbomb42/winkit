import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { daemon, tmp } from "./helpers.mjs";

const { ShadowCheckpointEngine, parseUnifiedDiff, routeSecretRequest, sanitizeProxyPath } = daemon;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture() {
  const wt = tmp("winkit-wt-");
  const store = tmp("winkit-store-");
  git(wt, "init", "-q");
  fs.writeFileSync(path.join(wt, "a.txt"), "one\n");
  git(wt, "add", ".");
  git(wt, "-c", "user.email=u@u", "-c", "user.name=u", "commit", "-qm", "init");
  return { wt, store, engine: new ShadowCheckpointEngine({ workTree: wt, storeDir: store }) };
}

test("snapshots, diff and summary; unchanged trees short-circuit", async () => {
  const { wt, engine } = fixture();
  const pre = await engine.snapshot("pre");
  assert.equal(pre.created, true);
  fs.writeFileSync(path.join(wt, "a.txt"), "one\ntwo\n");
  fs.writeFileSync(path.join(wt, "b.txt"), "bee\n");
  const post = await engine.snapshot("post");
  assert.equal(post.created, true);
  const again = await engine.snapshot("again");
  assert.equal(again.created, false);
  assert.equal(again.sha, post.sha);

  assert.deepEqual(await engine.summary(pre.sha, post.sha), { filesChanged: 2, insertions: 2, deletions: 0 });
  const d = await engine.diff(pre.sha, post.sha);
  assert.equal(d.stats.filesChanged, 2);
  const a = d.files.find((f) => f.path === "a.txt");
  const b = d.files.find((f) => f.path === "b.txt");
  assert.equal(a.status, "M");
  assert.equal(b.status, "A");
  assert.deepEqual(a.hunks[0].lines, [{ type: " ", text: "one" }, { type: "+", text: "two" }]);
  const only = await engine.diff(pre.sha, post.sha, { path: "b.txt" });
  assert.deepEqual(only.files.map((f) => f.path), ["b.txt"]);
});

test("rollback restores target, keeps ignored files and user git, and can be undone", async () => {
  const { wt, engine } = fixture();
  const userHead = git(wt, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt, ".env"), "SECRET=1\n");
  fs.mkdirSync(path.join(wt, "node_modules"));
  fs.writeFileSync(path.join(wt, "node_modules", "x.js"), "x");

  const s0 = await engine.snapshot("pre");
  fs.writeFileSync(path.join(wt, "a.txt"), "changed\n");
  fs.writeFileSync(path.join(wt, "b.txt"), "new\n");
  fs.mkdirSync(path.join(wt, "dir"));
  fs.writeFileSync(path.join(wt, "dir", "c.txt"), "nested\n");
  await engine.snapshot("post");

  const r = await engine.rollback(s0.sha);
  assert.equal(r.targetSha, s0.sha);
  assert.ok(r.backupSha);
  assert.equal(r.filesDeleted, 2);
  assert.equal(fs.readFileSync(path.join(wt, "a.txt"), "utf8"), "one\n");
  assert.equal(fs.existsSync(path.join(wt, "b.txt")), false);
  assert.equal(fs.existsSync(path.join(wt, "dir")), false, "empty dirs pruned");
  assert.equal(fs.existsSync(path.join(wt, ".env")), true, ".env preserved");
  assert.equal(fs.existsSync(path.join(wt, "node_modules", "x.js")), true, "node_modules preserved");
  assert.equal(git(wt, "rev-parse", "HEAD"), userHead, "user HEAD untouched");

  const undo = await engine.rollback(r.backupSha);
  assert.equal(undo.filesRestored, 3);
  assert.equal(fs.readFileSync(path.join(wt, "a.txt"), "utf8"), "changed\n");
  assert.equal(fs.readFileSync(path.join(wt, "dir", "c.txt"), "utf8"), "nested\n");
});

test("checkpoint validation rejects bad shas, unknown commits and path traversal", async () => {
  const { engine } = fixture();
  const s0 = await engine.snapshot("s");
  await assert.rejects(engine.diff("../etc", s0.sha), (e) => e.status === 400);
  await assert.rejects(engine.diff("deadbeef", s0.sha), (e) => e.status === 404);
  await assert.rejects(engine.diff(s0.sha, s0.sha, { path: "../x" }), (e) => e.status === 400);
  await assert.rejects(engine.rollback("$(rm -rf /)"), (e) => e.status === 400);
});

test("secrets and runtime state created after a checkpoint survive rollback", async () => {
  const { wt, engine } = fixture();
  const s0 = await engine.snapshot("before secrets");
  fs.writeFileSync(path.join(wt, ".env"), "SECRET=1\n");
  fs.writeFileSync(path.join(wt, ".env.local"), "LOCAL=1\n");
  fs.writeFileSync(path.join(wt, "key.pem"), "-----BEGIN PRIVATE KEY-----\n");
  fs.mkdirSync(path.join(wt, ".winkit"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".winkit", "stm.json"), "{}\n");
  const s1 = await engine.snapshot("after secrets");
  const d = await engine.diff(s0.sha, s1.sha);
  assert.equal(d.stats.filesChanged, 0, "excluded files are never checkpointed");
  const r = await engine.rollback(s0.sha);
  assert.ok(r.backupSha);
  for (const f of [".env", ".env.local", "key.pem", ".winkit/stm.json"]) {
    assert.equal(fs.existsSync(path.join(wt, f)), true, f + " must survive rollback");
  }
});

test("files larger than the limit are excluded from snapshots", async () => {  const { wt, store } = fixture();
  const engine = new ShadowCheckpointEngine({ workTree: wt, storeDir: store, largeFileBytes: 1024 });
  const s0 = await engine.snapshot("s0");
  fs.writeFileSync(path.join(wt, "big.bin"), Buffer.alloc(4096, 1));
  fs.writeFileSync(path.join(wt, "small.txt"), "ok\n");
  const s1 = await engine.snapshot("s1");
  const d = await engine.diff(s0.sha, s1.sha);
  assert.deepEqual(d.files.map((f) => f.path), ["small.txt"]);
});

test("snapshot honestly reports workspace-.gitignore files it does not checkpoint", async () => {
  const { wt, engine } = fixture();
  fs.writeFileSync(path.join(wt, ".gitignore"), "*.gen.ts\nbuild-out/\n");
  fs.writeFileSync(path.join(wt, "keep.gen.ts"), "kept\n");
  fs.writeFileSync(path.join(wt, "x.gen.ts"), "gen\n");
  fs.mkdirSync(path.join(wt, "build-out"));
  fs.writeFileSync(path.join(wt, "build-out", "o.bin"), "bin");
  fs.mkdirSync(path.join(wt, "sub"));
  fs.writeFileSync(path.join(wt, "sub", ".gitignore"), "local.txt\n");
  fs.writeFileSync(path.join(wt, "sub", "local.txt"), "local\n");
  // Winkit's own static excludes must not be misreported as gitignored.
  fs.writeFileSync(path.join(wt, ".env"), "SECRET=1\n");
  fs.mkdirSync(path.join(wt, "node_modules"));
  fs.writeFileSync(path.join(wt, "node_modules", "p.js"), "p");

  const s = await engine.snapshot("s");
  assert.ok(Array.isArray(s.gitignored), "snapshot reports gitignored files, got: " + JSON.stringify(s.gitignored));
  assert.ok(s.gitignored.includes("x.gen.ts"), "root .gitignore file reported: " + s.gitignored.join(","));
  assert.ok(s.gitignored.includes("build-out/"), "ignored dir reported collapsed: " + s.gitignored.join(","));
  assert.ok(s.gitignored.includes("sub/local.txt"), "nested .gitignore file reported: " + s.gitignored.join(","));
  assert.ok(!s.gitignored.some((p) => p.includes(".env") || p.includes("node_modules")), "static excludes not reported as gitignored: " + s.gitignored.join(","));
  assert.equal(s.gitignoredTruncated, false);

  // Changing only a gitignored file creates no checkpoint (it was never in
  // one) — and the snapshot still says so instead of claiming a clean tree.
  fs.writeFileSync(path.join(wt, "x.gen.ts"), "gen2\n");
  const s2 = await engine.snapshot("s2");
  assert.equal(s2.created, false);
  assert.equal(s2.sha, s.sha);
  assert.ok(s2.gitignored.includes("x.gen.ts"), "unchanged-tree snapshot still reports gitignored files");
});

test("rollback honestly reports gitignored files it kept (workspace not fully restored)", async () => {
  const { wt, engine } = fixture();
  fs.writeFileSync(path.join(wt, ".gitignore"), "*.gen.ts\n");
  const s0 = await engine.snapshot("s0");
  fs.writeFileSync(path.join(wt, "x.gen.ts"), "gen\n");
  fs.writeFileSync(path.join(wt, "a.txt"), "changed\n");
  await engine.snapshot("s1");

  const r = await engine.rollback(s0.sha);
  assert.equal(fs.readFileSync(path.join(wt, "a.txt"), "utf8"), "one\n", "tracked file restored");
  assert.equal(fs.existsSync(path.join(wt, "x.gen.ts")), true, "gitignored file is kept, not deleted");
  assert.ok(Array.isArray(r.gitignoredKept) && r.gitignoredKept.includes("x.gen.ts"),
    "rollback reports kept gitignored files, got: " + JSON.stringify(r.gitignoredKept));
});

test("checkpointPreflight flags gitignored files so organize never claims undo for them", async () => {
  const { wt } = fixture();
  fs.writeFileSync(path.join(wt, ".gitignore"), "*.gen.ts\n!keep.gen.ts\nbuild-out/\n");
  fs.writeFileSync(path.join(wt, "x.gen.ts"), "gen\n");
  fs.writeFileSync(path.join(wt, "keep.gen.ts"), "kept\n");
  fs.mkdirSync(path.join(wt, "build-out"));
  fs.writeFileSync(path.join(wt, "build-out", "o.bin"), "bin");
  fs.mkdirSync(path.join(wt, "sub"));
  fs.writeFileSync(path.join(wt, "sub", ".gitignore"), "local.txt\n");
  fs.writeFileSync(path.join(wt, "sub", "local.txt"), "local\n");
  fs.writeFileSync(path.join(wt, ".env"), "SECRET=1\n");

  assert.equal(typeof daemon.checkpointPreflight, "function", "checkpointPreflight exported");
  const pre = daemon.checkpointPreflight(wt);
  const byPath = Object.fromEntries(pre.excluded.map((e) => [e.path, e]));
  assert.equal(byPath["x.gen.ts"]?.reason, "gitignored", "root-pattern gitignored file flagged: " + JSON.stringify(pre.excluded));
  assert.equal(byPath["build-out/o.bin"]?.reason, "gitignored", "file under gitignored dir flagged");
  assert.equal(byPath["sub/local.txt"]?.reason, "gitignored", "nested .gitignore file flagged");
  assert.equal(byPath["keep.gen.ts"], undefined, "negated file is checkpointed, not flagged");
  assert.equal(byPath[".env"]?.reason, "excluded", "secret exclude keeps its existing reason");
});

test("binary files are flagged without hunks", async () => {
  const { wt, engine } = fixture();
  const s0 = await engine.snapshot("s0");
  fs.writeFileSync(path.join(wt, "img.png"), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
  const s1 = await engine.snapshot("s1");
  const d = await engine.diff(s0.sha, s1.sha);
  assert.equal(d.files[0].isBinary, true);
  assert.deepEqual(d.files[0].hunks, []);
});

test("parseUnifiedDiff caps lines per file", () => {
  const lines = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,10 +1,10 @@"];
  for (let i = 0; i < 10; i++) lines.push("+" + i);
  const parsed = parseUnifiedDiff(lines.join("\n"), 4, 10000);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.hunks[0].lines.length, 4);
});

test("secret proxy routing policy", () => {
  assert.equal(routeSecretRequest("POST", "/anthropic/v1/messages").upstreamUrl, "https://api.anthropic.com/v1/messages");
  assert.equal(routeSecretRequest("GET", "/github/repos/o/r").upstreamUrl, "https://api.github.com/repos/o/r");
  assert.equal(routeSecretRequest("GET", "/github/o/r.git/info/refs?service=git-upload-pack").upstreamUrl, "https://github.com/o/r.git/info/refs?service=git-upload-pack");
  assert.equal(routeSecretRequest("POST", "/github/o/r.git/git-upload-pack").upstreamUrl, "https://github.com/o/r.git/git-upload-pack");
  assert.equal(routeSecretRequest("POST", "/slack/chat.postMessage").upstreamUrl, "https://slack.com/api/chat.postMessage");
  assert.equal(routeSecretRequest("DELETE", "/github/repos/o/r").status, 405);
  assert.equal(routeSecretRequest("GET", "/github/user/keys").status, 403);
  assert.equal(routeSecretRequest("POST", "/github/authorizations").status, 403);
  assert.equal(routeSecretRequest("GET", "/github/admin/stats").status, 403);
  assert.equal(routeSecretRequest("GET", "/evil/x").status, 404);
  assert.equal(routeSecretRequest("GET", "/github/../../etc/passwd").status, 400);
  assert.equal(routeSecretRequest("GET", "/github/%2e%2e/x").status, 400);
  assert.equal(routeSecretRequest("GET", "/github/%252e%252e/x").status, 400);
  assert.equal(sanitizeProxyPath("/a/b"), "/a/b");
  assert.equal(sanitizeProxyPath("/a/..\\b"), null);
});
