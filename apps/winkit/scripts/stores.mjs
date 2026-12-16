#!/usr/bin/env node
// 60-stores — READ-ONLY inventory of every winkit backup/state store it can find.
//
//   node scripts/stores.mjs [--home ~/.winkit] [--dest <root> …] [--extra-root <dir> …]
//                             [--now ISO] [--json] [--out-md report.md] [--fail-on-unencrypted-credentialed]
//
// Discovered kinds (a store is identified by its manifest files / _blobs, never assumed):
//   state-home  the live <home> itself: per-subdir sizes/newest, credential evidence by filename
//   home16      <home>/snapshots/<stamp>-<sha7>/manifest.json                    (sprint/16)
//   arch25      <home>/archive/<id>-<date>/ARCHIVE-MANIFEST.json                 (sprint/25)
//   ws42        <dest>/<workspace>/manifests/<ts>.json (+ <dest>/_blobs/)        (sprint/42)
//   core46      <dest>/<timestamp>/manifest.json (+ <dest>/_blobs/)              (sprint/46)
//   wkenc       *.wkenc under searched roots — ONLY the JSON header line is parsed
//               ({v,kdf,createdAt,tool} per sprint/58 format v1); never decrypted,
//               no passphrase needed or used
//   plain-backup  winkit*-named .tar/.tar.gz/.tgz/.zip files or dirs under --extra-root
//   unknown-dest  a dest root with _blobs/ but no recognizable manifests
// Dest search roots: explicit --dest/--dest-root flags plus <home>/backups when present.
// The filesystem is never scanned wholesale. Exit 0 on success (report-only);
// --fail-on-unencrypted-credentialed exits 1 iff the risk list is non-empty.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const DAY = 86_400_000;
const SHA_RE = /^[0-9a-f]{64}$/;
// Same credential heuristic as sprint/46-corebackup (CREDENTIAL_RE).
const CREDENTIAL_RE = /(^|\/)(token|proxy-token|local-pair|auth\.[^/]*|vault\.[^/]*|[^/]*\.secret|[^/]*\.key)$/;
const SECRET_NAME_RE = /(^|\/)(\.env(\..*)?|[^/]*\.pem|[^/]*\.pass|[^/]*\.key)$/;
const STATE_CRED_NAMES = new Set(["vault.enc", "vault.key", "auth.secret", "token", "sessions.json"]);
const KIND_ORDER = ["state-home", "home16", "arch25", "ws42", "core46", "wkenc", "plain-backup", "unknown-dest"];

/* ───────────────────────── helpers ───────────────────────── */

