#!/usr/bin/env node
// 42-wsbackup — incremental CONTENT backup for active winkit workspaces.
//
//   node scripts/wsbackup.mjs backup  --workspace ws1 --home ~/.winkit --dest <backupRoot> [--exclude <pat> …] [--json]
//   node scripts/wsbackup.mjs restore --dest <backupRoot> --workspace ws1 --to <target> [--at <takenAt>] [--json]
//   node scripts/wsbackup.mjs verify  --dest <backupRoot> [--workspace ws1] [--json]
//   node scripts/wsbackup.mjs gc      --dest <backupRoot> [--apply] [--json]     (dry-run default)
//
// Layout in <backupRoot>:
//   _blobs/<sha256>                      content-addressed blob store (shared, deduplicated)
//   <workspace>/manifests/<takenAt>.json one immutable manifest per backup run
//   <workspace>/manifest.json            copy of the LATEST manifest (convenience pointer)
//
// Safety contract:
//  * Source trees are read-only (lstat walk, symlinks never followed). The blob
//    store is append-only during backup: blobs are NEVER deleted except by gc --apply.
//  * Exclusions mirror the daemon's STATIC_EXCLUDES spirit (node_modules/, .git/,
//    .next/, *.log, …) as builtins; --exclude adds user rules. Secret-shaped files
//    (.env*, *.pem, *.pass, *.key) are NEVER copied — reported as excluded-secret.
//  * Torn-file strategy: hash source → copy to temp blob → hash temp → compare.
//    Mismatch (file changed mid-backup) retries ONCE with a fresh source hash;
//    a second mismatch FAILs that file loudly (recorded in manifest.failures,
//    backup exits 1) and no blob is kept for it.
//  * restore verifies ALL blob hashes BEFORE writing anything, refuses unsafe
//    rel paths (32-restore discipline), requires a nonexistent-or-empty target,
//    copies with COPYFILE_EXCL, and re-hashes every destination file.
//  * gc is dry-run by default, prints its plan, refuses if any manifest is
//    unparseable, and --apply deletes ONLY unreferenced hex-named blobs
//    (recomputed immediately before deletion). Foreign files in _blobs are kept.
//Exit codes: 0 ok · 1 failure/refusal · 2 usage.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const SHA_RE = /^[0-9a-f]{64}$/;

