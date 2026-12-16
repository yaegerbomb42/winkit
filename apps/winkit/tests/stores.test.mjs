// 60-stores tests — node:test, temp fixture home planting every store kind.
// Asserts detection/classification/counts, credential-flag propagation
// (46 manifest field + path heuristics), duplicate-waste math on a shared sha,
// .wkenc header-only parsing, ABSENT reporting, and the fail-on-risk exit path.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "stores.mjs");
const NOW = "2026-06-15T12:00:00.000Z";
const daysAgo = (n) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
let base, home, wsDest, coreDest, extraRoot;
const S = {};

const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
};
const shaOf = (data) => crypto.createHash("sha256").update(data).digest("hex");
function putBlob(dest, content) {
  const h = shaOf(content);
  const p = path.join(dest, "_blobs", h);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (!fs.existsSync(p)) fs.writeFileSync(p, content);
  return { sha256: h, size: Buffer.byteLength(content) };
}
function writeJson(p, obj) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj, null, 2)); }

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-stores-test-"));
  home = path.join(base, "home");
  wsDest = path.join(base, "wsdest");
  coreDest = path.join(base, "coredest");
  extraRoot = path.join(base, "extra");

  // state home: a workspace + credential-named files (evidence by filename)
  fs.mkdirSync(path.join(home, "workspaces", "ws1"), { recursive: true });
  fs.writeFileSync(path.join(home, "workspaces", "ws1", "a.txt"), "hello\n");
  fs.writeFileSync(path.join(home, "vault.enc"), "not really encrypted (fixture)\n");
  fs.writeFileSync(path.join(home, "token"), "tok\n");

  // home16 snapshot: 2d old, credential-bearing via manifest file paths (auth.secret)
  const snapDir = path.join(home, "snapshots", "20260613T000000Z-abc1234");
  fs.mkdirSync(path.join(snapDir, "files"), { recursive: true });
  fs.writeFileSync(path.join(snapDir, "files", "auth.secret"), "s3cr3t\n");
  writeJson(path.join(snapDir, "manifest.json"), {
    version: 1, kind: "winkit-update-snapshot", createdAt: daysAgo(2),
    files: [{ path: "auth.secret", bytes: 7, sha256: shaOf("s3cr3t\n") }, { path: "state.json", bytes: 2, sha256: shaOf("{}\n") }],
  });

  // arch25 archive: 40d old (stale), not credential-bearing
  const archDir = path.join(home, "archive", "ws-old-20260506");
  fs.mkdirSync(archDir, { recursive: true });
  fs.writeFileSync(path.join(archDir, "data.txt"), "archived\n");
  writeJson(path.join(archDir, "ARCHIVE-MANIFEST.json"), {
    tool: "25-dormancy", version: 1, workspaceId: "ws-old", appliedAt: daysAgo(40),
    files: [{ rel: "data.txt", size: 9, sha256: shaOf("archived\n") }],
  });

  // ws42 dest: shared blob + unique blob; one manifest 1d old (not stale)
  S.shared = putBlob(wsDest, "SHARED-CONTENT-42");
  const uniqueA = putBlob(wsDest, "unique-a-content");
  writeJson(path.join(wsDest, "wsA", "manifests", "m1.json"), {
    tool: "42-wsbackup", version: 1, workspace: "wsA", takenAt: daysAgo(1),
    files: [{ rel: "a.txt", size: uniqueA.size, sha256: uniqueA.sha256 }, { rel: "shared.txt", size: S.shared.size, sha256: S.shared.sha256 }],
  });

  // core46 dest: SAME shared blob content (duplicate waste), credentialBearing via manifest field
  const sharedCore = putBlob(coreDest, "SHARED-CONTENT-42");
  assert.equal(sharedCore.sha256, S.shared.sha256);
  const credBlob = putBlob(coreDest, "credential-ish");
  const coreDir = path.join(coreDest, "20260614T000000Z");
  writeJson(path.join(coreDir, "manifest.json"), {
    takenAt: daysAgo(1), credentialBearing: ["auth.json"],
    files: [{ path: "shared.txt", bytes: S.shared.size, sha256: S.shared.sha256 }, { path: "auth.json", bytes: credBlob.size, sha256: credBlob.sha256 }],
  });
  fs.chmodSync(coreDest, 0o755); // permissions note should flag group/world access

  // fake .wkenc: real header line (58 format) + garbage body (never decrypted)
  const wkDir = path.join(base, "bundles");
  fs.mkdirSync(wkDir, { recursive: true });
  const header = { v: 1, kdf: "scrypt", N: 16384, r: 8, p: 1, saltB64: Buffer.alloc(16, 3).toString("base64"), createdAt: daysAgo(3), tool: "sprint/58" };
  fs.writeFileSync(path.join(wkDir, "bundle.wkenc"), JSON.stringify(header) + "\n" + "GARBAGE-NOT-CIPHERTEXT".repeat(20));

  // plain backups under extra root: a winkit* tar + a winkit* dir
  fs.mkdirSync(extraRoot, { recursive: true });
  fs.writeFileSync(path.join(extraRoot, "winkit-backup-2026.tar.gz"), Buffer.alloc(5000, 9));
  fs.mkdirSync(path.join(extraRoot, "winkit-old", "inner"), { recursive: true });
  fs.writeFileSync(path.join(extraRoot, "winkit-old", "inner", "f.txt"), "old plain\n");
  fs.writeFileSync(path.join(extraRoot, "unrelated.txt"), "ignore me\n");

  S.allArgs = ["--home", home, "--now", NOW, "--dest", wsDest, "--dest", coreDest, "--extra-root", wkDir, "--extra-root", extraRoot];
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

