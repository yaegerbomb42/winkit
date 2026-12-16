#!/usr/bin/env node
// BUILDER-31 — backup drill for the Winkit state home.
//
// Proves, against the REAL home (default ~/.winkit), that the BUILDER-16
// snapshot machinery works end-to-end without touching the original:
//
//   snapshot (to a temp dir) → verifyManifest → restoreSnapshot into a
//   second temp home → compare critical files vs the originals →
//   byte-flip fuzz (verify must detect, restore must refuse)
//
// Safety invariants are asserted and halt the drill as FAIL:
//   - original critical files byte-identical before/after drill
//   - secret-shaped paths (agent-env/, *.pass, .env*) absent from manifest
//   - no writes outside the drill temp dirs (unless --in-place-snapshots)
//   - temp dirs removed afterwards (unless --keep-temp)
//
// All snapshot primitives are IMPORTED from ./16-update.mjs — this script
// reimplements none of them. See sprint/31-backupdrill.md for results/limits.
//
//   node scripts/backupdrill.mjs                 # human report
//   node scripts/backupdrill.mjs --json          # machine report only
//   node scripts/backupdrill.mjs --home ~/.winkit --in-place-snapshots

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { createSnapshot, verifyManifest, restoreSnapshot, hashFile } from "./update.mjs";

export const CRITICAL_JSON = ["sessions.json", "autonomous.json", "scheduler.json"];
const SECRET_PATH_RE = /(^agent-env\/|\/agent-env\/|[^/]*\.pass$|[^/]*\.sock$|^[^/]*\.env([^/]*)$|\/\.env[^/]*$)/;
const CREDENTIAL_ADJACENT_RE = /(^|\/)(token|[^/]*\.secret|[^/]*\.key|vault\.[^/]*|auth\.[^/]*)$/;

