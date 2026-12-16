// 78-vmhome.test.mjs — node:test over temp-home fixtures with fake .home trees.
// Run: node --test tests/vmhome.test.mjs  (from apps/winkit)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "scripts", "vmhome.mjs");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const run = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm78-"));
  const home = path.join(root, "home");
  const wsHome = path.join(home, "workspaces", "ws1.home");
  const put = (rel, content) => {
    const p = path.join(wsHome, ...rel.split("/"));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  put(".claude/projects/t.jsonl", '{"turn":1}\n');
  put(".claude/settings.json", '{"hooks":{}}\n');
  put(".claude.json", "{}\n");
  put(".config/chromium/Default/History", "hist-bytes".repeat(4));
  put(".config/chromium/Default/GPUCache/index", "gpu".repeat(100));
  put(".config/chromium/component_crx_cache/crx1.bin", "x".repeat(5000));
  put(".config/chromium/WasmTtsEngine/engine.bin", "y".repeat(3000));
  put(".config/xfce4/xfconf.xml", "<xml/>\n");
  put(".cache/junk.bin", "z".repeat(2000));
  put(".env", "SECRET=canary78\n");
  put(".gnupg/private-keys-v1.d/ABC.key", "keymat");
  put("run.log", "logline\n");
  put("workspace/overlap.txt", "work-content-leak");
  put("notes.txt", "keep me\n");
  fs.mkdirSync(path.join(home, "workspaces", "ws1"), { recursive: true });
  fs.writeFileSync(path.join(home, "workspaces", "ws1", "real-work.txt"), "work content\n");
  return { root, home, wsHome, dest: path.join(root, "backups") };
}
function latestManifest(dest, key = "ws1") {
  const dir = path.join(dest, key, "manifests");
  const names = fs.readdirSync(dir).sort();
  return JSON.parse(fs.readFileSync(path.join(dir, names[names.length - 1]), "utf8"));
}
function treeHashes(dir) {
  const out = {};
  const walk = (cur, rel) => {
    for (const e of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(cur, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) out[r] = sha(fs.readFileSync(p));
    }
  };
  walk(dir, "");
  return out;
}

