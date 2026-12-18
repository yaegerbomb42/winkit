#!/usr/bin/env node
// audit-env.mjs — environment-variable parity + secret hygiene audit.
//
// 1. Per service under server/<service>/ that carries a .env.example:
//    compare the process.env.* names referenced in source with the names
//    declared in .env.example.
//      used but undocumented                     -> WARN (FATAL with --strict)
//      documented but never referenced statically -> INFO (key pools are read
//      dynamically via Object.entries(process.env), so this is expected)
// 2. Repo-wide secret tripwire over text files: conservative, high-signal
//    token patterns only (no heuristic noise). Always FATAL when found.
//    Also FATAL: any tracked file literally named ".env".
//
// Usage:
//   node ops/scripts/audit-env.mjs           # report; exit 1 only on secrets
//   node ops/scripts/audit-env.mjs --strict  # also exit 1 on env-parity warnings
//   node ops/scripts/audit-env.mjs --json    # machine-readable report
//
// Zero dependencies (Node >= 20 builtins). Read-only.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const OPS_DIR = resolve(SCRIPTS_DIR, "..");
const REPO_ROOT = resolve(OPS_DIR, "..");
const SERVER_ROOT = join(REPO_ROOT, "server");

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "out", "logs", "media"]);
const SRC_EXT = new Set([".mjs", ".js", ".ts", ".tsx", ".jsx"]);
const TEXT_EXT = new Set([
  ".mjs", ".js", ".ts", ".tsx", ".jsx", ".json", ".md", ".html", ".css",
  ".yml", ".yaml", ".txt", ".sh", ".example", ".xml", ".svg", ".toml", ".env", ".mjs.txt",
]);
const MAX_SCAN_BYTES = 512 * 1024;

const SECRET_PATTERNS = [
  { label: "private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
  { label: "GitHub token (ghp_)", re: /\bghp_[A-Za-z0-9]{30,}\b/g },
  { label: "GitHub fine-grained token (github_pat_)", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: "Groq API key (gsk_)", re: /\bgsk_[A-Za-z0-9]{20,}\b/g },
  { label: "Anthropic API key (sk-ant-)", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { label: "OpenAI project key (sk-proj-)", re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g },
  { label: "AWS access key id (AKIA)", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "Slack token (xox)", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { label: "JWT (eyJhbGciOi...)", re: /\beyJhbGciOi[A-Za-z0-9._-]{40,}\b/g },
];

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

export function extractEnvUsage(source) {
  const names = new Set();
  for (const m of source.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]);
  for (const m of source.matchAll(/process\.env\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g)) names.add(m[1]);
  return [...names];
}

export function parseEnvExample(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m) out.push(m[1]);
  }
  return out;
}

function rel(p) { return relative(REPO_ROOT, p).split(sep).join("/"); }

// Only files tracked by git can be committed, so the tripwire ignores local
// untracked/ignored files (for example a developer's own selfhost/.env that
// local-up.mjs copies from .env.example). Returns null outside a git checkout
// so the scan falls back to every file on disk.
function trackedFiles() {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return new Set(out.split("\0").filter(Boolean));
  } catch {
    return null;
  }
}

