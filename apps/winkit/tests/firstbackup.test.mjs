// 64-firstbackup.test.mjs — ceremony tests over a temp-home fixture.
// Run: node --test tests/firstbackup.test.mjs  (from apps/winkit)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "scripts", "firstbackup.mjs");
const ENC58 = path.join(HERE, "..", "scripts", "encbundle.mjs");
const PASS = "fixture-passphrase-64";

function run(args, { pass = PASS } = {}) {
  const env = { ...process.env };
  if (pass === null) delete env.WINKIT_BACKUP_PASSPHRASE;
  else env.WINKIT_BACKUP_PASSPHRASE = pass;
  return spawnSync(process.execPath, args, { encoding: "utf8", env, maxBuffer: 32 * 1024 * 1024 });
}
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function makeHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-fb64-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const put = (rel, content) => {
    const p = path.join(home, ...rel.split("/"));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };
  put("sessions.json", JSON.stringify({ s: [{ digest: "x" }] }));
  put("scheduler.json", JSON.stringify({ schedules: [] }));
  put("token", "op-token-canary-64");
  put("auth.json", JSON.stringify({ users: [] }));
  put("vault.enc", "vault-bytes-".repeat(10));
  put("runs/run1.ndjson", '{"seq":1,"t":1}\n{"seq":2,"t":2}\n');
  put("workspaces/ws1/hello.txt", "hello world\n");
  put("workspaces/ws1/sub/code.mjs", "export const x = 1;\n");
  put("workspaces/ws1/.env", "SECRET=canary-64\n");
  put("workspaces/ws1/node_modules/pkg/index.js", "module.exports = 1;\n");
  put("workspaces/ws2/a.txt", "alpha\n");
  put("workspaces/ws1.home/.claude/projects/p.json", "{}");
  return { root, home, dest: path.join(home, "backups") };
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

test("plan without passphrase: encrypted step BLOCKED, zero writes", () => {
  const { home, dest } = makeHome();
  const before = treeHashes(home);
  const r = run([TOOL, "plan", "--home", home, "--json"], { pass: null });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.passphrase.set, false);
  const enc = plan.steps.find((s) => s.id === "encrypted-bundle");
  assert.equal(enc.status, "BLOCKED");
  assert.match(enc.note, /export WINKIT_BACKUP_PASSPHRASE/);
  assert.deepEqual(plan.workspaces.map((w) => w.id), ["ws1", "ws2"]);
  assert.deepEqual(plan.vmHomesSkipped.map((v) => v.id), ["ws1.home"]);
  assert.equal(fs.existsSync(dest), false, "plan must not create the dest dir");
  assert.deepEqual(treeHashes(home), before, "plan must not modify the home (read-only)");
  // human plan also shows BLOCKED and never the passphrase value (unset here)
  const human = run([TOOL, "plan", "--home", home], { pass: null });
  assert.match(human.stdout, /BLOCKED: encrypted-bundle/);
});

