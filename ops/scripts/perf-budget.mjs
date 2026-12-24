#!/usr/bin/env node
// Step 91 — performance budget gate for every measured surface.
//
// Measures what a first visit actually downloads: index.html plus every
// local asset it references (src/href/poster/srcset), recursing into CSS
// url(...) and web-manifest icons. Surfaces: each app in apps/<slug>/,
// the root landing page (subresources only — navigation links are not
// downloads), and the provider catalog asset. Each surface is judged
// against the frozen table in lib/perf-budgets.mjs (total gzip, largest
// asset, JS gzip, requests, inline script), not just one global cap.
// Runtime budgets (LCP/INP/CLS, API/trajectory/catalog p95) live in the
// same table; this static gate does not measure them, so they report
// UNCERTAIN — never a fake pass.
//
// Usage:
//   node ops/scripts/perf-budget.mjs              # table, default budgets
//   node ops/scripts/perf-budget.mjs --json       # machine-readable
//   node ops/scripts/perf-budget.mjs --app winkit # one app (+landing/catalog)
//   node ops/scripts/perf-budget.mjs --warn-kb 500 --fail-kb 1500
//   node ops/scripts/perf-budget.mjs --baseline prev.json  # regression gate
//
// Exit code: 1 if any surface fails its budget, references a missing
// local asset, or regresses past the allowance vs --baseline; else 0.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { PERF_BUDGETS, evaluateMetric, evaluateSurface } from "./lib/perf-budgets.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const JSON_OUT = args.includes("--json");
const ONLY_APP = opt("--app", null);
const WARN_KB = Number(opt("--warn-kb", PERF_BUDGETS.app.gzipBytes.warn / 1024));
const FAIL_KB = Number(opt("--fail-kb", PERF_BUDGETS.app.gzipBytes.fail / 1024));
const BASELINE_FILE = opt("--baseline", null);
for (const flag of ["--app", "--warn-kb", "--fail-kb", "--baseline"]) {
  const i = args.indexOf(flag);
  if (i >= 0 && (args[i + 1] === undefined || args[i + 1].startsWith("--"))) {
    console.error(`${flag} requires a value`); process.exit(2);
  }
}
if (!Number.isFinite(WARN_KB) || !Number.isFinite(FAIL_KB) || WARN_KB < 0 || FAIL_KB < WARN_KB) {
  console.error(`invalid --warn-kb/--fail-kb: ${WARN_KB}/${FAIL_KB}`); process.exit(2);
}

let baselines = Object.create(null);
if (BASELINE_FILE) {
  // A malformed/forged baseline must fail loudly, never silently disable
  // the regression gate or inflate allowances.
  const prev = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
  if (!prev || !Array.isArray(prev.surfaces) || !prev.surfaces.length) {
    console.error("invalid baseline: no surfaces"); process.exit(2);
  }
  for (const s of prev.surfaces) {
    if (!s || typeof s.surface !== "string" || !/^(app:[\w-]+|landing|catalog|runtime)$/.test(s.surface)
      || !s.measured || typeof s.measured !== "object"
      || Object.hasOwn(baselines, s.surface)) {
      console.error(`invalid baseline surface: ${s?.surface}`); process.exit(2);
    }
    for (const [k, v] of Object.entries(s.measured)) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
        console.error(`invalid baseline value ${s.surface}.${k}: ${v}`); process.exit(2);
      }
    }
    baselines[s.surface] = s.measured;
  }
}

const isExternal = (u) => /^(https?:)?\/\//i.test(u) || /^(data|blob|mailto|tel|javascript):/i.test(u);
const stripRef = (u) => u.split("#")[0].split("?")[0];

