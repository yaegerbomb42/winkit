#!/usr/bin/env node
/**
 * linkcheck.mjs — verify that local references in the hub + staged apps resolve.
 *
 * Same method as QA-LINKS.md (static, read-only): the GitHub Pages user site is
 * served with the repo root as the site root, so
 *
 *   - every HTML file checked is the hub index.html plus apps/**\/*.html
 *   - attributes src / href / action / poster and srcset candidates are parsed
 *     (refs inside HTML comments are ignored)
 *   - every local ref is resolved against the referencing file's directory,
 *     or against the repo root when it starts with "/"
 *   - "/x/y" and "./x/y" both resolve; a ref passes when it is
 *       * an existing file, or
 *       * an existing directory that contains index.html, or
 *       * extensionless and "<ref>.html" exists
 *   - "#fragment" refs are checked against the ids/names of the target HTML
 *   - every .css file under apps/ and assets/ has its url(...) refs checked the
 *     same way (comments masked)
 *   - manifest icons (manifest.webmanifest / manifest.json, hub + apps) are
 *     resolved relative to the manifest
 *
 * External refs (http(s)://, //host, data:, mailto:, tel:, javascript:, blob:)
 * are inventoried as skipped, never fetched. Dynamic/template values (inline JS
 * expressions that end up in an attribute, e.g. href="'+fn(e)+'") are skipped
 * as non-static. Runtime endpoints served by the backend (e.g. /socket.io/)
 * are not repo files and are skipped.
 *
 * Usage: node ops/scripts/linkcheck.mjs [repoRoot] [options]
 *   --json          machine-readable result on stdout
 *   --report <path> also write a Markdown report (e.g. LINKCHECK-REPORT.md)
 *   --quiet         only the summary tables and broken refs
 *   --help          this text
 * Exit codes: 0 = every local ref resolves, 1 = at least one broken ref,
 *             2 = usage error / unreadable input.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// ---------- args ----------
const argv = process.argv.slice(2);
const opts = { json: false, quiet: false, report: null, repoRoot: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") opts.json = true;
  else if (a === "--quiet") opts.quiet = true;
  else if (a === "--report") opts.report = argv[++i] || null;
  else if (a.startsWith("--report=")) opts.report = a.slice("--report=".length);
  else if (a === "--help" || a === "-h") {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 44).join("\n"));
    process.exit(0);
  } else if (a.startsWith("--")) {
    console.error(`unknown option: ${a}\nusage: node ops/scripts/linkcheck.mjs [repoRoot] [--json|--quiet|--report <path>]`);
    process.exit(2);
  } else if (!opts.repoRoot) opts.repoRoot = a;
  else { console.error(`unexpected argument: ${a}`); process.exit(2); }
}
if (argv.includes("--report") && !opts.report) { console.error("--report needs a path"); process.exit(2); }

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(opts.repoRoot || join(SCRIPT_DIR, "..", ".."));
if (!existsSync(join(REPO_ROOT, "index.html"))) {
  console.error(`FATAL: ${REPO_ROOT} does not look like the site repo root (no index.html)`);
  process.exit(2);
}
const APPS_DIR = join(REPO_ROOT, "apps");
const ASSETS_DIR = join(REPO_ROOT, "assets");

// ---------- helpers ----------
const toPosix = (p) => p.split(sep).join("/");
const relOf = (p) => toPosix(relative(REPO_ROOT, p));

function walkFiles(dir, predicate) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, predicate));
    else if (entry.isFile() && predicate(entry.name)) out.push(full);
  }
  return out;
}

// Replace a construct with spaces but keep newlines, so line numbers stay exact.
function mask(text, re) {
  return text.replace(re, (m) => m.replace(/[^\n]/g, " "));
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
// Values that are not static paths: template/JS expressions, whitespace, quotes…
const TEMPLATE_RE = /[\s'"`<>{}()$\\+]/;
// Backend runtime endpoints: served by the VPS, never files in this repo.
const RUNTIME_PREFIXES = ["/socket.io/", "/api/", "/ws"];

function isRuntimePath(pathPart) {
  return RUNTIME_PREFIXES.some((p) => pathPart === p || pathPart.startsWith(p));
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, "&").replace(/&#0*39;/g, "'").replace(/&quot;/g, '"');
}

/** Split a ref into { pathPart, fragment } and drop the query string. */
function splitRef(raw) {
  let ref = decodeEntities(raw.trim());
  const hash = ref.indexOf("#");
  const fragment = hash >= 0 ? ref.slice(hash + 1) : null;
  if (hash >= 0) ref = ref.slice(0, hash);
  const q = ref.indexOf("?");
  if (q >= 0) ref = ref.slice(0, q);
  return { pathPart: ref, fragment };
}

