import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { daemon, tmp, freePort } from "./helpers.mjs";

const { ShadowCheckpointEngine } = daemon;
const fork = await import("../src/lib/checkpointFork.ts");
const vpsProxy = await import("../src/lib/vps-proxy.ts");

const GITENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "winkit", GIT_AUTHOR_EMAIL: "winkit@localhost", GIT_COMMITTER_NAME: "winkit", GIT_COMMITTER_EMAIL: "winkit@localhost" };

function gitRaw(gitDir, args, input) {
  return execFileSync("git", ["--git-dir=" + gitDir, "-c", "core.hooksPath=/dev/null", ...args], { env: GITENV, input, maxBuffer: 1 << 28 }).toString("utf8").trim();
}

function treeHash(root) {
  const out = [];
  const walk = (dir, rel) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const r = rel ? rel + "/" + e.name : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, r);
      else if (e.isFile()) out.push(r + ":" + fs.readFileSync(abs).toString("hex"));
    }
  };
  walk(root, "");
  return out.join("|");
}

/** Parent workspace: exec file, nested dir, a symlink added after the first checkpoint. */
async function workspaceFixture() {
  const wt = tmp("winkit-forkrestore-wt-");
  const store = tmp("winkit-forkrestore-store-");
  const engine = new ShadowCheckpointEngine({ workTree: wt, storeDir: store });
  fs.writeFileSync(path.join(wt, "a.txt"), "one\n");
  fs.writeFileSync(path.join(wt, "run.sh"), "#!/bin/sh\necho hi\n");
  fs.chmodSync(path.join(wt, "run.sh"), 0o755);
  fs.mkdirSync(path.join(wt, "nested"));
  fs.writeFileSync(path.join(wt, "nested", "deep.txt"), "deep\n");
  const pre = await engine.snapshot("pre");
  fs.writeFileSync(path.join(wt, "link.txt"), "ignored\n");
  fs.symlinkSync("a.txt", path.join(wt, "a-link.txt"));
  const withSymlink = await engine.snapshot("with-symlink");
  return { wt, store, engine, pre: pre.sha, withSymlink: withSymlink.sha };
}

test("fork restore materializes the exact parent checkpoint into a child workspace; parent untouched", async () => {
  const fx = await workspaceFixture();
  const before = treeHash(fx.wt);
  const child = tmp("winkit-forkrestore-child-");
  fs.writeFileSync(path.join(child, "child-own.txt"), "keep\n"); // child's own file is never deleted
  const out = await fx.engine.forkRestoreInto(fx.pre, child);
  assert.equal(out.targetSha, fx.pre);
  assert.equal(out.filesRestored, 3);
  assert.equal(fs.readFileSync(path.join(child, "a.txt"), "utf8"), "one\n");
  assert.equal(fs.readFileSync(path.join(child, "nested", "deep.txt"), "utf8"), "deep\n");
  assert.equal(fs.readFileSync(path.join(child, "child-own.txt"), "utf8"), "keep\n");
  assert.equal(fs.statSync(path.join(child, "run.sh")).mode & 0o777, 0o755, "exec bit preserved");
  assert.equal(fs.statSync(path.join(child, "a.txt")).mode & 0o777, 0o644);
  assert.equal(treeHash(fx.wt), before, "parent work tree byte-identical");
  // In-place restore is the rollback path's job, never fork-restore's.
  await assert.rejects(() => fx.engine.forkRestoreInto(fx.pre, fx.wt), /different workspace/);
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
});

test("fork restore skips symlink entries", async () => {
  const fx = await workspaceFixture();
  const child = tmp("winkit-forkrestore-link-child-");
  const out = await fx.engine.forkRestoreInto(fx.withSymlink, child);
  assert.equal(out.filesRestored, 4, "symlink entry is skipped, regular files restored");
  assert.equal(fs.existsSync(path.join(child, "a-link.txt")), false, "no symlink materialized");
  assert.equal(fs.readFileSync(path.join(child, "link.txt"), "utf8"), "ignored\n");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
});

