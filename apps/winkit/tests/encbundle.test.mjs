// BUILDER-58 tests: node --test tests/encbundle.test.mjs
// Temp fixtures only; passphrase via env / 0600 file, never argv.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeBundle, decodeBundle, BundleError, sha256buf } from "../scripts/encbundle.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/encbundle.mjs", import.meta.url));
const PASS = "correct-horse-battery-staple-58-test-only";

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit58-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(args, envExtra = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd: path.dirname(SCRIPT),
    env: { ...process.env, WINKIT_BACKUP_PASSPHRASE: PASS, ...envExtra },
  });
}
function makeDest(t) {
  const root = tmpRoot(t);
  const dest = path.join(root, "dest");
  const blobsDir = path.join(dest, "_blobs");
  fs.mkdirSync(blobsDir, { recursive: true });
  const cred = Buffer.from("FAKE-CREDENTIAL-material::alpha-0123456789-zyxwvu");
  const bin = Buffer.from(Array.from({ length: 200 }, (_, i) => (i * 37 + 11) % 256));
  const text = Buffer.from("third blob plaintext distinctive zebra-9876\n");
  const plains = [cred, bin, text];
  const shaList = plains.map((p) => sha256buf(p));
  plains.forEach((p, i) => fs.writeFileSync(path.join(blobsDir, shaList[i]), p));
  const manDir = path.join(dest, "20261215T000000Z");
  fs.mkdirSync(manDir, { recursive: true });
  const manifest = {
    version: 1,
    kind: "winkit-core-backup",
    takenAt: "2026-12-15T00:00:00.000Z",
    files: shaList.map((s, i) => ({ rel: `f${i}.bin`, size: plains[i].length, sha256: s })),
  };
  fs.writeFileSync(path.join(manDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { root, dest, plains, shaList, manifestText: fs.readFileSync(path.join(manDir, "manifest.json")) };
}
function exportTo(t, fx) {
  const bundlePath = path.join(fx.root, "b.wkenc");
  const r = run(["export", "--dest", fx.dest, "--out", bundlePath]);
  assert.equal(r.status, 0, `export failed: ${r.stderr}`);
  return { bundlePath, bundle: fs.readFileSync(bundlePath), stdout: r.stdout };
}
function shaMap(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out[r] = sha256buf(fs.readFileSync(path.join(d, e.name)));
    }
  };
  walk(dir, "");
  return out;
}

test("encode/decode round-trip: sorted entries, header fields, plaintext equality", () => {
  const a = Buffer.from("alpha-plaintext-0123456789");
  const b = Buffer.from([0, 1, 2, 250, 251, 252]);
  const bundle = encodeBundle({
    entries: [
      { path: "manifests/x/manifest.json", plaintext: Buffer.from('{"k":1}') },
      { path: "_blobs/" + sha256buf(b), plaintext: b },
      { path: "_blobs/" + sha256buf(a), plaintext: a },
    ],
    passphrase: PASS,
    now: new Date("2026-12-15T00:00:00.000Z"),
  });
  const firstLine = bundle.subarray(0, bundle.indexOf(0x0a)).toString("utf8");
  const header = JSON.parse(firstLine);
  assert.equal(header.v, 1);
  assert.equal(header.kdf, "scrypt");
  assert.equal(header.tool, "sprint/58");
  assert.equal(Buffer.from(header.saltB64, "base64").length, 16);
  const decoded = decodeBundle(bundle, PASS);
  assert.deepEqual(decoded.entries.map((e) => e.path), [...decoded.entries.map((e) => e.path)].sort());
  assert.ok(decoded.entries.find((e) => e.path.endsWith(sha256buf(a))).plaintext.equals(a));
  assert.ok(decoded.entries.find((e) => e.path.endsWith(sha256buf(b))).plaintext.equals(b));
  assert.throws(() => decodeBundle(bundle, PASS + "-nope"), (e) => e instanceof BundleError && e.kind === "auth");
});

