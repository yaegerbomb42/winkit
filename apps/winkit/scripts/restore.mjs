#!/usr/bin/env node
// 32-restore — verify + restore winkit dormancy archives (25-dormancy format).
//
//   node scripts/restore.mjs verify  --archive <dir> [--json]
//   node scripts/restore.mjs restore --archive <dir> --to <targetDir> [--force-empty-check] [--json]
//
// Archive format consumed (written by scripts/dormancy.mjs apply):
//   <archive>/ARCHIVE-MANIFEST.json
//   { tool:"25-dormancy", version:1, workspaceId, class, sourceDir, targetDir,
//     files:[{ rel:"sub/a.txt", size:123, sha256:"<hex>", status:"OK" }, ...], totals:{...} }
// Entries are also accepted with `path` for `rel` and `bytes` for `size`.
//
// Safety contract:
//  * verify/restore NEVER modify the archive. restore verifies EVERY file hash
//    BEFORE copying anything — any MISSING/MISMATCH/UNSAFE entry refuses the
//    whole restore (nothing copied, target not created).
//  * Every manifest path is re-validated: relative only, no ".."/"."/empty
//    segments, no backslashes, no drive letters; resolved path must stay inside
//    the base; no symlink component (lstat) anywhere along the path, and the
//    final entry must be a regular file — in BOTH archive and target trees.
//  * Target must not exist, or exist as an EMPTY directory. There is deliberately
//    NO flag that overwrites existing files: --force-empty-check only records the
//    caller's explicit assertion that the target is empty — emptiness is always
//    re-verified by listing the directory. Copies use COPYFILE_EXCL as a race guard.
//  * Extra files in the archive are WARNINGS in verify (not failures) and are
//    never copied by restore. ARCHIVE-MANIFEST.json itself is reserved, not data.
//Exit codes: 0 ok (warnings allowed) · 1 refusal/failure · 2 usage.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const MANIFEST_NAME = "ARCHIVE-MANIFEST.json";
const SHA_RE = /^[0-9a-f]{64}$/;

/* ───────────────────────── hashing + paths ───────────────────────── */

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}

const within = (base, p) => {
  const a = path.resolve(p), b = path.resolve(base);
  return a === b || a.startsWith(b + path.sep);
};

/** Manifest rel validation. Returns null if safe, else a short reason. */
function unsafeRelReason(rel) {
  if (typeof rel !== "string" || rel.length === 0) return "empty/non-string path";
  if (rel.includes("\0")) return "NUL in path";
  if (rel.includes("\\")) return "backslash in path";
  if (rel.startsWith("/") || path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return "absolute path";
  if (rel === MANIFEST_NAME) return "reserved manifest filename";
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return "empty/./.. segment";
  return null;
}

/** True if any EXISTING component of base/rel (incl. the final entry) is a symlink. */
function hasSymlinkComponent(baseAbs, rel) {
  let cur = baseAbs;
  for (const seg of rel.split("/")) {
    cur = path.join(cur, seg);
    let st;
    try { st = fs.lstatSync(cur); } catch { return false; } // not existing (yet) — nothing to follow
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

/** Symlink-safe recursive listing of regular files under root → posix rels. Symlinks listed separately. */
function listArchiveFiles(root) {
  const files = [], links = [];
  const stack = [{ abs: root, rel: "" }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; }
    if (st.isSymbolicLink()) { if (rel) links.push(rel); continue; }
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) stack.push({ abs: path.join(abs, e.name), rel: rel ? `${rel}/${e.name}` : e.name });
      continue;
    }
    if (st.isFile() && rel) files.push(rel);
  }
  return { files: files.sort(), links: links.sort() };
}

/* ───────────────────────── manifest loading ───────────────────────── */