test("fork restore refuses to write through a pre-existing symlinked dir in the child", async () => {
  const fx = await workspaceFixture();
  const child = tmp("winkit-forkrestore-symlinkdir-child-");
  const outside = tmp("winkit-forkrestore-symlinkdir-outside-");
  // Planted symlink where the checkpoint wants nested/deep.txt.
  fs.symlinkSync(outside, path.join(child, "nested"));
  await assert.rejects(() => fx.engine.forkRestoreInto(fx.pre, child), /escapes destination/);
  assert.equal(fs.existsSync(path.join(outside, "deep.txt")), false, "nothing written through the symlink");
  assert.deepEqual(fs.readdirSync(outside), [], "outside dir untouched");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("fork restore refuses a pre-existing symlinked file at the target path", async () => {
  const fx = await workspaceFixture();
  const child = tmp("winkit-forkrestore-symlinkfile-child-");
  const outside = tmp("winkit-forkrestore-symlinkfile-outside-");
  const victim = path.join(outside, "victim.txt");
  fs.writeFileSync(victim, "victim\n");
  fs.symlinkSync(victim, path.join(child, "a.txt"));
  await assert.rejects(() => fx.engine.forkRestoreInto(fx.pre, child), /escapes destination/);
  assert.equal(fs.readFileSync(victim, "utf8"), "victim\n", "symlink target outside the child untouched");
  assert.ok(fs.lstatSync(path.join(child, "a.txt")).isSymbolicLink(), "planted symlink left as-is");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("GitShadowStore.materialize refuses symlinked dirs in the destination (TS mirror)", async () => {
  const fx = await workspaceFixture();
  const store = new fork.GitShadowStore(fx.engine.gitDir);
  const child = tmp("winkit-forkrestore-ts-child-");
  const outside = tmp("winkit-forkrestore-ts-outside-");
  fs.symlinkSync(outside, path.join(child, "nested"));
  await assert.rejects(() => store.materialize(fx.pre, child), /escapes destination/);
  assert.equal(fs.existsSync(path.join(outside, "deep.txt")), false, "TS materialize wrote nothing outside");
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test("fork restore refuses traversal, unknown shas and oversized trees", async () => {
  const fx = await workspaceFixture();
  const child = tmp("winkit-forkrestore-evil-");
  // Hand-craft a commit whose tree entry name escapes the destination.
  const blobSha = gitRaw(fx.engine.gitDir, ["hash-object", "-w", "--stdin"], "evil\n");
  const entryName = "sub/../../escape.txt";
  const entry = Buffer.concat([Buffer.from("100644 " + entryName + "\0"), Buffer.from(blobSha, "hex")]);
  // --literally: fsck would reject the traversal entry name, which is exactly the point.
  const treeSha = gitRaw(fx.engine.gitDir, ["hash-object", "--literally", "-t", "tree", "-w", "--stdin"], entry);
  const evil = gitRaw(fx.engine.gitDir, ["commit-tree", treeSha, "-p", fx.pre, "-m", "evil"]);
  // The ref currently points at the latest snapshot, not pre — pass it as the expected old value.
  gitRaw(fx.engine.gitDir, ["update-ref", "refs/winkit/checkpoints", evil, fx.withSymlink]);
  try {
    await assert.rejects(() => fx.engine.forkRestoreInto(evil, child), /escapes destination/);
    assert.equal(fs.existsSync(path.join(child, "escape.txt")), false);
    assert.equal(fs.existsSync(path.join(path.dirname(child), "escape.txt")), false, "nothing written outside the destination");
    await assert.rejects(() => fx.engine.forkRestoreInto("d".repeat(40), child), /unknown checkpoint/);
    await assert.rejects(() => fx.engine.forkRestoreInto("zz", child), /invalid sha/);
    await assert.rejects(() => fx.engine.forkRestoreInto(fx.pre, child, { maxFiles: 1 }), /too large/);
  } finally {
    gitRaw(fx.engine.gitDir, ["update-ref", "refs/winkit/checkpoints", fx.withSymlink, evil]);
  }
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(child, { recursive: true, force: true });
});

test("forkSessionAtStep + instruction shaping: child opens on an exactly restored workspace", async () => {
  const fx = await workspaceFixture();
  const childDir = tmp("winkit-forkrestore-lib-child-");
  const bundle = {
    session: { id: "sess-parent", title: "Parent", workspaceId: "default", providerProfileId: null, claudeSessionId: null, createdAt: "", updatedAt: "", archivedAt: null },
    runs: [{ id: "run-1", sessionId: "sess-parent", status: "completed", prompt: "p", configSnapshot: null, stats: null, lastSeq: 2, startedAt: "", endedAt: "" }],
    events: [
      { runId: "run-1", seq: 1, kind: "assistant", payload: { type: "assistant", message: { content: [{ type: "text", text: "work" }] } } },
      { runId: "run-1", seq: 2, kind: "winkit", payload: { type: "winkit", event: "checkpoint", turnId: "t1", preSha: fx.pre, postSha: fx.pre, filesChanged: 0, insertions: 0, deletions: 0 } },
    ],
    contexts: [],
    checkpoints: [{ id: "cp-1", sessionId: "sess-parent", runId: "run-1", label: "turn", gitRef: fx.pre, createdAt: "" }],
  };
  const result = await fork.forkSessionAtStep("sess-parent", 1, {}, {
    loadBundle: async () => bundle,
    createChild: async () => ({ sessionId: "sess-child" }),
    restore: async (plan) => fx.engine.forkRestoreInto(plan.targetSha, childDir),
    newRunId: () => "fork-run-1",
  });
  assert.ok(result);
  assert.equal(result.restore.status, "restored");
  assert.equal(result.restore.filesRestored, 3);
  assert.equal(result.targetSha, fx.pre);
  assert.equal(result.parentSessionId, "sess-parent");
  assert.equal(result.parentWorkspaceId, "default");
  assert.notEqual(result.workspaceId, "default");
  assert.equal(fs.readFileSync(path.join(childDir, "a.txt"), "utf8"), "one\n");
  assert.deepEqual(fork.forkRestoreInstruction(result), { targetSha: fx.pre, workspaceId: result.workspaceId, parentWorkspaceId: "default" });
  assert.deepEqual(fork.forkRestoreBody(fork.forkRestoreInstruction(result)), { targetSha: fx.pre, workspaceId: result.workspaceId, parentWorkspaceId: "default" });
  assert.equal(fork.forkRestoreInstruction({ targetSha: null, workspaceId: "w", parentWorkspaceId: "p" }), null);
  fs.rmSync(fx.wt, { recursive: true, force: true });
  fs.rmSync(fx.store, { recursive: true, force: true });
  fs.rmSync(childDir, { recursive: true, force: true });
});

test("vps proxy: fork-restore path allowed, traversal still refused", async () => {
  assert.equal(vpsProxy.proxyPathAllowed("/workspace/fork-restore"), true);
  assert.equal(vpsProxy.proxyPathAllowed("/workspace/fork-restore/../state"), false);
  assert.equal(vpsProxy.proxyPathAllowed("/workspace/other"), false);
  assert.equal(vpsProxy.foreignWorkspaceId("u123-child", "u123-"), false);
  assert.equal(vpsProxy.foreignWorkspaceId("u999-child", "u123-"), true);
});

/* HTTP end-to-end against a spawned daemon */

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-forkrestore-home-");
let daemonProc = null;

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + "/ping");
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
}

test.before(async () => {
  const errs = [];
  daemonProc = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  daemonProc.stderr.on("data", (d) => errs.push(String(d)));
  try {
    await waitUp();
  } catch (e) {
    throw new Error("daemon did not start: " + errs.join(""));
  }
});

test.after(() => {
  daemonProc?.kill("SIGTERM");
});

test("HTTP: fork-restore into a different workspace with ownership enforced", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  const parentWork = path.join(HOME, "workspaces", "forkparent");
  fs.mkdirSync(path.join(parentWork, "sub"), { recursive: true });
  fs.writeFileSync(path.join(parentWork, "hello.txt"), "hello\n");
  fs.writeFileSync(path.join(parentWork, "sub", "code.js"), "export {};\n");
  const snapRes = await fetch(BASE + "/workspaces/forkparent/workspace/checkpoint", { method: "POST", headers: auth });
  assert.equal(snapRes.status, 200);
  const { sha } = await snapRes.json();
  assert.match(sha, /^[0-9a-f]{40}$/);
  fs.writeFileSync(path.join(parentWork, "later.txt"), "later\n"); // diverges after the checkpoint

  const parentBefore = treeHash(parentWork);
  const restore = await fetch(BASE + "/workspaces/forkchild/workspace/fork-restore", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ targetSha: sha, parentWorkspaceId: "forkparent" }),
  });
  assert.equal(restore.status, 200);
  const ev = await restore.json();
  assert.equal(ev.event, "fork-restore");
  assert.equal(ev.workspaceId, "forkchild");
  assert.equal(ev.parentWorkspaceId, "forkparent");
  assert.ok(ev.filesRestored >= 2);
  const childWork = path.join(HOME, "workspaces", "forkchild");
  assert.equal(fs.readFileSync(path.join(childWork, "hello.txt"), "utf8"), "hello\n");
  assert.equal(fs.readFileSync(path.join(childWork, "sub", "code.js"), "utf8"), "export {};\n");
  assert.equal(fs.existsSync(path.join(childWork, "later.txt")), false, "child gets the checkpoint state, not the parent's later files");
  assert.equal(treeHash(parentWork), parentBefore, "parent workspace 100% unmutated");

  // The body/header-addressed form the browser fork flow uses.
  const viaHeader = await fetch(BASE + "/workspace/fork-restore", {
    method: "POST",
    headers: { ...auth, "x-winkit-workspace": "forkchild2" },
    body: JSON.stringify({ targetSha: sha, parentWorkspaceId: "forkparent" }),
  });
  assert.equal(viaHeader.status, 200);
  assert.equal(fs.readFileSync(path.join(HOME, "workspaces", "forkchild2", "hello.txt"), "utf8"), "hello\n");

  // In-place restore refused; malformed and unknown shas refused.
  const inPlace = await fetch(BASE + "/workspaces/forkparent/workspace/fork-restore", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: sha, parentWorkspaceId: "forkparent" }) });
  assert.equal(inPlace.status, 400);
  const badSha = await fetch(BASE + "/workspaces/forkchild/workspace/fork-restore", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: "zz", parentWorkspaceId: "forkparent" }) });
  assert.equal(badSha.status, 400);
  const unknownSha = await fetch(BASE + "/workspaces/forkchild/workspace/fork-restore", { method: "POST", headers: auth, body: JSON.stringify({ targetSha: "d".repeat(40), parentWorkspaceId: "forkparent" }) });
  assert.equal(unknownSha.status, 404);
  const noSha = await fetch(BASE + "/workspaces/forkchild/workspace/fork-restore", { method: "POST", headers: auth, body: JSON.stringify({ parentWorkspaceId: "forkparent" }) });
  assert.equal(noSha.status, 400);

  // A namespace-bound session cannot use another workspace as the source.
  const secret = fs.readFileSync(path.join(HOME, "local-pair"), "utf8").trim();
  const bound = await fetch(BASE + "/auth/local-pair", {
    method: "POST",
    headers: { "content-type": "application/json", "x-winkit-workspace": "proj-a" },
    body: JSON.stringify({ secret }),
  });
  assert.equal(bound.status, 200);
  const boundAuth = { authorization: "Bearer " + (await bound.json()).token, "content-type": "application/json" };
  const foreignParent = await fetch(BASE + "/workspaces/proj-a/workspace/fork-restore", { method: "POST", headers: boundAuth, body: JSON.stringify({ targetSha: sha, parentWorkspaceId: "forkparent" }) });
  assert.equal(foreignParent.status, 403);
  const ownWorkspace = await fetch(BASE + "/workspaces/proj-a/workspace/fork-restore", { method: "POST", headers: boundAuth, body: JSON.stringify({ targetSha: sha, parentWorkspaceId: "proj-a" }) });
  assert.equal(ownWorkspace.status, 400);
});