export function parseArgs(argv = []) {
  const opts = {
    home: path.join(os.homedir(), ".winkit"),
    inPlaceSnapshots: false,
    keepTemp: false,
    json: false,
    tempRoot: undefined,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) {
      flag = raw.slice(0, raw.indexOf("="));
      inline = raw.slice(raw.indexOf("=") + 1);
    }
    const value = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`);
      return argv[++i];
    };
    const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--in-place-snapshots": opts.inPlaceSnapshots = true; break;
      case "--keep-temp": opts.keepTemp = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      case "--temp-root": opts.tempRoot = path.resolve(expand(String(value()))); break;
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

const HELP = `Winkit backup drill (BUILDER-31) — snapshot → verify → restore → compare → fuzz,
against the real state home, writing only to temp dirs.

Usage:
  node scripts/backupdrill.mjs [options]

Options:
  --home <dir>            state home to drill (default ~/.winkit)
  --in-place-snapshots    snapshot into <home>/snapshots/ (kept) instead of a temp dir
  --keep-temp             keep the drill temp dir for inspection (default: removed + verified)
  --temp-root <dir>       parent dir for the drill temp dir (default: OS temp dir)
  --json                  print only the JSON report to stdout
  -h, --help

Exit codes: 0 drill PASS · 1 drill/invariant FAIL · 2 usage error.
See sprint/31-backupdrill.md.`;

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}

function listNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return null;
  }
}

function criticalHashes(home) {
  const out = {};
  for (const name of CRITICAL_JSON) {
    const file = path.join(home, name);
    out[name] = fs.existsSync(file) ? { present: true, sha256: hashFile(file), bytes: fs.statSync(file).size } : { present: false };
  }
  return out;
}

function compareCriticalJson(home, restoredHome) {
  const rows = [];
  for (const name of CRITICAL_JSON) {
    const orig = path.join(home, name);
    const rest = path.join(restoredHome, name);
    const origExists = fs.existsSync(orig);
    const restExists = fs.existsSync(rest);
    if (!origExists && !restExists) {
      rows.push({ name, status: "absent-both", ok: true, detail: "absent in original and restored" });
      continue;
    }
    if (origExists && !restExists) {
      rows.push({ name, status: "restored-missing", ok: false, detail: "present in original, missing after restore" });
      continue;
    }
    if (!origExists && restExists) {
      rows.push({ name, status: "unexpected-restored", ok: false, detail: "absent in original, present after restore" });
      continue;
    }
    let a;
    let b;
    try {
      a = JSON.parse(fs.readFileSync(orig, "utf8"));
    } catch (e) {
      rows.push({ name, status: "parse-fail-original", ok: false, detail: `original does not parse: ${e.message}` });
      continue;
    }
    try {
      b = JSON.parse(fs.readFileSync(rest, "utf8"));
    } catch (e) {
      rows.push({ name, status: "parse-fail-restored", ok: false, detail: `restored does not parse: ${e.message}` });
      continue;
    }
    const equal = isDeepStrictEqual(a, b);
    rows.push({
      name,
      status: equal ? "match" : "mismatch",
      ok: equal,
      sha256: hashFile(orig),
      bytes: fs.statSync(orig).size,
      detail: equal ? `deep-equal, sha256 ${hashFile(orig).slice(0, 12)}…, ${fs.statSync(orig).size} bytes` : "JSON parses in both but is NOT deep-equal",
    });
  }
  return rows;
}

function listNdjson(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".ndjson")).sort();
  } catch {
    return [];
  }
  return names.map((name) => {
    const file = path.join(dir, name);
    return { name, file, mtimeMs: fs.statSync(file).mtimeMs };
  });
}

function compareRuns(home, restoredHome) {
  const orig = listNdjson(path.join(home, "runs"));
  const rest = listNdjson(path.join(restoredHome, "runs"));
  const pickNewest = (list) => [...list].sort((x, y) => (y.mtimeMs - x.mtimeMs) || x.name.localeCompare(y.name))[0] || null;
  // Newest is defined by the ORIGINAL side. Restored copies do not preserve
  // mtimes (copyFile semantics), so picking "newest" independently on the
  // restored side would compare hashes of two different files.
  const newestOrig = pickNewest(orig);
  let newest = null;
  if (newestOrig) {
    const shaOrig = hashFile(newestOrig.file);
    const restFile = path.join(restoredHome, "runs", newestOrig.name);
    const shaRest = fs.existsSync(restFile) ? hashFile(restFile) : null;
    newest = { name: newestOrig.name, shaMatch: shaRest !== null && shaOrig === shaRest, sha256: shaOrig };
  }
  const countMatch = orig.length === rest.length;
  const ok = countMatch && (newest ? newest.shaMatch : orig.length === 0);
  return {
    originalCount: orig.length,
    restoredCount: rest.length,
    countMatch,
    newest,
    ok,
  };
}

function secretHits(manifestPaths) {
  return manifestPaths.filter((p) => SECRET_PATH_RE.test(p));
}

function flipOneByte(file) {
  const before = hashFile(file);
  const buf = fs.readFileSync(file);
  if (buf.length === 0) fs.writeFileSync(file, "x");
  else {
    buf[0] ^= 0xff;
    fs.writeFileSync(file, buf);
  }
  return { before, after: hashFile(file) };
}

class Halt extends Error {
  constructor(checkId) {
    super(`invariant halted drill at ${checkId}`);
    this.checkId = checkId;
  }
}

/**
 * Run the full drill. Returns the report object; never throws for drill
 * failures (they are recorded as FAIL checks), only for programmer errors.
 */
export function runDrill(opts) {
  const startedAt = new Date();
  const t0 = Date.now();
  const timers = {};
  const checks = [];
  const report = {
    ok: false,
    drill: "winkit-backup-drill-31",
    home: opts.home,
    inPlaceSnapshots: !!opts.inPlaceSnapshots,
    keepTemp: !!opts.keepTemp,
    tempRoot: null,
    snapshotDir: null,
    snapshotKept: false,
    snapshot: null,
    credentialAdjacentIncluded: [],
    comparisons: { criticalJson: [], runs: null },
    fuzz: null,
    durationsMs: {},
    checks,
    cleanup: null,
  };
  const check = (id, label, ok, detail) => {
    checks.push({ id, label, ok: !!ok, detail: String(detail) });
    return !!ok;
  };
  const haltIfBad = (id, ok) => {
    if (!ok) throw new Halt(id);
  };

  let tempRoot = null;
  try {
    haltIfBad("home-exists", check("home-exists", "state home exists", fs.existsSync(opts.home) && fs.statSync(opts.home).isDirectory(), opts.home));

    const tempBase = opts.tempRoot || os.tmpdir();
    if (!fs.existsSync(tempBase)) throw new Error(`temp base does not exist: ${tempBase}`);
    tempRoot = fs.mkdtempSync(path.join(tempBase, "winkit31-drill-"));
    report.tempRoot = tempRoot;
    const snapshotsDir = path.join(opts.home, "snapshots");
    const snapshotParent = opts.inPlaceSnapshots ? snapshotsDir : path.join(tempRoot, "snapshots");
    report.snapshotParent = snapshotParent;
    const restoredHome = path.join(tempRoot, "restored");
    const fuzzDir = path.join(tempRoot, "fuzz-snapshot");
    const fuzzRestoreHome = path.join(tempRoot, "fuzz-restored");
    fs.mkdirSync(restoredHome, { recursive: true });
    fs.mkdirSync(fuzzRestoreHome, { recursive: true });

    const preHashes = criticalHashes(opts.home);
    report.preCritical = preHashes;
    const snapshotsListingBefore = listNames(snapshotsDir);

    // Confinement invariant (structural): everything except an explicit
    // --in-place-snapshots snapshot must live under the temp root.
    haltIfBad("temp-confinement", check(
      "temp-confinement", "no writes outside temp dirs",
      isInside(tempRoot, restoredHome) && isInside(tempRoot, fuzzDir) && (opts.inPlaceSnapshots || isInside(tempRoot, path.join(tempRoot, "snapshots"))),
      `tempRoot=${tempRoot}; restore/fuzz homes inside temp; snapshots ${opts.inPlaceSnapshots ? `in-place at ${snapshotsDir} (explicit flag)` : "inside temp"}`,
    ));

    // 1) Snapshot
    let snap;
    let t = Date.now();
    try {
      snap = createSnapshot(opts.home, snapshotParent, {});
    } catch (e) {
      check("snapshot", "createSnapshot (imported from 16-update.mjs)", false, e.message);
      throw new Halt("snapshot");
    }
    timers.snapshot = Date.now() - t;
    report.snapshotDir = snap.snapshotDir;
    report.snapshotKept = !!opts.inPlaceSnapshots;
    report.snapshot = {
      files: snap.manifest.fileCount,
      bytes: snap.manifest.totalBytes,
      skipped: (snap.manifest.skipped || []).length,
      manifestFiles: snap.manifest.files.map((f) => f.path),
    };
    check("snapshot", "createSnapshot (imported from 16-update.mjs)", true, `${snap.manifest.fileCount} files, ${snap.manifest.totalBytes} bytes -> ${snap.snapshotDir}`);

    // 2) Verify the copy
    t = Date.now();
    const v = verifyManifest(snap.snapshotDir);
    timers.verify = Date.now() - t;
    haltIfBad("snapshot-verify", check("snapshot-verify", "verifyManifest on snapshot copy", v.ok && v.checked === snap.manifest.fileCount, `checked ${v.checked}/${snap.manifest.fileCount}${v.ok ? "" : `: ${v.errors[0] || "errors"}`}`));

    // Invariant: secret-shaped paths excluded from the manifest.
    const hits = secretHits(report.snapshot.manifestFiles);
    haltIfBad("secret-exclusion", check("secret-exclusion", "no secret-shaped paths in manifest (agent-env/, *.pass, .env*)", hits.length === 0, hits.length ? `FOUND: ${hits.slice(0, 5).join(", ")}` : "none of agent-env/, *.pass, *.sock, .env* present"));
    report.credentialAdjacentIncluded = report.snapshot.manifestFiles.filter((p) => CREDENTIAL_ADJACENT_RE.test(p));
    check("credential-adjacent", "credential-adjacent top-level files included by 16-update policy (informational)", true, report.credentialAdjacentIncluded.length ? report.credentialAdjacentIncluded.join(", ") : "none");

    // 3) Restore into a second temp home
    t = Date.now();
    let restored;
    try {
      restored = restoreSnapshot(snap.snapshotDir, restoredHome);
    } catch (e) {
      check("restore", "restoreSnapshot into second temp home", false, e.message);
      throw new Halt("restore");
    }
    timers.restore = Date.now() - t;
    haltIfBad("restore", check("restore", "restoreSnapshot into second temp home", restored.restored === snap.manifest.fileCount, `${restored.restored}/${snap.manifest.fileCount} files, ${restored.bytes} bytes`));

    // 4) Compare critical files vs originals
    t = Date.now();
    report.comparisons.criticalJson = compareCriticalJson(opts.home, restoredHome);
    for (const row of report.comparisons.criticalJson) {
      check(`compare-${row.name}`, `critical JSON ${row.name}: parse + deep-equal`, row.ok, row.detail);
    }
    report.comparisons.runs = compareRuns(opts.home, restoredHome);
    const runs = report.comparisons.runs;
    check("compare-runs", "runs/*.ndjson count + newest sha256", runs.ok, `original=${runs.originalCount} restored=${runs.restoredCount} newest=${runs.newest ? `${runs.newest.name} sha ${runs.newest.sha256.slice(0, 12)}… match=${runs.newest.shaMatch}` : "(none)"}`);
    timers.compare = Date.now() - t;

    // 5) Snapshot-integrity fuzz: flip one byte in a COPY of the snapshot.
    t = Date.now();
    const target = report.snapshot.manifestFiles.includes("sessions.json")
      ? "sessions.json"
      : (report.snapshot.manifestFiles.filter((p) => p.endsWith(".json")).sort((a, b) => a.length - b.length)[0] || report.snapshot.manifestFiles[0]);
    let fuzzOk = true;
    let fuzzDetail = "";
    if (!target) {
      fuzzOk = false;
      fuzzDetail = "manifest is empty — nothing to fuzz";
    } else {
      fs.cpSync(snap.snapshotDir, fuzzDir, { recursive: true });
      const flip = flipOneByte(path.join(fuzzDir, "files", ...target.split("/")));
      const fv = verifyManifest(fuzzDir);
      const detected = !fv.ok && flip.before !== flip.after && fv.errors.join(" ").includes(target);
      let restoreRefused = false;
      let restoreWroteTarget = false;
      try {
        restoreSnapshot(fuzzDir, fuzzRestoreHome);
      } catch {
        restoreRefused = true;
      }
      restoreWroteTarget = fs.existsSync(path.join(fuzzRestoreHome, ...target.split("/")));
      fuzzOk = detected && restoreRefused && !restoreWroteTarget;
      fuzzDetail = `target=${target} byte flipped (sha changed=${flip.before !== flip.after}); verifyManifest detected=${detected} (${fv.errors[0] || "no error reported"}); restoreRefused=${restoreRefused}; restoreWroteTarget=${restoreWroteTarget}`;
      report.fuzz = { target, detected, restoreRefused, restoreWroteTarget, verifyErrors: fv.errors };
    }
    timers.fuzz = Date.now() - t;
    haltIfBad("fuzz", check("fuzz-integrity", "byte-flip fuzz: verify detects mismatch, restore refuses", fuzzOk, fuzzDetail));

    // Invariant: original critical files byte-identical after the drill.
    const postHashes = criticalHashes(opts.home);
    report.postCritical = postHashes;
    const changed = CRITICAL_JSON.filter((name) => {
      const a = preHashes[name];
      const b = postHashes[name];
      return a.present !== b.present || (a.present && a.sha256 !== b.sha256);
    });
    haltIfBad("original-unchanged", check("original-unchanged", "original critical files byte-identical pre/post drill", changed.length === 0, changed.length ? `CHANGED during drill: ${changed.join(", ")} (live daemon write? re-run when idle)` : `${CRITICAL_JSON.filter((n) => preHashes[n].present).join(", ") || "(none present)"} unchanged`));

    if (!opts.inPlaceSnapshots) {
      const after = listNames(snapshotsDir);
      haltIfBad("no-home-writes", check("no-home-writes", "real home snapshots/ untouched (no in-place snapshot)", isDeepStrictEqual(beforeOr(snapshotsListingBefore), beforeOr(after)), `before=${JSON.stringify(snapshotsListingBefore)} after=${JSON.stringify(after)}`));
    } else {
      check("no-home-writes", "in-place snapshots explicitly allowed", true, `snapshot kept at ${snap.snapshotDir}`);
    }
  } catch (e) {
    if (e instanceof Halt) {
      check("halt", "drill halted", false, e.message);
    } else {
      check("drill-error", "unexpected drill error", false, String(e && e.message ? e.message : e));
    }
  } finally {
    if (tempRoot) {
      if (!opts.keepTemp) {
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* verified below */ }
      }
      const removed = !fs.existsSync(tempRoot);
      report.cleanup = { tempRoot, removed, kept: !!opts.keepTemp };
      if (!opts.keepTemp) check("temp-cleanup", "temp dir removed and verified gone", removed, removed ? `${tempRoot} gone` : `${tempRoot} STILL EXISTS`);
    }
  }
  timers.total = Date.now() - t0;
  report.durationsMs = timers;
  report.durationMs = timers.total;
  report.startedAt = startedAt.toISOString();
  report.ok = checks.every((c) => c.ok);
  return report;
}

function beforeOr(v) {
  return v === undefined ? null : v;
}

function printHuman(report) {
  console.log(`WINKIT BACKUP DRILL 31 — ${report.ok ? "PASS" : "FAIL"}`);
  console.log(`home: ${report.home}`);
  if (report.snapshot) console.log(`snapshot: ${report.snapshot.files} files, ${report.snapshot.bytes} bytes, ${report.snapshot.skipped} skipped entries -> ${report.snapshotDir}${report.snapshotKept ? " (KEPT, in-place)" : " (temp, removed with drill dir)"}`);
  const d = report.durationsMs || {};
  console.log(`duration: total ${report.durationMs}ms (snapshot ${d.snapshot ?? "?"}ms, verify ${d.verify ?? "?"}ms, restore ${d.restore ?? "?"}ms, compare ${d.compare ?? "?"}ms, fuzz ${d.fuzz ?? "?"}ms)`);
  console.log("checks:");
  for (const c of report.checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.id.padEnd(24)} ${c.detail}`);
  if (report.comparisons && report.comparisons.runs) {
    const r = report.comparisons.runs;
    console.log(`runs: ndjson original=${r.originalCount} restored=${r.restoredCount} newest=${r.newest ? r.newest.name : "(none)"}`);
  }
  if (report.fuzz) console.log(`fuzz: target=${report.fuzz.target} detected=${report.fuzz.detected} restoreRefused=${report.fuzz.restoreRefused}`);
  if (report.cleanup) console.log(`temp: ${report.cleanup.tempRoot} removed=${report.cleanup.removed}${report.cleanup.kept ? " (KEPT via --keep-temp)" : ""}`);
}

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  const report = runDrill(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  return report.ok ? 0 : 1;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) process.exitCode = main();