test("export + verify via CLI; bundle contains neither passphrase nor plaintext runs >8 bytes", (t) => {
  const fx = makeDest(t);
  const { bundle, stdout } = exportTo(t, fx);
  assert.match(stdout, /4 entries/); // 3 blobs + 1 manifest
  assert.ok(!bundle.includes(Buffer.from(PASS)), "passphrase must not appear in bundle");
  for (const plain of fx.plains) {
    assert.equal(bundle.indexOf(plain), -1, "full plaintext blob must not appear");
    for (let i = 0; i + 9 <= plain.length; i++) {
      assert.equal(bundle.indexOf(plain.subarray(i, i + 9)), -1, `9-byte plaintext run at offset ${i} leaked into bundle`);
    }
  }
  const v = run(["verify", "--bundle", path.join(fx.root, "b.wkenc")]);
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /verify: OK/);
  assert.match(v.stdout, /4 hash matches/);
  assert.ok(!v.stdout.includes(PASS));
});

test("export -> import round-trip is byte-identical (logical tree sha maps)", (t) => {
  const fx = makeDest(t);
  const { bundlePath } = exportTo(t, fx);
  const out = path.join(fx.root, "imported");
  const r = run(["import", "--bundle", bundlePath, "--to", out]);
  assert.equal(r.status, 0, r.stderr);
  const srcBlobs = {};
  for (const sha of fx.shaList) srcBlobs[`_blobs/${sha}`] = sha;
  const imported = shaMap(out);
  for (const sha of fx.shaList) assert.equal(imported[`_blobs/${sha}`], sha, `blob ${sha.slice(0, 8)} round-trip`);
  assert.equal(imported["manifests/20261215T000000Z/manifest.json"], sha256buf(fx.manifestText), "manifest round-trip");
  assert.deepEqual(Object.keys(imported).sort(), [...fx.shaList.map((s) => `_blobs/${s}`), "manifests/20261215T000000Z/manifest.json"].sort());
});

test("wrong passphrase: clean refusal, dest untouched (nonexistent stays nonexistent, empty stays empty)", (t) => {
  const fx = makeDest(t);
  const { bundlePath } = exportTo(t, fx);
  const outMissing = path.join(fx.root, "never-created");
  const r1 = run(["import", "--bundle", bundlePath, "--to", outMissing], { WINKIT_BACKUP_PASSPHRASE: "totally-wrong-passphrase" });
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /decryption failed \(wrong passphrase or corrupt bundle\)/);
  assert.ok(!fs.existsSync(outMissing));

  const outEmpty = path.join(fx.root, "empty-out");
  fs.mkdirSync(outEmpty);
  const r2 = run(["import", "--bundle", bundlePath, "--to", outEmpty], { WINKIT_BACKUP_PASSPHRASE: "totally-wrong-passphrase" });
  assert.equal(r2.status, 1);
  assert.deepEqual(fs.readdirSync(outEmpty), []);
});

test("flipped ciphertext byte: auth failure naming the entry, import refused", (t) => {
  const fx = makeDest(t);
  const { bundle } = exportTo(t, fx);
  // Locate first entry ciphertext: skip magic line + first entry header line.
  const nl1 = bundle.indexOf(0x0a);
  const nl2 = bundle.indexOf(0x0a, nl1 + 1);
  const firstHeader = JSON.parse(bundle.subarray(nl1 + 1, nl2).toString("utf8"));
  const corrupt = Buffer.from(bundle);
  corrupt[nl2 + 1 + 3] ^= 0xff;
  const badPath = path.join(fx.root, "corrupt.wkenc");
  fs.writeFileSync(badPath, corrupt);
  const v = run(["verify", "--bundle", badPath]);
  assert.equal(v.status, 1);
  assert.ok(v.stderr.includes(firstHeader.path), `error should name entry ${firstHeader.path}: ${v.stderr}`);
  assert.match(v.stderr, /decryption failed/);
  const out = path.join(fx.root, "corrupt-out");
  const im = run(["import", "--bundle", badPath, "--to", out]);
  assert.equal(im.status, 1);
  assert.ok(!fs.existsSync(out));
});