/** Resolve a static path against the referencing file (site root = repo root). */
function resolvePath(pathPart, fromFile) {
  let p = pathPart;
  try { p = decodeURIComponent(p); } catch { /* keep raw */ }
  const base = p.startsWith("/") ? REPO_ROOT : dirname(fromFile);
  return resolve(base, p.replace(/^\/+/, ""));
}

/** Existing file, directory index, or extensionless .html fallback. */
function resolveTarget(target) {
  if (existsSync(target)) {
    const st = statSync(target);
    if (st.isDirectory()) {
      const idx = join(target, "index.html");
      return existsSync(idx)
        ? { file: idx, note: "dir index" }
        : { file: null, reason: "directory has no index.html" };
    }
    return { file: target, note: null };
  }
  if (!extname(target)) {
    const html = `${target}.html`;
    if (existsSync(html) && statSync(html).isFile()) return { file: html, note: "extensionless .html fallback" };
  }
  return { file: null, reason: "missing file" };
}

const idCache = new Map();
function idsOf(file) {
  if (idCache.has(file)) return idCache.get(file);
  const ids = new Set();
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { /* unreadable */ }
  for (const m of text.matchAll(/\b(?:id|name)\s*=\s*["']([^"']+)["']/gi)) ids.add(m[1]);
  idCache.set(file, ids);
  return ids;
}

// ---------- inputs ----------
const htmlFiles = [
  join(REPO_ROOT, "index.html"),
  ...walkFiles(APPS_DIR, (n) => n.endsWith(".html")),
].filter(existsSync);
const cssFiles = [
  ...walkFiles(ASSETS_DIR, (n) => n.endsWith(".css")),
  ...walkFiles(APPS_DIR, (n) => n.endsWith(".css")),
];
const manifestFiles = [
  ...[join(REPO_ROOT, "manifest.webmanifest"), join(REPO_ROOT, "manifest.json")].filter(existsSync),
  ...walkFiles(APPS_DIR, (n) => n === "manifest.webmanifest" || n === "manifest.json"),
];
// dedupe (the root manifest sits outside APPS_DIR, but be safe)
const uniqueManifests = [...new Set(manifestFiles)];

const records = []; // { source, group, kind, line, attr, ref, status, resolved, reason }
function addRecord(rec) { records.push(rec); }

function groupOf(relPath) {
  return relPath.startsWith("apps/") ? relPath.split("/")[1] : "(hub)";
}

function checkRef({ source, kind, attr, value, line }) {
  const group = groupOf(source);
  const base = { source, group, kind, attr, ref: value, line };
  const { pathPart, fragment } = splitRef(value);

  if (!pathPart && (fragment === null || fragment === "")) {
    // "" or "#" or "?query" only: same document, nothing to resolve.
    return addRecord({ ...base, status: "skipped", reason: "same document (no path)" });
  }
  if (!pathPart && fragment !== null) {
    // "#fragment": check it against the ids of the same HTML file.
    if (kind !== "html") return addRecord({ ...base, status: "skipped", reason: "fragment-only link" });
    let frag = fragment;
    try { frag = decodeURIComponent(fragment); } catch { /* keep raw */ }
    const same = join(REPO_ROOT, source);
    if (!idsOf(same).has(frag)) {
      return addRecord({ ...base, status: "broken", resolved: source, reason: `missing #${frag} in this file` });
    }
    return addRecord({ ...base, status: "ok", resolved: source, reason: "same-file fragment ok" });
  }
  if (SCHEME_RE.test(pathPart) || pathPart.startsWith("//")) {
    return addRecord({ ...base, status: "skipped", reason: "external or non-file URL" });
  }
  if (TEMPLATE_RE.test(pathPart)) {
    return addRecord({ ...base, status: "skipped", reason: "dynamic/template value" });
  }
  if (isRuntimePath(pathPart)) {
    return addRecord({ ...base, status: "skipped", reason: "backend runtime endpoint" });
  }

  const target = resolvePath(pathPart, join(REPO_ROOT, source));
  const resolvedTarget = resolveTarget(target);
  if (!resolvedTarget.file) {
    return addRecord({ ...base, status: "broken", resolved: relOf(target), reason: resolvedTarget.reason });
  }

  let reason = resolvedTarget.note;
  if (fragment) {
    let frag = fragment;
    try { frag = decodeURIComponent(fragment); } catch { /* keep raw */ }
    if (resolvedTarget.file.endsWith(".html")) {
      if (!idsOf(resolvedTarget.file).has(frag)) {
        return addRecord({ ...base, status: "broken", resolved: relOf(resolvedTarget.file), reason: `missing #${frag} in target` });
      }
      reason = [reason, "fragment ok"].filter(Boolean).join("; ");
    }
  }
  return addRecord({ ...base, status: "ok", resolved: relOf(resolvedTarget.file), reason });
}