function loadManifest(archiveAbs) {
  const manifestPath = path.join(archiveAbs, MANIFEST_NAME);
  let raw;
  try { raw = fs.readFileSync(manifestPath, "utf8"); }
  catch (e) { throw Object.assign(new Error(`cannot read ${manifestPath} (${e.code || e.message})`), { code: 1 }); }
  let m;
  try { m = JSON.parse(raw); }
  catch { throw Object.assign(new Error(`manifest is not valid JSON: ${manifestPath}`), { code: 1 }); }
  if (!m || typeof m !== "object" || !Array.isArray(m.files)) {
    throw Object.assign(new Error("manifest has no files[] array — not a 25-dormancy archive manifest"), { code: 1 });
  }
  return m;
}

function normalizeEntries(manifest) {
  const problems = [];
  const entries = [];
  const seen = new Set();
  manifest.files.forEach((f, i) => {
    const rel = f && (f.rel ?? f.path);
    const bytes = f && (f.size ?? f.bytes);
    const sha256 = f && typeof f.sha256 === "string" ? f.sha256.toLowerCase() : null;
    if (typeof rel !== "string" || !SHA_RE.test(sha256 || "") || (bytes !== undefined && (!Number.isFinite(bytes) || bytes < 0))) {
      problems.push({ rel: typeof rel === "string" ? rel : `<entry ${i}>`, status: "INVALID-ENTRY", detail: "needs rel/path, sha256 (64 hex), optional non-negative size/bytes" });
      return;
    }
    if (seen.has(rel)) { problems.push({ rel, status: "DUPLICATE", detail: "path appears twice in manifest" }); return; }
    seen.add(rel);
    entries.push({ rel, bytes: bytes ?? null, sha256 });
  });
  return { entries, problems };
}

/* ───────────────────────── verify ───────────────────────── */

async function verifyArchive(archiveAbs, manifest) {
  const { entries, problems } = normalizeEntries(manifest);
  const results = [...problems];
  const failures = [...problems];

  for (const e of entries) {
    const abs = path.resolve(archiveAbs, e.rel);
    const bad = (status, detail) => { const r = { rel: e.rel, bytes: e.bytes, sha256: e.sha256, status, detail }; results.push(r); failures.push(r); };
    const why = unsafeRelReason(e.rel);
    if (why) { bad("UNSAFE", why); continue; }
    if (!within(archiveAbs, abs)) { bad("UNSAFE", "path escapes archive"); continue; }
    if (hasSymlinkComponent(archiveAbs, e.rel)) { bad("UNSAFE-SYMLINK", "symlink component in archive path (lstat)"); continue; }
    let st = null;
    try { st = fs.lstatSync(abs); } catch {}
    if (!st) { bad("MISSING", "listed in manifest but absent from archive"); continue; }
    if (!st.isFile()) { bad("NOT-REGULAR", "entry exists but is not a regular file"); continue; }
    if (e.bytes !== null && st.size !== e.bytes) { bad("MISMATCH", `size ${st.size} != manifest ${e.bytes}`); continue; }
    const h = await sha256File(abs);
    if (h !== e.sha256) { bad("MISMATCH", `sha256 ${h.slice(0, 12)}… != manifest ${e.sha256.slice(0, 12)}…`); continue; }
    results.push({ rel: e.rel, bytes: e.bytes ?? st.size, sha256: e.sha256, status: "OK" });
  }

  const listed = new Set(entries.map((e) => e.rel));
  const { files, links } = listArchiveFiles(archiveAbs);
  const warnings = [];
  for (const rel of files) if (rel !== MANIFEST_NAME && !listed.has(rel)) warnings.push({ rel, kind: "extra-file" });
  for (const rel of links) warnings.push({ rel, kind: "extra-symlink (not followed)" });

  return {
    archive: archiveAbs,
    workspaceId: manifest.workspaceId ?? null,
    manifestTool: manifest.tool ?? null,
    files: results,
    failures,
    warnings,
    okCount: results.filter((r) => r.status === "OK").length,
  };
}

/* ───────────────────────── restore ───────────────────────── */

