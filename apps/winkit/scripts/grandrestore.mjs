#!/usr/bin/env node
// BUILDER-71 — grand restore drill: the full encrypted disaster-recovery chain.
//
//   SOURCE home (real ~/.winkit read-only, or --fixture synthetic home)
//     ├─ 16 metadata snapshot          (imported createSnapshot)
//     ├─ 46 core backup                (imported backupCore)
//     └─ 42 workspace backup × every workspace
//            (42-wsbackup is CLI-only — no exports — driven via subprocess --json)
//     → ONE .wkenc bundle (58 encodeBundle; 46 blobs+manifests in 58 layout,
//       42 blobs merged into the same _blobs/ namespace by sha, 42 manifests
//       at <ws>/…, 16 snapshot tree under snap16/)
//     → WIPE all three temp stores (bundle is the sole copy, asserted gone)
//     → wrong-passphrase import refused (negative control, dest untouched)
//     → import to fresh destB → compose homeR: 16 restore → 46 overlay →
//       42 restore (to scratch, per its empty-target rule) merged in
//     → boot real daemon on homeR: /ping, pair, /runs count, workspace spot
//       hash, sessions count preserved, SIGTERM clean
//     → real source critical hashes identical; all temps removed+verified
//
// Composition proven here: 16 state + 46 core + 42 workspace content.
// Passphrase: env WINKIT_BACKUP_PASSPHRASE if set, else a labeled drill-only
// test value (bundle deleted with the drill). Never argv, never printed.
//
//   node scripts/grandrestore.mjs                  # real-home drill
//   node scripts/grandrestore.mjs --fixture        # synthetic-home drill (fast, hermetic)
//   node scripts/grandrestore.mjs --json --port 17995

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { backupCore, restoreCore, verifyStore } from "./corebackup.mjs";
import { createSnapshot, verifyManifest, restoreSnapshot, hashFile, pollHealth } from "./update.mjs";
import { encodeBundle, importBundle, verifyBundle, sha256buf, BundleError } from "./encbundle.mjs";
import { CRITICAL_JSON } from "./backupdrill.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, "..");
const WS42_SCRIPT = path.join(SCRIPT_DIR, "wsbackup.mjs");
const DAEMON_ENTRY = path.join(REPO_DIR, "public", "winkit.mjs");
export const DRILL_ONLY_PASSPHRASE = "drill-only-passphrase-not-a-secret-do-not-use-for-real-backups";
export const FIXTURE_SECRET = "fixture-secret-sentinel-DO-NOT-BACKUP-71";

/* ---------------- CLI ---------------- */