function walkStats(root) {
  let bytes = 0, newest = 0, files = 0, links = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    newest = Math.max(newest, st.mtimeMs);
    if (st.isSymbolicLink()) { bytes += st.size; links++; continue; }
    if (st.isDirectory()) { try { for (const e of fs.readdirSync(p)) stack.push(path.join(p, e)); } catch (e) { if (e.code !== "ENOENT") console.error(`[stores] unreadable dir skipped in stats walk: ${p} (${e.code || e.message})`); } continue; }
    if (st.isFile()) { files++; bytes += st.size; }
  }
  return { bytes, newest, files, links };
}
function modeNote(abs) {
  try {
    const st = fs.lstatSync(abs);
    const m = st.mode & 0o777;
    return { mode: "0" + m.toString(8), accessible: (m & 0o077) !== 0, note: (m & 0o077) !== 0 ? "group/world accessible" : "private (no group/world bits)" };
  } catch { return { mode: null, accessible: null, note: "unreadable" }; }
}
function subdirs(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => path.join(abs, e.name)).sort(); }
  catch { return []; }
}
function readManifest(p) {
  try {
    const m = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!m || typeof m !== "object" || !Array.isArray(m.files)) return { manifest: null, error: "no files[] array" };
    return { manifest: m };
  } catch (e) { return { manifest: null, error: String(e.message || e).slice(0, 120) }; }
}
function manifestTs(m, fallbackMs) {
  for (const k of ["takenAt", "createdAt", "appliedAt"]) {
    const v = Date.parse(m?.[k] || "");
    if (Number.isFinite(v)) return { ms: v, source: k };
  }
  return fallbackMs !== null && fallbackMs !== undefined ? { ms: fallbackMs, source: "fallback" } : null;
}
function manifestEntries(m) {
  const out = [];
  for (const f of m?.files || []) {
    const sha = String(f?.sha256 || "").toLowerCase();
    const size = f?.size ?? f?.bytes;
    out.push({ rel: String(f?.rel ?? f?.path ?? "?"), sha256: SHA_RE.test(sha) ? sha : null, size: Number.isFinite(size) ? size : null });
  }
  return out;
}
function agesOf(timestamps, now) {
  const valid = timestamps.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (!valid.length) return { count: 0, newestAgeDays: null, oldestAgeDays: null, newestISO: null, oldestISO: null };
  return {
    count: valid.length,
    newestAgeDays: Math.round(((now - valid[valid.length - 1]) / DAY) * 10) / 10,
    oldestAgeDays: Math.round(((now - valid[0]) / DAY) * 10) / 10,
    newestISO: new Date(valid[valid.length - 1]).toISOString(),
    oldestISO: new Date(valid[0]).toISOString(),
  };
}
function finalizeStore(base, timestamps) {
  const a = agesOf(timestamps, base._now);
  delete base._now;
  return {
    ...base,
    manifestCount: timestamps.length,
    newestManifestAt: a.newestISO, oldestManifestAt: a.oldestISO,
    newestAgeDays: a.newestAgeDays, oldestAgeDays: a.oldestAgeDays,
    stale: a.newestAgeDays !== null && a.newestAgeDays > 30,
  };
}
/** Credential evidence from a manifest's file list (path heuristics, documented). */
function credentialEvidenceFromEntries(entries) {
  const hits = [];
  for (const e of entries) {
    if (CREDENTIAL_RE.test(e.rel) || SECRET_NAME_RE.test(e.rel)) hits.push(e.rel);
  }
  return hits;
}

/* ───────────────────────── discovery ───────────────────────── */

