// BUILDER-46 tests: node --test tests/corebackup.test.mjs
// Temp fixture homes only; no real home, no daemon boot, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backupCore, restoreCore, verifyStore, gcStore, buildCoreManifest, hashFile, parseArgs } from "../scripts/corebackup.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/corebackup.mjs", import.meta.url));

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit46-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(root, rel, content) {
  const p = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function makeHome(t) {
  const root = tmpRoot(t);
  const home = path.join(root, ".winkit");
  write(home, "sessions.json", '{"d1":{"scope":"workspace","expiresAt":9999999999999}}\n');
  write(home, "autonomous.json", '{"workspaces":{}}\n');
  write(home, "scheduler.json", '{"schedules":[]}\n');
  write(home, "auth.json", '{"users":1}\n');
  write(home, "auth.secret", "auth-secret-sentinel\n");
  write(home, "token", "token-sentinel-value\n");
  write(home, "vault.key", "vault-key-sentinel\n");
  write(home, "local-pair", "local-pair-sentinel\n");
  write(home, "providers.json", '{"v":1,"profiles":[],"active":null}\n');
  write(home, ".env.local", "SECRET=must-be-excluded\n");
  write(home, "dev.log", "log sentinel\n");
  write(home, "runs/r1.ndjson", '{"seq":1}\n');
  write(home, "runs/r1.meta.json", '{"runId":"r1","status":"completed"}\n');
  write(home, "checkpoints/abc123.git/config", "[core]\n");
  write(home, "checkpoints/abc123.git/objects/ab/cdef0123", "checkpoint-payload-sentinel\n");
  write(home, "checkpoints/abc123.git/objects/ab/cdef0123", "checkpoint-payload-sentinel\n");
  write(home, "image/meta.json", '{"image":"winkit"}\n');
  write(home, "image/big.bin", Buffer.alloc(1024 * 1024 + 1, 7));
  write(home, "run/ws1/gpu.json", '{"fallback":false}\n');
  write(home, "run/ws1/vnc.pass", "vnc-secret-sentinel\n");
  write(home, "agent-env/ws1.env", "SECRET=agent-env-sentinel\n");
  write(home, "logs/app.log", "log sentinel\n");
  write(home, "workspaces/ws1/src/index.js", "// workspace content sentinel\n");
  write(home, "workspaces/ws1/notes.txt", "notes sentinel\n");
  write(home, "workspaces/ws1/meta.json", '{"id":"ws1"}\n');
  write(home, "workspaces/ws1/.winkit/autonomous/state.md", "# handoff\n");
  write(home, "workspaces/ws1.home/.claude/projects/proj/sess1.jsonl", '{"type":"user"}\n');
  write(home, "workspaces/ws1.home/.claude.json", '{"projects":{}}\n');
  write(home, "workspaces/ws1.home/.config/chromium/Default/Preferences", '{"profile":1}\n');
  write(home, "workspaces/ws1.home/.config/chromium/Default/Network Cookies", "cookie-jar-sentinel");
  write(home, "workspaces/ws1.home/.config/chromium/component_crx_cache/blob.bin", Buffer.alloc(4096, 3));
  write(home, "workspaces/ws1.home/.config/chromium/WasmTtsEngine/blob.bin", Buffer.alloc(4096, 4));
  write(home, "workspaces/ws1.home/.config/chromium/Local State", '{"os_crypt":1}\n');
  write(home, "workspaces/ws1.home/.cache/big.bin", "cache sentinel\n");
  return { root, home, dest: path.join(root, "core-dest") };
}
const distinct = (m) => new Set(m.files.map((f) => f.sha256));

test("backup v1: scope in/out with reasons, credential header, workspace sizes recorded", (t) => {
  const { home, dest } = makeHome(t);
  const r = backupCore(home, dest, { now: "2026-12-15T00:00:00.000Z" });
  const rels = new Set(r.manifest.files.map((f) => f.rel));
  for (const must of [
    "sessions.json", "autonomous.json", "scheduler.json", "providers.json",
    "runs/r1.ndjson", "runs/r1.meta.json",
    "checkpoints/abc123.git/objects/ab/cdef0123", "checkpoints/abc123.git/config",
    "image/meta.json", "run/ws1/gpu.json",
    "workspaces/ws1/meta.json", "workspaces/ws1/.winkit/autonomous/state.md",
    "workspaces/ws1.home/.claude/projects/proj/sess1.jsonl", "workspaces/ws1.home/.claude.json",
    "workspaces/ws1.home/.config/chromium/Default/Preferences",
    "workspaces/ws1.home/.config/chromium/Default/Network Cookies",
  ]) assert.ok(rels.has(must), `core manifest missing ${must}`);

  const ex = r.manifest.excludedByRule;
  assert.ok(ex["workspace-content"]?.includes("workspaces/ws1/src"), "workspace src tree excluded as workspace-content");
  assert.ok(ex["workspace-content"]?.includes("workspaces/ws1/notes.txt"));
  assert.ok(ex["regenerable-cache"]?.includes("workspaces/ws1.home/.config/chromium/component_crx_cache"));
  assert.ok(ex["regenerable-cache"]?.includes("workspaces/ws1.home/.config/chromium/WasmTtsEngine"));
  assert.ok(ex["secret-excluded"]?.includes(".env.local"), ".env.local excluded as secret");
  assert.ok(ex["secret-excluded"]?.includes("agent-env"));
  assert.ok(ex["secret-excluded"]?.includes("run/ws1/vnc.pass"));
  assert.ok(ex["logs"]?.includes("logs") && ex["logs"]?.includes("dev.log"));
  assert.ok(ex["image-oversize"]?.includes("image/big.bin"));
  for (const rel of rels) assert.ok(!rel.endsWith(".log"), `log leaked into core: ${rel}`);

  for (const cred of ["token", "auth.json", "auth.secret", "vault.key", "local-pair"]) {
    assert.ok(r.manifest.credentialBearing.includes(cred), `credentialBearing missing ${cred}`);
  }
  assert.ok(!r.manifest.credentialBearing.includes("providers.json"));
  assert.ok(!JSON.stringify(r.manifest).includes("must-be-excluded"), "secret values must not appear in manifest");
  assert.ok(!JSON.stringify(r.manifest).includes("vnc-secret-sentinel"));

  assert.ok(r.manifest.workspaceDirSizes["ws1"] > 0);
  assert.ok(r.manifest.workspaceDirSizes["ws1.home"] > 1024);
  assert.equal(r.stats.newBlobs, distinct(r.manifest).size);
  assert.equal(r.stats.reusedBlobs, 0);
  const blobs = fs.readdirSync(path.join(dest, "_blobs")).filter((n) => /^[0-9a-f]{64}$/.test(n));
  assert.equal(blobs.length, distinct(r.manifest).size);
});

test("incremental: touch 1 file -> v2 has exactly 1 new blob; delete -> v3 lists deletion", (t) => {
  const { home, dest } = makeHome(t);
  const v1 = backupCore(home, dest, { now: "2026-12-15T00:00:00.000Z" });
  const n1 = distinct(v1.manifest).size;

  write(home, "sessions.json", '{"d1":{"scope":"workspace","expiresAt":9999999999999},"d2":{"scope":"workspace","expiresAt":9999999999999}}\n');
  const v2 = backupCore(home, dest, { now: "2026-12-15T01:00:00.000Z" });
  assert.equal(v2.stats.newBlobs, 1, "exactly the touched file's blob is new");
  assert.equal(v2.stats.reusedBlobs, n1 - 1);
  assert.deepEqual(v2.manifest.deletedSinceLast, []);

  fs.unlinkSync(path.join(home, "runs", "r1.meta.json"));
  const v3 = backupCore(home, dest, { now: "2026-12-15T02:00:00.000Z" });
  assert.equal(v3.stats.newBlobs, 0);
  assert.deepEqual(v3.manifest.deletedSinceLast, ["runs/r1.meta.json"]);
  assert.ok(fs.existsSync(path.join(v1.manifestDir, "manifest.json")), "v1 manifest retained");
  assert.ok(fs.existsSync(path.join(v2.manifestDir, "manifest.json")), "v2 manifest retained");
});

test("restore: verifies first, copies byte-equal, applies to empty dir and overlays", (t) => {
  const { root, home, dest } = makeHome(t);
  const v1 = backupCore(home, dest, { now: "2026-12-15T00:00:00.000Z" });
  const out = path.join(root, "restored");
  const r = restoreCore(dest, out, {});
  assert.equal(r.restored, v1.manifest.fileCount);
  for (const f of v1.manifest.files) {
    const restoredFile = path.join(out, ...f.rel.split("/"));
    assert.equal(hashFile(restoredFile), f.sha256, `restored hash for ${f.rel}`);
  }
  assert.ok(!fs.existsSync(path.join(out, "workspaces", "ws1", "src", "index.js")), "workspace content not restored (42's domain)");
  assert.ok(fs.existsSync(path.join(out, "workspaces", "ws1.home", ".config", "chromium", "Default", "Preferences")));
  assert.ok(!fs.existsSync(path.join(out, "workspaces", "ws1.home", ".config", "chromium", "component_crx_cache")));
});

test("tampered blob: verify fails naming the file, restore refuses and writes nothing", (t) => {
  const { root, home, dest } = makeHome(t);
  const v1 = backupCore(home, dest, { now: "2026-12-15T00:00:00.000Z" });
  const sessions = v1.manifest.files.find((f) => f.rel === "sessions.json");
  fs.appendFileSync(path.join(dest, "_blobs", sessions.sha256), "x");
  const v = verifyStore(dest, {});
  assert.equal(v.ok, false);
  assert.ok(v.errors.join(" ").includes("sessions.json"), `errors should name sessions.json: ${v.errors.join("; ")}`);
  const out = path.join(root, "should-stay-empty");
  fs.mkdirSync(out, { recursive: true });
  assert.throws(() => restoreCore(dest, out, {}), /refusing to restore/);
  assert.ok(!fs.existsSync(path.join(out, "sessions.json")));
});

test("unsafe manifest path is refused (../ traversal)", (t) => {
  const root = tmpRoot(t);
  const dest = path.join(root, "dest");
  const sha = "a".repeat(64);
  fs.mkdirSync(path.join(dest, "_blobs"), { recursive: true });
  fs.writeFileSync(path.join(dest, "_blobs", sha), "x");
  const manDir = path.join(dest, "20261215T000000Z");
  fs.mkdirSync(manDir, { recursive: true });
  fs.writeFileSync(path.join(manDir, "manifest.json"), JSON.stringify({ version: 1, takenAt: "2026-12-15T00:00:00.000Z", files: [{ rel: "../evil.txt", size: 1, sha256: sha }] }));
  const v = verifyStore(dest, {});
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /unsafe path/);
  assert.throws(() => restoreCore(dest, path.join(root, "out"), {}), /refusing to restore/);
  assert.ok(!fs.existsSync(path.join(root, "evil.txt")));
});

