// 32-restore tests — node:test, temp dirs, REAL round-trip through 25-dormancy:
// fixture home --(25 plan)--> plan.json --(25 apply)--> archive --(32 verify/restore)--> tree.
// Tamper / path-traversal / non-empty-target / extra-file cases each work on their own
// COPY of the archive so the pristine round-trip stays intact. Nothing deletes originals.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const RESTORE = path.join(HERE, "..", "scripts", "restore.mjs");
const DORMANCY = path.join(HERE, "..", "scripts", "dormancy.mjs");
const DAY = 86_400_000;
let base, home, archiveDir, originalHashes;
const S = {};

const run = (script, args) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
};
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
function setAge(p, ageDays) {
  const t = new Date(Date.now() - ageDays * DAY);
  if (fs.lstatSync(p).isSymbolicLink()) fs.lutimesSync(p, t, t);
  else fs.utimesSync(p, t, t);
}
function ageTree(root, ageDays) {
  const entries = [];
  const rec = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const c = path.join(p, e.name); if (e.isDirectory() && !e.isSymbolicLink()) rec(c); entries.push(c); } };
  rec(root);
  for (const p of entries) setAge(p, ageDays);
  setAge(root, ageDays);
}
function write(p, content, ageDays) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (ageDays !== undefined) setAge(p, ageDays);
}
/** rel(posix) -> sha256 for every regular file under root (symlink-safe listing). */
function treeHashes(root) {
  const out = {};
  const rec = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const c = path.join(abs, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      const st = fs.lstatSync(c);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) rec(c, r);
      else if (st.isFile()) out[r] = sha(c);
    }
  };
  rec(root, "");
  return out;
}
function freshArchiveCopy(name) {
  const dest = path.join(base, name);
  fs.cpSync(archiveDir, dest, { recursive: true });
  return dest;
}

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-restore-test-"));
  home = path.join(base, "home");
  // dormant workspace (40d) — the 25 plan/apply subject
  write(path.join(home, "workspaces", "oldws", "a.txt"), "alpha\n", 40);
  write(path.join(home, "workspaces", "oldws", "sub", "b.bin"), Buffer.alloc(3000, 3), 40);
  write(path.join(home, "workspaces", "oldws", "sub", "deep", "c.txt"), "deep content\n", 40);
  write(path.join(home, "runs", "oldws", "run-1.ndjson"), "{}\n", 40);
  ageTree(path.join(home, "workspaces", "oldws"), 40);
  ageTree(path.join(home, "runs", "oldws"), 40);
  // protected default (ancient) — must never enter the plan
  write(path.join(home, "workspaces", "default", "keep.txt"), "keep me\n", 120);
  ageTree(path.join(home, "workspaces", "default"), 120);

  originalHashes = treeHashes(path.join(home, "workspaces", "oldws"));

  const plan = run(DORMANCY, ["plan", "--home", home, "--out", path.join(base, "plan.json")]);
  assert.equal(plan.status, 0, plan.out + plan.err);
  const applied = run(DORMANCY, ["apply", "--home", home, "--plan", path.join(base, "plan.json")]);
  assert.equal(applied.status, 0, applied.out + applied.err);
  const names = fs.readdirSync(path.join(home, "archive"));
  archiveDir = path.join(home, "archive", names.find((n) => n.startsWith("oldws-")));
  assert.ok(fs.existsSync(path.join(archiveDir, "ARCHIVE-MANIFEST.json")), `archive at ${archiveDir}`);
  S.archiveCopy = (n) => freshArchiveCopy(n);
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test("round-trip: 25 archive verifies and restores byte-identical to the original tree", () => {
  const v = run(RESTORE, ["verify", "--archive", archiveDir]);
  assert.equal(v.status, 0, v.out + v.err);
  assert.match(v.out, /verify PASS — 3 file\(s\)/);

  const target = path.join(base, "restored");
  const r = run(RESTORE, ["restore", "--archive", archiveDir, "--to", target]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /restore PASS — 3\/3 files/);
  assert.deepEqual(treeHashes(target), originalHashes);
  assert.ok(!fs.existsSync(path.join(target, "ARCHIVE-MANIFEST.json")), "manifest is archive metadata, not restored data");
  // original workspace untouched by the whole cycle
  assert.deepEqual(treeHashes(path.join(home, "workspaces", "oldws")), originalHashes);
});