/* ───────────────────────── hashing / paths ───────────────────────── */

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}
const within = (base, p) => {
  const a = path.resolve(p), b = path.resolve(base);
  return a === b || a.startsWith(b + path.sep);
};
/** Manifest rel validation (32-restore discipline). Returns null if safe, else reason. */
function unsafeRelReason(rel) {
  if (typeof rel !== "string" || rel.length === 0) return "empty/non-string path";
  if (rel.includes("\0") || rel.includes("\\")) return "NUL/backslash in path";
  if (rel.startsWith("/") || path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return "absolute path";
  if (rel.split("/").some((s) => s === "" || s === "." || s === "..")) return "empty/./.. segment";
  return null;
}
function hasSymlinkComponent(baseAbs, rel) {
  let cur = baseAbs;
  for (const seg of rel.split("/")) {
    cur = path.join(cur, seg);
    let st;
    try { st = fs.lstatSync(cur); } catch { return false; }
    if (st.isSymbolicLink()) return true;
  }
  return false;
}
function validWorkspaceId(id) {
  return typeof id === "string" && id.length > 0 && id !== "." && id !== ".." && !/[\\/]/.test(id) && !id.includes("\0");
}

/* ───────────────────────── exclusion rules ───────────────────────── */
// Builtins track the daemon's STATIC_EXCLUDES. Secrets are checked FIRST and can
// never be un-excluded by user rules.

const BUILTIN_DIR_NAMES = [".git", "node_modules", ".next", "dist", "build", "out", "coverage", ".cache", ".turbo", "__pycache__", ".venv", "venv", ".pytest_cache", ".winkit"];
const BUILTIN_FILE_GLOBS = ["*.log", ".DS_Store"];
const SECRET_GLOBS = [".env", ".env.*", "*.pem", "*.pass", "*.key"];

function globToRegExp(glob) {
  let out = "^";
  for (const ch of glob) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}
const globMatch = (name, glob) => globToRegExp(glob).test(name);

/** User --exclude pattern matcher. Patterns: "name", "name/", "*.ext", "a/b", "a/b/", globstar-prefix "x". */
function userRuleMatches(pattern, rel, basename, isDir) {
  let pat = pattern;
  if (pat.startsWith("**/")) pat = pat.slice(3);
  const dirOnly = pat.endsWith("/");
  pat = pat.replace(/\/+$/, "");
  if (dirOnly && !isDir && !rel.startsWith(pat + "/")) return false;
  if (pat.includes("/")) {
    return rel === pat || rel.startsWith(pat + "/") || rel.endsWith("/" + pat) || globMatch(rel, pat) || globMatch(basename, pat);
  }
  // No slash: matches basename, or any path segment (so a bare "vendor" prunes vendor/ anywhere).
  if (globMatch(basename, pat)) return true;
  return rel.split("/").some((seg) => globMatch(seg, pat));
}

/** Returns {rule, category} if this entry must be skipped, else null. Secret wins over everything. */
function skipReason(rel, basename, isDir, userPatterns) {
  for (const g of SECRET_GLOBS) if (!isDir && globMatch(basename, g)) return { rule: `secret:${g}`, category: "excluded-secret" };
  for (const p of userPatterns) if (userRuleMatches(p, rel, basename, isDir)) return { rule: `user:${p}`, category: "excluded" };
  if (isDir && BUILTIN_DIR_NAMES.includes(basename)) return { rule: `builtin:${basename}/`, category: "excluded" };
  if (!isDir) for (const g of BUILTIN_FILE_GLOBS) if (globMatch(basename, g)) return { rule: `builtin:${g}`, category: "excluded" };
  return null;
}

/* ───────────────────────── manifest store ───────────────────────── */

const manifestsDir = (dest, ws) => path.join(dest, ws, "manifests");
const latestPath = (dest, ws) => path.join(dest, ws, "manifest.json");
const blobsDir = (dest) => path.join(dest, "_blobs");

function listManifestFiles(dest, ws) {
  const dir = manifestsDir(dest, ws);
  let names = [];
  try { names = fs.readdirSync(dir); } catch {}
  const files = names.filter((n) => n.endsWith(".json")).sort();
  // Fall back to the legacy single-file layout (dest/<ws>/manifest.json) if no manifests/ yet.
  if (!files.length) {
    try { fs.lstatSync(latestPath(dest, ws)); return [latestPath(dest, ws)]; } catch {}
  }
  return files.map((n) => path.join(dir, n));
}

function loadManifestFile(p) {
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!m || typeof m !== "object" || !Array.isArray(m.files)) throw new Error("no files[] array");
  for (const f of m.files) {
    if (!f || typeof f.rel !== "string" || !SHA_RE.test(String(f.sha256 || ""))) throw new Error(`bad entry for ${f && f.rel}`);
  }
  return m;
}

/** All manifests for one workspace: [{path, manifest}] sorted by takenAt. Throws on first unparseable. */
function loadAllManifests(dest, ws) {
  const out = [];
  for (const p of listManifestFiles(dest, ws)) {
    let m;
    try { m = loadManifestFile(p); }
    catch (e) { throw Object.assign(new Error(`unparseable manifest ${p}: ${e.message}`), { file: p }); }
    out.push({ path: p, manifest: m });
  }
  out.sort((a, b) => String(a.manifest.takenAt || "").localeCompare(String(b.manifest.takenAt || "")) || a.path.localeCompare(b.path));
  return out;
}

