// BUILDER-16 tests: node --test tests/update.test.mjs
// Fixtures are temp dirs only. No real git pull, no external network:
// git is used locally on a throwaway repo, HTTP only against a loopback
// stub on an ephemeral port.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  parseArgs, resolveConfig, hashFile, buildManifest, createSnapshot,
  verifyManifest, restoreSnapshot, getPreflight, parseStatusPorcelain,
  classifyDirty, planSteps, shouldRollback, pollHealth, restartCommands,
} from "../scripts/update.mjs";

const UPDATE_MJS = fileURLToPath(new URL("../scripts/update.mjs", import.meta.url));

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function git(repo, args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return (r.stdout || "").trim();
}
function makeRepo(t) {
  const dir = tmpDir(t, "winkit16-repo-");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  let r = spawnSync("git", ["-C", repo, "init", "-b", "main"], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  if (r.status !== 0) {
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    git(repo, ["init"]);
    git(repo, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  }
  git(repo, ["config", "user.email", "test@winkit.local"]);
  git(repo, ["config", "user.name", "Winkit Test"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(repo, "app.txt"), "v1\n");
  git(repo, ["add", "app.txt"]);
  git(repo, ["commit", "-m", "v1"]);
  return { root: dir, repo, headSha: git(repo, ["rev-parse", "HEAD"]) };
}
function writeFile(root, rel, content) {
  const p = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function makeFakeHome(t) {
  const dir = tmpDir(t, "winkit16-home-");
  const home = path.join(dir, ".winkit");
  writeFile(home, "sessions.json", '{"digest1":{"scope":"workspace","expiresAt":9999999999999}}\n');
  writeFile(home, "autonomous.json", '{"workspaces":{"ws1":{"status":"running"}}}\n');
  writeFile(home, "scheduler.json", '{"schedules":[],"queue":[]}\n');
  writeFile(home, "token", "sentinel-operator-token-value\n");
  writeFile(home, "runs/run-1.ndjson", '{"seq":1,"type":"winkit"}\n{"seq":2}\n');
  writeFile(home, "runs/run-1.meta.json", '{"runId":"run-1","status":"completed"}\n');
  writeFile(home, "workspaces/ws1/.winkit/autonomous/state.md", "# handoff sentinel\n");
  writeFile(home, "workspaces/ws1/.winkit/contexts/index.json", '{"contexts":[]}\n');
  writeFile(home, "workspaces/ws1/meta.json", '{"id":"ws1"}\n');
  writeFile(home, "workspaces/ws1/src/index.js", "// workspace content sentinel (must be skipped)\n");
  writeFile(home, "workspaces/ws1.home/.claude/projects/proj/session-1.jsonl", '{"type":"user"}\n');
  writeFile(home, "workspaces/ws1.home/.claude.json", '{"projects":{}}\n');
  writeFile(home, "workspaces/ws1.home/.cache/big.bin", "cache sentinel (must be skipped)\n");
  writeFile(home, "run/ws1/gpu.json", '{"fallback":false}\n');
  writeFile(home, "run/ws1/vnc.pass", "vnc-secret-sentinel (must be skipped)\n");
  writeFile(home, "checkpoints/cp1/manifest.json", '{"id":"cp1"}\n');
  writeFile(home, "checkpoints/cp1/blob.bin", "checkpoint payload (must be skipped)\n");
  writeFile(home, "logs/daemon.log", "log sentinel (must be skipped)\n");
  writeFile(home, "agent-env/ws1-run1.env", "SECRET=sentinel-must-never-be-snapshotted\n");
  return { root: dir, home };
}

test("hashFile matches the known sha256 vector for 'abc'", (t) => {
  const dir = tmpDir(t, "winkit16-hash-");
  const f = path.join(dir, "abc.txt");
  fs.writeFileSync(f, "abc");
  assert.equal(hashFile(f), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("parseArgs defaults to dry-run; --apply and validation work", () => {
  const d = parseArgs([]);
  assert.equal(d.apply, false);
  assert.equal(d.platform, "none");
  assert.equal(d.port, 7777);
  assert.equal(d.healthTimeout, 30);
  assert.equal(d.skipBuild, false);
  const a = parseArgs(["--apply", "--platform", "systemd", "--skip-build", "--health-timeout", "5", "--port", "7778", "--repo", "/tmp/r", "--home", "/tmp/h"]);
  assert.deepEqual([a.apply, a.platform, a.skipBuild, a.healthTimeout, a.port], [true, "systemd", true, 5, 7778]);
  assert.throws(() => parseArgs(["--platform", "windows"]), /--platform/);
  assert.throws(() => parseArgs(["--port", "0"]), /--port/);
  assert.throws(() => parseArgs(["--nope"]), /unknown flag/);
});

test("buildManifest includes state-critical files, excludes content/secrets/logs, hashes verify", (t) => {
  const { home } = makeFakeHome(t);
  const manifest = buildManifest(home, { now: "2026-12-15T00:00:00.000Z", headSha: "abc1234deadbeef" });
  const paths = new Set(manifest.files.map((f) => f.path));
  for (const must of [
    "sessions.json", "autonomous.json", "scheduler.json", "token",
    "runs/run-1.ndjson", "runs/run-1.meta.json",
    "workspaces/ws1/.winkit/autonomous/state.md", "workspaces/ws1/.winkit/contexts/index.json",
    "workspaces/ws1/meta.json",
    "workspaces/ws1.home/.claude/projects/proj/session-1.jsonl", "workspaces/ws1.home/.claude.json",
    "run/ws1/gpu.json", "checkpoints/cp1/manifest.json",
  ]) assert.ok(paths.has(must), `manifest missing ${must}`);
  for (const mustNot of [
    "logs/daemon.log", "agent-env/ws1-run1.env", "workspaces/ws1/src/index.js",
    "workspaces/ws1.home/.cache/big.bin", "run/ws1/vnc.pass", "checkpoints/cp1/blob.bin",
  ]) assert.ok(!paths.has(mustNot), `manifest must exclude ${mustNot}`);
  assert.equal(manifest.totalBytes, manifest.files.reduce((a, f) => a + f.bytes, 0));
  assert.equal(manifest.fileCount, manifest.files.length);
  for (const f of manifest.files) assert.equal(f.sha256, hashFile(path.join(home, ...f.path.split("/"))), `hash for ${f.path}`);
  const skippedPaths = manifest.skipped.map((s) => s.path).join("\n");
  assert.match(skippedPaths, /logs/);
  assert.match(skippedPaths, /agent-env/);
  // Secret values never appear in the manifest itself.
  assert.ok(!JSON.stringify(manifest).includes("must-never-be-snapshotted"));
  assert.ok(!JSON.stringify(manifest).includes("vnc-secret-sentinel"));
});

test("createSnapshot + verifyManifest + restoreSnapshot round-trip; tamper is detected and refused", (t) => {
  const { root, home } = makeFakeHome(t);
  const snapParent = path.join(root, "snapshots");
  const { snapshotDir, manifest } = createSnapshot(home, snapParent, { now: "2026-12-15T01:02:03.000Z", headSha: "abc1234deadbeef00" });
  assert.ok(fs.existsSync(path.join(snapshotDir, "manifest.json")));
  const v = verifyManifest(snapshotDir);
  assert.equal(v.ok, true, v.errors.join("; "));
  assert.equal(v.checked, manifest.fileCount);

  const home2 = path.join(root, "restored-home");
  fs.mkdirSync(home2);
  const restored = restoreSnapshot(snapshotDir, home2);
  assert.equal(restored.restored, manifest.fileCount);
  assert.equal(fs.readFileSync(path.join(home2, "sessions.json"), "utf8"), fs.readFileSync(path.join(home, "sessions.json"), "utf8"));
  assert.equal(fs.readFileSync(path.join(home2, "runs/run-1.ndjson"), "utf8"), '{"seq":1,"type":"winkit"}\n{"seq":2}\n');
  assert.ok(!fs.existsSync(path.join(home2, "logs")), "logs must not be restored");
  assert.ok(!fs.existsSync(path.join(home2, "agent-env")), "secrets must not be restored");

  // Tamper with the snapshot copy → verification must fail and restore must refuse.
  fs.appendFileSync(path.join(snapshotDir, "files/sessions.json"), "tampered\n");
  const bad = verifyManifest(snapshotDir);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /sessions\.json/);
  const home3 = path.join(root, "refused-home");
  fs.mkdirSync(home3);
  assert.throws(() => restoreSnapshot(snapshotDir, home3), /verification failed/);
  assert.ok(!fs.existsSync(path.join(home3, "sessions.json")), "refused restore must write nothing");
});

test("snapshot is copy-only: originals untouched", (t) => {
  const { root, home } = makeFakeHome(t);
  const before = buildManifest(home).files;
  createSnapshot(home, path.join(root, "snaps"), { now: "2026-12-15T02:00:00.000Z" });
  assert.deepEqual(buildManifest(home).files, before);
});

test("parseStatusPorcelain handles leading-space, untracked and rename lines; classifyDirty allows only the given prefix", () => {
  const text = " M apps/winkit/package.json\nR  apps/winkit/winkit.mjs -> apps/winkit/public/winkit.mjs\n?? apps/winkit/scripts/update.mjs\n?? apps/winkit/logs/x.log\n";
  const entries = parseStatusPorcelain(text);
  assert.equal(entries[0].path, "apps/winkit/package.json");
  assert.equal(entries[0].status, " M");
  assert.equal(entries[1].path, "apps/winkit/public/winkit.mjs");
  assert.equal(entries[1].origPath, "apps/winkit/winkit.mjs");
  const { allowed, blocked } = classifyDirty(entries, "apps/winkit/scripts/");
  assert.deepEqual(allowed.map((e) => e.path), ["apps/winkit/scripts/update.mjs"]);
  assert.equal(blocked.length, 3);
});

test("getPreflight on a fixture repo: HEAD recorded, sprint/ allowed, tracked edits blocked", (t) => {
  const { repo, headSha } = makeRepo(t);
  let pf = getPreflight(repo);
  assert.equal(pf.headSha, headSha);
  assert.equal(pf.branch, "main");
  assert.deepEqual(pf.dirty, []);
  assert.equal(pf.ok, false); // no upstream in fixture → blocked, honestly
  assert.ok(pf.blocked.some((b) => /upstream/.test(b)));

  writeFile(repo, "sprint/scratch.md", "allowed scratch\n");
  fs.appendFileSync(path.join(repo, "app.txt"), "dirty\n");
  pf = getPreflight(repo);
  assert.deepEqual(pf.sprintDirty.map((d) => d.path), ["sprint/scratch.md"]);
  assert.deepEqual(pf.dirtyBeyondSprint.map((d) => d.path), ["app.txt"]);
  assert.equal(pf.ok, false);
});

test("shouldRollback decision table", () => {
  for (const phase of ["pull", "npm-ci", "build", "restart", "health"]) {
    assert.equal(shouldRollback(phase), true, phase);
    assert.equal(shouldRollback({ phase }), true, phase);
  }
  for (const phase of ["preflight", "snapshot", "rollback", "done", ""]) {
    assert.equal(shouldRollback(phase), false, phase);
  }
  assert.equal(shouldRollback({ phase: "health", dryRun: true }), false);
  assert.equal(shouldRollback({ phase: "health", alreadyRolledBack: true }), false);
  assert.equal(shouldRollback({ failedPhase: "build" }), true);
});

test("planSteps: order, dry-run print-only restart, apply systemd skip-build shape, rollback commands", (t) => {
  const dir = tmpDir(t, "winkit16-plan-");
  const base = resolveConfig(parseArgs(["--repo", path.join(dir, "repo"), "--home", path.join(dir, ".winkit")]));

  const dry = planSteps({ ...base, apply: false, platform: "launchd", uid: 501, headSha: "abc1234deadbeef" });
  assert.deepEqual(dry.map((s) => s.id), ["preflight", "snapshot", "pull", "npm-ci", "build", "restart", "health", "rollback"]);
  const restartDry = dry.find((s) => s.id === "restart");
  assert.equal(restartDry.execution, "print-only");
  assert.ok(restartDry.commands.some((c) => c.includes("kickstart -k gui/501/com.winkit.daemon")));
  assert.ok(restartDry.commands.some((c) => c.includes("kickstart -k gui/501/com.winkit.web")));
  assert.ok(dry.find((s) => s.id === "pull").commands.some((c) => c.includes("pull --ff-only")));
  assert.ok(dry.find((s) => s.id === "rollback").commands.some((c) => c.includes("checkout abc1234deadbeef")));

  const applied = planSteps({ ...base, apply: true, platform: "systemd", skipBuild: true, uid: 501 });
  assert.equal(applied.find((s) => s.id === "build").execution, "skipped");
  const restartApplied = applied.find((s) => s.id === "restart");
  assert.equal(restartApplied.execution, "run");
  assert.deepEqual(restartApplied.commands, ["sudo systemctl restart winkit-daemon"]); // no web: build skipped
  assert.ok(!applied.find((s) => s.id === "rollback").commands.some((c) => c.includes("npm run build")));
  assert.ok(applied.find((s) => s.id === "health").commands.some((c) => c.includes("7777/ping")));

  assert.deepEqual(restartCommands("none", {}), []);
  assert.equal(restartCommands("launchd", { uid: 42, web: false }).length, 1);
});

test("dry-run CLI changes nothing: HEAD, repo files and fake home identical, no snapshot created", (t) => {
  const { repo, headSha } = makeRepo(t);
  const { home } = makeFakeHome(t);
  const headBefore = git(repo, ["rev-parse", "HEAD"]);
  assert.equal(headBefore, headSha);
  const statusBefore = git(repo, ["status", "--porcelain=v1"]);
  const homeFilesBefore = buildManifest(home).files;

  const r = spawnSync(process.execPath, [UPDATE_MJS, "--repo", repo, "--home", home], { encoding: "utf8", cwd: path.dirname(UPDATE_MJS) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY-RUN/);
  assert.match(r.stdout, /\[preflight\]/);
  assert.match(r.stdout, /\[rollback\]/);
  assert.match(r.stdout, /pull --ff-only/);
  assert.match(r.stdout, /verdict:/);
  assert.match(r.stdout, /zero side effects/);

  assert.equal(git(repo, ["rev-parse", "HEAD"]), headBefore);
  assert.equal(git(repo, ["status", "--porcelain=v1"]), statusBefore);
  assert.deepEqual(buildManifest(home).files, homeFilesBefore);
  assert.ok(!fs.existsSync(path.join(home, "snapshots")), "dry-run must not create a snapshot dir");
});

test("pollHealth against a toggleable stub: down → timeout failure (rollback decision), up → {winkit:true}", async (t) => {
  let up = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/ping" && up) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ winkit: true, version: "test-1" }));
    } else {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ winkit: false }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const down = await pollHealth({ port, timeoutMs: 400, intervalMs: 50 });
  assert.equal(down.ok, false);
  assert.ok(down.attempts >= 2, `expected retries, got ${down.attempts} attempts`);
  // Simulated health-failure path: the decision layer must demand rollback.
  assert.equal(shouldRollback({ phase: "health" }), true);

  up = true;
  const healthy = await pollHealth({ port, timeoutMs: 3000, intervalMs: 50 });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.body.winkit, true);
  assert.equal(healthy.body.version, "test-1");
});

test("resolveConfig defaults: repo is sprint parent, home is ~/.winkit, snapshots under home", () => {
  const cfg = resolveConfig(parseArgs([]));
  assert.ok(cfg.repo.endsWith(path.join("apps", "winkit")));
  assert.ok(cfg.home.endsWith(".winkit"));
  assert.ok(cfg.snapshotParent.endsWith(path.join("snapshots")));
  assert.equal(cfg.apply, false);
  assert.equal(cfg.platform, "none");
});
