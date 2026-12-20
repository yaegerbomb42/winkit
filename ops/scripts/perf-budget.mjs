#!/usr/bin/env node
// Per-app payload budget for the static apps in apps/<slug>/.
//
// Measures what a first visit actually downloads: index.html plus every
// local asset it references (src/href/poster/srcset), recursing into CSS
// url(...) and web-manifest icons. Reports raw + gzip bytes, request count,
// inline script/style weight, external references, and missing local refs.
//
// Usage:
//   node ops/scripts/perf-budget.mjs              # table, default budgets
//   node ops/scripts/perf-budget.mjs --json       # machine-readable
//   node ops/scripts/perf-budget.mjs --app world  # one app
//   node ops/scripts/perf-budget.mjs --warn-kb 500 --fail-kb 1500
//
// Exit code: 1 if any app exceeds the fail budget or references a missing
// local asset, else 0. Budgets apply to gzip transfer size.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const JSON_OUT = args.includes("--json");
const ONLY_APP = opt("--app", null);
const WARN_KB = Number(opt("--warn-kb", 750));
const FAIL_KB = Number(opt("--fail-kb", 2000));

const isExternal = (u) => /^(https?:)?\/\//i.test(u) || /^(data|blob|mailto|tel|javascript):/i.test(u);
const stripRef = (u) => u.split("#")[0].split("?")[0];

function refsFromHtml(html) {
  const refs = [];
  const attr = /\b(?:src|href|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (let m; (m = attr.exec(html)); ) refs.push(m[1] ?? m[2]);
  const srcset = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (let m; (m = srcset.exec(html)); ) {
    for (const part of (m[1] ?? m[2]).split(",")) {
      const url = part.trim().split(/\s+/)[0];
      if (url) refs.push(url);
    }
  }
  return refs;
}

function refsFromCss(css) {
  const refs = [];
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\)/gi;
  for (let m; (m = re.exec(css)); ) refs.push((m[1] ?? m[2] ?? m[3]).trim());
  return refs;
}

function inlineBytes(html, tag) {
  let total = 0;
  const re = new RegExp(`<${tag}\\b(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  for (let m; (m = re.exec(html)); ) total += Buffer.byteLength(m[1]);
  return total;
}

function measureApp(slug) {
  const appDir = join(ROOT, "apps", slug);
  const indexPath = join(appDir, "index.html");
  const result = {
    app: slug, ok: false, indexBytes: 0, totalBytes: 0, gzipBytes: 0,
    requests: 0, inlineScriptBytes: 0, inlineStyleBytes: 0,
    externalRefs: 0, missing: [], largest: [], status: "missing-index",
  };
  if (!existsSync(indexPath)) return result;

  const seen = new Map(); // abs path -> {bytes, gzip}
  const queue = [indexPath];
  const html = readFileSync(indexPath, "utf8");
  result.indexBytes = Buffer.byteLength(html);
  result.inlineScriptBytes = inlineBytes(html, "script");
  result.inlineStyleBytes = inlineBytes(html, "style");

  const enqueue = (ref, fromDir) => {
    if (!ref || ref.startsWith("#")) return;
    // Inline bundles contain JS string fragments that look like attrs
    // (e.g. src="'+u+'"); real URLs never contain quotes/plus/angle brackets.
    if (/['"<>+\s]/.test(ref)) return;
    if (isExternal(ref)) { result.externalRefs++; return; }
    const clean = stripRef(decodeURIComponent(ref));
    if (!clean) return;
    // Root-absolute refs resolve against the Pages site root (repo root);
    // relative refs against the referencing file's directory.
    const abs = clean.startsWith("/")
      ? normalize(join(ROOT, clean.slice(1)))
      : normalize(join(fromDir, clean));
    if (existsSync(abs) && statSync(abs).isFile()) {
      if (!seen.has(abs)) queue.push(abs);
    } else if (existsSync(abs) && statSync(abs).isDirectory()) {
      /* Directory link (for example rel="canonical" href="../../" on the redirect
         page): a valid navigation target, not a missing asset. */
    } else if (!result.missing.includes(relative(ROOT, abs))) {
      result.missing.push(relative(ROOT, abs));
    }
  };

  for (const ref of refsFromHtml(html)) enqueue(ref, appDir);

  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    const buf = readFileSync(file);
    seen.set(file, { path: relative(ROOT, file), bytes: buf.length, gzip: gzipSync(buf).length });
    const ext = extname(file).toLowerCase();
    if (ext === ".css") {
      for (const ref of refsFromCss(buf.toString("utf8"))) enqueue(ref, dirname(file));
    } else if (ext === ".webmanifest" || file.endsWith("manifest.json")) {
      try {
        const manifest = JSON.parse(buf.toString("utf8"));
        for (const icon of manifest.icons ?? []) if (icon.src) enqueue(icon.src, dirname(file));
      } catch { /* invalid manifest: counted by size only */ }
    }
  }

  const files = [...seen.values()].sort((a, b) => b.gzip - a.gzip);
  result.totalBytes = files.reduce((s, f) => s + f.bytes, 0);
  result.gzipBytes = files.reduce((s, f) => s + f.gzip, 0);
  result.requests = files.length;
  result.largest = files.slice(0, 5);
  const gzipKb = result.gzipBytes / 1024;
  result.status = result.missing.length ? "missing-refs"
    : gzipKb > FAIL_KB ? "over-fail-budget"
    : gzipKb > WARN_KB ? "over-warn-budget" : "ok";
  result.ok = result.status === "ok" || result.status === "over-warn-budget";
  return result;
}

const slugs = readdirSync(join(ROOT, "apps"), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .filter((s) => !ONLY_APP || s === ONLY_APP);
if (ONLY_APP && !slugs.length) { console.error(`no such app: ${ONLY_APP}`); process.exit(2); }

const results = slugs.map(measureApp);
const failed = results.some((r) => !r.ok);

if (JSON_OUT) {
  console.log(JSON.stringify({ budgetsKb: { warn: WARN_KB, fail: FAIL_KB }, apps: results }, null, 2));
} else {
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  console.log(`Payload budgets (gzip): warn > ${WARN_KB} KB, fail > ${FAIL_KB} KB\n`);
  console.log("app".padEnd(16), "gzip".padStart(9), "raw".padStart(9), "req".padStart(4),
    "inlineJS".padStart(9), "ext".padStart(4), " status");
  for (const r of results) {
    console.log(r.app.padEnd(16), kb(r.gzipBytes).padStart(9), kb(r.totalBytes).padStart(9),
      String(r.requests).padStart(4), kb(r.inlineScriptBytes).padStart(9),
      String(r.externalRefs).padStart(4), " " + r.status);
    for (const f of r.largest.slice(0, 3)) {
      if (f.gzip > 100 * 1024) console.log(`  largest: ${f.path} ${kb(f.gzip)} gzip`);
    }
    for (const m of r.missing) console.log(`  MISSING: ${m}`);
  }
  console.log(failed ? "\nFAIL: budget or missing-ref violations above" : "\nOK: all apps within fail budget");
}
process.exit(failed ? 1 : 0);
