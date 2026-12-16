#!/usr/bin/env node
/**
 * check-bridge.mjs — verify the YAEGER_API_BRIDGE block is intact and identical
 * across every staged app HTML file under apps/.
 *
 * The bridge is a self-contained <script> wrapped in:
 *   <!-- YAEGER_API_BRIDGE --> ... <!-- /YAEGER_API_BRIDGE -->
 * Canonical copy lives in apps/drive/index.html. This script extracts the block
 * (content between the markers, trimmed), prints sha256[:12] + byte size per file,
 * and flags drift or a missing bridge. Read-only: it never edits app files.
 *
 * Known bridge-less exceptions: apps/loop/** and apps/winkit/** (not pods that
 * use the VPS API bridge). Everything else under apps/** that is HTML is expected
 * to carry the bridge.
 *
 * Usage: node ops/scripts/check-bridge.mjs [repoRoot]
 * Exit codes: 0 = all good, 1 = drift/missing bridge, 2 = canonical missing.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const APPS_DIR = join(REPO_ROOT, "apps");
const CANONICAL = "apps/drive/index.html";

// Directories whose HTML files are known to have no bridge (not VPS-bridge pods).
const KNOWN_EXCEPTIONS = [
  { prefix: "apps/loop" + sep, reason: "loop is a self-contained static app" },
  { prefix: "apps/winkit" + sep, reason: "winkit is a Next.js export (daemon-served)" },
];

const BRIDGE_RE = /<!-- YAEGER_API_BRIDGE -->([\s\S]*?)<!-- \/YAEGER_API_BRIDGE -->/;
const OPEN_MARK = "<!-- YAEGER_API_BRIDGE -->";
const CLOSE_MARK = "<!-- /YAEGER_API_BRIDGE -->";

function walkHtml(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkHtml(full));
    else if (entry.isFile() && entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}

function extractBridge(html) {
  const m = html.match(BRIDGE_RE);
  if (!m) return null;
  return m[1].trim();
}

function fingerprint(text) {
  const buf = Buffer.from(text, "utf8");
  return { sha: createHash("sha256").update(buf).digest("hex").slice(0, 12), size: buf.length };
}

function isException(relPath) {
  return KNOWN_EXCEPTIONS.find((e) => relPath.startsWith(e.prefix));
}

const canonicalPath = join(REPO_ROOT, CANONICAL);
let canonicalBridge;
try {
  canonicalBridge = extractBridge(readFileSync(canonicalPath, "utf8"));
} catch {
  canonicalBridge = null;
}
if (!canonicalBridge) {
  console.error(`FATAL: canonical file ${CANONICAL} is missing or has no YAEGER_API_BRIDGE block`);
  process.exit(2);
}
const canonicalFp = fingerprint(canonicalBridge);

const files = walkHtml(APPS_DIR);
let problems = 0;
const rows = [];

for (const file of files) {
  const rel = relative(REPO_ROOT, file).split(sep).join("/");
  const html = readFileSync(file, "utf8");
  const hasOpen = html.includes(OPEN_MARK);
  const hasClose = html.includes(CLOSE_MARK);
  const bridge = extractBridge(html);
  const exception = isException(rel);

  if (!bridge) {
    if (hasOpen || hasClose) {
      rows.push({ status: "BROKEN", line: `${rel}  (unterminated bridge markers: open=${hasOpen} close=${hasClose})` });
      problems++;
    } else if (exception) {
      rows.push({ status: "SKIP", line: `${rel}  (no bridge: ${exception.reason})` });
    } else {
      rows.push({ status: "MISSING", line: `${rel}  (no bridge and not a known exception)` });
      problems++;
    }
    continue;
  }

  const fp = fingerprint(bridge);
  const isCanonical = rel === CANONICAL;
  if (fp.sha === canonicalFp.sha && fp.size === canonicalFp.size) {
    rows.push({ status: "OK", line: `${fp.sha}  ${String(fp.size).padStart(6)}  ${rel}${isCanonical ? "  (canonical)" : ""}` });
  } else {
    rows.push({ status: "DRIFT", line: `${fp.sha}  ${String(fp.size).padStart(6)}  ${rel}  (differs from canonical ${canonicalFp.sha}/${canonicalFp.size})` });
    problems++;
  }
}

console.log(`canonical: ${CANONICAL}  sha256[:12]=${canonicalFp.sha}  size=${canonicalFp.size} bytes`);
console.log(`scanned:   ${files.length} HTML files under apps/\n`);
for (const row of rows) console.log(`${row.status.padEnd(7)} ${row.line}`);

const drift = rows.filter((r) => r.status === "DRIFT").length;
const missing = rows.filter((r) => r.status === "MISSING").length;
const broken = rows.filter((r) => r.status === "BROKEN").length;
const ok = rows.filter((r) => r.status === "OK").length;
const skipped = rows.filter((r) => r.status === "SKIP").length;

console.log(`\nsummary: ${ok} ok, ${drift} drift, ${missing} missing, ${broken} broken, ${skipped} skipped exception(s)`);
if (problems > 0) {
  console.error("FAIL: bridge drift or missing bridge detected (no files were modified)");
  process.exit(1);
}
console.log("PASS: every expected HTML file carries the canonical bridge");