function listWorkspacesInDest(dest) {
  let names = [];
  try { names = fs.readdirSync(dest, { withFileTypes: true }); } catch { return []; }
  return names.filter((e) => e.isDirectory() && e.name !== "_blobs").map((e) => e.name).sort();
}

/* ───────────────────────── backup ───────────────────────── */

/** Copy src into the blob store with torn-file protection. Returns {sha256, size, mtimeMs, isNew}. Throws after 2 mismatched attempts. */
async function putBlob(srcAbs, blobsAbs) {
  await fsp.mkdir(blobsAbs, { recursive: true });
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const st1 = await fsp.lstat(srcAbs);
    const h1 = await sha256File(srcAbs);
    const blobAbs = path.join(blobsAbs, h1);
    let exists = false;
    try { await fsp.lstat(blobAbs); exists = true; } catch {}
    if (exists) return { sha256: h1, size: st1.size, mtimeMs: Math.round(st1.mtimeMs), isNew: false };
    const tmp = path.join(blobsAbs, `.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
    try {
      await fsp.copyFile(srcAbs, tmp);
      const hd = await sha256File(tmp);
      if (hd !== h1) {
        lastErr = new Error(`source changed during copy (attempt ${attempt}): hash-before ${h1.slice(0, 12)}… != hash-after-copy ${hd.slice(0, 12)}…`);
        await fsp.unlink(tmp).catch(() => {});
        continue;
      }
      try { await fsp.rename(tmp, blobAbs); }
      catch (e) {
        if (e.code === "EEXIST" || e.code === "EPERM") { await fsp.unlink(tmp).catch(() => {}); return { sha256: h1, size: st1.size, mtimeMs: Math.round(st1.mtimeMs), isNew: false }; }
        throw e;
      }
      return { sha256: h1, size: st1.size, mtimeMs: Math.round(st1.mtimeMs), isNew: true };
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      if (attempt === 2) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error("copy failed");
}

async function doBackup(F) {
  const wsDir = path.join(F.homeAbs, "workspaces", F.workspace);
  let wst;
  try { wst = fs.lstatSync(wsDir); } catch { throw Object.assign(new Error(`workspace not found: ${wsDir}`), { code: 1 }); }
  if (wst.isSymbolicLink() || !wst.isDirectory()) throw Object.assign(new Error(`workspace is not a real directory: ${wsDir}`), { code: 1 });

  // Previous manifest (for reused/deleted accounting) — refuse to silently lose history.
  let prev = null;
  try {
    const all = loadAllManifests(F.destAbs, F.workspace);
    prev = all.length ? all[all.length - 1].manifest : null;
  } catch (e) {
    throw Object.assign(new Error(`refusing: previous manifest unreadable (${e.message})`), { code: 1 });
  }

  const blobsAbs = blobsDir(F.destAbs);
  const files = [], skipped = [], failures = [];
  const stack = [{ abs: wsDir, rel: "" }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let st;
    try { st = fs.lstatSync(abs); } catch { failures.push({ rel: rel || ".", error: "lstat failed" }); continue; }
    if (rel === "") { // root itself
      for (const e of fs.readdirSync(abs)) stack.push({ abs: path.join(abs, e), rel: e });
      continue;
    }
    const base = path.posix.basename(rel);
    if (st.isSymbolicLink()) { skipped.push({ rel, rule: "symlink", category: "symlink-not-followed" }); continue; }
    const skip = skipReason(rel, base, st.isDirectory(), F.exclude);
    if (skip) { skipped.push({ rel, ...skip }); continue; } // dirs pruned here: contents never counted/copied
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(abs); } catch (e) { failures.push({ rel, error: `readdir: ${e.code || e.message}` }); continue; }
      for (const e of entries) stack.push({ abs: path.join(abs, e), rel: `${rel}/${e}` });
      continue;
    }
    if (!st.isFile()) { skipped.push({ rel, rule: "non-regular", category: "non-regular" }); continue; }
    try {
      const r = await putBlob(abs, blobsAbs);
      files.push({ rel, size: r.size, sha256: r.sha256, mtimeMs: r.mtimeMs, _isNew: r.isNew });
    } catch (e) {
      failures.push({ rel, error: String(e.message || e) });
    }
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  skipped.sort((a, b) => a.rel.localeCompare(b.rel));

  const prevRels = new Set((prev?.files || []).map((f) => f.rel));
  const curRels = new Set(files.map((f) => f.rel));
  const deletedSinceLast = [...prevRels].filter((r) => !curRels.has(r)).sort();

  const takenAt = new Date().toISOString();
  const manifest = {
    tool: "42-wsbackup", version: 1,
    workspace: F.workspace, home: F.homeAbs, takenAt,
    excludePatterns: F.exclude,
    files: files.map(({ _isNew, ...f }) => f),
    deletedSinceLast,
    skipped,
    failures,
    totals: {
      files: files.length,
      bytes: files.reduce((a, f) => a + f.size, 0),
      newBlobs: files.filter((f) => f._isNew).length,
      reusedBlobs: files.filter((f) => !f._isNew).length,
      deletedSinceLast: deletedSinceLast.length,
      skippedExcluded: skipped.filter((s) => s.category === "excluded").length,
      skippedSecrets: skipped.filter((s) => s.category === "excluded-secret").length,
      failures: failures.length,
    },
  };

  const dir = manifestsDir(F.destAbs, F.workspace);
  await fsp.mkdir(dir, { recursive: true });
  let stem = takenAt.replace(/:/g, "-");
  let target = path.join(dir, stem + ".json");
  for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${stem}-${n}.json`);
  const body = JSON.stringify(manifest, null, 2);
  await fsp.writeFile(target, body);
  await fsp.writeFile(latestPath(F.destAbs, F.workspace), body); // latest pointer copy

  return { manifest, manifestPath: target, failures };
}