test("backup v1: retained set + excluded-by-rule counts are exact", () => {
  const f = makeFixture();
  const r = run(["backup", "--home", f.home, "--dest", f.dest, "--workspace", "ws1", "--json"]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const m = latestManifest(f.dest);
  assert.deepEqual(m.files.map((x) => x.rel).sort(), [
    ".claude.json",
    ".claude/projects/t.jsonl",
    ".claude/settings.json",
    ".config/chromium/Default/History",
    ".config/xfce4/xfconf.xml",
    "notes.txt",
  ]);
  assert.equal(m.fileCount, 6);
  assert.deepEqual(m.failures, []);
  // cache: .cache 2000 + crx 5000 + tts 3000 + GPUCache 300 = 10300
  assert.equal(m.excludedBytesByRule["excluded-cache"], 10300);
  assert.deepEqual(m.excludedByRule["excluded-cache"].sort(), [
    ".cache",
    ".config/chromium/Default/GPUCache",
    ".config/chromium/WasmTtsEngine",
    ".config/chromium/component_crx_cache",
  ]);
  // secret: .env (16) + .gnupg tree (6)
  assert.equal(m.excludedBytesByRule["excluded-secret"], 22);
  assert.deepEqual(m.excludedByRule["excluded-secret"].sort(), [".env", ".gnupg"]);
  assert.equal(m.excludedBytesByRule["excluded-log"], 8);
  assert.equal(m.excludedBytesByRule["workspace-overlap"], 17);
  assert.equal(m.overlapFindings.length, 1);
  assert.equal(m.overlapFindings[0].rel, "workspace");
  // secret material absent from manifest text AND from every blob
  const manText = fs.readFileSync(path.join(f.dest, "ws1", "manifest.json"), "utf8");
  assert.ok(!manText.includes("canary78"), "manifest must not contain secret content");
  for (const b of fs.readdirSync(path.join(f.dest, "_blobs"))) {
    const c = fs.readFileSync(path.join(f.dest, "_blobs", b), "utf8");
    assert.ok(!c.includes("canary78") && !c.includes("keymat"), `blob ${b} must not contain secret material`);
  }
});

test("backup v2 incremental: only the changed file creates a new blob", () => {
  const f = makeFixture();
  assert.equal(run(["backup", "--home", f.home, "--dest", f.dest, "--workspace", "ws1"]).status, 0);
  const blobs1 = fs.readdirSync(path.join(f.dest, "_blobs")).sort();
  assert.equal(blobs1.length, 6);
  fs.writeFileSync(path.join(f.wsHome, "notes.txt"), "changed-content-v2\n");
  assert.equal(run(["backup", "--home", f.home, "--dest", f.dest, "--workspace", "ws1"]).status, 0);
  const m2 = latestManifest(f.dest);
  assert.equal(m2.stats.newBlobs, 1);
  assert.equal(m2.stats.reusedBlobs, 5);
  const blobs2 = fs.readdirSync(path.join(f.dest, "_blobs")).sort();
  assert.equal(blobs2.length, 7);
  // unchanged retained files still hash-identical in v2 manifest
  const t = treeHashes(path.join(f.wsHome));
  for (const file of m2.files) assert.equal(file.sha256, sha(fs.readFileSync(path.join(f.wsHome, ...file.rel.split("/")))), file.rel);
  assert.equal(t["notes.txt"], sha(Buffer.from("changed-content-v2\n")));
});

test("restore: byte-identical tree; tampered blob is refused naming the file", () => {
  const f = makeFixture();
  assert.equal(run(["backup", "--home", f.home, "--dest", f.dest, "--workspace", "ws1"]).status, 0);
  const to = path.join(f.root, "restored");
  const r = run(["restore", "--dest", f.dest, "--workspace", "ws1", "--to", to]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const expected = {};
  for (const [rel, h] of Object.entries(treeHashes(to))) expected[rel] = h;
  // restored tree must equal the retained subset of the source, hash for hash
  const m = latestManifest(f.dest);
  assert.equal(Object.keys(expected).length, m.fileCount);
  for (const file of m.files) {
    assert.equal(expected[file.rel], file.sha256, `${file.rel} restored hash`);
    assert.deepEqual(fs.readFileSync(path.join(to, ...file.rel.split("/"))), fs.readFileSync(path.join(f.wsHome, ...file.rel.split("/"))), `${file.rel} bytes`);
  }
  // tamper one blob; restore must refuse BEFORE writing, naming the affected file
  const victim = m.files.find((x) => x.rel === "notes.txt");
  const blobPath = path.join(f.dest, "_blobs", victim.sha256);
  fs.writeFileSync(blobPath, "tampered-content");
  const to2 = path.join(f.root, "restored2");
  const r2 = run(["restore", "--dest", f.dest, "--workspace", "ws1", "--to", to2]);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stdout + r2.stderr, /REFUSED/);
  assert.match(r2.stdout + r2.stderr, /notes\.txt/);
  assert.equal(fs.existsSync(to2), false, "refused restore must write nothing");
  // verify also reports the corruption
  const v = run(["verify", "--dest", f.dest, "--json"]);
  assert.notEqual(v.status, 0);
  const vj = JSON.parse(v.stdout);
  assert.deepEqual(vj.corrupt, [victim.sha256]);
});

test("discover: satellite + pool enumeration with depth-2 breakdown, read-only", () => {
  const f = makeFixture();
  fs.mkdirSync(path.join(f.home, "pool", "slot-3", "home", ".claude"), { recursive: true });
  fs.writeFileSync(path.join(f.home, "pool", "slot-3", "home", ".claude", "settings.json"), "{}");
  const before = treeHashes(f.home);
  const r = run(["discover", "--home", f.home, "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.trees.map((t) => t.key).sort(), ["slot-3", "ws1"]);
  const ws1 = out.trees.find((t) => t.key === "ws1");
  assert.equal(ws1.kind, "satellite");
  assert.ok(ws1.totalBytes > 10000, `ws1 total ${ws1.totalBytes}`);
  assert.ok(ws1.newestMtime, "newest mtime present");
  const cfg = ws1.breakdown.find((b) => b.name === ".config");
  assert.ok(cfg && cfg.children.some((c) => c.name === "chromium"), "depth-2 chromium child present");
  const pool = out.trees.find((t) => t.key === "slot-3");
  assert.equal(pool.kind, "pool");
  assert.deepEqual(treeHashes(f.home), before, "discover must be read-only");
});