test("apply full ceremony: stores created, bundle imports back with matching hashes", () => {
  const { root, home, dest } = makeHome();
  const r = run([TOOL, "apply", "--home", home, "--json"]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const res = JSON.parse(r.stdout);
  assert.equal(res.ok, true);
  // step 1: state snapshot under backups/state-snapshots
  assert.ok(fs.existsSync(path.join(res.snapshotDir, "manifest.json")), "snapshot manifest");
  assert.ok(fs.existsSync(path.join(res.snapshotDir, "files", "sessions.json")), "snapshot payload");
  // step 2: core store
  assert.ok(fs.existsSync(path.join(dest, "core", "_blobs")), "core blobs");
  const coreMans = fs.readdirSync(path.join(dest, "core")).filter((n) => n !== "_blobs");
  assert.ok(coreMans.length >= 1, "core manifest dir");
  // step 3: workspace stores (secrets excluded by 42: no .env blob content path check via manifest)
  for (const ws of ["ws1", "ws2"]) assert.ok(fs.existsSync(path.join(dest, "ws", ws, "manifest.json")), `${ws} manifest`);
  const ws1Man = JSON.parse(fs.readFileSync(path.join(dest, "ws", "ws1", "manifest.json"), "utf8"));
  const rels = (ws1Man.files || []).map((f) => f.rel || f.path || "");
  assert.ok(!rels.some((x) => String(x).endsWith(".env")), "42 must exclude secret .env from ws1 backup");
  // step 4: bundle exists, non-empty
  const bundles = fs.readdirSync(dest).filter((n) => /^bundle-.*\.wkenc$/.test(n));
  assert.equal(bundles.length, 1);
  assert.ok(fs.statSync(path.join(dest, bundles[0])).size > 0, "bundle non-empty");
  // import back via 58 and compare sampled hashes/content against the originals
  const toDir = path.join(root, "imported");
  const imp = run([ENC58, "import", "--bundle", path.join(dest, bundles[0]), "--to", toDir]);
  assert.equal(imp.status, 0, `${imp.stdout}\n${imp.stderr}`);
  const coreMan = JSON.parse(fs.readFileSync(path.join(dest, "core", coreMans[0], "manifest.json"), "utf8"));
  for (const rel of ["sessions.json", "runs/run1.ndjson"]) {
    const entry = coreMan.files.find((f) => f.rel === rel);
    assert.ok(entry, `core manifest has ${rel}`);
    const blob = fs.readFileSync(path.join(toDir, "_blobs", entry.sha256));
    assert.equal(sha(blob), entry.sha256, `${rel} blob hash`);
    assert.deepEqual(blob, fs.readFileSync(path.join(home, ...rel.split("/"))), `${rel} content vs original`);
  }
});

test("apply without passphrase: steps 1-3 kept, encrypted step blocked, no partial bundle", () => {
  const { home, dest } = makeHome();
  const human = run([TOOL, "apply", "--home", home], { pass: null });
  assert.equal(human.status, 1);
  assert.match(human.stdout, /\[blocked\] encrypted-bundle/);
  assert.match(human.stdout, /HALTED at encrypted-bundle/);
  // earlier steps' outputs are present and reported
  assert.ok(fs.existsSync(path.join(dest, "core", "_blobs")), "core store kept");
  assert.ok(fs.existsSync(path.join(dest, "ws", "ws1", "manifest.json")), "ws store kept");
  assert.ok(fs.readdirSync(path.join(dest, "state-snapshots")).length >= 1, "snapshot kept");
  // halt policy: no partial bundle
  const bundles = fs.existsSync(dest) ? fs.readdirSync(dest).filter((n) => n.includes(".wkenc")) : [];
  assert.deepEqual(bundles, [], "no (partial) bundle may exist after a blocked step 4");
});

test("verify passes post-apply and fails (without writing) on an empty dest", () => {
  const a = makeHome();
  const applied = run([TOOL, "apply", "--home", a.home]);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  const v = run([TOOL, "verify", "--home", a.home]);
  assert.equal(v.status, 0, v.stdout + v.stderr);
  assert.match(v.stdout, /FIRST BACKUP VERIFY — PASS/);
  assert.match(v.stdout, /core-46-verify: OK/);
  assert.match(v.stdout, /encrypted-bundle: OK/);

  const b = makeHome();
  const before = treeHashes(b.home);
  const v2 = run([TOOL, "verify", "--home", b.home]);
  assert.notEqual(v2.status, 0);
  assert.match(v2.stdout, /FAIL/);
  assert.equal(fs.existsSync(b.dest), false, "verify must create nothing");
  assert.deepEqual(treeHashes(b.home), before, "verify must not modify the home");
});

test("passphrase is never accepted on argv and never printed", () => {
  const { home } = makeHome();
  const bad = run([TOOL, "plan", "--home", home, "--passphrase", PASS]);
  assert.equal(bad.status, 2);
  const planned = run([TOOL, "plan", "--home", home], { pass: PASS });
  assert.equal(planned.status, 0);
  assert.ok(!planned.stdout.includes(PASS), "passphrase value must never appear in plan output");
  assert.match(planned.stdout, /SET \(value hidden\)/);
});