function discoverStateHome(homeAbs, now) {
  const subdirsOut = [];
  let topFiles = [], homeCred = [];
  try {
    for (const e of fs.readdirSync(homeAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(homeAbs, e.name);
      if (STATE_CRED_NAMES.has(e.name) || /\.secret$/.test(e.name)) homeCred.push(e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) {
        const s = walkStats(p);
        subdirsOut.push({ name: e.name, path: p, bytes: s.bytes, files: s.files, newest: s.newest ? new Date(s.newest).toISOString() : null, mode: modeNote(p) });
      } else if (e.isFile()) {
        let st = null; try { st = fs.lstatSync(p); } catch {}
        topFiles.push({ name: e.name, bytes: st?.size ?? 0 });
      }
    }
  } catch (e) { if (e.code !== "ENOENT") console.error(`[stores] state home unreadable: ${homeAbs} (${e.code || e.message})`); }
  const total = walkStats(homeAbs);
  const mn = modeNote(homeAbs);
  return finalizeStore({
    _now: now,
    kind: "state-home", path: homeAbs, present: true,
    bytes: total.bytes, files: total.files, blobs: 0,
    credentialBearing: homeCred.length > 0,
    credentialEvidence: homeCred.map((n) => `home file: ${n}`),
    encryption: "plaintext-store",
    mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
    detail: { subdirs: subdirsOut, topLevelFiles: topFiles },
  }, total.newest ? [total.newest] : []);
}

function discoverHome16(homeAbs, now) {
  const root = path.join(homeAbs, "snapshots");
  if (!fs.existsSync(root)) return { store: null, absent: { kind: "home16", path: root, note: "no <home>/snapshots directory" } };
  const snapshots = [];
  const timestamps = [];
  const credEvidence = new Set();
  const allRefs = [];
  for (const dir of subdirs(root)) {
    const mp = path.join(dir, "manifest.json");
    try { fs.lstatSync(mp); } catch { continue; }
    const { manifest } = readManifest(mp);
    const ts = manifestTs(manifest, null);
    if (ts) timestamps.push(ts.ms);
    const entries = manifest ? manifestEntries(manifest) : [];
    for (const rel of credentialEvidenceFromEntries(entries)) credEvidence.add(rel);
    for (const e of entries) if (e.sha256) allRefs.push(e);
    snapshots.push({ name: path.basename(dir), dir, takenAt: ts ? new Date(ts.ms).toISOString() : null, bytes: walkStats(dir).bytes, broken: !manifest });
  }
  const w = walkStats(root);
  const mn = modeNote(root);
  const cred = [...credEvidence];
  return {
    store: finalizeStore({
      _now: now, kind: "home16", path: root, present: true,
      bytes: w.bytes, files: w.files, blobs: 0,
      credentialBearing: cred.length > 0, credentialEvidence: cred.slice(0, 10).concat(cred.length > 10 ? [`…(+${cred.length - 10} more)`] : []),
      encryption: "plaintext-store", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
      detail: { snapshots },
    }, timestamps),
    refs: allRefs.map((e) => ({ sha256: e.sha256, size: e.size })),
  };
}

function discoverArch25(homeAbs, now) {
  const root = path.join(homeAbs, "archive");
  if (!fs.existsSync(root)) return { store: null, absent: { kind: "arch25", path: root, note: "no <home>/archive directory" } };
  const archives = [];
  const timestamps = [];
  const credEvidence = new Set();
  for (const dir of subdirs(root)) {
    const mp = path.join(dir, "ARCHIVE-MANIFEST.json");
    try { fs.lstatSync(mp); } catch { continue; }
    const { manifest } = readManifest(mp);
    const m = path.basename(dir).match(/^(.*)-(\d{4})(\d{2})(\d{2})$/);
    const fallback = m ? Date.UTC(Number(m[2]), Number(m[3]) - 1, Number(m[4])) : null;
    const ts = manifestTs(manifest, fallback);
    if (ts) timestamps.push(ts.ms);
    const entries = manifest ? manifestEntries(manifest) : [];
    for (const rel of credentialEvidenceFromEntries(entries)) credEvidence.add(rel);
    archives.push({ name: path.basename(dir), dir, workspace: manifest?.workspaceId || (m ? m[1] : path.basename(dir)), takenAt: ts ? new Date(ts.ms).toISOString() : null, bytes: walkStats(dir).bytes, broken: !manifest });
  }
  const w = walkStats(root);
  const mn = modeNote(root);
  const cred = [...credEvidence];
  return {
    store: finalizeStore({
      _now: now, kind: "arch25", path: root, present: true,
      bytes: w.bytes, files: w.files, blobs: 0,
      credentialBearing: cred.length > 0, credentialEvidence: cred.slice(0, 10).concat(cred.length > 10 ? [`…(+${cred.length - 10} more)`] : []),
      encryption: "plaintext-store", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
      detail: { archives },
    }, timestamps),
  };
}

/** One dest root may host ws42 and/or core46 shapes; emit a record per kind found. */
function discoverDest(destAbs, now, walkCache) {
  const out = [];
  const rootWalk = walkCache.get(destAbs) || walkStats(destAbs);
  walkCache.set(destAbs, rootWalk);
  const mn = modeNote(destAbs);
  const blobDir = path.join(destAbs, "_blobs");
  let blobNames = [];
  try { blobNames = fs.readdirSync(blobDir).filter((n) => SHA_RE.test(n)); } catch (e) { if (e.code !== "ENOENT") console.error(`[stores] _blobs dir unreadable: ${blobDir} (${e.code || e.message})`); }
  const blobSizeBySha = new Map();
  for (const n of blobNames) { try { blobSizeBySha.set(n, fs.lstatSync(path.join(blobDir, n)).size); } catch {} }

  // ws42 shape: <ws>/manifests/*.json (fallback lone <ws>/manifest.json)
  {
    const timestamps = [], credEvidence = new Set(), allRefs = [];
    let found = 0;
    for (const wsDir of subdirs(destAbs)) {
      const mansDir = path.join(wsDir, "manifests");
      let files = [];
      try { files = fs.readdirSync(mansDir).filter((n) => n.endsWith(".json")).sort().map((n) => path.join(mansDir, n)); } catch (e) { if (e.code !== "ENOENT") console.error(`[stores] manifests dir unreadable: ${mansDir} (${e.code || e.message})`); }
      if (!files.length && !/^\d{4}-?\d{2}-?\d{2}/.test(path.basename(wsDir))) {
        // Lone <ws>/manifest.json fallback — but date-named dirs are core46 timestamp dirs, not workspaces,
        // and a winkit-core-backup manifest is never a ws42 manifest.
        const single = path.join(wsDir, "manifest.json");
        try {
          fs.lstatSync(single);
          const { manifest } = readManifest(single);
          if (manifest?.kind !== "winkit-core-backup") files = [single];
        } catch (e) { if (e.code !== "ENOENT") console.error(`[stores] lone manifest unreadable: ${single} (${e.code || e.message})`); }
      }
      for (const p of files) {
        found++;
        const { manifest } = readManifest(p);
        const ts = manifestTs(manifest, null);
        if (ts) timestamps.push(ts.ms);
        const entries = manifest ? manifestEntries(manifest) : [];
        for (const rel of credentialEvidenceFromEntries(entries)) credEvidence.add(`manifest-listed: ${rel}`);
        if (manifest && Array.isArray(manifest.credentialBearing)) for (const rel of manifest.credentialBearing) credEvidence.add(`manifest credentialBearing: ${rel}`);
        for (const e of entries) if (e.sha256) allRefs.push({ sha256: e.sha256, size: blobSizeBySha.get(e.sha256) ?? e.size });
      }
    }
    if (found) {
      const cred = [...credEvidence];
      out.push({
        store: finalizeStore({
          _now: now, kind: "ws42", path: destAbs, present: true,
          bytes: rootWalk.bytes, files: rootWalk.files, blobs: blobNames.length,
          credentialBearing: cred.length > 0, credentialEvidence: cred.slice(0, 10).concat(cred.length > 10 ? [`…(+${cred.length - 10} more)`] : []),
          encryption: "plaintext-store", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
          detail: { blobBytes: [...blobSizeBySha.values()].reduce((a, b) => a + b, 0) },
        }, timestamps),
        refs: allRefs,
      });
    }
  }

  // core46 shape: <ts>/manifest.json directly under dest
  {
    const timestamps = [], credEvidence = new Set(), allRefs = [];
    let found = 0;
    for (const dir of subdirs(destAbs)) {
      if (path.basename(dir) === "_blobs") continue;
      // A ws42 workspace dir has manifests/ and its manifest.json is 42's latest-pointer copy — not core46.
      if (fs.existsSync(path.join(dir, "manifests"))) continue;
      const p = path.join(dir, "manifest.json");
      try { fs.lstatSync(p); } catch { continue; }
      const { manifest } = readManifest(p);
      if (manifest?.tool === "42-wsbackup") continue;
      found++;
      const ts = manifestTs(manifest, null);
      if (ts) timestamps.push(ts.ms);
      if (manifest && Array.isArray(manifest.credentialBearing)) for (const rel of manifest.credentialBearing) credEvidence.add(`manifest credentialBearing: ${rel}`);
      const entries = manifest ? manifestEntries(manifest) : [];
      for (const rel of credentialEvidenceFromEntries(entries)) credEvidence.add(`manifest-listed: ${rel}`);
      for (const e of entries) if (e.sha256) allRefs.push({ sha256: e.sha256, size: blobSizeBySha.get(e.sha256) ?? e.size });
    }
    if (found) {
      const cred = [...credEvidence];
      out.push({
        store: finalizeStore({
          _now: now, kind: "core46", path: destAbs, present: true,
          bytes: rootWalk.bytes, files: rootWalk.files, blobs: blobNames.length,
          credentialBearing: cred.length > 0, credentialEvidence: cred.slice(0, 10).concat(cred.length > 10 ? [`…(+${cred.length - 10} more)`] : []),
          encryption: "plaintext-store", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
          detail: { blobBytes: [...blobSizeBySha.values()].reduce((a, b) => a + b, 0) },
        }, timestamps),
        refs: allRefs,
      });
    }
  }

  if (!out.length && blobNames.length) {
    out.push({
      store: finalizeStore({
        _now: now, kind: "unknown-dest", path: destAbs, present: true,
        bytes: rootWalk.bytes, files: rootWalk.files, blobs: blobNames.length,
        credentialBearing: false, credentialEvidence: ["_blobs present but no recognizable manifests"],
        encryption: "unknown", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
        detail: {},
      }, []),
      refs: [],
    });
  }
  return out;
}

/** Read ONLY the first line (up to 64 KiB) of a .wkenc file. Returns parsed header or null. */
function readWkencHeader(p) {
  let fd;
  try { fd = fs.openSync(p, "r"); } catch { return null; }
  try {
    const chunks = [];
    let total = 0, done = false;
    const buf = Buffer.alloc(4096);
    while (!done && total < 65536) {
      const n = fs.readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) break;
      const slice = buf.subarray(0, n);
      const nl = slice.indexOf(0x0a);
      if (nl >= 0) { chunks.push(slice.subarray(0, nl)); done = true; }
      else chunks.push(Buffer.from(slice));
      total += n;
    }
    const line = Buffer.concat(chunks).toString("utf8");
    const h = JSON.parse(line);
    if (!h || h.v !== 1 || typeof h.kdf !== "string" || typeof h.tool !== "string") return null;
    return h;
  } catch { return null; }
  finally { try { fs.closeSync(fd); } catch {} }
}

