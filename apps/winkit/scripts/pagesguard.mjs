#!/usr/bin/env node
// scripts/pagesguard.mjs — Pages Guardian (BUILDER-37)
// Guards the committed Next.js static export that IS the GitHub Pages deployment
// (see sprint/29-gitdoctor.md): every asset referenced by index.html/404.html
// must exist, basePath must match the served prefix, export must not be stale
// vs src/, and referenced assets carry a sha256 integrity manifest.
// Pure Node builtins; read-only git only. See sprint/37-pagesguard.md.

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const argv = process.argv.slice(2);
const flagVal = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n) => argv.includes(n);

function toplevelOf(dir) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 ? (r.stdout || "").trim() || null : null;
}
const REPO = path.resolve(flagVal("--repo") || toplevelOf(process.cwd()) || process.cwd());
const appArg = flagVal("--app") || "apps/winkit";
const APP_ABS = path.isAbsolute(appArg) ? path.resolve(appArg) : path.join(REPO, appArg);
const APP_REL = path.relative(REPO, APP_ABS).split(path.sep).join("/"); // e.g. apps/winkit
const EXPECTED_PREFIX = flagVal("--prefix") || (APP_REL && !APP_REL.startsWith("..") ? "/" + APP_REL : "/apps/winkit");

function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).replace(/\s+$/, "");
  } catch { return null; }
}
function tracked(prefixAbsRel) {
  const out = git(["ls-files", "-z", "--", prefixAbsRel]);
  if (out === null) return null;
  return out.split("\0").filter(Boolean);
}
function sha256File(p) { return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"); }
function absOf(relPosix) { return path.join(REPO, ...relPosix.split("/")); }
function relOf(abs) { return path.relative(REPO, abs).split(path.sep).join("/"); }
function walkFiles(absDir) {
  const out = [];
  const stack = [absDir];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out.push(p);
    }
  }
  return out.sort();
}