function inventory(args) {
  const r = run([...args, "--json"]);
  assert.equal(r.status, 0, r.out + r.err);
  return JSON.parse(r.out);
}

test("detects and classifies every planted store kind with counts", () => {
  const inv = inventory(S.allArgs);
  const byKind = (k) => inv.stores.filter((s) => s.kind === k);

  const home16 = byKind("home16");
  assert.equal(home16.length, 1);
  assert.equal(home16[0].manifestCount, 1);
  assert.equal(home16[0].credentialBearing, true); // auth.secret path heuristic

  const arch = byKind("arch25");
  assert.equal(arch.length, 1);
  assert.equal(arch[0].manifestCount, 1);
  assert.equal(arch[0].credentialBearing, false);
  assert.equal(arch[0].stale, true); // 40d newest manifest

  const ws = byKind("ws42");
  assert.equal(ws.length, 1);
  assert.equal(ws[0].manifestCount, 1);
  assert.equal(ws[0].blobs, 2);
  assert.equal(ws[0].credentialBearing, false);

  const core = byKind("core46");
  assert.equal(core.length, 1);
  assert.equal(core[0].credentialBearing, true);
  assert.ok(core[0].credentialEvidence.some((e) => e.includes("auth.json")));
  assert.equal(core[0].accessible, true); // chmod 0755 in fixture

  const wk = byKind("wkenc");
  assert.equal(wk.length, 1);
  assert.equal(wk[0].encryption, "encrypted-bundle");
  assert.equal(wk[0].detail.header.tool, "sprint/58");
  assert.equal(wk[0].detail.header.kdf, "scrypt");
  assert.equal(wk[0].newestManifestAt, daysAgo(3));

  const plain = byKind("plain-backup");
  assert.equal(plain.length, 2); // tar + winkit-old dir; unrelated.txt ignored

  const sh = byKind("state-home");
  assert.equal(sh.length, 1);
  assert.equal(sh[0].credentialBearing, true);
  assert.ok(sh[0].credentialEvidence.some((e) => e.includes("vault.enc")));
  assert.ok(sh[0].detail.subdirs.some((d) => d.name === "workspaces"));
});

test("rollup: risk list, stale list, duplicate-blob waste math", () => {
  const inv = inventory(S.allArgs);
  const R = inv.rollup;
  const riskPaths = R.unencryptedCredentialBearing.map((r) => r.path);
  assert.ok(riskPaths.includes(path.join(home, "snapshots")), "home16 credential store is at risk");
  assert.ok(riskPaths.includes(coreDest), "core46 credential store is at risk");
  assert.ok(!riskPaths.includes(home), "live state home is reported separately, not in risk list");
  assert.ok(!R.unencryptedCredentialBearing.some((r) => r.kind === "wkenc"), "encrypted bundle is not a plaintext risk");

  assert.ok(R.staleStores.some((s) => s.kind === "arch25"));

  // shared sha in ws42 + core46 manifests: waste = size * (2-1)
  assert.equal(R.duplicateBlobWasteBytes, S.shared.size);
  const dup = R.duplicateBlobs.find((d) => d.sha256 === S.shared.sha256);
  assert.ok(dup && dup.stores.length === 2);

  assert.ok(R.totalBackupBytes > S.shared.size + 5000, `backup bytes=${R.totalBackupBytes}`);
});

test("absent kinds are reported ABSENT when not planted/searched", () => {
  const inv = inventory(["--home", home, "--now", NOW]);
  const absentKinds = inv.absentKinds.map((a) => a.kind);
  for (const k of ["ws42", "core46", "wkenc", "plain-backup"]) assert.ok(absentKinds.includes(k), `${k} ABSENT expected: ${absentKinds}`);
  assert.ok(!absentKinds.includes("home16") && !absentKinds.includes("arch25"));
});

test("--fail-on-unencrypted-credentialed exits 1 only when risk list non-empty", () => {
  const risky = run([...S.allArgs, "--fail-on-unencrypted-credentialed"]);
  assert.equal(risky.status, 1);
  assert.match(risky.err + risky.out, /FAIL/);

  const cleanHome = path.join(base, "clean-home");
  fs.mkdirSync(cleanHome, { recursive: true });
  const clean = run(["--home", cleanHome, "--now", NOW, "--fail-on-unencrypted-credentialed"]);
  assert.equal(clean.status, 0, clean.out + clean.err);
});

test("--out-md writes a markdown report mirroring the inventory", () => {
  const out = path.join(base, "report.md");
  const r = run([...S.allArgs, "--out-md", out]);
  assert.equal(r.status, 0, r.out + r.err);
  const md = fs.readFileSync(out, "utf8");
  assert.match(md, /home16/);
  assert.match(md, /Unencrypted credential-bearing/);
  assert.match(md, /wkenc/);
});