function findWkenc(rootAbs, { maxDepth = 6, pruneNames = new Set() } = {}) {
  const found = [];
  const stack = [{ abs: rootAbs, depth: 0 }];
  while (stack.length) {
    const { abs, depth } = stack.pop();
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      if (depth >= maxDepth) continue;
      let entries;
      try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.isDirectory() && pruneNames.has(e.name)) continue;
        stack.push({ abs: path.join(abs, e.name), depth: depth + 1 });
      }
      continue;
    }
    if (st.isFile() && abs.toLowerCase().endsWith(".wkenc")) found.push(abs);
  }
  return found.sort();
}

function discoverWkenc(searchRoots, now) {
  const stores = [], seenFiles = new Set();
  for (const { rootAbs, pruneNames } of searchRoots) {
    if (!fs.existsSync(rootAbs)) continue;
    for (const p of findWkenc(rootAbs, { pruneNames })) {
      if (seenFiles.has(p)) continue;
      seenFiles.add(p);
      const header = readWkencHeader(p);
      let st = null;
      try { st = fs.lstatSync(p); } catch {}
      const mn = modeNote(p);
      const tsMs = header ? Date.parse(header.createdAt || "") : NaN;
      stores.push({
        store: finalizeStore({
          _now: now, kind: "wkenc", path: p, present: true,
          bytes: st?.size ?? 0, files: 1, blobs: 0,
          credentialBearing: !header, // unparseable bundle: contents unknown ⇒ treat cautiously
          credentialEvidence: header ? ["contents opaque (encrypted); cannot assess without passphrase"] : ["unparseable .wkenc header — contents unknown"],
          encryption: header ? "encrypted-bundle" : "unknown",
          mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
          detail: { header: header ? { v: header.v, kdf: header.kdf, createdAt: header.createdAt ?? null, tool: header.tool } : null },
        }, Number.isFinite(tsMs) ? [tsMs] : (st ? [st.mtimeMs] : [])),
        refs: [],
      });
    }
  }
  return stores;
}

