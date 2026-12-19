#!/usr/bin/env node
/**
 * tests/qa/app-audit.mjs — zero-dependency static QA audit for the staged apps.
 *
 * Checks, for every HTML entry under apps/<slug>/ (plus the site index.html):
 *   structural — relative src/href/poster refs resolve on disk (root-absolute
 *                refs resolve against the repo root)
 *   meta       — <title>, description, og tags, manifest link + placeholder
 *                names, theme-color, favicon link + real file format
 *   a11y       — <canvas> without name/role/fallback, buttons without an
 *                accessible name, inputs without a label, zoom-blocking
 *                viewports, missing :focus-visible / prefers-reduced-motion
 *   duplicates — identical files by sha256
 *   size       — bytes per app, images over 300 KB, missing source maps
 *
 * Usage:  node tests/qa/app-audit.mjs [--verbose] [repoRoot]
 * Exit:   0 unless a High finding is reported (High = broken ref in a shipped
 *         HTML entry; a broken ref in a dev-only *.src.html is Medium).
 * No dependencies, no Chrome, read-only.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const VERBOSE = args.includes("--verbose");
const ROOT = resolve(args.find((a) => !a.startsWith("--")) || join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const APPS_DIR = join(ROOT, "apps");

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".bmp", ".avif"]);
const BINARY_EXT = new Set([...IMAGE_EXT, ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".wasm", ".zip", ".pdf", ".wav", ".ogg"]);
const PLACEHOLDER_NAMES = [/^create react app sample$/i, /^react app$/i, /^vite( app|\+react)?$/i, /^next\.?js/i, /^document$/i, /^webpack app$/i, /^app$/i];

// ---------------------------------------------------------------- utilities
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const rel = (p) => relative(ROOT, p).split(sep).join("/");
const human = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(2)} MB`);

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function magic(file) {
  let b;
  try {
    b = readFileSync(file).subarray(0, 16);
  } catch {
    return "?";
  }
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.subarray(0, 4).toString() === "GIF8") return "gif";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "webp";
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return "ico";
  const head = b.toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) return "svg";
  return "other";
}

const isExternal = (v) =>
  !v || /^(https?:|\/\/|data:|mailto:|tel:|javascript:|blob:|about:|sms:|whatsapp:|#|ws:|wss:)/i.test(v.trim()) || /[{}]/.test(v);

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp|times|check|rarr|hellip);/gi, (m, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", times: "×", check: "✓", rarr: "→", hellip: "…" }[n.toLowerCase()] ?? m));
}

const stripTags = (s) => decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

// Mask comments and script/style bodies so markup-like strings inside JS/CSS
// do not look like real tags, while keeping character offsets intact.
function maskBlocks(src, names = ["script", "style"]) {
  let out = src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  for (const n of names) {
    const re = new RegExp(`<${n}\\b[^>]*>[\\s\\S]*?<\\/${n}>`, "gi");
    out = out.replace(re, (m) => {
      const open = m.match(new RegExp(`^<${n}\\b[^>]*>`, "i"))[0];
      const close = m.match(new RegExp(`<\\/${n}>$`, "i"))[0];
      return open + m.slice(open.length, m.length - close.length).replace(/[^\n]/g, " ") + close;
    });
  }
  return out;
}

function parseAttrs(s) {
  const attrs = {};
  const re = /([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(s))) {
    const k = m[1].toLowerCase();
    if (!(k in attrs)) attrs[k] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

function parseTags(src) {
  const tags = [];
  const re = /<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/g;
  let m;
  while ((m = re.exec(src))) tags.push({ tag: m[1].toLowerCase(), attrs: parseAttrs(m[2]), index: m.index, end: re.lastIndex });
  return tags;
}

const lineOf = (src, idx) => src.slice(0, idx).split("\n").length;

function resolveRef(fromFile, ref) {
  const clean = ref.split("#")[0].split("?")[0];
  if (!clean) return null;
  let p;
  try {
    p = decodeURIComponent(clean);
  } catch {
    p = clean;
  }
  return p.startsWith("/") ? join(ROOT, p.slice(1)) : join(dirname(fromFile), p);
}

// ---------------------------------------------------------------- checks
function analyzeSurface(name, htmlFiles, appDir, { withAssets = true } = {}) {
  const findings = [];
  const add = (sev, area, file, msg, evidence, fix) =>
    findings.push({ sev, area, surface: name, file: file ? rel(file) : rel(appDir), msg, evidence, fix });

  const files = withAssets ? walk(appDir) : htmlFiles;
  const totalBytes = withAssets ? files.reduce((n, f) => n + statSync(f).size, 0) : htmlFiles.reduce((n, f) => n + statSync(f).size, 0);

  // ---- per HTML entry
  const metaRows = [];
  for (const file of htmlFiles) {
    const src = readText(file);
    const masked = maskBlocks(src);
    const tags = parseTags(masked);

    const entry = { file: rel(file), title: null, desc: false, og: 0, manifest: null, theme: false, favicon: [], viewport: null, lang: null };
    for (const t of tags) {
      if (t.tag === "html") entry.lang = t.attrs.lang ?? null;
      if (t.tag === "meta") {
        const nm = (t.attrs.name || "").toLowerCase();
        const prop = (t.attrs.property || "").toLowerCase();
        if (nm === "description") entry.desc = !!(t.attrs.content || "").trim();
        if (prop.startsWith("og:")) entry.og++;
        if (nm === "theme-color") entry.theme = true;
        if (nm === "viewport") entry.viewport = t.attrs.content || "";
      }
      if (t.tag === "link") {
        const r = (t.attrs.rel || "").toLowerCase();
        if (r.includes("manifest")) entry.manifest = t.attrs.href || "";
        if (r.includes("icon")) entry.favicon.push(t.attrs.href || "");
      }
    }
    entry.title = (masked.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() ?? null;
    metaRows.push(entry);

    // structural refs
    for (const t of tags) {
      for (const attr of ["src", "href", "poster"]) {
        const v = t.attrs[attr];
        if (v == null || isExternal(v)) continue;
        const target = resolveRef(file, v);
        if (target && !existsSync(target)) {
          const dev = file.endsWith(".src.html");
          add(dev ? "Medium" : "High", "refs", file,
            `broken ${attr}="${v}"`, `line ${lineOf(masked, t.index)} → ${rel(target)} missing`,
            dev ? "dev-only entry: do not stage it, or ship the referenced source" : "ship the file or fix the path");
        }
      }
    }

    // meta: only the top-level entry of a surface gets Medium meta findings
    const isIndex = file === join(appDir, "index.html") || file === join(ROOT, "index.html");
    if (!entry.title) add("Medium", "meta", file, "missing <title>", "", "add a unique page title");
    if (!entry.desc) add(isIndex ? "Medium" : "Low", "meta", file, "missing meta description", "", "add <meta name=\"description\">");
    if (!entry.og) add("Low", "meta", file, "no Open Graph tags", "", "add og:title/og:description/og:image");
    if (!entry.theme) add("Low", "meta", file, "no theme-color", "", "add <meta name=\"theme-color\">");
    if (!entry.favicon.length) add("Low", "meta", file, "no favicon link", "", "add <link rel=\"icon\">");
    if (isIndex && !entry.manifest) add("Medium", "meta", file, "no manifest link", "", "add manifest.webmanifest + <link rel=\"manifest\">");

    // manifest content + icons
    if (entry.manifest && !isExternal(entry.manifest)) {
      const mf = resolveRef(file, entry.manifest);
      if (mf && existsSync(mf)) {
        try {
          const data = JSON.parse(readText(mf));
          const nm = `${data.name || ""} ${data.short_name || ""}`.trim();
          if (!nm) add("Medium", "meta", file, "manifest has no name", rel(mf), "set name/short_name");
          else if (PLACEHOLDER_NAMES.some((rx) => rx.test(data.name || "") || rx.test(data.short_name || ""))) {
            add("Medium", "meta", file, "placeholder manifest name", `${rel(mf)}: "${data.short_name}" / "${data.name}"`, "use real app branding");
          }
          for (const icon of data.icons || []) {
            if (!icon?.src) continue;
            const ip = resolveRef(mf, icon.src);
            if (ip && !existsSync(ip)) add("Low", "meta", file, `manifest icon missing`, `${rel(mf)} → ${icon.src}`, "ship the icon or drop the entry");
          }
        } catch {
          add("Medium", "meta", file, "manifest is not valid JSON", rel(mf), "fix the manifest");
        }
      }
    }

    // favicon format (e.g. JPEG renamed .ico)
    for (const href of entry.favicon) {
      if (isExternal(href)) continue;
      const fp = resolveRef(file, href);
      if (!fp || !existsSync(fp)) {
        add("Low", "meta", file, "favicon file missing", href, "ship the icon");
        continue;
      }
      const ext = extname(fp).toLowerCase();
      const m = magic(fp);
      if ((ext === ".ico" && !["ico"].includes(m)) || (ext === ".png" && m !== "png") || ([".jpg", ".jpeg"].includes(ext) && m !== "jpeg")) {
        add("Medium", "meta", file, `favicon ${ext} is actually ${m}`, `${rel(fp)} ${human(statSync(fp).size)}`, "re-export in the right format");
      }
    }

    // a11y
    const labelFor = new Set();
    const labelRanges = [];
    for (const m of masked.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)) {
      const a = parseAttrs(m[1]);
      if (a.for) labelFor.add(a.for);
      labelRanges.push([m.index, m.index + m[0].length]);
    }
    const tagList = parseTags(masked);
    const innerOf = (t, close) => {
      const end = masked.indexOf(close, t.end);
      return end === -1 ? "" : masked.slice(t.end, end);
    };
    const canvasBad = [];
    for (const t of tagList.filter((x) => x.tag === "canvas")) {
      if ((t.attrs["aria-hidden"] || "").toLowerCase() === "true") continue;
      const named = t.attrs["aria-label"] || t.attrs["aria-labelledby"] || t.attrs.role || t.attrs.title;
      if (!named && !stripTags(innerOf(t, "</canvas>"))) canvasBad.push(lineOf(masked, t.index));
    }
    if (canvasBad.length) add("Medium", "a11y", file, "canvas without name/role/fallback", `${canvasBad.length} at line(s) ${canvasBad.slice(0, 8).join(", ")}`, "role=\"img\" + aria-label, or fallback text");
    const btnBad = [];
    for (const t of tagList.filter((x) => x.tag === "button")) {
      const named = stripTags(innerOf(t, "</button>")) || t.attrs["aria-label"] || t.attrs["aria-labelledby"] || t.attrs.title;
      if (!named) btnBad.push(lineOf(masked, t.index));
    }
    if (btnBad.length) add("Medium", "a11y", file, "button without accessible name", `${btnBad.length} at line(s) ${[...new Set(btnBad)].slice(0, 8).join(", ")}`, "add text or aria-label");
    const inpBad = [];
    for (const t of tagList.filter((x) => x.tag === "input")) {
      const type = (t.attrs.type || "text").toLowerCase();
      if (["hidden", "submit", "button", "reset", "image"].includes(type)) continue;
      if ("hidden" in t.attrs || (t.attrs["aria-hidden"] || "").toLowerCase() === "true") continue;
      const labelled =
        t.attrs["aria-label"] || t.attrs["aria-labelledby"] || t.attrs.title ||
        (t.attrs.id && labelFor.has(t.attrs.id)) ||
        labelRanges.some(([a, b]) => t.index >= a && t.index < b);
      if (!labelled) inpBad.push(`${lineOf(masked, t.index)}:${type}`);
    }
    if (inpBad.length) add("Medium", "a11y", file, "input without label", `${inpBad.length} (${inpBad.slice(0, 8).join(", ")})`, "<label for> or aria-label");
    if (entry.viewport && (/user-scalable\s*=\s*no/i.test(entry.viewport) || /maximum-scale\s*=\s*1(?:\.0)?\b/i.test(entry.viewport))) {
      add("Medium", "a11y", file, "viewport blocks zoom", entry.viewport, "remove user-scalable=no / maximum-scale=1");
    }

    // CSS-based a11y
    const css = [];
    for (const m of src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css.push(m[1]);
    for (const t of tagList.filter((x) => x.tag === "link")) {
      if (!(t.attrs.rel || "").toLowerCase().includes("stylesheet") || isExternal(t.attrs.href)) continue;
      const cp = resolveRef(file, t.attrs.href);
      if (cp && existsSync(cp) && statSync(cp).size < 5_000_000) css.push(readText(cp));
    }
    const cssText = css.join("\n");
    if (cssText) {
      if (!/:focus/.test(cssText)) add("Low", "a11y", file, "no :focus styling", "", "add :focus-visible styles");
      else if (!/:focus-visible/.test(cssText)) add("Low", "a11y", file, "has :focus but no :focus-visible", "", "add :focus-visible styles");
      if (!/prefers-reduced-motion/.test(cssText)) add("Low", "a11y", file, "no prefers-reduced-motion", "", "wrap motion in a reduced-motion media query");
    }
  }

  // ---- duplicates
  if (withAssets) {
    const byHash = new Map();
    for (const f of files) {
      if (statSync(f).size === 0) continue;
      const h = sha256(f);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(f);
    }
    const groups = [...byHash.entries()].filter(([, fl]) => fl.length > 1);
    if (groups.length) {
      const wasted = groups.reduce((n, [, fl]) => n + statSync(fl[0]).size * (fl.length - 1), 0);
      const example = groups.sort((a, b) => statSync(b[1][0]).size - statSync(a[1][0]).size)[0];
      add("Low", "dupes", appDir, `${groups.length} duplicate group(s), ${human(wasted)} wasted`,
        `e.g. ${example[1].map(rel).join(" == ")} (${human(statSync(example[1][0]).size)})`, "deduplicate or use symlinks");
    }

    // ---- size / big images
    const big = files.filter((f) => IMAGE_EXT.has(extname(f).toLowerCase()) && statSync(f).size > 300 * 1024);
    if (big.length) {
      const sum = big.reduce((n, f) => n + statSync(f).size, 0);
      const top = big.sort((a, b) => statSync(b).size - statSync(a).size).slice(0, 3).map((f) => `${rel(f)} ${human(statSync(f).size)}`);
      add("Low", "size", appDir, `${big.length} image(s) > 300 KB, ${human(sum)}`, top.join("; "), "compress to WebP/AVIF");
    }

    // ---- source maps + asset-manifest refs
    const mapMisses = [];
    for (const f of files.filter((x) => /\.(js|mjs|css)$/.test(x))) {
      const text = readText(f);
      for (const m of text.matchAll(/sourceMappingURL=([^\s*]+)/g)) {
        const ref = m[1].trim();
        if (ref.startsWith("data:")) continue;
        const target = resolveRef(f, ref);
        if (target && !existsSync(target)) mapMisses.push(`${rel(f)} → ${ref}`);
      }
    }
    for (const f of files.filter((x) => x.endsWith("asset-manifest.json"))) {
      try {
        const data = JSON.parse(readText(f));
        for (const [k, v] of Object.entries({ ...(data.files || {}), ...data })) {
          if (typeof v !== "string" || ["entrypoints"].includes(k)) continue;
          const target = resolveRef(f, v.startsWith(".") ? v : `./${v}`);
          if (target && !existsSync(target)) mapMisses.push(`${rel(f)}[${k}] → ${v}`);
        }
      } catch { /* ignore malformed manifest */ }
    }
    if (mapMisses.length) add("Low", "size", appDir, `${mapMisses.length} missing source-map/asset-manifest target(s)`, mapMisses.slice(0, 4).join("; "), "ship the maps or drop the references");
  }

  return { name, appDir, html: htmlFiles.length, size: totalBytes, findings, metaRows };
}