function printBackup(r) {
  const m = r.manifest, T = m.totals;
  console.log(`backup ${m.workspace} @ ${m.takenAt} → ${r.manifestPath}`);
  console.log(`  files=${T.files} bytes=${T.bytes} newBlobs=${T.newBlobs} reusedBlobs=${T.reusedBlobs} deletedSinceLast=${T.deletedSinceLast} skipped(excluded=${T.skippedExcluded} secret=${T.skippedSecrets}) failures=${T.failures}`);
  for (const d of m.deletedSinceLast) console.log(`  DELETED-SINCE-LAST ${d}`);
  for (const s of m.skipped) console.log(`  SKIPPED[${s.category}/${s.rule}] ${s.rel}`);
  for (const f of m.failures) console.log(`  FAIL ${f.rel} — ${f.error}`);
  console.log(m.totals.failures ? "backup completed WITH FILE FAILURES (see above) — manifest records them; blobs for failed files were not kept." : "backup PASS");
}

/* ───────────────────────── restore ───────────────────────── */

function pickManifest(dest, ws, at) {
  const all = loadAllManifests(dest, ws); // throws (with file) on unparseable
  if (!all.length) throw Object.assign(new Error(`no manifests for workspace "${ws}" under ${dest}`), { code: 1 });
  if (!at) return all[all.length - 1];
  const hit = all.find((x) => x.manifest.takenAt === at || path.basename(x.path) === at || path.basename(x.path) === at.replace(/:/g, "-") + ".json");
  if (!hit) throw Object.assign(new Error(`--at "${at}" not found; available: ${all.map((x) => x.manifest.takenAt).join(", ")}`), { code: 1 });
  return hit;
}

