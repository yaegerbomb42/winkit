// BUILDER-71 tests: node --test tests/grandrestore.test.mjs
// Fixture mode only (synthetic home in temp); real ~/.winkit untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { runGrandDrill, buildFixtureHome, buildGrandEntries, parseArgs, FIXTURE_SECRET } from "../scripts/grandrestore.mjs";
import { backupCore } from "../scripts/corebackup.mjs";
import { createSnapshot } from "../scripts/update.mjs";
import { encodeBundle, importBundle } from "../scripts/encbundle.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const WS42 = fileURLToPath(new URL("../scripts/wsbackup.mjs", import.meta.url));

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit71-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  return port;
}
function ws42(args) {
  const r = spawnSync(process.execPath, [WS42, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `42 ${args[0]} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test("fixture grand drill end-to-end PASS: 16+46+42 -> bundle -> wipe -> import -> compose -> boot", async (t) => {
  const port = await freePort();
  const report = await runGrandDrill({ fixture: true, port, timeout: 15, passphrase: "fixture-grand-passphrase" });
  assert.equal(report.ok, true, `drill failed: ${JSON.stringify(report.steps, null, 2)}`);
  const byId = Object.fromEntries(report.steps.map((s) => [s.id, s]));
  for (const id of ["fixture-build", "home-exists", "backup46", "snap16", "backup42", "encrypt", "fixture-secret", "wipe", "negative-control", "import", "verify-store", "restore16", "overlay46", "restore42", "workspace-spot", "sessions-preserved", "boot-ping", "pair-runs", "shutdown", "original-unchanged", "cleanup"]) {
    assert.equal(byId[id]?.result, "PASS", `step ${id}: ${JSON.stringify(byId[id])}`);
  }
  assert.match(byId["fixture-secret"].detail, /excluded-secret/);
  assert.match(byId["negative-control"].detail, /refused/);
  assert.deepEqual(report.runs, { expected: 1, actual: 1 });
  assert.equal(report.counts.sourceSessions, 1);
  assert.equal(report.counts.restoredSessions, 1);
  assert.equal(report.counts.workspaceSpot.ws, "ws1");
  assert.equal(report.counts.workspaceSpot.rel, "data/big.txt"); // largest ws1 file
  const ws = Object.fromEntries(report.counts.workspaces.map((w) => [w.id, w]));
  assert.equal(ws.ws1.files, 2);
  assert.equal(ws.ws1.secretsSkipped, 2);
  assert.equal(ws.ws2.files, 0, "empty workspace noted, not failed");
  assert.equal(report.cleanup.removed, true);
  assert.ok(!fs.existsSync(report.tempRoot));
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("fixture-grand-passphrase"));
  assert.ok(!serialized.includes(FIXTURE_SECRET), "fixture secret sentinel must never be reported");
});

test("bundle layout: both restore paths present (16∩46 overlap intentional, 42 merged blobs)", (t) => {
  const root = tmpRoot(t);
  const home = buildFixtureHome(root);
  const dest46 = path.join(root, "d46");
  backupCore(home, dest46, { now: "2026-12-15T00:00:00.000Z" });
  const snap = createSnapshot(home, path.join(root, "snap-parent"), {});
  const wsDest = path.join(root, "ws42");
  ws42(["backup", "--workspace", "ws1", "--home", home, "--dest", wsDest, "--json"]);
  ws42(["backup", "--workspace", "ws2", "--home", home, "--dest", wsDest, "--json"]);

  const { entries, manifestName } = buildGrandEntries({ dest46, snapDir: snap.snapshotDir, wsDest, wsIds: ["ws1", "ws2"] });
  const paths = entries.map((e) => e.path);
  // 16 path present:
  assert.ok(paths.includes("snap16/manifest.json"));
  assert.ok(paths.includes("snap16/files/sessions.json"));
  assert.ok(paths.includes("snap16/files/runs/r1.ndjson"));
  // 46 path present:
  assert.ok(paths.includes(`manifests/${manifestName}/manifest.json`));
  assert.ok(paths.some((p) => p.startsWith("_blobs/")));
  // 42 path present:
  assert.ok(paths.includes("ws1/manifest.json"));
  assert.ok(paths.some((p) => p.startsWith("ws1/manifests/")));
  assert.ok(paths.includes("ws2/manifest.json"));
  // Overlap: sessions content exists under BOTH restore paths (snap16/files + a _blobs entry)
  const sessBlob = `_blobs/${""}`;
  void sessBlob;
  const snapSess = entries.find((e) => e.path === "snap16/files/sessions.json");
  const blobTwin = entries.find((e) => e.path.startsWith("_blobs/") && e.plaintext.equals(snapSess.plaintext));
  assert.ok(blobTwin, "sessions plaintext must exist in both snap16/files and _blobs (intentional overlap)");
  // Secret sentinel nowhere in entries
  for (const e of entries) assert.ok(!e.plaintext.includes(Buffer.from(FIXTURE_SECRET)), `secret leaked in entry ${e.path}`);
  assert.deepEqual(paths, [...paths].sort());
});

test("wrong-passphrase wipe-safety (unit): import refusal leaves dest untouched", (t) => {
  const root = tmpRoot(t);
  const bundle = encodeBundle({ entries: [{ path: "_blobs/x", plaintext: Buffer.from("secret-ish-bytes") }], passphrase: "right-passphrase-71" });
  const bundlePath = path.join(root, "b.wkenc");
  fs.writeFileSync(bundlePath, bundle, { mode: 0o600 });
  const out = path.join(root, "out");
  let err = null;
  try { importBundle(bundlePath, out, "wrong-passphrase-71"); } catch (e) { err = e; }
  assert.ok(err && /decryption failed/.test(err.message), `expected auth refusal, got: ${err}`);
  assert.equal(err.kind, "auth");
  assert.ok(!fs.existsSync(out), "nonexistent dest stays nonexistent after refused import");
  const out2 = path.join(root, "out2");
  fs.mkdirSync(out2);
  assert.throws(() => importBundle(bundlePath, out2, "wrong-passphrase-71"), /decryption failed/);
  assert.deepEqual(fs.readdirSync(out2), [], "empty dest stays empty after refused import");
});

test("parseArgs: fixture flag, argv passphrase refusal, port validation", () => {
  assert.equal(parseArgs([]).fixture, false);
  assert.equal(parseArgs(["--fixture"]).fixture, true);
  assert.equal(parseArgs(["drill"]).command, undefined); // drill subcommand consumed, no command field
  assert.throws(() => parseArgs(["--passphrase", "x"]), /refused/);
  assert.throws(() => parseArgs(["--passphrase=x"]), /refused/);
  assert.throws(() => parseArgs(["--port", "0"]), /--port/);
  assert.throws(() => parseArgs(["boguscmd"]), /unknown command/);
});
