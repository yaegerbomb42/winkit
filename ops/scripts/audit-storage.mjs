#!/usr/bin/env node
// audit-storage.mjs — map every persistence touchpoint in server/ + assets/.
//
// Answers "where does state live, and what is lost when X restarts?" by
// scanning for filesystem read/write touchpoints, docker volume mounts and
// named volumes, and browser localStorage/sessionStorage usage.
// Informational: it never fails the build. Pair with ops/STORAGE-MAP.md,
// the curated analysis of what each touchpoint means operationally.
//
// Usage:
//   node ops/scripts/audit-storage.mjs         # human-readable report
//   node ops/scripts/audit-storage.mjs --json  # machine-readable report
//
// Zero dependencies (Node >= 20 builtins). Read-only.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const OPS_DIR = resolve(SCRIPTS_DIR, "..");
const REPO_ROOT = resolve(OPS_DIR, "..");

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "out", "logs", "media"]);
const MAX_SCAN_BYTES = 512 * 1024;
const CODE_EXT = new Set([".mjs", ".js", ".ts", ".tsx", ".jsx"]);
const COMPOSE_EXT = new Set([".yml", ".yaml"]);

const PERSIST_RE = /\b(writeFile|appendFile|rename|mkdir|readFile|unlink|rm|createWriteStream|createReadStream)\b[A-Za-z]*Sync?\s*\(/;
const BROWSER_RE = /\b(localStorage|sessionStorage)\b/;

function walk(dir, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === ".git" || SKIP_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, acc);
    else if (e.isFile()) acc.push(full);
  }
  return acc;
}

function rel(p) { return relative(REPO_ROOT, p).split(sep).join("/"); }

export function scanCode(source) {
  const hits = [];
  source.split("\n").forEach((line, i) => {
    if (/^\s*(\/\/|\*|#)/.test(line)) return;
    const t = line.trim();
    if (PERSIST_RE.test(t)) hits.push({ line: i + 1, kind: "fs", text: t.slice(0, 110) });
    else if (BROWSER_RE.test(t)) hits.push({ line: i + 1, kind: "browser", text: t.slice(0, 110) });
  });
  return hits;
}

export function scanCompose(source) {
  const hits = [];
  const lines = source.split("\n");
  let lastTopKey = null;
  lines.forEach((raw, i) => {
    const t = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0 && /^\S[^:]*:\s*$/.test(t)) { lastTopKey = t.replace(/:$/, ""); return; }
    // Bind/host or named-volume mounts: "- src:/dst..." (exclude URLs and ports).
    if (/^-\s*["']?[^:\s][^:]*:\//.test(t) && !t.includes("://")) {
      hits.push({ line: i + 1, kind: "mount", text: t.slice(0, 110) });
      return;
    }
    // Named volume declaration: two-space "name:" directly under top-level volumes:.
    if (lastTopKey === "volumes" && indent === 2 && /^[\w-]+:\s*$/.test(t)) {
      hits.push({ line: i + 1, kind: "named-volume", text: t.slice(0, 110) });
    }
  });
  return hits;
}

function audit() {
  const files = [];
  for (const root of ["server", "assets"]) {
    const abs = join(REPO_ROOT, root);
    for (const file of walk(abs)) {
      const r = rel(file);
      const ext = r.slice(r.lastIndexOf("."));
      let kind = null;
      if (COMPOSE_EXT.has(ext)) kind = "compose";
      else if (CODE_EXT.has(ext)) kind = "code";
      if (!kind) continue;
      try {
        if (statSync(file).size > MAX_SCAN_BYTES) continue;
        const source = readFileSync(file, "utf8");
        const hits = kind === "compose" ? scanCompose(source) : scanCode(source);
        if (hits.length) files.push({ file: r, kind, hits });
      } catch { /* unreadable — skip */ }
    }
  }
  const totals = {
    files: files.length,
    fs: files.reduce((n, f) => n + f.hits.filter((h) => h.kind === "fs").length, 0),
    browser: files.reduce((n, f) => n + f.hits.filter((h) => h.kind === "browser").length, 0),
    mounts: files.reduce((n, f) => n + f.hits.filter((h) => h.kind === "mount").length, 0),
    namedVolumes: files.reduce((n, f) => n + f.hits.filter((h) => h.kind === "named-volume").length, 0),
  };
  return { description: "persistence touchpoints in server/ + assets/ (informational scan)", totals, files };
}

function main() {
  const argv = process.argv.slice(2);
  const flags = new Set(argv);
  if (flags.has("--help") || flags.has("-h")) {
    console.log("usage: audit-storage.mjs [--json|--help]");
    process.exit(0);
  }
  const report = audit();
  if (flags.has("--json")) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log("== persistence touchpoints (server/ + assets/) ==\n");
  for (const f of report.files) {
    console.log(f.file);
    for (const h of f.hits) console.log("  " + String(h.line).padStart(5) + "  [" + h.kind + "] " + h.text);
  }
  console.log(
    "\ntotals: " + report.totals.fs + " fs call(s), " +
    report.totals.browser + " browser-storage ref(s), " +
    report.totals.mounts + " volume mount(s), " +
    report.totals.namedVolumes + " named volume(s), across " + report.totals.files + " file(s)"
  );
  console.log("see ops/STORAGE-MAP.md for the curated analysis of what this means operationally");
}

const isMain = (() => {
  try { return !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMain) main();