// Known false-positive classes for the tripwire: test fixtures carry
// deliberately fake keys (e.g. "gsk_fakefakefake..."), and placeholder prose.
const PLACEHOLDER_RE = /\b(fake|placeholder|dummy|example|xxxx|redacted|sample|test-key|your[_-]?key)\b|<[a-z_-]+>|…/i;
function isTestPath(r) { return /(^|\/)(tests?|__tests__|fixtures?|sprint-archive)\//.test(r); }

function audit() {
  const report = { secrets: [], envFiles: [], services: [] };

  // --- repo-wide secret tripwire (tracked files only) ---
  const tracked = trackedFiles();
  const repoFiles = walk(REPO_ROOT);
  for (const file of repoFiles) {
    const r = rel(file);
    if (tracked && !tracked.has(r)) continue;
    if (/\.env$/.test(r) && !r.endsWith(".env.example")) {
      report.envFiles.push(r);
      report.secrets.push({ file: r, line: 0, label: 'tracked file named ".env" (never commit these)' });
      continue;
    }
    if (isTestPath(r)) continue; // test fixtures use deliberate fake keys
    const ext = r.slice(r.lastIndexOf("."));
    if (!TEXT_EXT.has(ext)) continue;
    let text;
    try {
      if (statSync(file).size > MAX_SCAN_BYTES) continue;
      text = readFileSync(file, "utf8");
    } catch { continue; }
    const lines = text.split("\n");
    for (const p of SECRET_PATTERNS) {
      p.re.lastIndex = 0;
      for (const m of text.matchAll(p.re)) {
        const upto = text.slice(0, m.index);
        const lineNo = upto.split("\n").length;
        const line = lines[lineNo - 1];
        if (PLACEHOLDER_RE.test(line)) continue;
        // Never echo the secret itself; report location + pattern class only.
        report.secrets.push({ file: r, line: lineNo, label: p.label });
      }
    }
  }

  // --- per-service env parity ---
  let serviceDirs = [];
  try {
    serviceDirs = readdirSync(SERVER_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch { /* no server dir */ }
  for (const name of serviceDirs) {
    const dir = join(SERVER_ROOT, name);
    const examplePath = join(dir, ".env.example");
    if (!statSyncSafe(examplePath)) continue;
    let documented = [];
    try { documented = parseEnvExample(readFileSync(examplePath, "utf8")); } catch { /* ignore */ }
    const used = new Set();
    for (const file of walk(dir)) {
      const r = rel(file);
      if (!SRC_EXT.has(r.slice(r.lastIndexOf(".")))) continue;
      try { for (const n of extractEnvUsage(readFileSync(file, "utf8"))) used.add(n); } catch { /* ignore */ }
    }
    const usedArr = [...used].sort();
    const undocumented = usedArr.filter((n) => !documented.includes(n));
    const unused = documented.filter((n) => !usedArr.includes(n));
    report.services.push({ service: name, example: rel(examplePath), documented, used: usedArr, undocumented, unused });
  }
  return report;
}

function statSyncSafe(p) { try { return statSync(p).isFile(); } catch { return false; } }

function main() {
  const argv = process.argv.slice(2);
  const flags = new Set(argv);
  if (flags.has("--help") || flags.has("-h")) {
    console.log("usage: audit-env.mjs [--strict|--json|--help]");
    process.exit(0);
  }
  const report = audit();
  const json = flags.has("--json");

  const parityWarnings = report.services.flatMap((s) =>
    s.undocumented.map((n) => ({ service: s.service, name: n }))
  );

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("== env parity (server/*/.env.example vs process.env usage) ==");
    for (const s of report.services) {
      console.log("\n" + s.example);
      if (s.undocumented.length) {
        for (const n of s.undocumented) console.log("  WARN used but undocumented: " + n);
      }
      if (s.unused.length) {
        console.log("  INFO documented, not referenced statically (dynamic pool reads are fine): " + s.unused.join(", "));
      }
      if (!s.undocumented.length && !s.unused.length) console.log("  OK in sync");
    }
    console.log("\n== secret tripwire ==");
    if (!report.secrets.length) console.log("  OK no high-signal secrets found in tracked text files");
    for (const s of report.secrets) console.log("  FATAL " + s.file + (s.line ? ":" + s.line : "") + " -> " + s.label);
  }

  if (report.secrets.length) {
    console.error("\naudit-env: FATAL - secrets/forbidden files found (" + report.secrets.length + "). Remove them; never commit secrets.");
    process.exit(1);
  }
  if (flags.has("--strict") && parityWarnings.length) {
    console.error("\naudit-env: FATAL (--strict) - " + parityWarnings.length + " env var(s) used but not documented in .env.example");
    process.exit(1);
  }
  if (parityWarnings.length) console.log("\naudit-env: " + parityWarnings.length + " parity warning(s) (run with --strict to fail on these)");
  else console.log("audit-env: OK");
}

const isMain = (() => {
  try { return !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isMain) main();
