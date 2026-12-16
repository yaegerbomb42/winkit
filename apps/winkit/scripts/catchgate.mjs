#!/usr/bin/env node
// CATCHATE (landed from the sprint catch-gate prototype by builder-95) — silent-catch allowlist gate.
//
// Fingerprint (line-shift-proof): sha256(file + "|" + kind + "|" + normalizedContext),
// where normalizedContext = whitespace-collapsed previous-non-empty-line + catch-line +
// next-non-empty-line (line numbers never enter). Blank-line insertions therefore do not
// change fingerprints; editing the catch's immediate code neighbourhood does (intended).
// Scanner resolution: $CATCHAUDIT_PATH, else sibling scripts/catchaudit.mjs (landed pair),
// else an explicit $CATCHAUDIT_PATH (the landed sibling is required). The scanner is
// subprocess-only (CLI tool), run as: node <scanner> --json --root <root>, stdout parsed.
// Modes: baseline | check | update (see --help).
// Exit: check 0 pass (stale entries WARN only) · 1 new hits or HIGH>max-high · 2 usage.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..");
const FP_VERSION = 2; // fingerprint scheme v2: prev/next TWO non-empty lines (sprint/110-fingerprint2.md)
function resolveScanner() {
  const candidates = [
    process.env.CATCHAUDIT_PATH,
    path.join(HERE, "catchaudit.mjs"), // landed sibling (scripts/)
    path.join(HERE, "..", "sprint", "27-catchaudit.mjs"), // sprint fallback
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(`scanner not found (tried: ${candidates.join(", ")}) — set CATCHAUDIT_PATH`);
}

function scan(root) {
  const r = spawnSync(process.execPath, [resolveScanner(), "--json", "--root", root], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`scanner failed (${r.status}): ${String(r.stderr).slice(0, 400)}`);
  const doc = JSON.parse(r.stdout);
  if (doc.fpVersion !== FP_VERSION) throw new Error(`scanner fpVersion mismatch: gate expects ${FP_VERSION}, scanner reports ${doc.fpVersion ?? "absent"} — use the paired catchaudit/catchgate pair`);
  return doc;
}
const collapse = (s) => s.replace(/\s+/g, " ").trim();
function fingerprintFor(root, hit, linesCache) {
  if (!linesCache.has(hit.file)) linesCache.set(hit.file, fs.readFileSync(path.join(root, hit.file), "utf8").split("\n"));
  const lines = linesCache.get(hit.file);
  const idx = hit.line - 1;
  const prevLines = []; for (let j = idx - 1; j >= 0 && prevLines.length < 2; j--) if (lines[j].trim() !== "") prevLines.push(lines[j]); prevLines.reverse();
  const catchLine = lines[idx] || hit.snippet || "";
  const nextLines = []; for (let j = idx + 1; j < lines.length && nextLines.length < 2; j++) if (lines[j].trim() !== "") nextLines.push(lines[j]);
  const normalizedContext = collapse([...prevLines, catchLine, ...nextLines].join("\n"));
  const fingerprint = createHash("sha256").update(`${hit.file}|${hit.kind}|${normalizedContext}`).digest("hex");
  return { fingerprint, file: hit.file, kind: hit.kind, tier: hit.tier, contextLabel: hit.context, line: hit.line, normalizedContext };
}

const HELP = `CATCHATE — silent-catch allowlist gate (fingerprint = sha256(file|kind|normalizedContext))
normalizedContext = whitespace-collapsed prev-2-nonempty-lines + catch-line + next-2-nonempty-lines (fpVersion 2)
(scanner subprocess: scripts/catchaudit.mjs --json --root <root>; override with CATCHAUDIT_PATH)

Usage:
  node scripts/catchgate.mjs baseline --out <path> [--root <path>]
  node scripts/catchgate.mjs check [--allowlist <path>] [--root <path>] [--max-high N] [--json]
  node scripts/catchgate.mjs update --allowlist <path> [--root <path>] [--force-new] [--json]

Exit codes: check: 0 pass (stale entries WARN only) · 1 new fingerprint(s) or HIGH>max-high · 2 usage/scan error
Defaults: --root = app root (parent of scripts/), --allowlist = scripts/catch-allowlist.json, --max-high = 6
`;
function parseArgs(argv) {
  const mode = argv[0];
  if (!["baseline", "check", "update"].includes(mode)) throw new Error(`mode must be baseline|check|update\n${HELP}`);
  const out = { mode, out: null, allowlist: null, root: DEFAULT_ROOT, maxHigh: 6, forceNew: false, json: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`missing value for ${a}`); return v; };
    if (a === "--out") out.out = val();
    else if (a === "--allowlist") out.allowlist = val();
    else if (a === "--root") out.root = path.resolve(val());
    else if (a === "--max-high") { const n = Number(val()); if (!Number.isInteger(n) || n < 0) throw new Error("--max-high must be a non-negative integer"); out.maxHigh = n; }
    else if (a === "--force-new") out.forceNew = true;
    else if (a === "--json") out.json = true;
    else if (a === "-h" || a === "--help") { console.log(HELP); process.exit(0); }
    else throw new Error(`unknown flag ${a}\n${HELP}`);
  }
  out.allowlist = out.allowlist ? path.resolve(out.allowlist) : path.join(HERE, "catch-allowlist.json");
  out.out = out.out ? path.resolve(out.out) : out.allowlist;
  return out;
}
function scanHits(root) {
  const doc = scan(root);
  const cache = new Map();
  return doc.hits.map(h => fingerprintFor(root, h, cache));
}
function summarize(hits) {
  const byTier = {}, byFile = {};
  for (const h of hits) { byTier[h.tier] = (byTier[h.tier] || 0) + 1; byFile[h.file] = (byFile[h.file] || 0) + 1; }
  const seen = new Set(), dups = [];
  for (const h of hits) { if (seen.has(h.fingerprint)) dups.push(h.fingerprint); seen.add(h.fingerprint); }
  return { total: hits.length, byTier, byFile, duplicateFingerprints: dups };
}
function writeBaseline(outPath, hits, root) {
  const sorted = [...hits].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))
    .map(({ fingerprint, file, kind, tier, contextLabel }) => ({ fingerprint, file, kind, tier, contextLabel, fpVersion: FP_VERSION }));
  let daemonMd5 = null;
  try { daemonMd5 = createHash("md5").update(fs.readFileSync(path.join(root, "public", "winkit.mjs"))).digest("hex"); } catch { daemonMd5 = null; /* fixture trees may lack it */ }
  const doc = {
    generatedAt: new Date().toISOString(), tool: "scripts/catchaudit", fpVersion: FP_VERSION,
    snapshot: { daemonMd5, note: "tree drifts under concurrent edits; regenerate baseline if check reports stale/new after unrelated edits" },
    counts: summarize(hits), hits: sorted,
  };
  delete doc.counts.duplicateFingerprints;
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n");
  return doc;
}
function loadAllowlist(p) {
  if (!fs.existsSync(p)) throw new Error(`allowlist not found: ${p} (run baseline/update first)`);
  const doc = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!Array.isArray(doc.hits)) throw new Error(`allowlist malformed (no hits array): ${p}`);
  if (doc.fpVersion !== FP_VERSION) throw new Error(`allowlist fpVersion mismatch: gate expects ${FP_VERSION}, allowlist reports ${doc.fpVersion ?? "absent (v1)"} — regenerate baseline: node scripts/catchgate.mjs baseline --out ${p}`);
  return doc;
}