function discoverPlain(rootAbs, now) {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(rootAbs, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(rootAbs, e.name);
    const isTar = /\.(tar|tar\.gz|tgz|zip)$/i.test(e.name) && e.isFile();
    const isWinkitDir = e.isDirectory() && /^winkit/i.test(e.name);
    if (!isTar && !isWinkitDir) continue;
    if (isTar && !/^winkit/i.test(e.name)) continue;
    const w = walkStats(p);
    const mn = modeNote(p);
    const nameCred = /secret|credential|token|vault/i.test(e.name);
    out.push({
      store: finalizeStore({
        _now: now, kind: "plain-backup", path: p, present: true,
        bytes: w.bytes, files: w.files, blobs: 0,
        credentialBearing: nameCred,
        credentialEvidence: nameCred ? [`filename heuristic: ${e.name}`] : [],
        encryption: "plaintext-store", mode: mn.mode, permissions: mn.note, accessible: mn.accessible,
        detail: { entryKind: isTar ? "archive-file" : "directory" },
      }, w.newest ? [w.newest] : []),
      refs: [],
    });
  }
  return out;
}

/* ───────────────────────── inventory ───────────────────────── */

function inventory(F) {
  const now = F.nowMs;
  const stores = [], absent = [], casRefs = []; // {storeKey, sha256, size}
  const walkCache = new Map();

  stores.push(discoverStateHome(F.homeAbs, now));

  const h16 = discoverHome16(F.homeAbs, now);
  if (h16.store) stores.push(h16.store); else absent.push(h16.absent);
  const a25 = discoverArch25(F.homeAbs, now);
  if (a25.store) stores.push(a25.store); else absent.push(a25.absent);

  const destRoots = [...new Set([...F.dests, ...(fs.existsSync(path.join(F.homeAbs, "backups")) ? [path.join(F.homeAbs, "backups")] : [])])];
  let foundWs42 = false, foundCore46 = false;
  for (const rootAbs of destRoots) {
    if (!fs.existsSync(rootAbs)) continue;
    for (const rec of discoverDest(rootAbs, now, walkCache)) {
      stores.push(rec.store);
      if (rec.store.kind === "ws42") foundWs42 = true;
      if (rec.store.kind === "core46") foundCore46 = true;
      for (const r of rec.refs) casRefs.push({ storeKey: rec.store.kind + ":" + rec.store.path, sha256: r.sha256, size: r.size });
    }
  }
  if (!foundWs42) absent.push({ kind: "ws42", path: destRoots.join(", ") || "(no dest roots searched)", note: destRoots.length ? "no 42-style manifests under searched dest roots" : "no --dest given and <home>/backups absent" });
  if (!foundCore46) absent.push({ kind: "core46", path: destRoots.join(", ") || "(no dest roots searched)", note: destRoots.length ? "no 46-style manifests under searched dest roots" : "no --dest given and <home>/backups absent" });

  // .wkenc search: dest roots + extra roots fully; home root pruned to plausible places.
  const searchRoots = destRoots.map((rootAbs) => ({ rootAbs, pruneNames: new Set() }));
  for (const rootAbs of F.extraRoots) searchRoots.push({ rootAbs, pruneNames: new Set() });
  searchRoots.push({ rootAbs: F.homeAbs, pruneNames: new Set(["workspaces", "checkpoints", "image", "run", "runs", "gauntlet", "node_modules"]) });
  const wk = discoverWkenc(searchRoots, now);
  for (const rec of wk) stores.push(rec.store);
  if (!wk.length) absent.push({ kind: "wkenc", path: searchRoots.map((s) => s.rootAbs).join(", "), note: "no *.wkenc files under searched roots" });

  let foundPlain = false;
  for (const rootAbs of F.extraRoots) {
    for (const rec of discoverPlain(rootAbs, now)) { stores.push(rec.store); foundPlain = true; }
  }
  if (!foundPlain) absent.push({ kind: "plain-backup", path: F.extraRoots.join(", ") || "(no --extra-root given)", note: F.extraRoots.length ? "no winkit*-named tar/dir backups under extra roots" : "--extra-root not given" });

  // Rollup: backup bytes deduped by physical root (ws42+core46 sharing a dest count once).
  const countedRoots = new Map();
  let backupBytes = 0;
  for (const s of stores) {
    if (s.kind === "state-home") continue;
    const key = (s.kind === "ws42" || s.kind === "core46" || s.kind === "unknown-dest") ? `dest:${s.path}` : `own:${s.path}`;
    if (countedRoots.has(key)) continue;
    countedRoots.set(key, s.bytes);
    backupBytes += s.bytes;
  }

  // Duplicate-blob waste across CAS plaintext stores, from manifest hashes only (no blob reads).
  const bySha = new Map();
  for (const r of casRefs) {
    if (!bySha.has(r.sha256)) bySha.set(r.sha256, { stores: new Set(), size: r.size });
    bySha.get(r.sha256).stores.add(r.storeKey);
    const cur = bySha.get(r.sha256);
    if (cur.size === null || cur.size === undefined) cur.size = r.size;
  }
  let duplicateWasteBytes = 0;
  const duplicates = [];
  for (const [sha, v] of bySha) {
    if (v.stores.size > 1 && Number.isFinite(v.size)) {
      const waste = v.size * (v.stores.size - 1);
      duplicateWasteBytes += waste;
      duplicates.push({ sha256: sha, size: v.size, stores: [...v.stores], wasteBytes: waste });
    }
  }
  duplicates.sort((a, b) => b.wasteBytes - a.wasteBytes);

  const riskList = stores.filter((s) => s.kind !== "state-home" && s.credentialBearing && s.encryption === "plaintext-store")
    .map((s) => ({ kind: s.kind, path: s.path, evidence: s.credentialEvidence }));
  const cautionList = stores.filter((s) => s.credentialBearing && s.encryption === "unknown")
    .map((s) => ({ kind: s.kind, path: s.path, evidence: s.credentialEvidence }));
  const staleStores = stores.filter((s) => s.stale).map((s) => ({ kind: s.kind, path: s.path, newestAgeDays: s.newestAgeDays }));

  return {
    generatedAt: new Date(now).toISOString(),
    home: F.homeAbs,
    destRootsSearched: destRoots,
    extraRootsSearched: F.extraRoots,
    stores,
    absentKinds: absent,
    rollup: {
      stateHomeBytes: stores.find((s) => s.kind === "state-home")?.bytes ?? 0,
      totalBackupBytes: backupBytes,
      unencryptedCredentialBearing: riskList,
      cautionUnknownEncryption: cautionList,
      staleStores,
      duplicateBlobWasteBytes: duplicateWasteBytes,
      duplicateBlobs: duplicates.slice(0, 10),
    },
  };
}