async function restoreArchive(archiveAbs, targetAbs, manifest, check) {
  // Phase 1: verify EVERYTHING before copying anything.
  const v = await verifyArchive(archiveAbs, manifest);
  if (v.failures.length) {
    return { refused: true, phase: "verify", verify: v, restored: [] };
  }

  // Phase 2: target guard — must not exist, or exist empty. No overwrite flag exists.
  let tst = null;
  try { tst = fs.lstatSync(targetAbs); } catch {}
  if (tst) {
    if (tst.isSymbolicLink()) return { refused: true, phase: "target", verify: v, restored: [], reason: `target is a symlink: ${targetAbs}` };
    if (!tst.isDirectory()) return { refused: true, phase: "target", verify: v, restored: [], reason: `target exists and is not a directory: ${targetAbs}` };
    let names = [];
    try { names = fs.readdirSync(targetAbs); } catch (e) { return { refused: true, phase: "target", verify: v, restored: [], reason: `cannot list target (${e.code || e.message})` }; }
    if (names.length) {
      return {
        refused: true, phase: "target", verify: v, restored: [],
        reason: `target exists and is non-empty (${names.length} entr${names.length === 1 ? "y" : "ies"}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}) — refusing; this tool never overwrites. Empty the directory yourself or choose a fresh --to path.`,
      };
    }
  }
  await fsp.mkdir(targetAbs, { recursive: true });

  // Phase 3: copy with EXCL + symlink re-checks, then re-hash every dest file.
  const restored = [];
  let anyMismatch = false;
  const wanted = new Map(normalizeEntries(manifest).entries.map((e) => [e.rel, e]));
  for (const e of wanted.values()) {
    const src = path.resolve(archiveAbs, e.rel);
    const dest = path.resolve(targetAbs, e.rel);
    let status = "OK";
    if (!within(archiveAbs, src) || !within(targetAbs, dest) || hasSymlinkComponent(archiveAbs, e.rel) || hasSymlinkComponent(targetAbs, e.rel)) status = "UNSAFE";
    else {
      try {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
        const h = await sha256File(dest);
        const st = await fsp.lstat(dest);
        if (h !== e.sha256 || (e.bytes !== null && st.size !== e.bytes)) status = "MISMATCH-DEST";
      } catch (err) {
        status = err && err.code === "EEXIST" ? "EXISTS-DEST (refused to overwrite)" : `ERROR (${err.code || err.message})`;
      }
    }
    if (status !== "OK") anyMismatch = true;
    restored.push({ rel: e.rel, bytes: e.bytes, sha256: e.sha256, status });
  }
  return { refused: false, phase: "copy", verify: v, restored, anyMismatch, forceEmptyCheck: !!check };
}

/* ───────────────────────── output ───────────────────────── */

function printVerify(v) {
  for (const f of v.files) console.log(`  ${f.status.padEnd(16)} ${f.rel}${f.detail ? ` — ${f.detail}` : ""}`);
  for (const w of v.warnings) console.log(`  ${"WARN".padEnd(16)} ${w.rel} — extra ${w.kind} in archive (ignored by restore)`);
  console.log(v.failures.length
    ? `verify FAIL — ${v.failures.length} failure(s), ${v.okCount} ok, ${v.warnings.length} warning(s): ${v.archive}`
    : `verify PASS — ${v.okCount} file(s) hash-verified, ${v.warnings.length} warning(s): ${v.archive}`);
}

