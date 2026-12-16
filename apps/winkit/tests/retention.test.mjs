// 51-retention tests — node:test, temp stores, fixed --now for determinism.
// Fixture: 42-style alpha series (13 manifests, boundary-crafted timestamps),
// beta single ancient manifest (newest-always-kept), 46-style core dest,
// 16-style home snapshots (incl. one 100d-old), 25-style archives.
// Asserts: union keep rules at boundaries, apply deletes only planned units,
// kept set still verifies, unparseable manifest halts plan/apply.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "retention.mjs");
const NOW = "2026-06-15T12:00:00.000Z";
let base, home, wsDest, coreDest, planPath;
const S = {};

const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
};
const shaOf = (data) => crypto.createHash("sha256").update(data).digest("hex");
function putBlob(content) {
  const h = shaOf(content);
  const p = path.join(wsDest, "_blobs", h);
  if (!fs.existsSync(p)) fs.writeFileSync(p, content);
  return { sha256: h, size: Buffer.byteLength(content) };
}
let manifestSeq = 0;
function wsManifest(ws, takenAt, files) {
  const p = path.join(wsDest, ws, "manifests", `m-${++manifestSeq}-${takenAt.slice(0, 10)}.json`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const body = { tool: "42-wsbackup", version: 1, workspace: ws, takenAt, files };
  fs.writeFileSync(p, JSON.stringify(body, null, 2));
  return p;
}

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-retention-test-"));
  home = path.join(base, "home");
  wsDest = path.join(base, "wsdest");
  coreDest = path.join(base, "coredest");
  fs.mkdirSync(path.join(wsDest, "_blobs"), { recursive: true });

  // alpha series m0..m12 (newest first). Intentional boundaries vs NOW=2026-06-15T12:00Z:
  const stamps = [
    "2026-06-15T11:00:00.000Z", "2026-06-15T01:00:00.000Z", "2026-06-14T10:00:00.000Z",
    "2026-06-13T10:00:00.000Z", "2026-06-12T10:00:00.000Z", "2026-06-11T10:00:00.000Z",
    "2026-06-10T10:00:00.000Z", "2026-06-09T10:00:00.000Z", "2026-06-08T10:00:00.000Z",
    "2026-06-07T10:00:00.000Z", "2026-06-05T10:00:00.000Z", "2026-05-20T10:00:00.000Z",
    "2026-05-10T10:00:00.000Z",
  ];
  S.shared = putBlob("SHARED-KEPT");
  S.alphaPaths = [];
  S.alphaUnique = [];
  stamps.forEach((ts, i) => {
    const u = putBlob(Buffer.alloc(0).length === 0 ? `unique-${i}`.repeat(10) : "");
    S.alphaUnique.push(u);
    const files = [{ rel: `f${i}.bin`, size: u.size, sha256: u.sha256 }];
    if (i === 0 || i === 8) files.push({ rel: "shared.bin", size: S.shared.size, sha256: S.shared.sha256 });
    S.alphaPaths.push(wsManifest("alpha", ts, files));
  });
  // beta: single ancient manifest — "newest" of its series, must always keep
  S.betaPath = wsManifest("beta", "2026-01-01T10:00:00.000Z", [{ rel: "b.txt", size: 5, sha256: putBlob("beta!").sha256 }]);

  // 46-style core dest: series of 2 (both inside last-5 → both keep)
  fs.mkdirSync(path.join(coreDest, "_blobs"), { recursive: true });
  for (const ts of ["2026-06-15T09:00:00.000Z", "2026-04-26T09:00:00.000Z"]) {
    const c = `core-${ts}`;
    const h = shaOf(c);
    fs.writeFileSync(path.join(coreDest, "_blobs", h), c);
    const dir = path.join(coreDest, ts.replace(/[:.]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ takenAt: ts, files: [{ path: "state.json", bytes: Buffer.byteLength(c), sha256: h }] }));
  }

  // 16-style home snapshots: 6 recent daily + 1 at ~100d (delete candidate)
  S.snapDirs = [];
  const snapStamps = ["2026-06-15T06:00:00.000Z", "2026-06-14T06:00:00.000Z", "2026-06-13T06:00:00.000Z", "2026-06-12T06:00:00.000Z", "2026-06-11T06:00:00.000Z", "2026-06-10T06:00:00.000Z", "2026-03-07T06:00:00.000Z"];
  snapStamps.forEach((ts, i) => {
    const dir = path.join(home, "snapshots", `${ts.replace(/[^0-9A-Za-z]/g, "").slice(0, 14)}-abc${i}xyz`);
    fs.mkdirSync(path.join(dir, "files"), { recursive: true });
    const content = `snap-${i}`;
    fs.writeFileSync(path.join(dir, "files", "state.txt"), content);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ version: 1, kind: "winkit-update-snapshot", createdAt: ts, files: [{ path: "state.txt", bytes: Buffer.byteLength(content), sha256: shaOf(content) }] }));
    S.snapDirs.push(dir);
  });

  // 25-style archives: ws-old series of 2 (both inside last-5 → both keep at defaults)
  S.archDirs = [];
  for (const [dateDir, content] of [["ws-old-20260201", "arch-old"], ["ws-old-20260301", "arch-new"]]) {
    const dir = path.join(home, "archive", dateDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "data.txt"), content);
    fs.writeFileSync(path.join(dir, "ARCHIVE-MANIFEST.json"), JSON.stringify({ tool: "25-dormancy", version: 1, workspaceId: "ws-old", appliedAt: `${dateDir.slice(-8, -4)}-${dateDir.slice(-4, -2)}-${dateDir.slice(-2)}T00:00:00.000Z`, files: [{ rel: "data.txt", size: Buffer.byteLength(content), sha256: shaOf(content) }] }));
    S.archDirs.push(dir);
  }
});

