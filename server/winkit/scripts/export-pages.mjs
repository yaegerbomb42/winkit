#!/usr/bin/env node
/**
 * Scripted GitHub Pages static export for apps/winkit.
 *
 * The manual recipe (2026-12-16) was: temporary next.config (output:"export",
 * basePath "/apps/winkit", images unoptimized, cacheComponents off), stash
 * src/app/api (route handlers block static export), stub the "use cache"
 * catalog boundary, `next build`, then restore everything byte-identical.
 * This script does exactly that, with restoration in a finally block and
 * sha256 + git-status verification afterwards — even on build failure.
 *
 * Usage:
 *   node scripts/export-pages.mjs           # build into out/
 *   node scripts/export-pages.mjs --check   # dry run: report plan, touch nothing
 *   node scripts/export-pages.mjs --out DIR # custom output dir (default out/)
 *
 * Known constraint: Turbopack cannot resolve `next` through a symlinked
 * node_modules (git worktrees). The script detects that up front and tells
 * you to run it in the primary checkout (real node_modules) instead of
 * failing mid-build with a confusing resolver error.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const CHECK = args.includes("--check");
const RESTORE_ONLY = args.includes("--restore");
const outIdx = args.indexOf("--out");
const OUT = resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : "out");

const CONFIG = join(ROOT, "next.config.ts");
const API_DIR = join(ROOT, "src/app/api");
const CATALOG_CACHE = join(ROOT, "src/lib/catalog-cache.ts");
const CAPABILITIES_STORE = join(ROOT, "src/lib/server/capabilities-store.ts");
const STASH = join(ROOT, ".export-stash-api");
const WELL_KNOWN_DIR = join(ROOT, "src/app/.well-known");
const STASH_WK = join(ROOT, ".export-stash-well-known");
const TOUCHED = ["next.config.ts", "src/app/api", "src/lib/catalog-cache.ts", "src/lib/server/capabilities-store.ts", "src/app/.well-known"];

const EXPORT_CONFIG = `import type { NextConfig } from "next";

// TEMPORARY Pages-export config written by scripts/export-pages.mjs.
// Restored byte-identical after the build; do not commit this version.
const nextConfig: NextConfig = {
  output: "export",
  basePath: "/apps/winkit",
  images: { unoptimized: true },
  // cacheComponents/PPR is incompatible with output:"export".
};

export default nextConfig;
`;

const CATALOG_STUB = `/**
 * TEMPORARY export stub written by scripts/export-pages.mjs: the real module
 * is a Next.js "use cache" boundary, which static export cannot build.
 * Restored byte-identical after the build; do not commit this version.
 */
import { aggregateCatalog, CATALOG_TAG, seedOnlySnapshot } from "./catalog-aggregator";
import type { CatalogSnapshot } from "./catalog-schema";

export { CATALOG_TAG };

export async function getAggregatedCatalog(): Promise<CatalogSnapshot> {
  try {
    return await aggregateCatalog();
  } catch (e) {
    return seedOnlySnapshot((e as Error).message);
  }
}
`;

const CAPABILITIES_STUB = `/**
 * TEMPORARY export stub written by scripts/export-pages.mjs: the real module
 * is server-only and imports an API route handler, which static export
 * stashes — leaving it in place fails the export typecheck. Its only
 * importer is that stashed route. Restored byte-identical after the build;
 * do not commit this version.
 */