function main() {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`catchgate: ${e.message}`); process.exit(2); }
  let hits;
  try { hits = scanHits(cfg.root); } catch (e) { console.error(`catchgate: ${e.message}`); process.exit(2); }
  const sum = summarize(hits);

  if (cfg.mode === "baseline") {
    const doc = writeBaseline(cfg.out, hits, cfg.root);
    if (cfg.json) console.log(JSON.stringify({ mode: "baseline", out: cfg.out, counts: doc.counts, duplicateFingerprints: sum.duplicateFingerprints }, null, 2));
    else console.log(`baseline -> ${cfg.out} hits=${hits.length} tiers=${JSON.stringify(sum.byTier)} duplicates=${sum.duplicateFingerprints.length}`);
    return;
  }

  if (cfg.mode === "update") {
    let old = null;
    try { old = loadAllowlist(cfg.allowlist); } catch (e) {
      if (!String(e.message).includes("not found")) { console.error(`catchgate: ${e.message}`); process.exit(2); }
    }
    const oldSet = new Set((old?.hits || []).map(h => h.fingerprint));
    const newHits = hits.filter(h => !oldSet.has(h.fingerprint));
    if (old && newHits.length && !cfg.forceNew) {
      const report = { mode: "update", refused: true, newHits: newHits.map(h => ({ fingerprint: h.fingerprint, file: h.file, line: h.line, kind: h.kind, contextLabel: h.contextLabel })) };
      if (cfg.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.error(`catchgate: REFUSING update — ${newHits.length} new silent catch(es) vs ${cfg.allowlist}. Classify them first; re-run with --force-new only if justified.`);
        for (const h of newHits) console.error(`  NEW ${h.fingerprint} ${h.file}:${h.line} [${h.kind}] ctx=${h.contextLabel}`);
      }
      process.exitCode = 1;
      return;
    }
    const doc = writeBaseline(cfg.allowlist, hits, cfg.root);
    if (cfg.json) console.log(JSON.stringify({ mode: "update", refused: false, forced: cfg.forceNew, newHits: newHits.length, counts: doc.counts }, null, 2));
    else console.log(`update -> ${cfg.allowlist} hits=${hits.length} (new=${newHits.length}${cfg.forceNew && newHits.length ? ", forced" : ""})`);
    return;
  }

  // check
  let allow;
  try { allow = loadAllowlist(cfg.allowlist); } catch (e) { console.error(`catchgate: ${e.message}`); process.exit(2); }
  const allowSet = new Set(allow.hits.map(h => h.fingerprint));
  const curSet = new Set(hits.map(h => h.fingerprint));
  const newHits = hits.filter(h => !allowSet.has(h.fingerprint))
    .map(h => ({ fingerprint: h.fingerprint, file: h.file, line: h.line, kind: h.kind, tier: h.tier, contextLabel: h.contextLabel }));
  const stale = allow.hits.filter(h => !curSet.has(h.fingerprint))
    .map(h => ({ fingerprint: h.fingerprint, file: h.file, kind: h.kind, tier: h.tier, contextLabel: h.contextLabel }));
  const highCount = hits.filter(h => h.tier === "HIGH").length;
  const highFail = highCount > cfg.maxHigh;
  const pass = newHits.length === 0 && !highFail;
  const report = {
    mode: "check", pass, root: cfg.root, allowlist: cfg.allowlist,
    counts: { total: hits.length, byTier: sum.byTier, byFile: sum.byFile, duplicateFingerprints: sum.duplicateFingerprints.length },
    highCount, maxHigh: cfg.maxHigh, highGateFail: highFail,
    newHits, stale,
  };
  if (cfg.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`catchgate check root=${cfg.root} hits=${hits.length} tiers=${JSON.stringify(sum.byTier)} duplicates=${sum.duplicateFingerprints.length}`);
    for (const h of newHits) console.log(`FAIL NEW ${h.fingerprint} ${h.file}:${h.line} [${h.kind}] ctx=${h.contextLabel}`);
    for (const s of stale) console.log(`WARN STALE ${s.fingerprint} ${s.file} [${s.kind}] ctx=${s.contextLabel} (allowlisted site gone — prune via update)`);
    if (highFail) console.log(`FAIL HIGH-GATE count=${highCount} > max-high=${cfg.maxHigh}`);
    console.log(pass ? "PASS no new silent catches" : "FAIL see above");
  }
  process.exitCode = pass ? 0 : 1;
}
if (IS_MAIN) main();