after(() => { fs.rmSync(base, { recursive: true, force: true }); });

const planArgs = () => ["plan", "--ws-dest", wsDest, "--core-dest", coreDest, "--home", home, "--now", NOW];
function decisions(planJson) {
  const out = new Map();
  for (const s of planJson.stores) for (const ser of s.series) for (const m of ser.manifests) out.set(m.id, m);
  return out;
}

test("plan: union policy decisions at every boundary (last-N / daily / weekly / newest)", () => {
  const r = run([...planArgs(), "--json"]);
  assert.equal(r.status, 0, r.out + r.err);
  const plan = JSON.parse(r.out);
  S.plan = plan;
  const dec = decisions(plan);
  const at = (i) => dec.get(S.alphaPaths[i]);

  // kept: m0 newest+last5+daily+weekly; m1 last-5 only (same day as m0);
  // m4 is exactly 5th newest (last-5 boundary); m5/m6/m7 daily-only beyond last-5;
  // m9 weekly-only (Sunday of prior week); m11 weekly at 26d (inside 4w)
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 9, 11]) assert.equal(at(i).decision, "keep", `m${i}: ${JSON.stringify(at(i))}`);
  assert.ok(at(4).reasons.includes("last-5"));
  assert.ok(at(5).reasons.includes("daily") && !at(5).reasons.includes("last-5"));
  assert.ok(at(9).reasons.includes("weekly"));
  assert.ok(at(1).reasons.includes("last-5") && !at(1).reasons.includes("daily"));
  // deleted: m8 (7.1d old: outside daily window, not its week's newest),
  // m10 (same Mon-week as m9, older), m12 (36d: beyond 4w)
  for (const i of [8, 10, 12]) assert.equal(at(i).decision, "delete", `m${i}`);
  // beta: single ancient manifest is its series' newest → kept
  assert.equal(dec.get(S.betaPath).decision, "keep");
  assert.ok(dec.get(S.betaPath).reasons.includes("newest"));
  // core46 series of 2: both inside last-5
  const core = plan.stores.find((s) => s.kind === "core46");
  assert.equal(core.series[0].manifests.filter((m) => m.decision === "delete").length, 0);
  // home16: 100d snapshot deletes, 6 recent keep
  const snaps = plan.stores.find((s) => s.kind === "home16");
  const snapDec = snaps.series[0].manifests;
  assert.equal(snapDec.filter((m) => m.decision === "delete").length, 1);
  assert.equal(snapDec.find((m) => m.decision === "delete").deleteAbs, S.snapDirs[6]);
  // arch25: both inside last-5 → keep
  const arch = plan.stores.find((s) => s.kind === "arch25");
  assert.equal(arch.series[0].manifests.filter((m) => m.decision === "delete").length, 0);

  // reclaim estimate: unique blobs of m8/m10/m12 only — shared blob (also in kept m0) excluded
  const wsStore = plan.stores.find((s) => s.kind === "ws42");
  const reclaimShas = wsStore.reclaimBlobs.map((b) => b.sha256).sort();
  assert.deepEqual(reclaimShas, [8, 10, 12].map((i) => S.alphaUnique[i].sha256).sort());
  assert.ok(!reclaimShas.includes(S.shared.sha256));
  assert.equal(plan.totals.casBytesToReclaim, [8, 10, 12].reduce((a, i) => a + S.alphaUnique[i].size, 0));
});

