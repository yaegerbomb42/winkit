// BUILDER-65 tests: node --test tests/bundledrill.test.mjs
// Small fixture home; runs the full chain (46+16 -> bundle -> wipe ->
// negative control -> import -> compose -> boot) on an ephemeral port.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { runBundleDrill, buildBundleEntries, parseArgs } from "../scripts/bundledrill.mjs";
import { backupCore } from "../scripts/corebackup.mjs";
import { createSnapshot } from "../scripts/update.mjs";

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit65-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(root, rel, content) {
  const p = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}
function makeFixtureHome(t) {
  const root = tmpRoot(t);
  const home = path.join(root, ".winkit");
  write(home, "sessions.json", JSON.stringify({ "fixture-digest": { scope: "workspace", createdAt: 1, expiresAt: 9999999999999 } }));
  write(home, "runs/r1.ndjson", '{"seq":1,"type":"winkit"}\n{"seq":2}\n');
  write(home, "runs/r1.meta.json", JSON.stringify({ runId: "r1", status: "completed", workspaceId: "default", startedAt: new Date().toISOString(), endedAt: new Date().toISOString() }));
  write(home, "checkpoints/abc123.git/objects/ab/cdef0123", "checkpoint-payload-fixture\n");
  write(home, "checkpoints/abc123.git/config", "[core]\n");
  write(home, "workspaces/ws1.home/.claude/projects/proj/sess1.jsonl", '{"type":"user"}\n');
  write(home, "workspaces/ws1.home/.config/chromium/Default/Preferences", '{"profile":"fixture"}\n');
  write(home, "token", "fixture-token-sentinel\n");
  return { root, home };
}
async function freePort() {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}

test("full chain on fixture home: backup+snapshot -> bundle -> wipe -> negative control -> import -> compose -> boot+pair+runs", async (t) => {
  const { home } = makeFixtureHome(t);
  const port = await freePort();
  const report = await runBundleDrill({ home, port, timeout: 15, passphrase: "fixture-drill-passphrase-not-real" });
  assert.equal(report.ok, true, `drill failed: ${JSON.stringify(report.steps, null, 2)}`);
  const byId = Object.fromEntries(report.steps.map((s) => [s.id, s]));
  for (const id of ["backup46", "snap16", "encrypt", "wipe", "negative-control", "import", "verify-store", "restore16", "overlay46", "sample-hashes", "boot-ping", "pair-runs", "shutdown", "original-unchanged", "cleanup"]) {
    assert.equal(byId[id]?.result, "PASS", `step ${id}: ${JSON.stringify(byId[id])}`);
  }
  assert.match(byId["negative-control"].detail, /refused/);
  assert.match(byId["wipe"].detail, /asserted gone|gone/);
  assert.deepEqual(report.runs, { expected: 1, actual: 1 });
  assert.ok(report.counts.bundle.entries >= 5);
  assert.equal(report.passphraseSource, "caller-supplied (test)");
  // No passphrase or pairing code anywhere in the report.
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("fixture-drill-passphrase-not-real"));
  assert.ok(!/#pair=[A-Za-z0-9_-]{16,}/.test(serialized));
  // Temp cleaned up.
  assert.equal(report.cleanup.removed, true);
  assert.ok(!fs.existsSync(report.tempRoot));
  // Fixture source home untouched in its critical file.
  assert.ok(fs.existsSync(path.join(home, "sessions.json")));
});

test("buildBundleEntries: 58 layout for 46 side, snap16/ tree for 16 side, sorted", (t) => {
  const { root, home } = makeFixtureHome(t);
  const destA = path.join(root, "destA");
  backupCore(home, destA, { now: "2026-12-15T00:00:00.000Z" });
  const snap = createSnapshot(home, path.join(root, "snap-parent"), {});
  const { entries, manifestName } = buildBundleEntries(destA, snap.snapshotDir);
  const paths = entries.map((e) => e.path);
  assert.ok(paths.includes("snap16/manifest.json"));
  assert.ok(paths.includes("snap16/files/sessions.json"));
  assert.ok(paths.includes(`manifests/${manifestName}/manifest.json`));
  assert.ok(paths.some((p) => p.startsWith("_blobs/")));
  assert.deepEqual(paths, [...paths].sort());
  assert.ok(entries.every((e) => Buffer.isBuffer(e.plaintext)));
});

test("parseArgs: defaults, and --passphrase in argv refused", () => {
  const d = parseArgs([]);
  assert.equal(d.port, 17895);
  assert.ok(d.home.endsWith(".winkit"));
  assert.throws(() => parseArgs(["--passphrase", "x"]), /refused/);
  assert.throws(() => parseArgs(["--passphrase=x"]), /refused/);
  assert.throws(() => parseArgs(["--port", "0"]), /--port/);
  assert.equal(parseArgs(["--json", "--port", "17999"]).port, 17999);
});