export function parseArgs(argv = []) {
  for (const tok of argv) {
    if (tok === "--passphrase" || tok.startsWith("--passphrase=")) {
      throw new Error("--passphrase on argv is refused (visible in `ps`); use the WINKIT_BACKUP_PASSPHRASE env var");
    }
  }
  const rest = [...argv];
  if (rest.length && !rest[0].startsWith("-")) {
    if (rest[0] !== "drill") throw new Error(`unknown command: ${rest[0]} (expected: drill)`);
    rest.shift();
  }
  const opts = { home: path.join(os.homedir(), ".winkit"), fixture: false, port: 17995, timeout: 20, keepTemp: false, json: false, tempRoot: undefined, help: false };
  const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
  for (let i = 0; i < rest.length; i++) {
    const raw = rest[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= rest.length) throw new Error(`missing value for ${flag}`); return rest[++i]; };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--fixture": opts.fixture = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      case "--port": { const n = Number(value()); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--port must be 1-65535, got: ${n}`); opts.port = n; break; }
      case "--timeout": { const n = Number(value()); if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be positive seconds, got: ${n}`); opts.timeout = n; break; }
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

const HELP = `Winkit grand restore drill (BUILDER-71) — 16 snapshot + 46 core + 42
workspace backups -> one encrypted .wkenc -> wipe sources -> import ->
compose -> boot daemon -> verify. Source home is read-only throughout.

Usage:
  node scripts/grandrestore.mjs [drill] [options]

Options:
  --home <dir>       source state home (default ~/.winkit; ignored with --fixture)
  --fixture          build a synthetic 2-workspace home in temp and drill that
  --port <n>         drill daemon port (default 17995)
  --timeout <s>      seconds to wait for /ping after boot (default 20)
  --keep-temp        keep drill temp dirs (default removed + verified)
  --temp-root <dir>  temp parent (default OS temp)
  --json             print only the JSON report to stdout
  -h, --help

Passphrase: WINKIT_BACKUP_PASSPHRASE from the environment if set, otherwise a
labeled drill-only test passphrase. Exit codes: 0 PASS · 1 FAIL · 2 usage.
See sprint/71-grandrestore.md.`;

/* ---------------- fixture ---------------- */

export function buildFixtureHome(rootDir) {
  const home = path.join(rootDir, ".winkit");
  const write = (rel, content) => {
    const f = path.join(home, ...rel.split("/"));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };
  const now = new Date().toISOString(); // real timestamps: the daemon prunes >7d journals at boot
  write("sessions.json", JSON.stringify({ "fixture-digest-1": { scope: "workspace", createdAt: 1, expiresAt: 9999999999999 } }));
  write("runs/r1.ndjson", '{"seq":1,"type":"winkit"}\n{"seq":2}\n');
  write("runs/r1.meta.json", JSON.stringify({ runId: "r1", status: "completed", workspaceId: "ws1", startedAt: now, endedAt: now }));
  write("checkpoints/abc123.git/config", "[core]\n");
  write("checkpoints/abc123.git/objects/ab/cdef0123", "checkpoint-payload-fixture\n");
  write("workspaces/ws1/src/index.js", "console.log('fixture-ws1')\n");
  write("workspaces/ws1/data/big.txt", "x".repeat(5000));
  write("workspaces/ws1/.env.local", `SECRET=${FIXTURE_SECRET}\n`);
  write("workspaces/ws1/secret.key", `${FIXTURE_SECRET}\n`);
  write("workspaces/ws1/.winkit/autonomous/state.md", "# fixture handoff\n");
  write("workspaces/ws1.home/.claude/projects/proj/sess1.jsonl", '{"type":"user"}\n');
  write("workspaces/ws1.home/.config/chromium/Default/Preferences", '{"profile":"fixture"}\n');
  write("token", "fixture-token-sentinel\n");
  fs.mkdirSync(path.join(home, "workspaces", "ws2"), { recursive: true }); // genuinely empty workspace
  return home;
}

/* ---------------- 42 subprocess ---------------- */

function runWs42(args) {
  const r = spawnSync(process.execPath, [WS42_SCRIPT, ...args], { encoding: "utf8", cwd: REPO_DIR });
  if (r.status !== 0) throw new Error(`42-wsbackup ${args[0]} failed (exit ${r.status}): ${(r.stderr || r.stdout || "").slice(0, 400)}`);
  return JSON.parse(r.stdout);
}

function discoverWorkspaces(home) {
  try {
    return fs.readdirSync(path.join(home, "workspaces"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.endsWith(".home"))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/* ---------------- bundle entries ---------------- */

/**
 * Merge the three temp stores into one 58 entry list:
 *  - 46 blobs + 42 blobs share the _blobs/<sha256> namespace (content-addressed;
 *    identical sha ⇒ identical bytes, deduplicated here with a consistency check)
 *  - 46 manifests at manifests/<ts>/manifest.json (58 convention)
 *  - 42 manifests at <ws>/manifest.json + <ws>/manifests/<takenAt>.json
 *    (42's own dest layout, so destB works directly as a 42 dest root)
 *  - 16 snapshot at snap16/manifest.json + snap16/files/**
 */
export function buildGrandEntries({ dest46, snapDir, wsDest, wsIds }) {
  const byPath = new Map();
  const add = (p, buf) => {
    const prev = byPath.get(p);
    if (prev && !prev.equals(buf)) throw new Error(`duplicate bundle path with differing content: ${p}`);
    byPath.set(p, buf);
  };
  let manifestName = null;
  for (const root of [dest46, wsDest]) {
    if (!root) continue;
    const blobsDir = path.join(root, "_blobs");
    if (!fs.existsSync(blobsDir)) continue;
    for (const name of fs.readdirSync(blobsDir).sort()) {
      const file = path.join(blobsDir, name);
      if (/^[0-9a-f]{64}$/.test(name) && fs.statSync(file).isFile()) add(`_blobs/${name}`, fs.readFileSync(file));
    }
  }
  for (const name of fs.readdirSync(dest46).sort()) {
    if (name === "_blobs") continue;
    const man = path.join(dest46, name, "manifest.json");
    if (fs.existsSync(man)) {
      add(`manifests/${name}/manifest.json`, fs.readFileSync(man));
      manifestName = name;
    }
  }
  for (const id of wsIds) {
    add(`${id}/manifest.json`, fs.readFileSync(path.join(wsDest, id, "manifest.json")));
    const mans = path.join(wsDest, id, "manifests");
    for (const f of fs.readdirSync(mans).sort()) add(`${id}/manifests/${f}`, fs.readFileSync(path.join(mans, f)));
  }
  add("snap16/manifest.json", fs.readFileSync(path.join(snapDir, "manifest.json")));
  const walkFiles = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkFiles(path.join(dir, e.name), r);
      else if (e.isFile()) add(`snap16/files/${r}`, fs.readFileSync(path.join(dir, e.name)));
    }
  };
  walkFiles(path.join(snapDir, "files"), "");
  const entries = [...byPath.entries()].map(([p, plaintext]) => ({ path: p, plaintext })).sort((a, b) => a.path.localeCompare(b.path));
  return { entries, manifestName };
}

/* ---------------- drill ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitize(text) {
  return String(text || "").replace(/#pair=[A-Za-z0-9_-]+/g, "#pair=<redacted>");
}

function portListening(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(600, () => done(false));
  });
}

function countSessions(file) {
  if (!fs.existsSync(file)) return { present: false, count: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { present: true, count: null };
    return { present: true, count: Object.keys(parsed).length };
  } catch {
    return { present: true, count: null };
  }
}

function countNdjson(home) {
  try { return fs.readdirSync(path.join(home, "runs")).filter((n) => n.endsWith(".ndjson")).length; } catch { return 0; }
}

class Halt extends Error {
  constructor(stepId) { super(`halted at ${stepId}`); this.stepId = stepId; }
}

export async function runGrandDrill(opts = {}) {
  const fixture = !!opts.fixture;
  const port = opts.port || 17995;
  const timeoutSec = opts.timeout || 20;
  const passphrase = opts.passphrase || process.env.WINKIT_BACKUP_PASSPHRASE || DRILL_ONLY_PASSPHRASE;
  const passphraseSource = opts.passphrase ? "caller-supplied (test)" : process.env.WINKIT_BACKUP_PASSPHRASE ? "env:WINKIT_BACKUP_PASSPHRASE" : "DRILL-ONLY default (not a secret; bundle deleted with drill)";
  const steps = [];
  const report = {
    ok: false,
    drill: "winkit-grand-restore-71",
    fixture,
    port,
    passphraseSource,
    startedAt: new Date().toISOString(),
    tempRoot: null,
    home: null,
    counts: { workspaces: [] },
    durationsMs: {},
    steps,
    cleanup: null,
  };
  const step = (id, result, ms, detail) => {
    steps.push({ id, result, ms, ok: result !== "FAIL", detail: sanitize(detail) });
    return result !== "FAIL";
  };
  const timed = async (id, fn, haltOnFail = true) => {
    const s = Date.now();
    try {
      const r = await fn();
      const ok = step(id, r.result || "PASS", Date.now() - s, r.detail || "");
      if (!ok && haltOnFail) throw new Halt(id);
      return r;
    } catch (e) {
      if (e instanceof Halt) throw e;
      step(id, "FAIL", Date.now() - s, String(e && e.message ? e.message : e));
      if (haltOnFail) throw new Halt(id);
      return null;
    }
  };

  const t0 = Date.now();
  let tempRoot = null;
  let home = opts.home ? path.resolve(opts.home) : path.join(os.homedir(), ".winkit");
  let child = null;
  let buffer = "";
  let preHashes = null;
  try {
    tempRoot = fs.mkdtempSync(path.join(opts.tempRoot || os.tmpdir(), "winkit71-grand-"));
    report.tempRoot = tempRoot;
    if (fixture) {
      home = buildFixtureHome(path.join(tempRoot, "fixture-src"));
      step("fixture-build", "PASS", 0, `synthetic home at ${home} (2 workspaces, secret-shaped files planted in ws1)`);
    }
    report.home = home;
    if (!fs.existsSync(home) || !fs.statSync(home).isDirectory()) {
      step("home-exists", "FAIL", 0, `source home missing: ${home}`);
      throw new Halt("home-exists");
    }
    step("home-exists", "PASS", 0, home);
    if (!fs.existsSync(DAEMON_ENTRY)) {
      step("daemon-entry", "FAIL", 0, DAEMON_ENTRY);
      throw new Halt("daemon-entry");
    }
    preHashes = {};
    for (const name of CRITICAL_JSON) {
      const f = path.join(home, name);
      preHashes[name] = fs.existsSync(f) ? hashFile(f) : null;
    }
    const srcSessions = countSessions(path.join(home, "sessions.json"));
    const expectedRuns = countNdjson(home);
    const wsIds = discoverWorkspaces(home);
    report.counts.sourceSessions = srcSessions.count;
    report.counts.sourceRuns = expectedRuns;

    const dest46 = path.join(tempRoot, "dest46");
    const snapParent = path.join(tempRoot, "snap16parent");
    const wsDest = path.join(tempRoot, "ws42dest");
    const destB = path.join(tempRoot, "destB");
    const homeR = path.join(tempRoot, "homeR");
    const bundlePath = path.join(tempRoot, "grand.wkenc");
    fs.mkdirSync(homeR, { recursive: true });

    let manifestName = null;
    let coreManifest = null;
    await timed("backup46", async () => {
      const b = backupCore(home, dest46, {});
      coreManifest = b.manifest;
      manifestName = b.manifestDir.split(path.sep).pop();
      report.counts.core = { files: b.manifest.fileCount, bytes: b.manifest.totalBytes, newBlobs: b.stats.newBlobs };
      return { detail: `46 core: ${b.manifest.fileCount} files, ${b.manifest.totalBytes}B, newBlobs=${b.stats.newBlobs}` };
    });

    let snapDir = null;
    await timed("snap16", async () => {
      const snap = createSnapshot(home, snapParent, {});
      snapDir = snap.snapshotDir;
      const v = verifyManifest(snapDir);
      report.counts.snap16 = { files: snap.manifest.fileCount, bytes: snap.manifest.totalBytes, verifyOk: v.ok };
      return v.ok
        ? { detail: `16 snapshot: ${snap.manifest.fileCount} files, ${snap.manifest.totalBytes}B, verify ${v.checked}/${snap.manifest.fileCount}` }
        : { result: "FAIL", detail: `verify failed: ${v.errors[0]}` };
    });

    const wsResults = [];
    let wsFileIndex = []; // {ws, rel, size, sha256}
    await timed("backup42", async () => {
      if (!wsIds.length) return { result: "NOTE", detail: "no workspace dirs discovered under workspaces/ (genuinely absent)" };
      const parts = [];
      for (const id of wsIds) {
        const r = runWs42(["backup", "--workspace", id, "--home", home, "--dest", wsDest, "--json"]);
        const m = r.manifest;
        wsResults.push({
          id,
          files: m.totals.files,
          bytes: m.totals.bytes,
          secretsSkipped: m.totals.skippedSecrets,
          skippedSecrets: (m.skipped || []).filter((s) => s.category === "excluded-secret").map((s) => s.rel),
        });
        for (const f of m.files || []) wsFileIndex.push({ ws: id, rel: f.rel, size: f.size, sha256: f.sha256 });
        parts.push(`${id}: ${m.totals.files} file(s)/${m.totals.bytes}B${m.totals.files === 0 ? " (empty)" : ""}${m.totals.skippedSecrets ? `, ${m.totals.skippedSecrets} secret(s) excluded` : ""}`);
      }
      report.counts.workspaces = wsResults;
      return { detail: parts.join("; ") };
    });

    let bundleEntries = [];
    await timed("encrypt", async () => {
      const built = buildGrandEntries({ dest46, snapDir, wsDest, wsIds });
      bundleEntries = built.entries;
      manifestName = built.manifestName || manifestName;
      const plaintextBytes = bundleEntries.reduce((a, e) => a + e.plaintext.length, 0);
      const bundle = encodeBundle({ entries: bundleEntries, passphrase });
      fs.writeFileSync(bundlePath, bundle, { mode: 0o600 });
      report.counts.bundle = { entries: bundleEntries.length, plaintextBytes, bundleBytes: bundle.length, bundleSha256: sha256buf(bundle) };
      return { detail: `${bundleEntries.length} entries (46 blobs+manifest, 42 blobs+manifests merged by sha, snap16 tree), ${plaintextBytes} plaintext bytes -> ${bundle.length}-byte bundle sha256 ${sha256buf(bundle).slice(0, 12)}… (passphrase: ${passphraseSource})` };
    });

    if (fixture) {
      await timed("fixture-secret", async () => {
        const secretBuf = Buffer.from(FIXTURE_SECRET);
        const inSource = fs.existsSync(path.join(home, "workspaces", "ws1", ".env.local")) && fs.readFileSync(path.join(home, "workspaces", "ws1", ".env.local")).includes(secretBuf);
        const listed = wsResults.flatMap((w) => w.skippedSecrets || []);
        const leakedEntries = bundleEntries.filter((e) => e.plaintext.includes(secretBuf) || e.path.includes(".env.local") || e.path.includes("secret.key"));
        const ok = inSource && leakedEntries.length === 0 && listed.includes(".env.local") && listed.includes("secret.key");
        return ok
          ? { detail: `secret sentinel present in source ws1/.env.local+secret.key, absent from every bundle entry; 42 listed both as excluded-secret (${listed.join(", ")})` }
          : { result: "FAIL", detail: `inSource=${inSource} leakedEntries=${leakedEntries.map((e) => e.path).join(",") || "none"} 42-listed=[${listed.join(", ")}]` };
      }, false);
    }

    await timed("wipe", async () => {
      const trash = path.join(tempRoot, "trash");
      fs.mkdirSync(trash, { recursive: true });
      fs.renameSync(dest46, path.join(trash, "dest46"));
      fs.renameSync(snapParent, path.join(trash, "snap16parent"));
      fs.renameSync(wsDest, path.join(trash, "ws42dest"));
      fs.rmSync(trash, { recursive: true, force: true });
      const gone = !fs.existsSync(dest46) && !fs.existsSync(snapDir) && !fs.existsSync(wsDest) && !fs.existsSync(trash);
      return gone
        ? { detail: "46 dest + 16 snapshot + 42 dest moved to trash and deleted; asserted gone (bundle is the only copy)" }
        : { result: "FAIL", detail: `wipe incomplete: dest46=${!fs.existsSync(dest46)} snap=${!fs.existsSync(snapDir)} ws42=${!fs.existsSync(wsDest)}` };
    });

    await timed("negative-control", async () => {
      const negDest = path.join(tempRoot, "neg-dest");
      let refused = false;
      let detail = "";
      try {
        importBundle(bundlePath, negDest, passphrase + "-wrong-drill");
        detail = "wrong-passphrase import unexpectedly SUCCEEDED";
      } catch (e) {
        refused = e instanceof BundleError && e.kind === "auth";
        detail = `wrong passphrase refused (${e.kind || e.name}); dest untouched=${!fs.existsSync(negDest) || fs.readdirSync(negDest).length === 0}`;
      }
      const untouched = !fs.existsSync(negDest) || fs.readdirSync(negDest).length === 0;
      return refused && untouched ? { detail } : { result: "FAIL", detail };
    });

    await timed("import", async () => {
      const v = verifyBundle(bundlePath, passphrase);
      const imp = importBundle(bundlePath, destB, passphrase);
      report.counts.imported = { entries: imp.entries, bytes: imp.bytes, hashMatches: v.hashMatches };
      return { detail: `verify ${v.hashMatches} hash matches; imported ${imp.entries} entries (${imp.bytes}B) to destB` };
    });

    await timed("verify-store", async () => {
      const v = verifyStore(destB, { manifest: `manifests/${manifestName}` });
      return v.ok
        ? { detail: `46 store in destB verifies: ${v.checked} blobs hash-OK` }
        : { result: "FAIL", detail: `store verify failed: ${v.errors[0]}` };
    });

    await timed("restore16", async () => {
      const r = restoreSnapshot(path.join(destB, "snap16"), homeR);
      return { detail: `16 restoreSnapshot: ${r.restored} files into homeR` };
    });

    await timed("overlay46", async () => {
      const r = restoreCore(destB, homeR, { manifest: `manifests/${manifestName}` });
      return { detail: `46 restoreCore overlay: ${r.restored} files, ${r.bytes}B` };
    });

    await timed("restore42", async () => {
      if (!wsIds.length) return { result: "NOTE", detail: "no workspaces to restore (genuinely absent)" };
      const parts = [];
      for (const id of wsIds) {
        const scratch = path.join(tempRoot, `ws-scratch-${id}`);
        runWs42(["restore", "--dest", destB, "--workspace", id, "--to", scratch, "--json"]);
        // 42 restore requires an empty target (its safety contract); the composed
        // home may already hold 16/46 metadata, so restore to scratch then merge:
        // identical-bytes files are skipped, real conflicts FAIL the step.
        const target = path.join(homeR, "workspaces", id);
        fs.mkdirSync(target, { recursive: true });
        let merged = 0;
        let identical = 0;
        const merge = (dir, rel) => {
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            const dst = path.join(target, ...r.split("/"));
            const src = path.join(dir, e.name);
            if (e.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); merge(src, r); }
            else if (e.isFile()) {
              if (fs.existsSync(dst)) {
                if (hashFile(dst) !== hashFile(src)) throw new Error(`merge conflict at ${id}/${r}`);
                identical++;
              } else {
                fs.mkdirSync(path.dirname(dst), { recursive: true });
                fs.copyFileSync(src, dst);
                merged++;
              }
            }
          }
        };
        merge(scratch, "");
        const rec = wsResults.find((w) => w.id === id);
        parts.push(`${id}: ${merged} merged, ${identical} identical-skip${rec && rec.files === 0 ? " (empty workspace)" : ""}`);
      }
      return { detail: parts.join("; ") };
    });

    await timed("workspace-spot", async () => {
      const largest = [...wsFileIndex].sort((a, b) => b.size - a.size)[0];
      if (!largest) return { result: "NOTE", detail: "no workspace files were backed up by 42 (genuinely absent)" };
      const srcHash = hashFile(path.join(home, "workspaces", largest.ws, ...largest.rel.split("/")));
      const dstHash = hashFile(path.join(homeR, "workspaces", largest.ws, ...largest.rel.split("/")));
      const ok = srcHash === largest.sha256 && dstHash === largest.sha256;
      report.counts.workspaceSpot = { ws: largest.ws, rel: largest.rel, size: largest.size, equal: ok };
      return ok
        ? { detail: `largest workspace file ${largest.ws}/${largest.rel} (${largest.size}B) hash-equal source=42manifest=restored` }
        : { result: "FAIL", detail: `spot mismatch for ${largest.ws}/${largest.rel}: src=${srcHash.slice(0, 12)} dst=${dstHash.slice(0, 12)} manifest=${largest.sha256.slice(0, 12)}` };
    }, false);

    await timed("sessions-preserved", async () => {
      const restored = countSessions(path.join(homeR, "sessions.json"));
      report.counts.restoredSessions = restored.count;
      if (!srcSessions.present && !restored.present) return { result: "NOTE", detail: "sessions.json absent in source and restored (counts only)" };
      return restored.present && restored.count === srcSessions.count
        ? { detail: `restored sessions count ${restored.count} == source ${srcSessions.count} (counts only, no digests shown)` }
        : { result: "FAIL", detail: `sessions count source=${srcSessions.count} restored=${restored.count}` };
    }, false);

    if (await portListening(port)) {
      step("boot-ping", "FAIL", 0, `port ${port} already listening`);
      throw new Halt("boot-ping");
    }
    const bootStart = Date.now();
    child = spawn(process.execPath, [DAEMON_ENTRY, "http://localhost:3000", "--no-open"], {
      cwd: REPO_DIR,
      env: {
        PATH: process.env.PATH || "",
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        WINKIT_HOME: homeR,
        WINKIT_PORT: String(port),
        WINKIT_HOST: "127.0.0.1",
        WINKIT_DEFER_DOCKER_START: "1",
        WINKIT_NO_AUTO_DOCKER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (d) => { buffer = (buffer + d.toString()).slice(-131072); };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    await timed("boot-ping", async () => {
      const health = await pollHealth({ port, timeoutMs: timeoutSec * 1000, intervalMs: 250 });
      report.daemon = { version: health.body?.version || null, attempts: health.attempts };
      report.durationsMs.bootToPing = Date.now() - bootStart;
      report.durationsMs.recoveryClock = Date.now() - t0;
      return health.ok
        ? { detail: `ping OK version=${health.body.version} in ${report.durationsMs.bootToPing}ms; recovery clock (drill start → ping) ${report.durationsMs.recoveryClock}ms` }
        : { result: "FAIL", detail: `no /ping in ${timeoutSec}s (last=${health.lastError}; tail=${sanitize(buffer.trim().split("\n").slice(-2).join(" | "))})` };
    });

    await timed("pair-runs", async () => {
      const deadline = Date.now() + 10000;
      let code = null;
      while (!code && Date.now() < deadline) {
        const m = buffer.match(/#pair=([A-Za-z0-9_-]{16,})/);
        if (m) code = m[1];
        else await sleep(100);
      }
      if (!code) return { result: "FAIL", detail: "no pairing code in daemon stdout" };
      const pairRes = await fetch(`http://127.0.0.1:${port}/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const pairBody = await pairRes.json().catch(() => null);
      if (pairRes.status !== 200 || !pairBody?.token) return { result: "FAIL", detail: `pairing failed -> ${pairRes.status}` };
      const rr = await fetch(`http://127.0.0.1:${port}/runs`, { headers: { authorization: `Bearer ${pairBody.token}` } });
      const rb = await rr.json().catch(() => null);
      const actual = rr.status === 200 && Array.isArray(rb?.runs) ? rb.runs.length : null;
      report.runs = { expected: expectedRuns, actual };
      return actual === expectedRuns
        ? { detail: `paired; GET /runs 200 listing ${actual} run(s) (source ndjson count=${expectedRuns})` }
        : { result: "FAIL", detail: `GET /runs -> ${rr.status}, count=${actual} (expected ${expectedRuns})` };
    }, false);

    await timed("shutdown", async () => {
      try { child.kill("SIGTERM"); } catch {}
      const exited = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), 8000);
        child.once("exit", () => { clearTimeout(t); resolve(true); });
      });
      if (!exited) { try { child.kill("SIGKILL"); } catch {} }
      await sleep(150);
      const listening = await portListening(port);
      return exited && !listening
        ? { detail: "SIGTERM exit ok, port free" }
        : { result: "FAIL", detail: `exit=${exited} portFree=${!listening}` };
    });
  } catch (e) {
    if (!(e instanceof Halt)) step("drill-error", "FAIL", 0, String(e && e.message ? e.message : e));
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      try { child.kill("SIGKILL"); } catch {}
      await sleep(200);
    }
    if (preHashes) {
      const changed = CRITICAL_JSON.filter((name) => {
        const f = path.join(home, name);
        const now = fs.existsSync(f) ? hashFile(f) : null;
        return now !== preHashes[name];
      });
      step("original-unchanged", changed.length === 0 ? "PASS" : "FAIL", 0, changed.length ? `CHANGED during drill: ${changed.join(", ")}` : "source-home critical files byte-identical pre/post drill");
    }
    if (tempRoot && !opts.keepTemp) {
      try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    }
    const removed = tempRoot ? !fs.existsSync(tempRoot) : false;
    report.cleanup = { tempRoot, removed, kept: !!opts.keepTemp };
    step("cleanup", removed || opts.keepTemp ? "PASS" : "FAIL", 0, opts.keepTemp ? `kept via --keep-temp: ${tempRoot}` : removed ? `${tempRoot} gone` : `${tempRoot} STILL EXISTS`);
  }
  report.durationsMs.total = Date.now() - t0;
  report.ok = steps.every((s) => s.ok);
  return report;
}