function printRestore(r, archiveAbs, targetAbs) {
  if (r.refused && r.phase === "verify") {
    console.log(`restore REFUSED — archive verification failed; NOTHING was copied. Failing file(s):`);
    for (const f of r.verify.failures) console.log(`  ${f.status.padEnd(16)} ${f.rel}${f.detail ? ` — ${f.detail}` : ""}`);
    console.log(`target untouched: ${targetAbs}`);
    return;
  }
  if (r.refused) {
    console.log(`restore REFUSED — ${r.reason}`);
    console.log(`target untouched: ${targetAbs}`);
    return;
  }
  console.log(`restoring ${r.verify.workspaceId || "(unknown workspace)"} from ${archiveAbs} → ${targetAbs}`);
  for (const f of r.restored) console.log(`  ${f.status.padEnd(24)} ${f.rel}`);
  for (const w of r.verify.warnings) console.log(`  ${"WARN (ignored)".padEnd(24)} ${w.rel} — extra ${w.kind} in archive`);
  const ok = r.restored.filter((f) => f.status === "OK").length;
  console.log(r.anyMismatch
    ? `restore completed WITH FAILURES — ${ok}/${r.restored.length} files OK (see above).`
    : `restore PASS — ${ok}/${r.restored.length} files copied and re-hash-verified → ${targetAbs}`);
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage:
  node scripts/restore.mjs verify  --archive <dir> [--json]
  node scripts/restore.mjs restore --archive <dir> --to <targetDir> [--force-empty-check] [--json]
Archive = a 25-dormancy apply target containing ARCHIVE-MANIFEST.json.
Target must not exist or be empty; existing files are never overwritten.`;

function parseArgs(argv) {
  const F = { cmd: null, archive: null, to: null, json: false, forceEmptyCheck: false, help: false };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "verify" || a === "restore") { if (!F.cmd) { F.cmd = a; continue; } }
    if (a.startsWith("-")) {
      const eq = a.indexOf("=");
      const key = eq > 0 ? a.slice(0, eq) : a;
      const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
      switch (key) {
        case "--json": F.json = true; break;
        case "--help": case "-h": F.help = true; break;
        case "--force-empty-check": F.forceEmptyCheck = true; break;
        case "--archive": F.archive = take(); break;
        case "--to": F.to = take(); break;
        default: throw new Error(`unknown flag: ${key}`);
      }
    } else positionals.push(a);
  }
  if (!F.cmd) F.cmd = F.to ? "restore" : "verify";
  if (!F.archive && positionals.length) F.archive = positionals.shift();
  if (positionals.length) throw new Error(`unexpected argument(s): ${positionals.join(" ")}`);
  if (F.cmd === "restore" && !F.to) throw new Error("restore requires --to <targetDir>");
  if (!F.archive) throw new Error(`${F.cmd} requires --archive <dir>`);
  F.archiveAbs = path.resolve(F.archive);
  F.targetAbs = F.to ? path.resolve(F.to) : null;
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  let ast;
  try { ast = fs.statSync(F.archiveAbs); } catch { console.error(`archive not found: ${F.archiveAbs}`); return 1; }
  if (!ast.isDirectory()) { console.error(`archive is not a directory: ${F.archiveAbs}`); return 1; }

  let manifest;
  try { manifest = loadManifest(F.archiveAbs); }
  catch (e) { console.error(`refusing: ${e.message}`); return 1; }

  if (F.cmd === "verify") {
    const v = await verifyArchive(F.archiveAbs, manifest);
    if (F.json) console.log(JSON.stringify({ command: "verify", ...v, verdict: v.failures.length ? "FAIL" : "PASS" }, null, 2));
    else printVerify(v);
    return v.failures.length ? 1 : 0;
  }

  const r = await restoreArchive(F.archiveAbs, F.targetAbs, manifest, F.forceEmptyCheck);
  if (F.json) {
    console.log(JSON.stringify({
      command: "restore", archive: F.archiveAbs, to: F.targetAbs,
      refused: r.refused, phase: r.phase, reason: r.reason || null,
      warnings: r.verify.warnings, restored: r.restored,
      verdict: r.refused ? "REFUSED" : r.anyMismatch ? "FAIL" : "PASS",
    }, null, 2));
  } else printRestore(r, F.archiveAbs, F.targetAbs);
  return r.refused || r.anyMismatch ? 1 : 0;
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("restore error:", e && e.message ? e.message : e); process.exit(1); },
);
