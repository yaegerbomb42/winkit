// 25-dormancy tests — node:test, temp fixture home, black-box CLI runs.
// Fixture: ws1 active (old files but RECENT journal), ws2 dormant (old everything,
// checkpoint present), ws3 ancient with a symlink trap to a big file OUTSIDE the home,
// default ancient-but-protected. Proves classification, plan exclusions, copy+verify
// apply with originals intact, and idempotent re-apply. No deletes anywhere.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "dormancy.mjs");
const DAY = 86_400_000;
let base, home, outside;
const state = {};

const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const setAge = (p, ageDays) => {
  const t = new Date(Date.now() - ageDays * DAY);
  // lutimes ages the link itself; utimes would follow the symlink and age its target instead
  if (fs.lstatSync(p).isSymbolicLink()) fs.lutimesSync(p, t, t);
  else fs.utimesSync(p, t, t);
};
function write(p, content, ageDays) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (ageDays !== undefined) setAge(p, ageDays);
}
function ageTree(root, ageDays) {
  // deepest-first so parent dir mtimes don't get bumped after aging
  const entries = [];
  const rec = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const c = path.join(p, e.name); if (e.isDirectory()) rec(c); entries.push(c); } };
  rec(root);
  for (const p of entries) setAge(p, ageDays);
  setAge(root, ageDays);
}
function runCli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-dormancy-test-"));
  home = path.join(base, "home");
  outside = path.join(base, "outside");
  fs.mkdirSync(outside, { recursive: true });
  write(path.join(outside, "huge.bin"), Buffer.alloc(2_000_000, 7)); // symlink-trap target: must never be counted/copied

  // ws1: files old (60d) but journal recent (now) -> active via journal newest
  write(path.join(home, "workspaces", "ws1", "notes.txt"), "ws1 notes\n", 60);
  write(path.join(home, "runs", "ws1", "run-1.ndjson"), "{}\n"); // recent (no aging)
  ageTree(path.join(home, "workspaces", "ws1"), 60);

  // ws2: dormant (40d everywhere), big-ish files, journal old, checkpoint present
  write(path.join(home, "workspaces", "ws2", "big.bin"), Buffer.alloc(5000, 1), 40);
  write(path.join(home, "workspaces", "ws2", "sub", "nested.txt"), "nested\n", 40);
  write(path.join(home, "runs", "ws2", "run-9.ndjson"), "{}\n", 40);
  ageTree(path.join(home, "workspaces", "ws2"), 40);
  ageTree(path.join(home, "runs", "ws2"), 40);
  const digest = crypto.createHash("sha256").update(path.join(home, "workspaces", "ws2")).digest("hex").slice(0, 16);
  fs.mkdirSync(path.join(home, "checkpoints", digest + ".git"), { recursive: true });

  // ws3: ancient (100d), one real file + symlink trap -> outside/huge.bin
  write(path.join(home, "workspaces", "ws3", "real.txt"), "real ws3 data\n", 100);
  fs.symlinkSync(outside, path.join(home, "workspaces", "ws3", "escape"), "dir");
  ageTree(path.join(home, "workspaces", "ws3"), 100);

  // default: ancient (120d) but protected
  write(path.join(home, "workspaces", "default", "keep.txt"), "default workspace\n", 120);
  ageTree(path.join(home, "workspaces", "default"), 120);

  state.outsideHash = sha(path.join(outside, "huge.bin"));
  state.ws2BigHash = sha(path.join(home, "workspaces", "ws2", "big.bin"));
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test("scan classifies correctly, follows no symlinks, finds checkpoint + journal activity", () => {
  const r = runCli(["scan", "--home", home, "--json"]);
  assert.equal(r.status, 0, r.err);
  const scan = JSON.parse(r.out);
  const byId = Object.fromEntries(scan.workspaces.map((w) => [w.id, w]));

  // sorted by size desc
  const sizes = scan.workspaces.map((w) => w.bytes);
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  assert.equal(scan.workspaces[0].id, "ws2");

  assert.equal(byId.ws1.class, "active"); // recent journal wins over 60d-old files
  assert.equal(byId.ws1.journals.count, 1);
  assert.equal(byId.ws2.class, "dormant");
  assert.equal(byId.ws2.checkpoint, true);
  assert.equal(byId.ws3.class, "ancient");
  assert.equal(byId.default.class, "ancient");
  assert.equal(byId.default.isDefault, true);

  // symlink trap: 2,000,000-byte outside file must NOT be counted; only link's own lstat size
  assert.ok(byId.ws3.bytes < 10_000, `ws3 bytes=${byId.ws3.bytes} — outside payload leaked into scan`);
  assert.equal(byId.ws3.fileCount, 1); // only real.txt
  assert.ok(byId.ws3.linkCount >= 1);

  // totals: reclaimable = ws2 + ws3 (default protected despite ancient)
  assert.equal(scan.totals.reclaimableBytes, byId.ws2.bytes + byId.ws3.bytes);
  assert.ok(scan.totals.reclaimableBytes > 0);
});

