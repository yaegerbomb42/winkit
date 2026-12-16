// 68-storehealth tests — node:test, temp home+stores built via the REAL 42/46 CLIs.
// Proves: clean snapshot->check PASS, NEW store listing, VANISHED warn, aged
// manifest >30d FAIL, tampered sampled blob FAIL naming the store, and a newly
// appearing plaintext credential-bearing (46) store failing via RISK-NEW.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const HEALTH = path.join(HERE, "..", "scripts", "storehealth.mjs");
const WS_BACKUP = path.join(HERE, "..", "scripts", "wsbackup.mjs");
const CORE_BACKUP = path.join(HERE, "..", "scripts", "corebackup.mjs");
let base, home, wsDest, coreDest, bundlesDir;
const S = {};

const run = (script, args) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
};
const health = (args) => run(HEALTH, args);
const snapPath = (name) => path.join(base, name);
const ALL = () => ["--home", home, "--dest", wsDest, "--dest", coreDest, "--extra-root", bundlesDir];

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-storehealth-test-"));
  home = path.join(base, "home");
  wsDest = path.join(base, "wsdest");
  coreDest = path.join(base, "coredest");
  bundlesDir = path.join(base, "bundles");
  const wsDir = path.join(home, "workspaces", "ws1");
  fs.mkdirSync(path.join(wsDir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(wsDir, "sub", "b.txt"), "bravo\n");
  fs.writeFileSync(path.join(wsDir, ".env.local"), "SECRET=x\n");
  // core material for 46 (credential-bearing by design)
  fs.writeFileSync(path.join(home, "auth.json"), "{}\n");
  fs.writeFileSync(path.join(home, "vault.enc"), "fixture-vault\n");
  fs.mkdirSync(path.join(home, "runs"), { recursive: true });
  fs.writeFileSync(path.join(home, "runs", "r1.ndjson"), "{}\n");

  const b42 = run(WS_BACKUP, ["backup", "--workspace", "ws1", "--home", home, "--dest", wsDest]);
  assert.equal(b42.status, 0, b42.out + b42.err);
  const b46 = run(CORE_BACKUP, ["backup", "--home", home, "--dest", coreDest]);
  assert.equal(b46.status, 0, b46.out + b46.err);

  fs.mkdirSync(bundlesDir, { recursive: true });
  const header = { v: 1, kdf: "scrypt", N: 16384, r: 8, p: 1, saltB64: Buffer.alloc(16, 2).toString("base64"), createdAt: new Date().toISOString(), tool: "sprint/58" };
  fs.writeFileSync(path.join(bundlesDir, "b.wkenc"), JSON.stringify(header) + "\nGARBAGE");
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test("snapshot -> check is clean PASS (all stores present, sampled health ok)", () => {
  const snap = snapPath("snap-clean.json");
  const s = health(["snapshot", ...ALL(), "--out", snap]);
  assert.equal(s.status, 0, s.out + s.err);
  const parsed = JSON.parse(fs.readFileSync(snap, "utf8"));
  assert.equal(parsed.tool, "68-storehealth");
  assert.ok(parsed.takenAt && Array.isArray(parsed.stores) && parsed.rollup);
  const kinds = parsed.stores.map((x) => x.kind);
  for (const k of ["state-home", "ws42", "core46", "wkenc"]) assert.ok(kinds.includes(k), `kind ${k} in snapshot: ${kinds}`);

  const c = health(["check", ...ALL(), "--snapshot", snap, "--json"]);
  assert.equal(c.status, 0, c.out + c.err);
  const res = JSON.parse(c.out);
  assert.equal(res.verdict, "PASS");
  assert.equal(res.counts.fail, 0);
  const healthByKind = Object.fromEntries(res.health.map((h) => [h.kind, h]));
  assert.equal(healthByKind.ws42.level, "PASS");
  assert.equal(healthByKind.core46.level, "PASS");
  assert.equal(healthByKind.wkenc.level, "PASS");
  assert.equal(healthByKind["state-home"].level, "SKIP");
});

test("store appearing after snapshot is listed NEW; vanished store is WARN", () => {
  // snapshot WITHOUT the bundles root, then check WITH it → NEW wkenc
  const snap = snapPath("snap-no-bundles.json");
  assert.equal(health(["snapshot", "--home", home, "--dest", wsDest, "--dest", coreDest, "--out", snap]).status, 0);
  const added = health(["check", ...ALL(), "--snapshot", snap, "--json"]);
  assert.equal(added.status, 0, added.out + added.err);
  const res1 = JSON.parse(added.out);
  const newFinding = res1.findings.find((f) => f.rule === "NEW" && f.store.includes("wkenc"));
  assert.ok(newFinding, JSON.stringify(res1.findings));
  assert.equal(newFinding.level, "WARN");

  // snapshot WITH everything, then check WITHOUT coreDest arg → VANISHED core46 WARN
  const snapAll = snapPath("snap-all.json");
  assert.equal(health(["snapshot", ...ALL(), "--out", snapAll]).status, 0);
  const gone = health(["check", "--home", home, "--dest", wsDest, "--extra-root", bundlesDir, "--snapshot", snapAll, "--json"]);
  assert.equal(gone.status, 0, gone.out + gone.err);
  const res2 = JSON.parse(gone.out);
  const vanished = res2.findings.find((f) => f.rule === "VANISHED" && f.store.includes("core46"));
  assert.ok(vanished, JSON.stringify(res2.findings));
  assert.match(vanished.detail, /deleted or moved/);
});

test("new plaintext credential-bearing store (core46) fails RISK-NEW", () => {
  const snap = snapPath("snap-ws-only.json");
  assert.equal(health(["snapshot", "--home", home, "--dest", wsDest, "--out", snap]).status, 0);
  const c = health(["check", "--home", home, "--dest", wsDest, "--dest", coreDest, "--snapshot", snap, "--json"]);
  assert.equal(c.status, 1, c.out + c.err);
  const res = JSON.parse(c.out);
  const risk = res.findings.find((f) => f.rule === "RISK-NEW");
  assert.ok(risk && risk.level === "FAIL" && risk.store.includes("core46"), JSON.stringify(res.findings));
});

test("manifest aged past 30d fails AGE; tampered sampled blob fails health naming the store", () => {
  // aged copy of the core dest: rewrite its manifest takenAt to 31d ago
  const agedDest = path.join(base, "aged-coredest");
  fs.cpSync(coreDest, agedDest, { recursive: true });
  const manDir = fs.readdirSync(agedDest).find((n) => n !== "_blobs");
  const mp = path.join(agedDest, manDir, "manifest.json");
  const m = JSON.parse(fs.readFileSync(mp, "utf8"));
  m.takenAt = new Date(Date.now() - 31 * 86_400_000).toISOString();
  fs.writeFileSync(mp, JSON.stringify(m, null, 2));

  const snap = snapPath("snap-aged.json");
  assert.equal(health(["snapshot", "--home", home, "--dest", agedDest, "--out", snap]).status, 0);
  const aged = health(["check", "--home", home, "--dest", agedDest, "--snapshot", snap, "--json"]);
  assert.equal(aged.status, 1, aged.out + aged.err);
  const res1 = JSON.parse(aged.out);
  assert.ok(res1.findings.some((f) => f.level === "FAIL" && f.rule.startsWith("AGE")), JSON.stringify(res1.findings));

  // tamper one 42 blob (a.txt's), check must FAIL health naming the ws42 store
  const wsMan = JSON.parse(fs.readFileSync(path.join(wsDest, "ws1", "manifest.json"), "utf8"));
  const aEntry = wsMan.files.find((f) => f.rel === "a.txt");
  const blobAbs = path.join(wsDest, "_blobs", aEntry.sha256);
  const original = fs.readFileSync(blobAbs);
  fs.appendFileSync(blobAbs, "X");
  try {
    const snap2 = snapPath("snap-tamper.json");
    assert.equal(health(["snapshot", ...ALL(), "--out", snap2]).status, 0);
    const tampered = health(["check", ...ALL(), "--snapshot", snap2, "--json"]);
    assert.equal(tampered.status, 1, tampered.out + tampered.err);
    const res2 = JSON.parse(tampered.out);
    const failHealth = res2.health.find((h) => h.level === "FAIL" && h.kind === "ws42");
    assert.ok(failHealth, JSON.stringify(res2.health));
    assert.match(failHealth.detail, /corrupt|hashes to/);
  } finally {
    fs.writeFileSync(blobAbs, original); // repair fixture blob
  }
});