async function doRestore(F) {
  const picked = pickManifest(F.destAbs, F.workspace, F.at);
  const manifest = picked.manifest;
  const blobsAbs = blobsDir(F.destAbs);

  // Phase 1: verify EVERY blob before writing anything.
  const failures = [], entries = [];
  const seen = new Set();
  for (const f of manifest.files) {
    const rel = f.rel;
    const bad = (status, detail) => failures.push({ rel: String(rel), status, detail });
    const why = unsafeRelReason(rel);
    if (why) { bad("UNSAFE", why); continue; }
    if (seen.has(rel)) { bad("DUPLICATE", "rel appears twice in manifest"); continue; }
    seen.add(rel);
    if (!SHA_RE.test(String(f.sha256 || ""))) { bad("INVALID-ENTRY", "sha256 not 64-hex"); continue; }
    if (hasSymlinkComponent(blobsAbs, f.sha256)) { bad("UNSAFE-SYMLINK", "blob path has a symlink component"); continue; }
    const blobAbs = path.join(blobsAbs, f.sha256);
    let st = null;
    try { st = fs.lstatSync(blobAbs); } catch {}
    if (!st) { bad("MISSING-BLOB", `blob ${f.sha256.slice(0, 12)}… absent from store`); continue; }
    if (st.isSymbolicLink() || !st.isFile()) { bad("NOT-REGULAR", "blob is not a regular file"); continue; }
    if (Number.isFinite(f.size) && st.size !== f.size) { bad("MISMATCH", `blob size ${st.size} != manifest ${f.size}`); continue; }
    const h = await sha256File(blobAbs);
    if (h !== f.sha256) { bad("MISMATCH", `blob hashes to ${h.slice(0, 12)}… != manifest ${f.sha256.slice(0, 12)}… (tampered?)`); continue; }
    entries.push({ ...f, _blobAbs: blobAbs });
  }
  if (failures.length) return { refused: true, phase: "verify", manifest, manifestPath: picked.path, failures, restored: [] };

  // Phase 2: target guard — nonexistent or empty directory only. Never overwrite.
  let tst = null;
  try { tst = fs.lstatSync(F.targetAbs); } catch {}
  if (tst) {
    if (tst.isSymbolicLink()) return { refused: true, phase: "target", manifest, manifestPath: picked.path, failures: [], restored: [], reason: `target is a symlink: ${F.targetAbs}` };
    if (!tst.isDirectory()) return { refused: true, phase: "target", manifest, manifestPath: picked.path, failures: [], restored: [], reason: `target exists and is not a directory: ${F.targetAbs}` };
    const names = fs.readdirSync(F.targetAbs);
    if (names.length) return { refused: true, phase: "target", manifest, manifestPath: picked.path, failures: [], restored: [], reason: `target exists and is non-empty (${names.length} entr${names.length === 1 ? "y" : "ies"}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}) — refusing; empty it yourself or pick a fresh --to path.` };
  }
  await fsp.mkdir(F.targetAbs, { recursive: true });

  // Phase 3: copy blobs back with EXCL, re-hash every destination.
  const restored = [];
  let anyMismatch = false;
  for (const e of entries) {
    const dest = path.resolve(F.targetAbs, e.rel);
    let status = "OK";
    if (!within(F.targetAbs, dest) || hasSymlinkComponent(F.targetAbs, e.rel)) status = "UNSAFE";
    else {
      try {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(e._blobAbs, dest, fs.constants.COPYFILE_EXCL);
        const h = await sha256File(dest);
        if (h !== e.sha256) status = "MISMATCH-DEST";
      } catch (err) {
        status = err && err.code === "EEXIST" ? "EXISTS-DEST (refused to overwrite)" : `ERROR (${err.code || err.message})`;
      }
    }
    if (status !== "OK") anyMismatch = true;
    restored.push({ rel: e.rel, sha256: e.sha256, status });
  }
  return { refused: false, phase: "copy", manifest, manifestPath: picked.path, failures: [], restored, anyMismatch };
}