// ---------------------------------------------------------------- run
const surfaces = [];
const appDirs = readdirSync(APPS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(APPS_DIR, e.name)).sort((a, b) => a.localeCompare(b));
for (const dir of appDirs) {
  const html = walk(dir).filter((f) => /\.html?$/.test(f)).sort();
  if (!html.length) continue;
  surfaces.push(analyzeSurface(relative(APPS_DIR, dir), html, dir));
}
const siteFile = join(ROOT, "index.html");
if (existsSync(siteFile)) surfaces.push(analyzeSurface("site", [siteFile], ROOT, { withAssets: false }));

const sevRank = { High: 0, Medium: 1, Low: 2 };
const all = surfaces.flatMap((s) => s.findings);
const count = (sev) => all.filter((f) => f.sev === sev).length;
const high = all.filter((f) => f.sev === "High").length;

const rows = surfaces.map((s) => {
  const c = (sev) => s.findings.filter((f) => f.sev === sev).length;
  const status = c("High") || c("Medium") ? "ISSUES" : "OK";
  return [s.name, human(s.size), String(s.html), String(c("High")), String(c("Medium")), String(c("Low")), status];
});
const widths = [16, 9, 5, 5, 5, 5, 7];
const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join(" ");
console.log(`app-audit: ${rows.length} surface(s) under ${ROOT} (${rows.length - 1} apps + site)`);
console.log(line(["APP", "SIZE", "HTML", "HIGH", "MED", "LOW", "STATUS"]));
for (const r of rows) console.log(line(r));
console.log("");
console.log(`Summary: ${rows.filter((r) => r[6] === "OK").length} OK, ${rows.filter((r) => r[6] === "ISSUES").length} ISSUES · ${high} High · ${count("Medium")} Medium · ${count("Low")} Low`);

const detail = (sev) => all.filter((f) => f.sev === sev);
if (high) {
  console.log("\nHigh findings:");
  for (const f of detail("High")) console.log(`  ${f.file}: ${f.msg} (${f.evidence})`);
}
if (VERBOSE) {
  for (const sev of ["Medium", "Low"]) {
    const list = detail(sev);
    if (!list.length) continue;
    console.log(`\n${sev} findings:`);
    for (const f of list) console.log(`  [${f.surface}] ${f.file}: ${f.msg}${f.evidence ? ` (${f.evidence})` : ""}`);
  }
}
console.log(high ? "\nExit: FAIL (High findings)" : "\nExit: PASS (no High findings)");
process.exit(high ? 1 : 0);
