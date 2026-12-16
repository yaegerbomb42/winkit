#!/usr/bin/env node
// 68-storehealth — snapshot-diff + sampled integrity health for winkit backup stores.
//
//   node scripts/storehealth.mjs snapshot [--home H] [--dest D …] [--extra-root D …] [--out file] [--now ISO] [--json]
//   node scripts/storehealth.mjs check    [--home H] [--dest D …] [--extra-root D …] [--snapshot file]
//                                           [--sample N] [--fail-on-warn] [--fail-no-backups] [--now ISO] [--json]
//
// Inventory source: scripts/stores.mjs has NO exports and self-executes on import
// (main() runs process.exit), so it cannot be imported safely. This tool therefore
// shell-runs `node scripts/stores.mjs --json` (forwarding --home/--dest/--extra-root/
// --now) and parses its JSON — the documented choice. CAS sample-verification reads
// manifest files directly (60 does not expose per-manifest blob refs in its JSON).
//
// Default snapshot path: logs/68-health-snapshot.json (next to this file); --snapshot/--out override.
// Default check clock: the live inventory's generatedAt (or --now, forwarded to 60).
//
// Diff rules (findings carry level+rule; exit 1 iff any FAIL, or any WARN with --fail-on-warn):
//   NEW store                     WARN   (appeared since snapshot)
//   VANISHED store                WARN   'vanished (deleted or moved?)' — may be legit retention
//   SIZE-DELTA >20%               WARN
//   AGE: newest manifest >7d      WARN   'no new backup in >7d'   (backup kinds only)
//        newest manifest >30d     FAIL
//   RISK-NEW                      FAIL   store entered the unencrypted-credential-bearing risk list
//   ENC-REGRESSION                FAIL   was encrypted-bundle, now plaintext/unknown at same kind+path
//   NO-BACKUPS-EXIST              WARN   no backup-kind store exists at all (state-home only);
//                                        FAIL with --fail-no-backups. Absence of backups is a
//                                        warning, not a failure: the live home is not a backup.
// Health checks (sampled integrity, always run by check):
//   ws42/core46  sample up to --sample blobs (default 5), deterministic oldest-manifest-first,
//                hash vs manifest sha256 — missing/corrupt = FAIL naming store+sha
//   wkenc        header line parses as v1 scrypt bundle — else FAIL (no passphrase needed)
//   home16       manifest parses + files/ exists with count>0 (missing manifest FAIL, empty WARN)
//   arch25       ARCHIVE-MANIFEST parses + ≥1 listed file exists (missing listed file FAIL)
//   state-home / plain-backup / unknown-dest  SKIP with reason

import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STORES_SCRIPT = path.join(HERE, "stores.mjs");
const DEFAULT_SNAPSHOT = path.join(HERE, "..", "logs", "68-health-snapshot.json");
const DAY = 86_400_000;
const SHA_RE = /^[0-9a-f]{64}$/;
const BACKUP_KINDS = new Set(["home16", "arch25", "ws42", "core46", "wkenc", "plain-backup", "unknown-dest"]);

/* ───────────────────────── inventory via 60 subprocess ───────────────────────── */

function runInventory(F) {
  return new Promise((resolve, reject) => {
    const args = [STORES_SCRIPT, "--json", "--home", F.homeAbs];
    for (const d of F.dests) args.push("--dest", d);
    for (const d of F.extraRoots) args.push("--extra-root", d);
    if (F.now) args.push("--now", F.now);
    execFile(process.execPath, args, { maxBuffer: 1 << 26, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`60-stores inventory failed (exit ${err.code}): ${String(stderr || stdout || "").slice(0, 300)}`));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error(`60-stores --json unparseable: ${e.message}`)); }
    });
  });
}