function printRestore(r, F) {
  if (r.refused && r.phase === "verify") {
    console.log(`restore REFUSED — blob verification failed; NOTHING was written. Failing file(s):`);
    for (const f of r.failures) console.log(`  ${f.status.padEnd(16)} ${f.rel} — ${f.detail}`);
    return;
  }
  if (r.refused) { console.log(`restore REFUSED — ${r.reason}`); return; }
  console.log(`restoring ${F.workspace} @ ${r.manifest.takenAt} → ${F.targetAbs}`);
  for (const f of r.restored) console.log(`  ${f.status.padEnd(24)} ${f.rel}`);
  const ok = r.restored.filter((f) => f.status === "OK").length;
  console.log(r.anyMismatch ? `restore completed WITH FAILURES — ${ok}/${r.restored.length} OK.` : `restore PASS — ${ok}/${r.restored.length} files copied and re-hash-verified.`);
}

/* ───────────────────────── verify + gc ───────────────────────── */

async function doVerify(F) {
  const wsList = F.workspace ? [F.workspace] : listWorkspacesInDest(F.destAbs);
  const blobsAbs = blobsDir(F.destAbs);
  const missing = [], corrupt = [], parseErrors = [];
  const referencedAll = new Set();

  // Store-wide referenced set (orphans are always judged store-wide).
  for (const ws of listWorkspacesInDest(F.destAbs)) {
    let all = [];
    try { all = loadAllManifests(F.destAbs, ws); }
    catch { continue; } // parse error reported below if in scope
    for (const { manifest } of all) for (const f of manifest.files) if (SHA_RE.test(String(f.sha256 || ""))) referencedAll.add(f.sha256);
  }

  const checked = new Set();
  for (const ws of wsList) {
    let all;
    try { all = loadAllManifests(F.destAbs, ws); }
    catch (e) { parseErrors.push({ workspace: ws, file: e.file || null, error: e.message }); continue; }
    for (const { manifest } of all) {
      for (const f of manifest.files) {
        if (checked.has(f.sha256)) continue;
        checked.add(f.sha256);
        const blobAbs = path.join(blobsAbs, f.sha256);
        let st = null;
        try { st = fs.lstatSync(blobAbs); } catch {}
        if (!st) { missing.push({ sha256: f.sha256, rel: f.rel, workspace: ws }); continue; }
        if (st.isSymbolicLink() || !st.isFile()) { corrupt.push({ sha256: f.sha256, rel: f.rel, workspace: ws, detail: "not a regular file (symlink?)" }); continue; }
        if (Number.isFinite(f.size) && st.size !== f.size) { corrupt.push({ sha256: f.sha256, rel: f.rel, workspace: ws, detail: `size ${st.size} != manifest ${f.size}` }); continue; }
        const h = await sha256File(blobAbs);
        if (h !== f.sha256) corrupt.push({ sha256: f.sha256, rel: f.rel, workspace: ws, detail: `hashes to ${h.slice(0, 12)}…` });
      }
    }
  }

  const orphans = [], foreign = [];
  let names = [];
  try { names = fs.readdirSync(blobsAbs); } catch {}
  for (const n of names) {
    if (SHA_RE.test(n)) { if (!referencedAll.has(n)) orphans.push(n); }
    else if (n.startsWith(".tmp-")) foreign.push(n); // interrupted putBlob leftovers: GC's job, not corruption
    else foreign.push(n);
  }
  return { dest: F.destAbs, workspacesChecked: wsList, referencedBlobs: referencedAll.size, checkedBlobs: checked.size, missing, corrupt, parseErrors, orphans: orphans.sort(), foreign: foreign.sort() };
}