// --- parse referenced assets from index.html + 404.html ---
function parseRefs() {
  const refs = new Map(); // urlPath -> Set(htmlFile)
  const files = {};
  for (const name of ["index.html", "404.html"]) {
    const f = path.join(APP_ABS, name);
    files[name] = { path: relOf(f), exists: fs.existsSync(f) };
    if (!files[name].exists) continue;
    const html = fs.readFileSync(f, "utf8");
    for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      let url = m[1].split(/[?#]/)[0];
      if (!url.includes("/_next/")) continue;
      if (!refs.has(url)) refs.set(url, new Set());
      refs.get(url).add(name);
    }
  }
  return { refs, files };
}

function audit() {
  const fails = [], warns = [];
  const { refs, files } = parseRefs();
  for (const [name, info] of Object.entries(files)) {
    if (!info.exists) fails.push({ check: "html.missing", detail: `${name} not found at ${info.path}` });
  }
  const referenced = [];
  const missing = [];
  const foreignPrefix = [];
  for (const [url, from] of [...refs.entries()].sort()) {
    const rel = url.replace(/^\//, "");
    const abs = absOf(rel);
    const inPrefix = url.startsWith(EXPECTED_PREFIX + "/_next/");
    if (!inPrefix) foreignPrefix.push({ url, from: [...from] });
    let entry;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const st = fs.statSync(abs);
      entry = { url, path: rel, bytes: st.size, sha256: sha256File(abs), fromHtml: [...from], inPrefix };
      referenced.push(entry);
    } else {
      entry = { url, path: rel, fromHtml: [...from], inPrefix };
      missing.push(entry);
      fails.push({ check: "asset.missing", detail: `${url} referenced by ${[...from].join(", ")} but ${rel} does not exist on disk` });
    }
  }
  if (foreignPrefix.length) {
    for (const f of foreignPrefix) fails.push({ check: "basepath.html-prefix-mismatch", detail: `${f.url} (from ${f.from.join(", ")}) does not start with expected prefix ${EXPECTED_PREFIX}/_next/` });
  }
  // basePath in next.config.ts vs expected prefix
  let basePath = null;
  const cfgPath = path.join(APP_ABS, "next.config.ts");
  if (fs.existsSync(cfgPath)) {
    basePath = fs.readFileSync(cfgPath, "utf8").match(/basePath:\s*"([^"]+)"/)?.[1] || null;
    if (basePath && basePath !== EXPECTED_PREFIX) {
      fails.push({ check: "basepath.config-mismatch", detail: `next.config.ts basePath "${basePath}" !== expected served prefix "${EXPECTED_PREFIX}" — HTML refs and config disagree` });
    } else if (!basePath) warns.push({ check: "basepath.unknown", detail: "next.config.ts has no basePath literal; cannot verify prefix consistency" });
  } else {
    warns.push({ check: "basepath.unknown", detail: `no next.config.ts at ${relOf(cfgPath)}; cannot verify basePath` });
  }
  // .nojekyll at repo root (without it Jekyll ignores _next/)
  const nojekyll = fs.existsSync(path.join(REPO, ".nojekyll"));
  if (!nojekyll) fails.push({ check: "nojekyll.missing", detail: "no .nojekyll at repo root — GitHub Pages (Jekyll) would ignore _next/ assets" });

  // tracked _next sanity + stale candidates
  const trackedNext = tracked(APP_REL + "/_next") || [];
  let trackedNextBytes = 0;
  for (const t of trackedNext) { try { trackedNextBytes += fs.statSync(absOf(t)).size; } catch {} }
  const referencedPaths = new Set(referenced.filter((r) => r.inPrefix).map((r) => r.path));
  const runtimeManifests = new Set(["_buildManifest.js", "_ssgManifest.js", "_clientMiddlewareManifest.js"]);
  const diskNext = walkFiles(path.join(APP_ABS, "_next")).map((a) => relOf(a));
  const staleCandidates = [...new Set([...trackedNext, ...diskNext])]
    .filter((p) => !referencedPaths.has(p) && !runtimeManifests.has(path.basename(p)))
    .sort();
  if (staleCandidates.length) warns.push({ check: "assets.stale-candidates", detail: `${staleCandidates.length} unreferenced _next file(s) (may be dead chunks or runtime-loaded; verify before deleting): ${staleCandidates.join(", ")}` });

  // freshness: newest tracked src/** vs newest export output
  const trackedSrc = tracked(APP_REL + "/src") || [];
  let newestSrc = null;
  for (const t of trackedSrc) {
    try {
      const mt = fs.statSync(absOf(t)).mtimeMs;
      if (!newestSrc || mt > newestSrc.mtimeMs) newestSrc = { path: t, mtimeMs: mt, mtime: new Date(mt).toISOString() };
    } catch {}
  }
  let newestExport = null;
  for (const rel of ["index.html", "404.html", ...trackedNext, ...diskNext]) {
    const uniq = rel;
    try {
      const mt = fs.statSync(absOf(APP_REL + "/" + uniq.replace(APP_REL + "/", ""))).mtimeMs;
      if (!newestExport || mt > newestExport.mtimeMs) newestExport = { path: APP_REL + "/" + uniq.replace(APP_REL + "/", ""), mtimeMs: mt, mtime: new Date(mt).toISOString() };
    } catch {}
  }
  let freshness = { newestSrc, newestExport, deltaSeconds: null, verdict: "unknown" };
  if (newestSrc && newestExport) {
    const delta = Math.round((newestSrc.mtimeMs - newestExport.mtimeMs) / 1000);
    freshness = { newestSrc, newestExport, deltaSeconds: delta, verdict: delta > 60 ? "stale" : "fresh" };
    if (delta > 60) warns.push({ check: "freshness.stale-export", detail: `export may be stale vs src: newest src ${newestSrc.path} is ${delta}s newer than newest export ${newestExport.path} (${newestExport.mtime}) — rebuild the Pages export` });
  } else {
    warns.push({ check: "freshness.unknown", detail: `cannot compare freshness (tracked src: ${newestSrc ? newestSrc.path : "none"}, export: ${newestExport ? newestExport.path : "none"})` });
  }

  return {
    repo: REPO, app: APP_REL, expectedPrefix: EXPECTED_PREFIX,
    html: files,
    referencedCount: referenced.length,
    referenced,
    missing,
    staleCandidates,
    trackedNext: { count: trackedNext.length, bytes: trackedNextBytes },
    nojekyll,
    basePath,
    freshness,
    fails, warns,
    ok: fails.length === 0,
  };
}
function printAudit(r) {
  console.log(`pagesguard audit — app ${r.app} (prefix ${r.expectedPrefix}) repo ${r.repo}`);
  console.log(`  referenced assets: ${r.referencedCount}  missing: ${r.missing.length}`);
  for (const m of r.missing) console.log(`    MISSING ${m.url} (from ${m.fromHtml.join(", ")})`);
  console.log(`  stale candidates: ${r.staleCandidates.length}`);
  for (const s of r.staleCandidates) console.log(`    STALE? ${s}`);
  console.log(`  tracked _next: ${r.trackedNext.count} file(s), ${r.trackedNext.bytes} bytes`);
  console.log(`  .nojekyll at repo root: ${r.nojekyll ? "present" : "MISSING"}`);
  console.log(`  basePath: config=${JSON.stringify(r.basePath)} expected=${JSON.stringify(r.expectedPrefix)}`);
  console.log(`  freshness: ${r.freshness.verdict} (delta ${r.freshness.deltaSeconds}s; newest src ${r.freshness.newestSrc ? r.freshness.newestSrc.path + " @ " + r.freshness.newestSrc.mtime : "?"}, newest export ${r.freshness.newestExport ? r.freshness.newestExport.path + " @ " + r.freshness.newestExport.mtime : "?"})`);
  for (const w of r.warns) console.log(`  WARN ${w.check}: ${w.detail}`);
  for (const f of r.fails) console.log(`  FAIL ${f.check}: ${f.detail}`);
  console.log(`  verdict: ${r.ok ? "PASS" : "FAIL"} (${r.fails.length} fail, ${r.warns.length} warn)`);
}