test("gc: dry-run lists only the orphan; --apply deletes only orphans", (t) => {
  const { home, dest } = makeHome(t);
  const v1 = backupCore(home, dest, { now: "2026-12-15T00:00:00.000Z" });
  const orphanSha = "f".repeat(64);
  fs.writeFileSync(path.join(dest, "_blobs", orphanSha), "orphan-bytes");
  const dry = gcStore(dest, {});
  assert.deepEqual(dry.orphans.map((o) => o.sha256), [orphanSha]);
  assert.equal(dry.deleted, 0);
  assert.ok(fs.existsSync(path.join(dest, "_blobs", orphanSha)), "dry-run deletes nothing");

  const applied = gcStore(dest, { apply: true });
  assert.equal(applied.deleted, 1);
  assert.ok(!fs.existsSync(path.join(dest, "_blobs", orphanSha)));
  for (const sha of distinct(v1.manifest)) {
    assert.ok(fs.existsSync(path.join(dest, "_blobs", sha)), `referenced blob ${sha.slice(0, 8)} must survive gc`);
  }
  assert.deepEqual(gcStore(dest, {}).orphans, []);
});

test("buildCoreManifest alone is read-only and deterministic given now", (t) => {
  const { home } = makeHome(t);
  const before = fs.statSync(path.join(home, "sessions.json")).mtimeMs;
  const a = buildCoreManifest(home, { now: "2026-12-15T00:00:00.000Z" });
  const b = buildCoreManifest(home, { now: "2026-12-15T00:00:00.000Z" });
  assert.deepEqual(a.files, b.files);
  assert.equal(fs.statSync(path.join(home, "sessions.json")).mtimeMs, before);
});