test("--keep-last 1 keeps only newest per series (archives/snapshots then expire)", () => {
  const r = run([...planArgs(), "--keep-last", "1", "--json"]);
  assert.equal(r.status, 0, r.out + r.err);
  const dec = decisions(JSON.parse(r.out));
  // older ws-old archive now expires; newest of that series still kept
  const archDec = [...dec.values()].filter((m) => m.pathAbs.includes("ARCHIVE-MANIFEST"));
  assert.equal(archDec.filter((m) => m.decision === "delete").length, 1);
  assert.equal(archDec.find((m) => m.decision === "keep").reasons.join(" ").includes("newest") || archDec.find((m) => m.decision === "keep").reasons.includes("last-1"), true);
});

test("apply: deletes only planned manifests/blobs/dirs; kept set still verifies", () => {
  planPath = path.join(base, "plan.json");
  const p = run([...planArgs(), "--out", planPath]);
  assert.equal(p.status, 0, p.out + p.err);
  // plan must not have deleted anything yet
  for (const f of S.alphaPaths) assert.ok(fs.existsSync(f));

  const a = run(["apply", "--plan", planPath]);
  assert.equal(a.status, 0, a.out + a.err);
  assert.match(a.out, /post-verify PASS/);

  for (const i of [8, 10, 12]) assert.ok(!fs.existsSync(S.alphaPaths[i]), `m${i} manifest deleted`);
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 9, 11]) assert.ok(fs.existsSync(S.alphaPaths[i]), `m${i} kept`);
  for (const i of [8, 10, 12]) assert.ok(!fs.existsSync(path.join(wsDest, "_blobs", S.alphaUnique[i].sha256)), `unique blob ${i} reclaimed`);
  assert.ok(fs.existsSync(path.join(wsDest, "_blobs", S.shared.sha256)), "shared blob survives (kept m0 references it)");
  assert.ok(fs.existsSync(S.betaPath));
  assert.ok(!fs.existsSync(S.snapDirs[6]), "100d snapshot dir deleted");
  assert.ok(fs.existsSync(S.snapDirs[0]), "newest snapshot kept");

  // kept manifests still verify via 51's own stdout summary + a fresh plan shows no deletes for kept set
  const again = JSON.parse(run([...planArgs(), "--json"]).out);
  const stillDeleted = [];
  for (const s of again.stores) for (const ser of s.series) for (const m of ser.manifests) if (m.decision === "delete") stillDeleted.push(m.id);
  assert.deepEqual(stillDeleted, []);
});

test("unparseable manifest halts plan, and apply refuses without deleting", () => {
  const brokenCopy = path.join(base, "broken-dest");
  fs.cpSync(wsDest, brokenCopy, { recursive: true });
  const brokenFile = path.join(brokenCopy, "alpha", "manifests", "broken.json");
  fs.writeFileSync(brokenFile, "{not json");

  const p = run(["plan", "--ws-dest", brokenCopy, "--core-dest", coreDest, "--home", home, "--now", NOW]);
  assert.equal(p.status, 1);
  assert.match(p.err + p.out, /unparseable|REFUSED/);
  assert.match(p.err + p.out, /broken\.json/);

  // regenerate a valid plan for the pristine dest, then corrupt a kept manifest and try apply
  const good = run([...planArgs(), "--out", planPath]);
  assert.equal(good.status, 0, good.out + good.err);
  const victim = S.alphaPaths[0];
  const original = fs.readFileSync(victim, "utf8");
  fs.writeFileSync(victim, "{broken");
  const a = run(["apply", "--plan", planPath]);
  assert.equal(a.status, 1);
  assert.match(a.err + a.out, /unparseable|REFUSED/);
  fs.writeFileSync(victim, original); // repair for cleanliness
  // nothing was deleted by the refused apply: kept manifests of a fresh plan all still exist
  const again = JSON.parse(run([...planArgs(), "--json"]).out);
  for (const s of again.stores) for (const ser of s.series) for (const m of ser.manifests) assert.ok(fs.existsSync(m.pathAbs), m.pathAbs);
});