/* ───────────────────────── output ───────────────────────── */

const fmtBytes = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const ageStr = (d) => (d === null || d === undefined ? "-" : `${d}d`);

function printHuman(inv) {
  console.log(`winkit store inventory — home ${inv.home} — ${inv.generatedAt} (READ-ONLY)`);
  console.log(`dest roots searched: ${inv.destRootsSearched.join(", ") || "(none)"}${inv.extraRootsSearched.length ? ` · extra roots: ${inv.extraRootsSearched.join(", ")}` : ""}\n`);
  for (const kind of KIND_ORDER) {
    const group = inv.stores.filter((s) => s.kind === kind);
    const abs = inv.absentKinds.filter((a) => a.kind === kind);
    if (!group.length && !abs.length) continue;
    console.log(`── ${kind} ──`);
    for (const s of group) {
      console.log(`  ${s.path}`);
      console.log(`    bytes=${fmtBytes(s.bytes)} (${s.bytes}) files=${s.files} manifests=${s.manifestCount} blobs=${s.blobs} newestAge=${ageStr(s.newestAgeDays)}${s.stale ? " STALE" : ""} enc=${s.encryption} mode=${s.mode || "?"}${s.accessible ? " ⚠ accessible" : ""}`);
      console.log(`    credentialBearing=${s.credentialBearing}${s.credentialEvidence.length ? ` [${s.credentialEvidence.join("; ")}]` : ""}${s.detail?.header ? ` header=${JSON.stringify(s.detail.header)}` : ""}`);
    }
    for (const a of abs) console.log(`  ABSENT ${a.path} — ${a.note}`);
  }
  const home = inv.stores.find((s) => s.kind === "state-home");
  if (home) {
    console.log(`\nstate-home subdirs:`);
    for (const d of home.detail.subdirs) console.log(`  ${d.name.padEnd(24)} ${fmtBytes(d.bytes).padStart(10)} (${d.bytes}) files=${d.files} newest=${(d.newest || "").slice(0, 10)} mode=${d.mode.mode || "?"}`);
  }
  const R = inv.rollup;
  console.log(`\nROLLUP`);
  console.log(`  state home bytes: ${fmtBytes(R.stateHomeBytes)} (${R.stateHomeBytes})`);
  console.log(`  total backup bytes (excl. state home, dest roots deduped): ${fmtBytes(R.totalBackupBytes)} (${R.totalBackupBytes})`);
  console.log(`  duplicate-blob waste across CAS stores: ${fmtBytes(R.duplicateBlobWasteBytes)} (${R.duplicateBlobWasteBytes} B)`);
  console.log(`  unencrypted credential-bearing stores (ACTIONABLE RISK LIST): ${R.unencryptedCredentialBearing.length}`);
  for (const r of R.unencryptedCredentialBearing) console.log(`    ! ${r.kind} ${r.path} [${r.evidence.join("; ")}]`);
  if (R.cautionUnknownEncryption.length) {
    console.log(`  caution (unknown encryption, possibly credentialed): ${R.cautionUnknownEncryption.length}`);
    for (const r of R.cautionUnknownEncryption) console.log(`    ? ${r.kind} ${r.path} [${r.evidence.join("; ")}]`);
  }
  console.log(`  stale stores (newest manifest >30d): ${R.staleStores.length}`);
  for (const s of R.staleStores) console.log(`    stale ${s.kind} ${s.path} newestAge=${s.newestAgeDays}d`);
}