test("CLI: backup --json round-trip and verify exit codes", (t) => {
  const { root, home, dest } = makeHome(t);
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd: path.dirname(SCRIPT) });
  const b = run(["backup", "--home", home, "--dest", dest, "--json"]);
  assert.equal(b.status, 0, b.stderr);
  const bj = JSON.parse(b.stdout);
  assert.equal(bj.command, "backup");
  assert.ok(bj.files > 10 && bj.bytes > 0 && bj.newBlobs > 0);
  assert.ok(bj.credentialBearing.includes("token"));
  const v = run(["verify", "--dest", dest]);
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /verify: OK/);
  const g = run(["gc", "--dest", dest]);
  assert.equal(g.status, 0, g.stderr);
  assert.match(g.stdout, /dry-run/);
  const bad = run(["frobnicate"]);
  assert.equal(bad.status, 2);
  assert.ok(root.startsWith(os.tmpdir()));
});

test("parseArgs: default command backup, subcommands, dest default under home", () => {
  assert.equal(parseArgs([]).command, "backup");
  assert.equal(parseArgs(["backup"]).command, "backup");
  assert.equal(parseArgs(["restore", "--to", "/tmp/x"]).command, "restore");
  assert.equal(parseArgs(["gc", "--apply"]).apply, true);
  assert.ok(parseArgs([]).dest.endsWith("corebackups"));
  assert.throws(() => parseArgs(["nope"]), /unknown command/);
});