function printHuman(report) {
  console.log(`WINKIT GRAND RESTORE DRILL 71 — ${report.ok ? "PASS" : "FAIL"}${report.fixture ? " (fixture)" : ""}`);
  console.log(`home: ${report.home}  port: ${report.port}  passphrase: ${report.passphraseSource}`);
  if (report.counts.bundle) console.log(`bundle: ${report.counts.bundle.entries} entries, ${report.counts.bundle.plaintextBytes} plaintext bytes -> ${report.counts.bundle.bundleBytes}-byte .wkenc sha256 ${report.counts.bundle.bundleSha256.slice(0, 12)}…`);
  if (report.durationsMs.recoveryClock) console.log(`recovery clock (drill start → /ping): ${report.durationsMs.recoveryClock}ms; drill total ${report.durationsMs.total}ms`);
  console.log("steps: step | result | ms | detail");
  for (const s of report.steps) console.log(`  ${s.id.padEnd(24)} ${s.result.padEnd(4)} ${String(s.ms).padStart(5)}ms  ${s.detail}`);
  if (report.counts.workspaces?.length) console.log(`workspaces: ${report.counts.workspaces.map((w) => `${w.id}=${w.files}f/${w.bytes}B`).join(", ")}`);
  if (report.runs) console.log(`runs: source ndjson=${report.runs.expected} restored /runs listed=${report.runs.actual}; sessions source=${report.counts.sourceSessions} restored=${report.counts.restoredSessions}`);
  if (report.cleanup) console.log(`temp: ${report.cleanup.tempRoot} removed=${report.cleanup.removed}`);
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { console.log(HELP); return 0; }
  try {
    const report = await runGrandDrill({ home: opts.home, fixture: opts.fixture, port: opts.port, timeout: opts.timeout, tempRoot: opts.tempRoot, keepTemp: opts.keepTemp });
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    return report.ok ? 0 : 1;
  } catch (e) {
    console.error(`error: ${sanitize(e.message || String(e))}`);
    return 1;
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(sanitize(String(e && e.stack ? e.stack : e))); process.exitCode = 1; });
}