export type AutoInstallOutcome = { ok: boolean };
export type ExecutorOpts = Record<string, unknown>;
const unavailable = (): never => { throw new Error("capabilities store is server-only (export stub)"); };
export function capabilitiesFile(): string { return unavailable(); }
export function loadCapabilityStore(): never { return unavailable(); }
export const capabilityCatalogFor = (): never[] => [];
export function vaultCredentialNames(): string[] { return []; }
export async function executeAutoInstall(): Promise<never> { return unavailable(); }
export async function executeCapabilityUninstall(): Promise<never> { return unavailable(); }
export function publishToStore(): never { return unavailable(); }
export function capabilityCatalogSummary(): never { return unavailable(); }
`;

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const git = (...a) => spawnSync("git", a, { cwd: ROOT, encoding: "utf8" });

function fail(msg) {
  console.error(`export-pages: ${msg}`);
  process.exit(1);
}

// ---- recovery -------------------------------------------------------------
// If a previous run was killed hard (SIGKILL/timeout) before its finally ran,
// --restore puts the tree back from git + the stash dir.
if (RESTORE_ONLY) {
  if (existsSync(STASH) && !existsSync(API_DIR)) { renameSync(STASH, API_DIR); console.log("restored src/app/api from stash"); }
  if (existsSync(STASH_WK) && !existsSync(WELL_KNOWN_DIR)) { renameSync(STASH_WK, WELL_KNOWN_DIR); console.log("restored src/app/.well-known from stash"); }
  const r = git("checkout", "--", "next.config.ts", "src/lib/catalog-cache.ts", "src/lib/server/capabilities-store.ts");
  console.log(r.status === 0 ? "restored next.config.ts + catalog-cache.ts + capabilities-store.ts from git" : `git checkout failed: ${r.stderr}`);
  const left = git("status", "--porcelain", "--", ...TOUCHED).stdout.trim();
  console.log(left ? `still dirty:\n${left}` : "touched paths clean.");
  process.exit(left ? 1 : 0);
}

// ---- preflight ------------------------------------------------------------
const nm = join(ROOT, "node_modules");
if (!existsSync(nm)) fail("node_modules missing — run npm ci first.");
const nmSymlink = lstatSync(nm).isSymbolicLink();

const dirty = git("status", "--porcelain", "--", ...TOUCHED).stdout.trim();
if (dirty) {
  fail(`touched paths are dirty, refusing to stash over your work:\n${dirty}\nCommit or stash them first.`);
}
if (existsSync(STASH_WK)) fail(`${STASH_WK} already exists — a previous run may have crashed. Inspect and remove it manually.`);
if (existsSync(STASH)) fail(`${STASH} already exists — a previous run may have crashed. Inspect and remove it manually.`);

console.log("export-pages plan:");
console.log(`  root:        ${ROOT}`);
console.log(`  output:      ${OUT}`);
console.log(`  node_modules:${nmSymlink ? " SYMLINK (Turbopack cannot resolve next through it)" : " real directory"}`);
console.log("  steps: temp export config -> stash src/app/api + .well-known -> stub catalog-cache + capabilities-store -> next build -> restore + verify");

if (CHECK) {
  console.log(nmSymlink
    ? "CHECK: would FAIL in this checkout (symlinked node_modules). Run in the primary checkout."
    : "CHECK: ready to build.");
  process.exit(nmSymlink ? 2 : 0);
}
if (nmSymlink) {
  fail("node_modules is a symlink (git worktree). Turbopack fails resolving next/package.json through it.\n" +
       "Run this in the primary checkout with a real node_modules, e.g.:\n" +
       "  cd ~/workspace/winkit && node scripts/export-pages.mjs");
}

// ---- build with guaranteed restoration ------------------------------------
const backupDir = join(tmpdir(), `winkit-export-backup-${process.pid}`);
mkdirSync(backupDir, { recursive: true });
const originals = new Map(); // path -> {sha, backup}
for (const p of [CONFIG, CATALOG_CACHE, CAPABILITIES_STORE]) {
  const backup = join(backupDir, p.replaceAll("/", "_"));
  cpSync(p, backup);
  originals.set(p, { sha: sha(p), backup });
}

let buildStatus = 1;
let restored = false;
const restore = () => {
  if (restored) return;
  restored = true;
  if (existsSync(STASH) && !existsSync(API_DIR)) renameSync(STASH, API_DIR);
  if (existsSync(STASH_WK) && !existsSync(WELL_KNOWN_DIR)) renameSync(STASH_WK, WELL_KNOWN_DIR);
  for (const [p, { backup }] of originals) if (existsSync(backup)) cpSync(backup, p);
  rmSync(backupDir, { recursive: true, force: true });
};
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.error(`export-pages: ${sig} received — restoring tree…`);
    restore();
    process.exit(130);
  });
}
try {
  writeFileSync(CONFIG, EXPORT_CONFIG);
  writeFileSync(CATALOG_CACHE, CATALOG_STUB);
  writeFileSync(CAPABILITIES_STORE, CAPABILITIES_STUB);
  renameSync(API_DIR, STASH);
  // Dynamic route handler (reads request headers) — cannot static-export.
  if (existsSync(WELL_KNOWN_DIR)) renameSync(WELL_KNOWN_DIR, STASH_WK);
  console.log("export-pages: building (next build, output=export, basePath=/apps/winkit)…");
  const r = spawnSync("npx", ["next", "build"], { cwd: ROOT, stdio: "inherit" });
  buildStatus = r.status ?? 1;
} finally {
  restore();
}

// ---- verification ----------------------------------------------------------
let ok = true;
for (const [p, { sha: before }] of originals) {
  if (sha(p) !== before) { console.error(`export-pages: RESTORE MISMATCH ${p}`); ok = false; }
}
if (!existsSync(API_DIR)) { console.error("export-pages: src/app/api not restored!"); ok = false; }
if (existsSync(STASH)) { console.error("export-pages: stash dir left behind!"); ok = false; }
if (existsSync(STASH_WK)) { console.error("export-pages: .well-known stash dir left behind!"); ok = false; }
const after = git("status", "--porcelain", "--", ...TOUCHED).stdout.trim();
if (after) { console.error(`export-pages: touched paths dirty after restore:\n${after}`); ok = false; }
if (!ok) fail("restoration verification FAILED — inspect the tree before committing anything.");
console.log("export-pages: tree restored byte-identical (sha256 + git status verified).");

if (buildStatus !== 0) fail(`next build exited ${buildStatus} (tree restored; see build output above).`);

// next build with output:"export" writes to out/ in ROOT; relocate if asked.
const built = join(ROOT, "out");
if (OUT !== built) {
  rmSync(OUT, { recursive: true, force: true });
  renameSync(built, OUT);
}
if (!existsSync(join(OUT, "index.html"))) fail(`build succeeded but ${join(OUT, "index.html")} missing.`);

console.log(`export-pages: OK -> ${OUT}`);
console.log("Next steps:");
console.log("  1. Sync src/ + package.json/lock and overlay out/ into yaegerbomb42.github.io apps/winkit/");
console.log("     (preserve repo-only: smoke/, docs/notes/, README deploy section, and the");
console.log("      catchgate script in apps/winkit/package.json + scripts/catch*.mjs — winkit-ci");
console.log("      runs it in apps/winkit and it does not exist in the source tree; update VERSION stamp).");
console.log("  2. node apps/winkit/smoke/smoke.mjs && node apps/winkit/smoke/check-drift.mjs");
console.log("     NOTE: check-drift also reports daemon-bundle drift (public/winkit.mjs +");
console.log("     daemon/ + shared/). Syncing the bundle is NOT a copy: the export bundle");
console.log("     carries logCatch hardening the source bundle lacks, so a raw sync takes");
console.log("     catchgate HIGH 12 -> 145. Port logCatch / triage findings first; never");
console.log("     rubber-stamp with catchgate update --force-new or raise --max-high.");
console.log("  3. Commit, push main, verify https://yaegerbomb42.github.io/apps/winkit/ after Pages rebuild.");