function toMarkdown(inv) {
  const lines = [];
  lines.push(`# Winkit store inventory — ${inv.generatedAt}`, "");
  lines.push(`Home: \`${inv.home}\` · Dest roots: ${inv.destRootsSearched.join(", ") || "(none)"} · Extra roots: ${inv.extraRootsSearched.join(", ") || "(none)"}`, "");
  lines.push("| Kind | Path | Bytes | Manifests | Blobs | Newest age | Credential-bearing | Encryption | Mode |", "|---|---|---:|---:|---:|---|---|---|---|");
  for (const s of inv.stores) {
    lines.push(`| ${s.kind} | \`${s.path}\` | ${s.bytes} | ${s.manifestCount} | ${s.blobs} | ${ageStr(s.newestAgeDays)} | ${s.credentialBearing ? "yes" : "no"} | ${s.encryption} | ${s.mode || "?"}${s.accessible ? " ⚠" : ""} |`);
  }
  for (const a of inv.absentKinds) lines.push(`| ${a.kind} | \`${a.path}\` | ABSENT | | | | | | |`);
  const R = inv.rollup;
  lines.push("", "## Rollup", "");
  lines.push(`- State home bytes: ${R.stateHomeBytes}`);
  lines.push(`- Total backup bytes (excl. state home): ${R.totalBackupBytes}`);
  lines.push(`- Duplicate-blob waste across CAS stores: ${R.duplicateBlobWasteBytes} B`);
  lines.push(`- Stale stores (>30d since newest manifest): ${R.staleStores.length}`);
  for (const s of R.staleStores) lines.push(`  - ${s.kind} \`${s.path}\` newestAge=${s.newestAgeDays}d`);
  lines.push("", "## ⚠ Unencrypted credential-bearing stores (actionable risk list)", "");
  if (!R.unencryptedCredentialBearing.length) lines.push("(none)");
  for (const r of R.unencryptedCredentialBearing) lines.push(`- **${r.kind}** \`${r.path}\` — ${r.evidence.join("; ")}`);
  const homeStore = inv.stores.find((s) => s.kind === "state-home");
  if (homeStore) {
    lines.push("", "## State-home subdirs", "");
    for (const d of homeStore.detail.subdirs) lines.push(`- \`${d.name}\` — ${d.bytes} B, ${d.files} files, newest ${(d.newest || "").slice(0, 10)}, mode ${d.mode.mode || "?"}`);
  }
  lines.push("", "_Generated by scripts/stores.mjs (read-only inventory)._", "");
  return lines.join("\n");
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage: node scripts/stores.mjs [--home H] [--dest <root> …] [--extra-root <dir> …] [--now ISO] [--json] [--out-md report.md] [--fail-on-unencrypted-credentialed]
Read-only inventory of winkit backup/state stores. Default dest search: <home>/backups if present, plus every --dest.`;

function parseArgs(argv) {
  const F = { home: null, dests: [], extraRoots: [], now: null, json: false, outMd: null, failOnRisk: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--fail-on-unencrypted-credentialed": F.failOnRisk = true; break;
      case "--home": F.home = take(); break;
      case "--dest": case "--dest-root": F.dests.push(path.resolve(take())); break;
      case "--extra-root": F.extraRoots.push(path.resolve(take())); break;
      case "--now": F.now = take(); break;
      case "--out-md": F.outMd = take(); break;
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  F.homeAbs = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  F.nowMs = F.now ? Date.parse(F.now) : Date.now();
  if (!Number.isFinite(F.nowMs)) throw new Error(`--now is not a date: ${F.now}`);
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  const inv = inventory(F);
  if (F.outMd) {
    const outAbs = path.resolve(F.outMd);
    await fsp.mkdir(path.dirname(outAbs), { recursive: true });
    await fsp.writeFile(outAbs, toMarkdown(inv));
  }
  if (F.json) console.log(JSON.stringify(inv, null, 2));
  else printHuman(inv);
  if (F.failOnRisk && inv.rollup.unencryptedCredentialBearing.length) {
    console.error(`FAIL — ${inv.rollup.unencryptedCredentialBearing.length} unencrypted credential-bearing store(s) (see risk list)`);
    return 1;
  }
  return 0;
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("stores error:", e && e.message ? e.message : e); process.exit(1); },
);