// ---------- HTML ----------
const HTML_ATTRS = new Set(["src", "href", "action", "poster"]);
const TAG_RE = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_RE = /([^\s"'=<>/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

for (const file of htmlFiles) {
  const source = relOf(file);
  const raw = readFileSync(file, "utf8");
  const html = mask(raw, /<!--[\s\S]*?-->/g); // comments out; length preserved
  for (const tag of html.matchAll(TAG_RE)) {
    const tagName = tag[1].toLowerCase();
    const attrText = tag[2];
    const attrBase = tag.index + 1 + tag[1].length;
    for (const a of attrText.matchAll(ATTR_RE)) {
      const name = a[1].toLowerCase();
      const value = a[3] ?? a[4] ?? a[5] ?? "";
      const index = attrBase + a.index;
      if (HTML_ATTRS.has(name)) {
        checkRef({ source, kind: "html", attr: `${tagName}[${name}]`, value, line: lineAt(html, index) });
      } else if (name === "srcset") {
        for (const candidate of value.split(",")) {
          const url = candidate.trim().split(/\s+/)[0];
          if (!url) continue;
          checkRef({ source, kind: "html", attr: `${tagName}[srcset]`, value: url, line: lineAt(html, index) });
        }
      }
    }
  }
}

// ---------- CSS ----------
for (const file of cssFiles) {
  const source = relOf(file);
  const raw = readFileSync(file, "utf8");
  const css = mask(raw, /\/\*[\s\S]*?\*\//g);
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const value = m[2].trim();
    const index = m.index + m[0].indexOf(m[2]);
    checkRef({ source, kind: "css", attr: "url()", value, line: lineAt(css, index) });
  }
  for (const m of css.matchAll(/@import\s+(['"])([^'"]+)\1/g)) {
    const value = m[2].trim();
    const index = m.index + m[0].indexOf(m[2]);
    // Bare specifiers (e.g. `@import "tailwindcss"`) are resolved by the CSS
    // build toolchain, not served from this tree.
    if (/^[^./]/.test(value) && !value.includes("/") && !extname(value)) {
      addRecord({ source, group: groupOf(source), kind: "css", attr: "@import", ref: value, line: lineAt(css, index), status: "skipped", reason: "package specifier" });
      continue;
    }
    checkRef({ source, kind: "css", attr: "@import", value, line: lineAt(css, index) });
  }
}

// ---------- manifests ----------
for (const file of uniqueManifests) {
  const source = relOf(file);
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    addRecord({ source, group: groupOf(source), kind: "manifest", attr: "json", ref: "(whole file)", line: 1, status: "broken", resolved: source, reason: `invalid JSON: ${err.message}` });
    continue;
  }
  for (const icon of Array.isArray(data.icons) ? data.icons : []) {
    if (!icon || typeof icon.src !== "string") continue;
    checkRef({ source, kind: "manifest", attr: "icons[].src", value: icon.src, line: 1 });
  }
}

// ---------- group table ----------
const groups = new Map(); // name -> { files:Set, refs, ok, broken, skipped }
function groupEntry(name) {
  if (!groups.has(name)) groups.set(name, { name, files: new Set(), refs: 0, ok: 0, broken: 0, skipped: 0 });
  return groups.get(name);
}
for (const file of [...htmlFiles, ...cssFiles, ...uniqueManifests]) groupEntry(groupOf(relOf(file))).files.add(relOf(file));
for (const r of records) {
  const g = groupEntry(r.group);
  if (r.status === "skipped") g.skipped++;
  else {
    g.refs++;
    if (r.status === "ok") g.ok++;
    else g.broken++;
  }
}
const groupRows = [...groups.values()].map((g) => ({ ...g, files: g.files.size }))
  .sort((a, b) => (a.name === "(hub)" ? -1 : b.name === "(hub)" ? 1 : a.name.localeCompare(b.name)));
const totals = groupRows.reduce((t, g) => ({
  files: t.files + g.files, refs: t.refs + g.refs, ok: t.ok + g.ok, broken: t.broken + g.broken, skipped: t.skipped + g.skipped,
}), { files: 0, refs: 0, ok: 0, broken: 0, skipped: 0 });
const broken = records.filter((r) => r.status === "broken")
  .sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line);
const exitCode = broken.length ? 1 : 0;

// ---------- markdown report ----------
function esc(s) { return String(s ?? "").replace(/\|/g, "\\|"); }
function buildReport() {
  const lines = [];
  lines.push("# LINKCHECK-REPORT — hub + apps local reference check", "");
  lines.push(`Generated ${new Date().toISOString().slice(0, 10)} by \`node ops/scripts/linkcheck.mjs --report LINKCHECK-REPORT.md\` (re-run to regenerate).`);
  lines.push(`Overall exit: **${exitCode ? "FAIL (1)" : "PASS (0)"}** — ${broken.length} broken local ref(s) out of ${totals.refs} checked.`, "");
  lines.push(`Method: hub \`index.html\` + apps HTML (src/href/action/poster/srcset), CSS \`url()\`/\`@import\`, manifest icons; every local ref resolved with the repo root as the Pages site root (see \`QA-LINKS.md\`). External URLs are inventoried as skipped, never fetched.`, "");
  lines.push("| Group | Files | Refs | OK | Broken | Skipped |", "|---|---|---|---|---|---|");
  for (const g of groupRows) lines.push(`| ${esc(g.name)} | ${g.files} | ${g.refs} | ${g.ok} | ${g.broken} | ${g.skipped} |`);
  lines.push(`| **Total** | **${totals.files}** | **${totals.refs}** | **${totals.ok}** | **${totals.broken}** | **${totals.skipped}** |`, "");
  lines.push("## Broken refs", "");
  if (!broken.length) lines.push("- none");
  else {
    lines.push("| Source | Line | Ref | Resolved | Why |", "|---|---|---|---|---|");
    for (const r of broken) lines.push(`| \`${esc(r.source)}\` | ${r.line} | \`${esc(r.attr)}="${esc(r.ref)}"\` | \`${esc(r.resolved)}\` | ${esc(r.reason)} |`);
  }
  lines.push("", "## Re-run", "", "```bash", "node ops/scripts/linkcheck.mjs              # table output, exit 1 if anything is broken", "node ops/scripts/linkcheck.mjs --json       # machine-readable", "node ops/scripts/linkcheck.mjs --report LINKCHECK-REPORT.md", "```", "");
  return lines.join("\n");
}
if (opts.report) writeFileSync(resolve(REPO_ROOT, opts.report), buildReport());

// ---------- output ----------
if (opts.json) {
  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(),
    exitCode,
    summary: { htmlFiles: htmlFiles.length, cssFiles: cssFiles.length, manifestFiles: uniqueManifests.length, ...totals },
    groups: groupRows,
    broken: broken.map(({ source, line, attr, ref, resolved, reason }) => ({ source, line, attr, ref, resolved, reason })),
  }, null, 2));
  process.exit(exitCode);
}