function refsFromHtml(html, subresourcesOnly = false) {
  const refs = [];
  if (subresourcesOnly) {
    // src/poster/srcset on any tag + href only on <link> (stylesheets,
    // icons, preloads). Anchor hrefs are navigation, not downloads.
    const attr = /\b(?:src|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    for (let m; (m = attr.exec(html)); ) refs.push(m[1] ?? m[2]);
    const link = /<link\b[^>]*>/gi;
    for (let m; (m = link.exec(html)); ) {
      if (/\brel\s*=\s*"(?:canonical|alternate|author)"/i.test(m[0])) continue;
      const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[0]);
      if (href) refs.push(href[1] ?? href[2] ?? href[3]);
    }
  } else {
    const attr = /\b(?:src|href|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    for (let m; (m = attr.exec(html)); ) refs.push(m[1] ?? m[2]);
  }
  // Unquoted attrs, tag-scoped so inline JS (`const src = x`) never counts.
  const tag = /<[a-z][a-z0-9-]*\b[^>]*>/gi;
  for (let m; (m = tag.exec(html)); ) {
    const attr = /\b(?:src|poster|data-src)\s*=\s*([\w\-./~%+]+)/i.exec(m[0]);
    if (attr && /[.\/]/.test(attr[1])) refs.push(attr[1]);
  }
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
  const imp = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;
  for (let m; (m = imp.exec(css)); ) refs.push(m[1] ?? m[2]);
  return refs;
}

function inlineBytes(html, tag) {
  let total = 0;
  const re = new RegExp(`<${tag}\\b(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  for (let m; (m = re.exec(html)); ) total += Buffer.byteLength(m[1]);
  return total;
}

// Measure one HTML surface: the page plus its local subresource closure.
function measurePage(indexPath, baseDir, subresourcesOnly = false) {
  const result = {
    ok: false, indexBytes: 0, totalBytes: 0, gzipBytes: 0, jsGzipBytes: 0,
    cssGzipBytes: 0, largestGzipBytes: 0, requests: 0, inlineScriptBytes: 0,
    inlineStyleBytes: 0, externalRefs: 0, missing: [], largest: [],
    status: "missing-index",
  };
  if (!existsSync(indexPath)) { result.missing = [relative(ROOT, indexPath)]; return result; }

  const seen = new Map(); // abs path -> {path, bytes, gzip}
  const queue = [indexPath];
  const queued = new Set(queue);
  const html = readFileSync(indexPath, "utf8");
  result.indexBytes = Buffer.byteLength(html);
  result.inlineScriptBytes = inlineBytes(html, "script");
  result.inlineStyleBytes = inlineBytes(html, "style");

  const enqueue = (ref, fromDir) => {
    if (!ref || ref.startsWith("#")) return;
    // Inline bundles contain JS string fragments that look like attrs
    // (e.g. src="'+u+'"); real URLs never contain quotes/plus/angle brackets.
    if (/['"<>\s]/.test(ref)) return; // JS string fragments, not URLs; "+" is a legal filename char
    if (isExternal(ref)) { result.externalRefs++; return; }
    let clean;
    try { clean = stripRef(decodeURIComponent(ref)); } catch {
      if (!result.missing.includes(ref)) result.missing.push(ref);
      return;
    }
    if (!clean) return;
    // Root-absolute refs resolve against the Pages site root (repo root);
    // relative refs against the referencing file's directory. Anything
    // escaping the repo root is a missing ref, never read.
    const abs = clean.startsWith("/")
      ? normalize(join(ROOT, clean.slice(1)))
      : normalize(join(fromDir, clean));
    const contained = abs === ROOT || abs.startsWith(ROOT + sep);
    if (!contained) {
      if (!result.missing.includes(relative(ROOT, abs))) result.missing.push(relative(ROOT, abs));
    } else if (existsSync(abs) && statSync(abs).isFile()) {
      // Symlinks escaping the repo are never read.
      const real = realpathSync(abs);
      if (!(real === ROOT || real.startsWith(ROOT + sep))) {
        if (!result.missing.includes(relative(ROOT, abs))) result.missing.push(relative(ROOT, abs));
      } else if (statSync(abs).size > 64 * 1024 * 1024) {
        if (!result.missing.includes(relative(ROOT, abs) + " (over 64MB measurement cap)")) {
          result.missing.push(relative(ROOT, abs) + " (over 64MB measurement cap)");
        }
      } else if (!seen.has(abs) && !queued.has(abs)) { queued.add(abs); queue.push(abs); }
    } else if (existsSync(abs) && statSync(abs).isDirectory()) {
      /* Directory link (for example rel="canonical" href="../../" on the redirect
         page): a valid navigation target, not a missing asset. */
    } else if (!result.missing.includes(relative(ROOT, abs))) {
      result.missing.push(relative(ROOT, abs));
    }
  };

  for (const ref of refsFromHtml(html, subresourcesOnly)) enqueue(ref, baseDir);

  for (let qi = 0; qi < queue.length; qi++) {
    const file = queue[qi];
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
  result.jsGzipBytes = files.filter((f) => /\.(m?js)$/.test(f.path)).reduce((s, f) => s + f.gzip, 0);
  result.cssGzipBytes = files.filter((f) => f.path.endsWith(".css")).reduce((s, f) => s + f.gzip, 0);
  result.largestGzipBytes = files[0]?.gzip ?? 0;
  result.requests = files.length;
  result.largest = files.slice(0, 5);
  return result;
}

const RANK = { pass: 0, warn: 1, uncertain: 2, fail: 3 };
function judge(surfaceKey, budgetSurface, measured, missing, externalRefs = 0) {
  const r = evaluateSurface(budgetSurface, measured, baselines[surfaceKey] ?? {});
  r.surface = surfaceKey;
  if (missing?.length) {
    r.verdicts.push({ metric: "missingRefs", value: missing.length, status: "fail", reason: missing.join(", ") });
    r.status = "fail";
  }
  if (externalRefs > 0) {
    // A bundle moved to a CDN is an unmeasured download, not a saving.
    r.verdicts.push({ metric: "externalRefs", value: externalRefs, status: "fail", reason: "external subresources are unmeasured; self-host or budget explicitly" });
    r.status = "fail";
  }
  return r;
}

const slugs = readdirSync(join(ROOT, "apps"), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .filter((s) => !ONLY_APP || s === ONLY_APP);
if (ONLY_APP && !slugs.length) { console.error(`no such app: ${ONLY_APP}`); process.exit(2); }

const surfaces = [];
const results = slugs.map((slug) => {
  const r = measurePage(join(ROOT, "apps", slug, "index.html"), join(ROOT, "apps", slug), true);
  const measured = {
    gzipBytes: r.gzipBytes, largestGzipBytes: r.largestGzipBytes,
    jsGzipBytes: r.jsGzipBytes, requests: r.requests,
    inlineScriptBytes: r.inlineScriptBytes,
  };
  const judged = judge(`app:${slug}`, "app", measured, r.missing, r.externalRefs);
  // Legacy --warn-kb/--fail-kb override the app total-gzip verdict.
  if (args.includes("--warn-kb") || args.includes("--fail-kb")) {
    const i = judged.verdicts.findIndex((v) => v.metric === "gzipBytes");
    judged.verdicts[i] = evaluateMetric("gzipBytes", r.gzipBytes,
      { warn: WARN_KB * 1024, fail: FAIL_KB * 1024 },
      { baseline: baselines[`app:${slug}`]?.gzipBytes });
    judged.status = judged.verdicts.reduce(
      (w, v) => (RANK[v.status] > RANK[w] ? v.status : w), "pass");
  }
  surfaces.push(judged);
  const gzipKb = r.gzipBytes / 1024;
  r.app = slug;
  r.status = r.missing.length ? "missing-refs"
    : !existsSync(join(ROOT, "apps", slug, "index.html")) ? "missing-index"
    : gzipKb > FAIL_KB ? "over-fail-budget"
    : gzipKb > WARN_KB ? "over-warn-budget" : "ok";
  r.ok = judged.status !== "fail" && r.status !== "missing-index";
  r.verdicts = judged.verdicts;
  return r;
});

// Landing page (repo root) — previously unmeasured entirely.
const landing = measurePage(join(ROOT, "landing", "index.html"), join(ROOT, "landing"), true);
surfaces.push(judge("landing", "landing", {
  gzipBytes: landing.gzipBytes, largestGzipBytes: landing.largestGzipBytes,
  requests: landing.requests, inlineScriptBytes: landing.inlineScriptBytes,
}, landing.missing, landing.externalRefs));

// Provider catalog asset — the biggest single download on first run.
const catalogPath = join(ROOT, "assets", "providers-catalog.json");
const catalogMeasured = existsSync(catalogPath)
  ? (() => { const buf = readFileSync(catalogPath); return { rawBytes: buf.length, gzipBytes: gzipSync(buf).length }; })()
  : {};
surfaces.push(judge("catalog", "catalog", catalogMeasured,
  existsSync(catalogPath) ? [] : ["assets/providers-catalog.json"]));

// Runtime budgets: defined, not measured by this static gate.
surfaces.push(judge("runtime", "runtime", {}));

const required = ["app:winkit", "landing", "catalog"];
const absent = required.filter((k) => !surfaces.some((s) => s.surface === k));
if (absent.length && !ONLY_APP) {
  surfaces.push({ surface: "required-surfaces", status: "fail", measured: {},
    verdicts: [{ metric: "requiredSurfaces", value: absent.length, status: "fail", reason: `missing surfaces: ${absent.join(", ")}` }] });
}
const failed = surfaces.some((s) => s.status === "fail");

if (JSON_OUT) {
  console.log(JSON.stringify({
    budgetsKb: { warn: WARN_KB, fail: FAIL_KB },
    budgets: PERF_BUDGETS, apps: results, surfaces,
  }, null, 2));
} else {
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  console.log("Performance budgets (step 91):\n");
  for (const s of surfaces) {
    console.log(`${s.surface.padEnd(16)} ${s.status.toUpperCase()}`);
    for (const v of s.verdicts) {
      const val = v.value === null || v.value === undefined ? "—"
        : v.metric.endsWith("Bytes") ? kb(v.value) : String(Math.round(v.value * 100) / 100);
      console.log(`  ${v.metric.padEnd(22)} ${val.padStart(9)}  ${v.status}${v.status === "pass" ? "" : ` (${v.reason})`}`);
    }
  }
  for (const r of results) {
    for (const f of r.largest.slice(0, 3)) {
      if (f.gzip > 100 * 1024) console.log(`  largest ${r.app}: ${f.path} ${kb(f.gzip)} gzip`);
    }
    for (const m of r.missing) console.log(`  MISSING ${r.app}: ${m}`);
  }
  console.log(failed ? "\nFAIL: budget, missing-ref, or regression violations above"
    : "\nOK: measured surfaces within fail budget (runtime UNCERTAIN — not measured here)");
}
process.exit(failed ? 1 : 0);