// --- snapshot / verify (referenced-asset integrity manifest) ---
function manifestAssets(r) {
  return r.referenced.filter((a) => a.inPrefix).map((a) => ({ path: a.path, bytes: a.bytes, sha256: a.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
function doSnapshot(outFile) {
  if (!outFile) throw new Error("snapshot requires --out <file>");
  const r = audit();
  const manifest = { generatedAt: new Date().toISOString(), app: APP_REL, assets: manifestAssets(r) };
  const outAbs = path.resolve(outFile);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`snapshot: wrote ${manifest.assets.length} referenced asset(s) to ${outAbs}`);
  for (const m of r.missing) console.log(`  MISSING ${m.url} (not in manifest — export is broken)`);
  if (r.missing.length) process.exit(1);
  return manifest;
}
function doVerify(manifestFile) {
  if (!manifestFile) throw new Error("verify requires --manifest <file>");
  const manifest = JSON.parse(fs.readFileSync(path.resolve(manifestFile), "utf8"));
  if (!Array.isArray(manifest.assets)) throw new Error(`manifest ${manifestFile} has no assets[] array`);
  const r = audit();
  const current = new Map(manifestAssets(r).map((a) => [a.path, a]));
  const inManifest = new Map(manifest.assets.map((a) => [a.path, a]));
  let bad = 0;
  const lines = [];
  for (const [p, exp] of [...inManifest.entries()].sort()) {
    const abs = absOf(p);
    if (!fs.existsSync(abs)) { lines.push(`MISSING ${p} (in manifest, gone from disk)`); bad++; continue; }
    const cur = current.get(p);
    if (!cur) { lines.push(`REMOVED ${p} (on disk but no longer referenced by index/404.html)`); continue; }
    const st = fs.statSync(abs);
    const h = sha256File(abs);
    if (h !== exp.sha256 || st.size !== exp.bytes) { lines.push(`MISMATCH ${p} (expected ${exp.bytes}B sha256 ${String(exp.sha256).slice(0, 12)}…, got ${st.size}B ${h.slice(0, 12)}…)`); bad++; }
    else lines.push(`OK ${p} (${st.size} bytes)`);
  }
  for (const p of [...current.keys()].sort()) {
    if (!inManifest.has(p)) lines.push(`NEW ${p} (referenced now, not in manifest${manifest.generatedAt ? " from " + manifest.generatedAt : ""})`);
  }
  for (const l of lines) console.log(`  ${l}`);
  console.log(`verify: ${bad ? "FAIL" : "PASS"} — ${lines.filter((l) => l.startsWith("OK")).length} OK, ${bad} bad (MISSING/MISMATCH), manifest app=${manifest.app} generatedAt=${manifest.generatedAt}`);
  if (bad) process.exit(1);
}

if (IS_MAIN) {
  const USAGE = `usage:
    node scripts/pagesguard.mjs [audit] [--app apps/winkit] [--repo <path>] [--prefix /apps/winkit] [--json]
    node scripts/pagesguard.mjs snapshot --out <file> [--app …] [--repo …]
    node scripts/pagesguard.mjs verify --manifest <file> [--app …] [--repo …]`;
  const cmd = (argv.find((a) => !a.startsWith("-")) || "audit").toLowerCase();
  try {
    if (has("--help") || has("-h")) console.log(USAGE);
    else if (cmd === "audit") {
      const r = audit();
      if (has("--json")) console.log(JSON.stringify(r, null, 2)); else printAudit(r);
      if (!r.ok) process.exit(1);
    } else if (cmd === "snapshot") {
      doSnapshot(flagVal("--out"));
    } else if (cmd === "verify") {
      doVerify(flagVal("--manifest"));
    } else {
      console.error(`pagesguard: unknown command '${cmd}'\n${USAGE}`);
      process.exit(2);
    }
  } catch (e) { console.error(`pagesguard: ${e && e.message ? e.message : e}`); process.exit(1); }

}