test("plan targets dormant+ancient only, lists protected with reasons, skips symlinks", () => {
  state.planPath = path.join(base, "plan.json");
  const r = runCli(["plan", "--home", home, "--out", state.planPath]);
  assert.equal(r.status, 0, r.err + r.out);
  const plan = JSON.parse(fs.readFileSync(state.planPath, "utf8"));

  assert.deepEqual(plan.targets.map((t) => t.id).sort(), ["ws2", "ws3"]);
  const prot = Object.fromEntries(plan.protected.map((p) => [p.id, p]));
  assert.ok(prot.default, "default must be protected");
  assert.match(prot.default.reasons.join(" "), /default workspace/);
  assert.ok(prot.ws1, "active ws1 must be protected/not planned");
  assert.ok(!plan.targets.some((t) => t.id === "default" || t.id === "ws1"));

  const ws3 = plan.targets.find((t) => t.id === "ws3");
  assert.deepEqual(ws3.files.map((f) => f.rel), ["real.txt"]); // no 'escape' through the symlink
  assert.deepEqual(ws3.skippedLinks, ["escape"]);
  const ws2 = plan.targets.find((t) => t.id === "ws2");
  assert.deepEqual(ws2.files.map((f) => f.rel).sort(), ["big.bin", "sub/nested.txt"]);
  assert.equal(ws2.files.find((f) => f.rel === "big.bin").sha256, state.ws2BigHash);
  assert.match(plan.targets[0].targetDir, /archive[\\/]ws[23]-\d{8}$/);
});

test("apply copies+verifies, leaves originals (and the outside trap) intact, is idempotent", () => {
  const r1 = runCli(["apply", "--home", home, "--plan", state.planPath]);
  assert.equal(r1.status, 0, r1.out + r1.err);
  assert.match(r1.out, /OK ws2/);
  assert.match(r1.out, /OK ws3/);

  const archiveRoot = path.join(home, "archive");
  const dirs = fs.readdirSync(archiveRoot).sort();
  const ws2Dir = dirs.find((d) => d.startsWith("ws2-"));
  const ws3Dir = dirs.find((d) => d.startsWith("ws3-"));
  assert.ok(ws2Dir && ws3Dir, `archive dirs: ${dirs}`);

  // copied content verifies against originals
  assert.equal(sha(path.join(archiveRoot, ws2Dir, "big.bin")), state.ws2BigHash);
  assert.equal(fs.readFileSync(path.join(archiveRoot, ws2Dir, "sub", "nested.txt"), "utf8"), "nested\n");
  assert.equal(fs.readFileSync(path.join(archiveRoot, ws3Dir, "real.txt"), "utf8"), "real ws3 data\n");
  assert.ok(!fs.existsSync(path.join(archiveRoot, ws3Dir, "escape")), "symlink trap must never be copied");

  // manifests written, all OK
  for (const d of [ws2Dir, ws3Dir]) {
    const m = JSON.parse(fs.readFileSync(path.join(archiveRoot, d, "ARCHIVE-MANIFEST.json"), "utf8"));
    assert.ok(m.files.length > 0 && m.files.every((f) => f.status === "OK"), `${d} manifest not all-OK`);
  }

  // originals untouched; outside trap untouched
  assert.equal(sha(path.join(home, "workspaces", "ws2", "big.bin")), state.ws2BigHash);
  assert.ok(fs.existsSync(path.join(home, "workspaces", "ws3", "real.txt")));
  assert.equal(sha(path.join(outside, "huge.bin")), state.outsideHash);
  assert.ok(fs.existsSync(path.join(home, "workspaces", "ws3", "escape")), "original symlink still there (nothing deleted)");

  // idempotent re-apply: SKIP verified, exit 0
  const r2 = runCli(["apply", "--home", home, "--plan", state.planPath]);
  assert.equal(r2.status, 0, r2.out + r2.err);
  assert.match(r2.out, /SKIP ws2/);
  assert.match(r2.out, /SKIP ws3/);
});

test("apply without --plan is a usage error; threshold flags reclassify", () => {
  const r = runCli(["apply", "--home", home]);
  assert.equal(r.status, 2);

  // with a 10-day dormant threshold, ws2 (40d) stays dormant but ws1's journal guard
  // (recent) still protects it; with ancient=35d ws2 becomes ancient
  const r2 = runCli(["scan", "--home", home, "--ancient-days", "35", "--json"]);
  assert.equal(r2.status, 0, r2.err);
  const scan = JSON.parse(r2.out);
  assert.equal(scan.workspaces.find((w) => w.id === "ws2").class, "ancient");
  assert.equal(scan.workspaces.find((w) => w.id === "ws1").class, "active");
});