function padTable(rows, headers) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const fmt = (r) => r.map((c, i) => String(c).padEnd(widths[i])).join("  ").trimEnd();
  return [fmt(headers), fmt(widths.map((w) => "-".repeat(w))), ...rows.map(fmt)].join("\n");
}

if (!opts.quiet) {
  console.log(`linkcheck: hub + apps local refs (site root = repo root: ${toPosix(relative(resolve("."), REPO_ROOT)) || "."})`);
  console.log(`scanned: ${htmlFiles.length} HTML, ${cssFiles.length} CSS, ${uniqueManifests.length} manifest file(s)\n`);
}
console.log(padTable([
  ...groupRows.map((g) => [g.name, g.files, g.refs, g.ok, g.broken, g.skipped]),
  ["TOTAL", totals.files, totals.refs, totals.ok, totals.broken, totals.skipped],
], ["GROUP", "FILES", "REFS", "OK", "BROKEN", "SKIPPED"]));

if (broken.length) {
  console.log(`\nBROKEN (${broken.length}):`);
  for (const r of broken) {
    console.log(`  ${r.source}:${r.line}  ${r.attr}="${r.ref}"`);
    console.log(`      -> ${r.resolved}  (${r.reason})`);
  }
  console.error(`\nFAIL: ${broken.length} broken local ref(s); no files were modified`);
  process.exit(1);
}
console.log("\nPASS: every local reference resolves");
process.exit(0);
