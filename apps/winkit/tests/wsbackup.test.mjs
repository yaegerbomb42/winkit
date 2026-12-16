// 42-wsbackup tests — node:test, temp home+dest, black-box CLI runs.
// Sequence: backup v1 (3 files) -> modify 1, add 1, delete 1 -> backup v2
// (exactly 2 new blobs, 1 reused, deleted=[c.txt]) -> tamper blob -> restore
// refuses naming it -> restore v1 byte-identical -> secret never stored ->
// gc dry-run lists an orphan, --apply removes only it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "wsbackup.mjs");
let base, home, dest, wsDir;
const S = {};

const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
};
const shaOf = (data) => crypto.createHash("sha256").update(data).digest("hex");
const shaFile = (p) => shaOf(fs.readFileSync(p));
function treeHashes(root) {
  const out = {};
  const rec = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const c = path.join(abs, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      const st = fs.lstatSync(c);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) rec(c, r);
      else if (st.isFile()) out[r] = shaFile(c);
    }
  };
  rec(root, "");
  return out;
}
const blobPath = (sha) => path.join(dest, "_blobs", sha);
const blobCount = () => fs.readdirSync(path.join(dest, "_blobs")).filter((n) => /^[0-9a-f]{64}$/.test(n)).length;
function manifests() {
  const dir = path.join(dest, "ws1", "manifests");
  return fs.readdirSync(dir).filter((n) => n.endsWith(".json"))
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")))
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
}

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-wsbackup-test-"));
  home = path.join(base, "home");
  dest = path.join(base, "dest");
  wsDir = path.join(home, "workspaces", "ws1");
  fs.mkdirSync(path.join(wsDir, "sub"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "a.txt"), "one\n");
  fs.writeFileSync(path.join(wsDir, "sub", "b.txt"), "two\n");
  fs.writeFileSync(path.join(wsDir, "c.txt"), "three\n");
  fs.writeFileSync(path.join(wsDir, ".env.local"), "SECRET=hunter2\n");
  fs.writeFileSync(path.join(wsDir, "app.log"), "log line\n");
  fs.writeFileSync(path.join(wsDir, "node_modules", "pkg", "index.js"), "dep\n");
  S.v1Hashes = { "a.txt": shaOf("one\n"), "sub/b.txt": shaOf("two\n"), "c.txt": shaOf("three\n") };
  S.secretSha = shaOf("SECRET=hunter2\n");
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test("backup v1: 3 files, 3 new blobs, secret+node_modules+log excluded by rule", () => {
  const r = run(["backup", "--workspace", "ws1", "--home", home, "--dest", dest]);
  assert.equal(r.status, 0, r.out + r.err);
  const [m1] = manifests();
  assert.equal(m1.totals.files, 3);
  assert.equal(m1.totals.newBlobs, 3);
  assert.equal(m1.totals.reusedBlobs, 0);
  assert.deepEqual(m1.totals.deletedSinceLast, 0);
  assert.equal(blobCount(), 3);

  const secretSkip = m1.skipped.find((s) => s.rel === ".env.local");
  assert.ok(secretSkip && secretSkip.category === "excluded-secret", JSON.stringify(m1.skipped));
  assert.ok(m1.skipped.some((s) => s.rel === "node_modules" && s.rule.startsWith("builtin:")));
  assert.ok(m1.skipped.some((s) => s.rel === "app.log" && s.category === "excluded"));
  assert.ok(!m1.files.some((f) => f.rel === ".env.local"), "secret must not be in manifest files");
  assert.ok(!fs.existsSync(blobPath(S.secretSha)), "secret content must never enter the blob store");
  S.m1 = m1;
});