function toSnapshot(inv) {
  const stores = inv.stores.map((s) => ({
    kind: s.kind, path: s.path, bytes: s.bytes, manifests: s.manifestCount, blobs: s.blobs,
    credentialBearing: s.credentialBearing, encrypted: s.encryption === "encrypted-bundle",
    encryption: s.encryption, newestManifestAt: s.newestManifestAt,
  })).sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
  return {
    tool: "68-storehealth", version: 1, takenAt: inv.generatedAt,
    home: inv.home, destRootsSearched: inv.destRootsSearched, extraRootsSearched: inv.extraRootsSearched,
    stores,
    rollup: {
      totalBackupBytes: inv.rollup.totalBackupBytes,
      riskList: inv.rollup.unencryptedCredentialBearing.map((r) => `${r.kind}:${r.path}`).sort(),
    },
  };
}

/* ───────────────────────── diff ───────────────────────── */

function diffSnapshots(snap, live, F) {
  const findings = [];
  const add = (level, rule, store, detail) => findings.push({ level, rule, store, detail });
  const key = (s) => `${s.kind}:${s.path}`;
  const snapMap = new Map(snap.stores.map((s) => [key(s), s]));
  const liveMap = new Map(live.stores.map((s) => [key(s), s]));
  const now = Date.parse(live.takenAt);

  for (const s of live.stores) {
    if (!snapMap.has(key(s))) add("WARN", "NEW", `${s.kind} ${s.path}`, "store appeared since snapshot");
  }
  for (const s of snap.stores) {
    if (!liveMap.has(key(s))) add("WARN", "VANISHED", `${s.kind} ${s.path}`, "vanished (deleted or moved?) — may be legit retention");
  }

  const snapRisk = new Set(snap.rollup?.riskList || []);
  for (const r of live.rollup.riskList) {
    if (!snapRisk.has(r)) add("FAIL", "RISK-NEW", r, "new unencrypted credential-bearing store (60 risk-list semantics)");
  }

  for (const s of live.stores) {
    const prev = snapMap.get(key(s));
    if (prev) {
      if (prev.encrypted === true && !s.encrypted) {
        add("FAIL", "ENC-REGRESSION", `${s.kind} ${s.path}`, `was encrypted (${prev.encryption}), now ${s.encryption}`);
      }
      const delta = prev.bytes > 0 ? Math.abs(s.bytes - prev.bytes) / prev.bytes : (s.bytes > 0 ? Infinity : 0);
      if (delta > 0.2) {
        add("WARN", "SIZE-DELTA", `${s.kind} ${s.path}`, `${prev.bytes} -> ${s.bytes} B (${prev.bytes ? Math.round(delta * 100) : "new"}${prev.bytes ? "%" : ""} change)`);
      }
    }
    if (BACKUP_KINDS.has(s.kind) && s.newestManifestAt) {
      const ageD = (now - Date.parse(s.newestManifestAt)) / DAY;
      if (ageD > 30) add("FAIL", "AGE>30d", `${s.kind} ${s.path}`, `no new backup in ${ageD.toFixed(1)}d (newest manifest ${s.newestManifestAt})`);
      else if (ageD > 7) add("WARN", "AGE>7d", `${s.kind} ${s.path}`, `no new backup in ${ageD.toFixed(1)}d (newest manifest ${s.newestManifestAt})`);
    }
  }

  if (!live.stores.some((s) => BACKUP_KINDS.has(s.kind))) {
    add(F.failNoBackups ? "FAIL" : "WARN", "NO-BACKUPS-EXIST", "(all backup kinds)",
      "no backup stores exist — only the live state home (absence is a warning, not a failure, unless --fail-no-backups)");
  }
  return findings;
}