test("truncated bundle: clean error (exit 1, 'truncated', no stack trace)", (t) => {
  const fx = makeDest(t);
  const { bundle } = exportTo(t, fx);
  const truncPath = path.join(fx.root, "truncated.wkenc");
  fs.writeFileSync(truncPath, bundle.subarray(0, Math.floor(bundle.length / 2)));
  const r = run(["verify", "--bundle", truncPath]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /truncated/);
  assert.ok(!/^\s+at\s/m.test(r.stderr), `stderr must be a clean message, got:\n${r.stderr}`);
  assert.ok(!r.stderr.includes("node:"), "no node stack frames");
});

test("passphrase in argv is refused (--passphrase and --passphrase= forms)", (t) => {
  const fx = makeDest(t);
  for (const args of [
    ["export", "--dest", fx.dest, "--out", path.join(fx.root, "x.wkenc"), "--passphrase", "argv-secret"],
    ["verify", "--bundle", "whatever.wkenc", "--passphrase=argv-secret"],
  ]) {
    const r = run(args);
    assert.equal(r.status, 2, `argv passphrase should exit 2, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /refused/);
    assert.match(r.stderr, /ps/);
    assert.ok(!r.stderr.includes("argv-secret") || r.stderr.indexOf("argv-secret") === -1, "refusal must not echo the passphrase");
  }
});

test("passphrase-file: 0600 works; looser mode warns but proceeds", (t) => {
  const fx = makeDest(t);
  const passFile = path.join(fx.root, "pass.txt");
  fs.writeFileSync(passFile, PASS + "\n", { mode: 0o600 });
  fs.chmodSync(passFile, 0o600);
  const out1 = path.join(fx.root, "from-file.wkenc");
  const envNoPass = { ...process.env };
  delete envNoPass.WINKIT_BACKUP_PASSPHRASE;
  const ok = spawnSync(process.execPath, [SCRIPT, "export", "--dest", fx.dest, "--out", out1, "--passphrase-file", passFile], { encoding: "utf8", env: envNoPass });
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(!ok.stderr.includes("warning"), `0600 file should not warn: ${ok.stderr}`);

  fs.chmodSync(passFile, 0o644);
  const out2 = path.join(fx.root, "from-loose-file.wkenc");
  const loose = spawnSync(process.execPath, [SCRIPT, "export", "--dest", fx.dest, "--out", out2, "--passphrase-file", passFile], { encoding: "utf8", env: envNoPass });
  assert.equal(loose.status, 0, loose.stderr);
  assert.match(loose.stderr, /warning: passphrase file/);
  assert.match(loose.stderr, /looser than 0600/);
});

test("import refuses a non-empty destination and leaves its contents untouched", (t) => {
  const fx = makeDest(t);
  const { bundlePath } = exportTo(t, fx);
  const out = path.join(fx.root, "occupied");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "keep.txt"), "precious\n");
  const r = run(["import", "--bundle", bundlePath, "--to", out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not empty|refusing/);
  assert.equal(fs.readFileSync(path.join(out, "keep.txt"), "utf8"), "precious\n");
  assert.deepEqual(fs.readdirSync(out), ["keep.txt"]);
});

test("decodeBundle unit: truncated and tampered-header errors are BundleErrors, not crashes", () => {
  const bundle = encodeBundle({ entries: [{ path: "_blobs/x", plaintext: Buffer.from("hello-world-1234") }], passphrase: PASS });
  assert.throws(() => decodeBundle(bundle.subarray(0, bundle.length - 5), PASS), (e) => e instanceof BundleError && e.kind === "truncated");
  assert.throws(() => decodeBundle(Buffer.alloc(0), PASS), (e) => e instanceof BundleError && e.kind === "truncated");
  const badMagic = Buffer.from(bundle);
  badMagic[0] = 0x58; // 'X' — corrupts first JSON line
  assert.throws(() => decodeBundle(badMagic, PASS), (e) => e instanceof BundleError);
  assert.equal(crypto.createHash("sha256").update("x").digest("hex").length, 64);
});