test("tampered archive file: verify fails naming it, restore refuses and copies nothing", () => {
  const arch = S.archiveCopy("arch-tampered");
  fs.appendFileSync(path.join(arch, "a.txt"), "X"); // size + hash both break
  const v = run(RESTORE, ["verify", "--archive", arch]);
  assert.equal(v.status, 1);
  assert.match(v.out, /MISMATCH\s+a\.txt/);
  assert.match(v.out, /verify FAIL/);

  const target = path.join(base, "restored-tampered");
  const r = run(RESTORE, ["restore", "--archive", arch, "--to", target]);
  assert.equal(r.status, 1);
  assert.match(r.out, /REFUSED/);
  assert.match(r.out, /a\.txt/);
  assert.ok(!fs.existsSync(target), "restore must copy NOTHING when pre-verification fails (target not even created)");
});

test("missing archived file: verify fails naming it as MISSING", () => {
  const arch = S.archiveCopy("arch-missing");
  fs.rmSync(path.join(arch, "sub", "deep", "c.txt"));
  const v = run(RESTORE, ["verify", "--archive", arch]);
  assert.equal(v.status, 1);
  assert.match(v.out, /MISSING\s+sub\/deep\/c\.txt/);
});

test("manifest path traversal (../evil.txt) is refused by both verify and restore", () => {
  const arch = S.archiveCopy("arch-evil");
  const mp = path.join(arch, "ARCHIVE-MANIFEST.json");
  const m = JSON.parse(fs.readFileSync(mp, "utf8"));
  m.files.push({ rel: "../evil.txt", size: 1, sha256: "0".repeat(64), status: "OK" });
  fs.writeFileSync(mp, JSON.stringify(m, null, 2));

  const v = run(RESTORE, ["verify", "--archive", arch]);
  assert.equal(v.status, 1);
  assert.match(v.out, /UNSAFE\s+\.\.\/evil\.txt/);

  const target = path.join(base, "restored-evil");
  const r = run(RESTORE, ["restore", "--archive", arch, "--to", target]);
  assert.equal(r.status, 1);
  assert.match(r.out, /REFUSED/);
  assert.ok(!fs.existsSync(target));
  assert.ok(!fs.existsSync(path.join(base, "evil.txt")), "traversal target must never be written");
});

test("non-empty target is refused (even with --force-empty-check); empty existing target works", () => {
  const target = path.join(base, "occupied");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "keep.txt"), "precious\n");

  const r = run(RESTORE, ["restore", "--archive", archiveDir, "--to", target]);
  assert.equal(r.status, 1);
  assert.match(r.out, /non-empty/);
  assert.equal(fs.readFileSync(path.join(target, "keep.txt"), "utf8"), "precious\n");
  assert.deepEqual(fs.readdirSync(target), ["keep.txt"], "nothing added to a refused target");

  const r2 = run(RESTORE, ["restore", "--archive", archiveDir, "--to", target, "--force-empty-check"]);
  assert.equal(r2.status, 1, "--force-empty-check asserts emptiness; it never authorizes overwriting");
  assert.match(r2.out, /non-empty/);

  const empty = path.join(base, "precreated-empty");
  fs.mkdirSync(empty, { recursive: true });
  const r3 = run(RESTORE, ["restore", "--archive", archiveDir, "--to", empty]);
  assert.equal(r3.status, 0, r3.out + r3.err);
  assert.deepEqual(treeHashes(empty), originalHashes);
});

test("extra file in archive: verify warns (exit 0) and restore ignores it", () => {
  const arch = S.archiveCopy("arch-extra");
  fs.writeFileSync(path.join(arch, "stray.txt"), "not in manifest\n");
  const v = run(RESTORE, ["verify", "--archive", arch]);
  assert.equal(v.status, 0, v.out + v.err);
  assert.match(v.out, /WARN\s+stray\.txt/);
  assert.match(v.out, /verify PASS/);

  const target = path.join(base, "restored-extra");
  const r = run(RESTORE, ["restore", "--archive", arch, "--to", target]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.ok(!fs.existsSync(path.join(target, "stray.txt")), "unlisted archive files are never restored");
  assert.deepEqual(treeHashes(target), originalHashes);
});