test("backup v2: exactly 2 new blobs (changed+added), 1 reused, deleted=[c.txt]", () => {
  fs.writeFileSync(path.join(wsDir, "a.txt"), "one-changed\n");
  fs.writeFileSync(path.join(wsDir, "d.txt"), "four\n");
  fs.rmSync(path.join(wsDir, "c.txt"));

  const r = run(["backup", "--workspace", "ws1", "--home", home, "--dest", dest]);
  assert.equal(r.status, 0, r.out + r.err);
  const ms = manifests();
  assert.equal(ms.length, 2);
  const m2 = ms[1];
  S.m2 = m2;
  assert.equal(m2.totals.newBlobs, 2); // changed a.txt + added d.txt
  assert.equal(m2.totals.reusedBlobs, 1); // sub/b.txt unchanged
  assert.deepEqual(m2.deletedSinceLast, ["c.txt"]);
  assert.equal(m2.totals.deletedSinceLast, 1);
  assert.equal(m2.totals.files, 3); // a.txt, d.txt, sub/b.txt
  assert.equal(blobCount(), 5); // 3 (v1) + 2 new; c.txt blob retained (v1 still references it)

  // latest-pointer manifest.json mirrors v2
  const latest = JSON.parse(fs.readFileSync(path.join(dest, "ws1", "manifest.json"), "utf8"));
  assert.equal(latest.takenAt, m2.takenAt);
});

test("tampered blob: restore refuses naming the file and copies nothing; repair then works", () => {
  const bSha = S.m2.files.find((f) => f.rel === "sub/b.txt").sha256;
  fs.appendFileSync(blobPath(bSha), "X");

  const target = path.join(base, "stage-tampered");
  const r = run(["restore", "--dest", dest, "--workspace", "ws1", "--to", target]);
  assert.equal(r.status, 1);
  assert.match(r.out, /REFUSED/);
  assert.match(r.out, /sub\/b\.txt/);
  assert.match(r.out, /MISMATCH/);
  assert.ok(!fs.existsSync(target), "nothing may be written when blob verification fails");

  const v = run(["verify", "--dest", dest]);
  assert.equal(v.status, 1);
  assert.match(v.out, /CORRUPT/);

  fs.writeFileSync(blobPath(bSha), "two\n"); // test-fixture repair of the tampered blob
  assert.equal(shaFile(blobPath(bSha)), bSha);
});

test("restore --at v1 is byte-identical to the original v1 tree", () => {
  const target = path.join(base, "stage-v1");
  const r = run(["restore", "--dest", dest, "--workspace", "ws1", "--to", target, "--at", S.m1.takenAt]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.deepEqual(treeHashes(target), S.v1Hashes);
  assert.ok(!fs.existsSync(path.join(target, ".env.local")), "secret was never backed up, so never restored");
});

test("gc: dry-run lists only the orphan, --apply removes only it (foreign file kept)", () => {
  const orphanSha = shaOf("orphan-content\n");
  fs.writeFileSync(blobPath(orphanSha), "orphan-content\n");
  fs.writeFileSync(path.join(dest, "_blobs", "README-foreign.txt"), "keep me\n");
  assert.equal(blobCount(), 6);

  const dry = run(["gc", "--dest", dest]);
  assert.equal(dry.status, 0, dry.out + dry.err);
  assert.match(dry.out, /DRY-RUN/);
  assert.match(dry.out, new RegExp(orphanSha));
  assert.ok(fs.existsSync(blobPath(orphanSha)), "dry-run must not delete");

  const applied = run(["gc", "--dest", dest, "--apply"]);
  assert.equal(applied.status, 0, applied.out + applied.err);
  assert.ok(!fs.existsSync(blobPath(orphanSha)), "orphan blob deleted by --apply");
  assert.ok(fs.existsSync(path.join(dest, "_blobs", "README-foreign.txt")), "foreign files are never gc'd");
  assert.equal(blobCount(), 5);

  const v = run(["verify", "--dest", dest]);
  assert.equal(v.status, 0, v.out + v.err);
  assert.match(v.out, /verify PASS/);
});

test("restore into a non-empty target is refused without touching it", () => {
  const target = path.join(base, "occupied");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "keep.txt"), "precious\n");
  const r = run(["restore", "--dest", dest, "--workspace", "ws1", "--to", target]);
  assert.equal(r.status, 1);
  assert.match(r.out, /non-empty/);
  assert.deepEqual(fs.readdirSync(target), ["keep.txt"]);
});