/* ───────────────────────── sampled health ───────────────────────── */

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}
function readHeaderLine(p) {
  let fd;
  try { fd = fs.openSync(p, "r"); } catch { return null; }
  try {
    const chunks = [];
    let total = 0;
    const buf = Buffer.alloc(4096);
    while (total < 65536) {
      const n = fs.readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) break;
      const slice = buf.subarray(0, n);
      const nl = slice.indexOf(0x0a);
      if (nl >= 0) { chunks.push(slice.subarray(0, nl)); break; }
      chunks.push(Buffer.from(slice));
      total += n;
    }
    const h = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return h && h.v === 1 && typeof h.kdf === "string" && typeof h.tool === "string" ? h : null;
  } catch { return null; }
  finally { try { fs.closeSync(fd); } catch {} }
}
function walkFileCount(root) {
  let n = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) { try { for (const e of fs.readdirSync(p)) stack.push(path.join(p, e)); } catch {} continue; }
    if (st.isFile()) n++;
  }
  return n;
}
function subdirsOf(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => path.join(abs, e.name)).sort(); }
  catch { return []; }
}

/** Collect {sha256, takenAtMs, rel} refs from CAS manifests under a dest root for one kind. */
function casRefs(destAbs, kind) {
  const refs = [];
  const harvest = (manifestPath) => {
    let m;
    try { m = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch { return; }
    const ts = Date.parse(m.takenAt || m.createdAt || "") || 0;
    for (const f of m.files || []) {
      const sha = String(f.sha256 || "").toLowerCase();
      if (SHA_RE.test(sha)) refs.push({ sha256: sha, takenAtMs: ts, rel: String(f.rel ?? f.path ?? "?") });
    }
  };
  if (kind === "ws42") {
    for (const wsDir of subdirsOf(destAbs)) {
      const mansDir = path.join(wsDir, "manifests");
      let files = [];
      try { files = fs.readdirSync(mansDir).filter((n) => n.endsWith(".json")).map((n) => path.join(mansDir, n)); } catch {}
      if (!files.length) {
        const single = path.join(wsDir, "manifest.json");
        try { fs.lstatSync(single); files = [single]; } catch {}
      }
      files.forEach(harvest);
    }
  } else {
    for (const dir of subdirsOf(destAbs)) {
      if (path.basename(dir) === "_blobs") continue;
      if (fs.existsSync(path.join(dir, "manifests"))) continue; // ws42 workspace dir, not core46
      const p = path.join(dir, "manifest.json");
      try { fs.lstatSync(p); } catch { continue; }
      let m = null;
      try { m = JSON.parse(fs.readFileSync(p, "utf8")); } catch {}
      if (m?.tool === "42-wsbackup") continue;
      harvest(p);
    }
  }
  return refs;
}

async function healthCheckStore(s, F) {
  const base = { kind: s.kind, path: s.path };
  if (s.kind === "state-home") return { ...base, level: "SKIP", status: "SKIP", detail: "live state home — sampled integrity n/a (use 16/46 verify for snapshots)" };
  if (s.kind === "plain-backup" || s.kind === "unknown-dest") return { ...base, level: "SKIP", status: "SKIP", detail: "no manifest to sample against; size-only inventory" };

  try {
    if (s.kind === "ws42" || s.kind === "core46") {
      const refs = casRefs(s.path, s.kind);
      const distinct = new Map();
      for (const r of refs) if (!distinct.has(r.sha256)) distinct.set(r.sha256, r);
      const ordered = [...distinct.values()].sort((a, b) => a.takenAtMs - b.takenAtMs || a.sha256.localeCompare(b.sha256));
      const sample = ordered.slice(0, F.sample);
      if (!sample.length) return { ...base, level: "WARN", status: "WARN", detail: "no blob refs in manifests to sample" };
      for (const r of sample) {
        const blobAbs = path.join(s.path, "_blobs", r.sha256);
        let st = null;
        try { st = fs.lstatSync(blobAbs); } catch {}
        if (!st || st.isSymbolicLink() || !st.isFile()) return { ...base, level: "FAIL", status: "FAIL", detail: `blob ${r.sha256.slice(0, 16)}… (${r.rel}) missing/not-regular in CAS store` };
        const h = await sha256File(blobAbs);
        if (h !== r.sha256) return { ...base, level: "FAIL", status: "FAIL", detail: `blob ${r.sha256.slice(0, 16)}… (${r.rel}) hashes to ${h.slice(0, 12)}… (corrupt)` };
      }
      return { ...base, level: "PASS", status: "PASS", detail: `sampled ${sample.length}/${ordered.length} blob(s) oldest-first, all hash-verified` };
    }

    if (s.kind === "wkenc") {
      const h = readHeaderLine(s.path);
      return h
        ? { ...base, level: "PASS", status: "PASS", detail: `wkenc v${h.v} ${h.kdf} tool=${h.tool} createdAt=${h.createdAt || "?"}` }
        : { ...base, level: "FAIL", status: "FAIL", detail: "unparseable .wkenc header line" };
    }

    if (s.kind === "home16") {
      const dirs = subdirsOf(s.path);
      if (!dirs.length) return { ...base, level: "WARN", status: "WARN", detail: "snapshots root present but no snapshot dirs" };
      for (const dir of dirs) {
        const mp = path.join(dir, "manifest.json");
        try { fs.lstatSync(mp); } catch { return { ...base, level: "FAIL", status: "FAIL", detail: `snapshot ${path.basename(dir)} has no manifest.json` }; }
        try { JSON.parse(fs.readFileSync(mp, "utf8")); } catch { return { ...base, level: "FAIL", status: "FAIL", detail: `snapshot ${path.basename(dir)} manifest unparseable` }; }
        const n = walkFileCount(path.join(dir, "files"));
        if (n === 0) return { ...base, level: "WARN", status: "WARN", detail: `snapshot ${path.basename(dir)} has empty/missing files/ payload` };
      }
      return { ...base, level: "PASS", status: "PASS", detail: `${dirs.length} snapshot(s): manifest present+parseable, files/ non-empty` };
    }

    if (s.kind === "arch25") {
      const dirs = subdirsOf(s.path);
      if (!dirs.length) return { ...base, level: "WARN", status: "WARN", detail: "archive root present but no archive dirs" };
      for (const dir of dirs) {
        const mp = path.join(dir, "ARCHIVE-MANIFEST.json");
        let m = null;
        try { m = JSON.parse(fs.readFileSync(mp, "utf8")); } catch { return { ...base, level: "FAIL", status: "FAIL", detail: `archive ${path.basename(dir)} manifest missing/unparseable` }; }
        const files = m.files || [];
        if (!files.length) return { ...base, level: "WARN", status: "WARN", detail: `archive ${path.basename(dir)} manifest lists no files` };
        for (const f of files) {
          const rel = f.rel ?? f.path;
          let st = null;
          try { st = fs.lstatSync(path.join(dir, rel)); } catch {}
          if (!st || !st.isFile()) return { ...base, level: "FAIL", status: "FAIL", detail: `archive ${path.basename(dir)} listed file missing: ${rel}` };
        }
      }
      return { ...base, level: "PASS", status: "PASS", detail: `${dirs.length} archive(s) parseable with listed files present` };
    }
  } catch (e) {
    return { ...base, level: "FAIL", status: "FAIL", detail: `health check errored: ${e.message}` };
  }
  return { ...base, level: "SKIP", status: "SKIP", detail: "no health rule for this kind" };
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage:
  node scripts/storehealth.mjs snapshot [--home H] [--dest D …] [--extra-root D …] [--out file] [--now ISO] [--json]
  node scripts/storehealth.mjs check    [--home H] [--dest D …] [--extra-root D …] [--snapshot file] [--sample N] [--fail-on-warn] [--fail-no-backups] [--now ISO] [--json]
Default snapshot: logs/68-health-snapshot.json. Inventory is delegated to scripts/stores.mjs --json (60 exports nothing and self-executes on import).`;

function parseArgs(argv) {
  const F = { cmd: null, home: null, dests: [], extraRoots: [], now: null, out: null, snapshot: null, sample: 5, failOnWarn: false, failNoBackups: false, json: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "snapshot" || a === "check") && !F.cmd) { F.cmd = a; continue; }
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--fail-on-warn": F.failOnWarn = true; break;
      case "--fail-no-backups": F.failNoBackups = true; break;
      case "--home": F.home = take(); break;
      case "--dest": case "--dest-root": F.dests.push(path.resolve(take())); break;
      case "--extra-root": F.extraRoots.push(path.resolve(take())); break;
      case "--now": F.now = take(); break;
      case "--out": F.out = take(); break;
      case "--snapshot": F.snapshot = take(); break;
      case "--sample": {
        const n = Number(take());
        if (!Number.isFinite(n) || n < 0) throw new Error("--sample needs a non-negative number");
        F.sample = Math.floor(n);
        break;
      }
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  if (!F.cmd) throw new Error("a command is required: snapshot | check");
  F.homeAbs = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  F.snapshotAbs = path.resolve(F.snapshot || F.out || DEFAULT_SNAPSHOT);
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  let inv;
  try { inv = await runInventory(F); }
  catch (e) { console.error(`inventory failed: ${e.message}`); return 1; }
  const live = toSnapshot(inv);

  if (F.cmd === "snapshot") {
    await fsp.mkdir(path.dirname(F.snapshotAbs), { recursive: true });
    await fsp.writeFile(F.snapshotAbs, JSON.stringify(live, null, 2));
    if (F.json) console.log(JSON.stringify({ command: "snapshot", snapshot: F.snapshotAbs, ...live }, null, 2));
    else console.log(`health snapshot written: ${F.snapshotAbs} (${live.stores.length} store(s), takenAt=${live.takenAt})`);
    return 0;
  }

  // check
  let snap;
  try { snap = JSON.parse(fs.readFileSync(F.snapshotAbs, "utf8")); }
  catch (e) {
    console.error(`check REFUSED — cannot read snapshot ${F.snapshotAbs} (${e.code || e.message}). Run snapshot first.`);
    return 1;
  }
  if (snap.tool !== "68-storehealth" || !Array.isArray(snap.stores)) {
    console.error(`check REFUSED — ${F.snapshotAbs} is not a 68-storehealth snapshot`);
    return 1;
  }

  const findings = diffSnapshots(snap, live, F);
  const health = [];
  for (const s of live.stores) health.push(await healthCheckStore(s, F));

  const fails = findings.filter((f) => f.level === "FAIL").length + health.filter((h) => h.level === "FAIL").length;
  const warns = findings.filter((f) => f.level === "WARN").length + health.filter((h) => h.level === "WARN").length;
  const verdict = fails > 0 ? "FAIL" : (warns > 0 ? "PASS-WITH-WARNINGS" : "PASS");
  const exitCode = fails > 0 || (warns > 0 && F.failOnWarn) ? 1 : 0;

  if (F.json) {
    console.log(JSON.stringify({
      command: "check", snapshot: F.snapshotAbs, snapshotTakenAt: snap.takenAt, liveTakenAt: live.takenAt,
      findings, health, counts: { fail: fails, warn: warns }, verdict,
    }, null, 2));
  } else {
    console.log(`store health check — snapshot ${snap.takenAt} vs live ${live.takenAt}`);
    console.log(`\nDIFF FINDINGS`);
    if (!findings.length) console.log("  (no changes)");
    for (const f of findings) console.log(`  ${f.level.padEnd(4)} ${f.rule.padEnd(16)} ${f.store} — ${f.detail}`);
    console.log(`\nHEALTH CHECKS (sampled integrity)`);
    for (const h of health) console.log(`  ${h.level.padEnd(4)} ${h.kind} ${h.path} — ${h.detail}`);
    console.log(`\nVERDICT ${verdict} (${fails} fail, ${warns} warn)${exitCode ? " → exit 1" : ""}`);
  }
  return exitCode;
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("storehealth error:", e && e.message ? e.message : e); process.exit(1); },
);