function printVerify(v) {
  console.log(`verify ${v.dest} — workspaces checked: ${v.workspacesChecked.join(", ") || "(none)"}, referenced blobs: ${v.referencedBlobs}, checked: ${v.checkedBlobs}`);
  for (const p of v.parseErrors) console.log(`  UNPARSEABLE ${p.file || p.workspace} — ${p.error}`);
  for (const m of v.missing) console.log(`  MISSING-BLOB ${m.sha256.slice(0, 16)}… (e.g. ${m.workspace}:${m.rel})`);
  for (const c of v.corrupt) console.log(`  CORRUPT ${c.sha256.slice(0, 16)}… (${c.workspace}:${c.rel}) — ${c.detail}`);
  for (const o of v.orphans) console.log(`  ORPHAN ${o} (unreferenced; gc candidates)`);
  for (const f of v.foreign) console.log(`  FOREIGN ${f} (not a blob name; gc keeps it)`);
  const bad = v.missing.length + v.corrupt.length + v.parseErrors.length;
  console.log(bad ? `verify FAIL — ${v.missing.length} missing, ${v.corrupt.length} corrupt, ${v.parseErrors.length} unparseable; ${v.orphans.length} orphan(s)` : `verify PASS — no missing/corrupt blobs; ${v.orphans.length} orphan(s), ${v.foreign.length} foreign file(s)`);
}

async function doGc(F) {
  const blobsAbs = blobsDir(F.destAbs);
  // Refuse if ANY manifest is unparseable (referenced set would be a lie).
  const referenced = new Set();
  for (const ws of listWorkspacesInDest(F.destAbs)) {
    const all = loadAllManifests(F.destAbs, ws); // throws on unparseable → caller refuses
    for (const { manifest } of all) for (const f of manifest.files) if (SHA_RE.test(String(f.sha256 || ""))) referenced.add(f.sha256);
  }
  let names = [];
  try { names = fs.readdirSync(blobsAbs); } catch (e) { console.error(`[wsbackup] _blobs dir unreadable (GC plan empty): ${blobsAbs} (${e.code || e.message})`); }
  const plan = [];
  for (const n of names.sort()) {
    if (SHA_RE.test(n) && !referenced.has(n)) plan.push({ name: n, kind: "orphan-blob" });
    else if (n.startsWith(".tmp-")) plan.push({ name: n, kind: "leftover-temp" });
  }
  const kept = names.filter((n) => !plan.some((p) => p.name === n)).sort();
  if (!F.apply) return { applied: false, plan, kept, referencedCount: referenced.size };

  // Recompute immediately before deleting (manifests may have changed since the plan).
  const stillReferenced = new Set();
  for (const ws of listWorkspacesInDest(F.destAbs)) {
    const all = loadAllManifests(F.destAbs, ws);
    for (const { manifest } of all) for (const f of manifest.files) if (SHA_RE.test(String(f.sha256 || ""))) stillReferenced.add(f.sha256);
  }
  const deleted = [], skipped = [];
  for (const item of plan) {
    if (item.kind === "orphan-blob" && stillReferenced.has(item.name)) { skipped.push(item.name); continue; }
    const p = path.join(blobsAbs, item.name);
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) { skipped.push(item.name); continue; }
    await fsp.unlink(p);
    deleted.push(item.name);
  }
  return { applied: true, plan, deleted, skipped, kept, referencedCount: referenced.size };
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage:
  node scripts/wsbackup.mjs backup  --workspace <id> [--home ~/.winkit] --dest <root> [--exclude <pat> …] [--json]
  node scripts/wsbackup.mjs restore --dest <root> --workspace <id> --to <target> [--at <takenAt>] [--json]
  node scripts/wsbackup.mjs verify  --dest <root> [--workspace <id>] [--json]
  node scripts/wsbackup.mjs gc      --dest <root> [--apply] [--json]        (dry-run default)
Secret-shaped files (.env*, *.pem, *.pass, *.key) are never copied. gc --apply deletes only unreferenced blobs.`;

function parseArgs(argv) {
  const F = { cmd: null, workspace: null, home: null, dest: null, to: null, at: null, exclude: [], json: false, apply: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["backup", "restore", "verify", "gc"].includes(a) && !F.cmd) { F.cmd = a; continue; }
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--apply": F.apply = true; break;
      case "--workspace": F.workspace = take(); break;
      case "--home": F.home = take(); break;
      case "--dest": F.dest = take(); break;
      case "--to": F.to = take(); break;
      case "--at": F.at = take(); break;
      case "--exclude": F.exclude.push(take()); break;
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  if (!F.cmd) throw new Error("a command is required: backup | restore | verify | gc");
  if (!F.dest) throw new Error(`${F.cmd} requires --dest <backupRoot>`);
  if ((F.cmd === "backup" || F.cmd === "restore") && !F.workspace) throw new Error(`${F.cmd} requires --workspace <id>`);
  if (F.workspace && !validWorkspaceId(F.workspace)) throw new Error(`invalid --workspace "${F.workspace}" (no path separators, not . or ..)`);
  if (F.cmd === "restore" && !F.to) throw new Error("restore requires --to <targetDir>");
  F.destAbs = path.resolve(F.dest);
  F.homeAbs = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  F.targetAbs = F.to ? path.resolve(F.to) : null;
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  try {
    if (F.cmd === "backup") {
      const r = await doBackup(F);
      if (F.json) console.log(JSON.stringify({ command: "backup", manifestPath: r.manifestPath, manifest: r.manifest }, null, 2));
      else printBackup(r);
      return r.failures.length ? 1 : 0;
    }
    if (F.cmd === "restore") {
      const r = await doRestore(F);
      if (F.json) {
        console.log(JSON.stringify({
          command: "restore", workspace: F.workspace, takenAt: r.manifest?.takenAt ?? null,
          refused: r.refused, phase: r.phase, reason: r.reason || null,
          failures: r.failures, restored: r.restored,
          verdict: r.refused ? "REFUSED" : r.anyMismatch ? "FAIL" : "PASS",
        }, null, 2));
      } else printRestore(r, F);
      return r.refused || r.anyMismatch ? 1 : 0;
    }
    if (F.cmd === "verify") {
      const v = await doVerify(F);
      if (F.json) console.log(JSON.stringify({ command: "verify", ...v, verdict: (v.missing.length || v.corrupt.length || v.parseErrors.length) ? "FAIL" : "PASS" }, null, 2));
      else printVerify(v);
      return (v.missing.length || v.corrupt.length || v.parseErrors.length) ? 1 : 0;
    }
    // gc
    const g = await doGc(F);
    if (F.json) console.log(JSON.stringify({ command: "gc", dest: F.destAbs, applied: g.applied, plan: g.plan, deleted: g.deleted || [], skipped: g.skipped || [], keptCount: g.kept.length, referencedBlobs: g.referencedCount }, null, 2));
    else {
      console.log(`gc ${F.destAbs} — ${g.applied ? "APPLY" : "DRY-RUN"} (referenced blobs: ${g.referencedCount})`);
      if (!g.plan.length) console.log("  nothing to collect");
      for (const p of g.plan) console.log(`  ${g.applied ? "DELETE" : "PLAN  "} [${p.kind}] ${p.name}`);
      if (g.applied) {
        for (const d of g.deleted) console.log(`  deleted ${d}`);
        for (const s of g.skipped || []) console.log(`  kept (changed/become-referenced) ${s}`);
        console.log(`gc PASS — deleted ${g.deleted.length} blob(s), kept ${g.kept.length} entr(ies) in store.`);
      } else console.log("dry-run only — nothing deleted. Re-run with --apply to delete exactly the listed blobs.");
    }
    return 0;
  } catch (e) {
    if (e.code === 1 || /refusing|not found|no manifests|unparseable|--at/.test(String(e.message || ""))) {
      console.error(`${F.cmd} REFUSED — ${e.message}`);
      return 1;
    }
    throw e;
  }
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("wsbackup error:", e && e.message ? e.message : e); process.exit(1); },
);
