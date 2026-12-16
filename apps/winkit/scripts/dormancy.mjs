#!/usr/bin/env node
// 25-dormancy — dormant-workspace hunter + safe archiver for ~/.winkit state.
//
//   node scripts/dormancy.mjs scan [--home H] [--quiet-days 7 --dormant-days 30 --ancient-days 90] [--json]
//   node scripts/dormancy.mjs plan [--home H] --out plan.json [--json]
//   node scripts/dormancy.mjs apply [--home H] --plan plan.json [--json]
//
// Safety contract (the whole point of this tool):
//  * scan/plan are READ-ONLY. apply COPIES (never moves/deletes originals), verifies
//    sha256 per file, writes ARCHIVE-MANIFEST.json in the archive target, and reports.
//    Deleting originals after archival is a documented HUMAN step — never done here.
//  * All walks are lstat-based and NEVER follow symlinks: a symlink contributes only
//    its own lstat size (scan) and is skipped, never copied (plan/apply). Nothing
//    outside the workspace tree is read through a link.
//  * plan refuses protected workspaces: `default` always; admin-flagged ones (evidence:
//    WINKIT_ADMIN_WORKSPACE env, or admin-ish keys in non-secret top-level *.json config
//    in HOME — sessions/auth deliberately excluded); any whose newest run journal is
//    inside the dormant threshold; and anything not classified dormant/ancient.
//  * apply executes ONLY a previously generated plan file, re-validates that every
//    source/target path stays inside HOME (workspaces) / HOME/archive, and is
//    idempotent: an already-verified target is SKIPped on re-run.
// Exit codes: 0 ok · 1 apply had MISMATCH(es) / home not found · 2 usage.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const DAY = 86_400_000;
const DEFAULTS = { quietDays: 7, dormantDays: 30, ancientDays: 90 };
const SAFE_ADMIN_RE = /^[a-z0-9][a-z0-9_-]{0,46}\*?$/; // workspace id or "prefix*" namespace (daemon semantics)

/* ───────────────────────── filesystem helpers (symlink-safe) ───────────────────────── */

/** lstat walk: sizes/mtimes/counts. NEVER follows symlinks (link counts its own lstat size only). */
function walkStats(root) {
  let bytes = 0, newest = 0, files = 0, links = 0, errors = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { errors++; continue; }
    newest = Math.max(newest, st.mtimeMs);
    if (st.isSymbolicLink()) { links++; bytes += st.size; continue; }
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(p); } catch { errors++; continue; }
      for (const e of entries) stack.push(path.join(p, e));
      continue;
    }
    if (st.isFile()) { files++; bytes += st.size; }
  }
  return { bytes, newest, files, links, errors };
}

/** Regular files under root (symlink-safe). Returns [{rel (posix), abs, size, mtimeMs}] + skippedLinks. */
function collectFiles(root) {
  const files = [], skippedLinks = [];
  const stack = [{ abs: root, rel: "" }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; }
    if (st.isSymbolicLink()) { skippedLinks.push(rel); continue; }
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) stack.push({ abs: path.join(abs, e.name), rel: rel ? `${rel}/${e.name}` : e.name });
      continue;
    }
    if (st.isFile()) files.push({ rel, abs, size: st.size, mtimeMs: st.mtimeMs });
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  skippedLinks.sort();
  return { files, skippedLinks: skippedLinks.filter(Boolean) };
}

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const yyyymmdd = (d = new Date()) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
function humanBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}
const within = (parent, p) => {
  const a = path.resolve(p), b = path.resolve(parent);
  return a === b || a.startsWith(b + path.sep);
};

/* ───────────────────────── journals, checkpoints, admin evidence ───────────────────────── */

/**
 * Run-journal activity per workspace id. Two layouts (real daemon uses the flat one):
 *  1. per-workspace dirs: <home>/runs/<id>/.../*.ndjson (walked symlink-safe)
 *  2. flat daemon layout: <home>/runs/<runId>.ndjson + <runId>.meta.json{"workspaceId":…}
 * Newest = max journal FILE mtime (meta mtimes are not activity).
 */
function journalMap(home) {
  const map = new Map();
  const runsDir = path.join(home, "runs");
  let names;
  try { names = fs.readdirSync(runsDir); } catch { return map; }
  const bump = (id, count, newest) => {
    const cur = map.get(id) || { count: 0, newest: 0 };
    map.set(id, { count: cur.count + count, newest: Math.max(cur.newest, newest) });
  };
  const metaByBase = new Map();
  for (const f of names) {
    if (!f.endsWith(".meta.json")) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(runsDir, f), "utf8"));
      if (m && typeof m.workspaceId === "string" && m.workspaceId) metaByBase.set(f.slice(0, -".meta.json".length), m.workspaceId);
    } catch (e) { console.error(`[dormancy] unreadable run meta ${f}: ${e.code || e.message}`); }
  }
  for (const f of names) {
    const p = path.join(runsDir, f);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      const { files } = collectFiles(p);
      const j = files.filter((x) => x.rel.endsWith(".ndjson"));
      bump(f, j.length, j.reduce((a, x) => Math.max(a, x.mtimeMs), 0));
    } else if (f.endsWith(".ndjson") && st.isFile()) {
      const wsId = metaByBase.get(f.slice(0, -".ndjson".length));
      if (wsId) bump(wsId, 1, st.mtimeMs);
    }
  }
  return map;
}

/** ShadowCheckpointEngine names repos sha256(workTreeAbsPath).slice(0,16)+".git" under checkpoints/. */
function hasCheckpoint(home, worktreeAbs) {
  if (!worktreeAbs) return false;
  const digest = crypto.createHash("sha256").update(path.resolve(worktreeAbs)).digest("hex").slice(0, 16);
  const p = path.join(home, "checkpoints", digest + ".git");
  try { fs.lstatSync(p); return true; } catch { return false; }
}

/**
 * Admin evidence sources (stated explicitly — the daemon's isAdminWorkspace reads ONLY
 * the WINKIT_ADMIN_WORKSPACE env; config-file keys are a conservative extra net):
 *  1. process.env.WINKIT_ADMIN_WORKSPACE (exact id or "prefix*" namespace)
 *  2. admin-ish keys in non-secret top-level HOME/*.json (sessions.json/auth.json excluded
 *     by name; values must look like workspace ids/namespaces before being trusted/echoed)
 */
function adminPatterns(home) {
  const found = []; // {pattern, evidence}
  const push = (pattern, evidence) => {
    const p = String(pattern || "").trim();
    if (SAFE_ADMIN_RE.test(p) && !found.some((x) => x.pattern === p)) found.push({ pattern: p, evidence });
  };
  push(process.env.WINKIT_ADMIN_WORKSPACE, "env WINKIT_ADMIN_WORKSPACE");
  let names = [];
  try { names = fs.readdirSync(home); } catch (e) { console.error(`[dormancy] home dir unreadable: ${home} (${e.code || e.message})`); }
  for (const f of names) {
    if (!f.endsWith(".json") || f === "sessions.json" || f === "auth.json") continue;
    const p = path.join(home, f);
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) continue;
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      const visit = (v, key) => {
        if (typeof v === "string") { if (/admin/i.test(key || "")) push(v, `${f}: key "${key}"`); }
        else if (Array.isArray(v)) v.forEach((x) => visit(x, key));
        else if (v && typeof v === "object") for (const [k, vv] of Object.entries(v)) visit(vv, k);
      };
      visit(data, "");
    } catch (e) { console.error(`[dormancy] workspace-id discovery file unreadable: ${p} (${e.code || e.message})`); }
  }
  return found;
}
const matchesAdmin = (id, patterns) =>
  patterns.some(({ pattern }) => (pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : id === pattern));

/* ───────────────────────── scan ───────────────────────── */

function listWorkspaceDirs(home) {
  /** [{id, dir}] primary entry per workspace; merges "<id>.home" VM-home satellites + legacy default. */
  const byId = new Map();
  const root = path.join(home, "workspaces");
  let names = [];
  try { names = fs.readdirSync(root); } catch (e) { console.error(`[dormancy] workspaces dir unreadable: ${root} (${e.code || e.message})`); }
  for (const name of names.sort()) {
    const isSatellite = name.endsWith(".home");
    const id = isSatellite ? name.slice(0, -".home".length) : name;
    const dir = path.join(root, name);
    const cur = byId.get(id) || { id, dir: null, satellites: [] };
    if (isSatellite) cur.satellites.push(dir);
    else cur.dir = dir;
    byId.set(id, cur);
  }
  if (!byId.has("default") && !byId.get("default")?.dir) {
    const legacy = path.join(home, "workspace");
    try { if (fs.lstatSync(legacy).isDirectory()) byId.set("default", { id: "default", dir: legacy, satellites: byId.get("default")?.satellites || [] }); } catch {}
  }
  for (const e of byId.values()) if (!e.dir && e.satellites.length) e.dir = e.satellites[0];
  return [...byId.values()].filter((e) => e.dir);
}

function classify(ageDays, T) {
  if (ageDays < T.quietDays) return "active";
  if (ageDays < T.dormantDays) return "quiet";
  if (ageDays < T.ancientDays) return "dormant";
  return "ancient";
}

function scanHome(home, T, now = Date.now()) {
  const journals = journalMap(home);
  const patterns = adminPatterns(home);
  const rows = listWorkspaceDirs(home).map((e) => {
    let stats = walkStats(e.dir);
    for (const sat of e.satellites) {
      if (path.resolve(sat) === path.resolve(e.dir)) continue;
      const s = walkStats(sat);
      stats = {
        bytes: stats.bytes + s.bytes, files: stats.files + s.files, links: stats.links + s.links,
        errors: stats.errors + s.errors, newest: Math.max(stats.newest, s.newest),
      };
    }
    const j = journals.get(e.id) || { count: 0, newest: 0 };
    const lastActivity = Math.max(stats.newest, j.newest);
    const ageDays = lastActivity ? (now - lastActivity) / DAY : Infinity;
    const isAdmin = matchesAdmin(e.id, patterns);
    return {
      id: e.id,
      ...(e.dir !== path.join(home, "workspaces", e.id) ? { sourceDirNote: e.dir } : {}),
      class: classify(ageDays, T),
      bytes: stats.bytes, fileCount: stats.files, linkCount: stats.links, errorCount: stats.errors,
      newestMtime: iso(stats.newest),
      journals: { count: j.count, newest: iso(j.newest) },
      lastActivity: iso(lastActivity),
      ageDays: isFinite(ageDays) ? Math.round(ageDays * 10) / 10 : null,
      checkpoint: hasCheckpoint(home, e.dir),
      isDefault: e.id === "default",
      isAdminFlagged: isAdmin,
      adminEvidence: isAdmin ? patterns.filter(({ pattern }) => (pattern.endsWith("*") ? e.id.startsWith(pattern.slice(0, -1)) : e.id === pattern)).map((x) => x.evidence) : [],
      satellites: e.satellites.map((s) => path.relative(home, s)),
    };
  }).sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));

  const dormantThresholdMs = T.dormantDays * DAY;
  for (const r of rows) {
    r.protectedReasons = [];
    if (r.isDefault) r.protectedReasons.push("protected: default workspace");
    if (r.isAdminFlagged) r.protectedReasons.push(`protected: admin-flagged (${r.adminEvidence.join("; ")})`);
    if (r.journals.newest && now - Date.parse(r.journals.newest) < dormantThresholdMs) {
      r.protectedReasons.push("protected: journal activity inside dormant threshold");
    }
    if (r.class !== "dormant" && r.class !== "ancient") r.protectedReasons.push(`protected: class=${r.class} (plan covers dormant+ancient only)`);
    r.planEligible = r.protectedReasons.length === 0;
  }

  const totals = {
    workspaceCount: rows.length,
    totalBytes: rows.reduce((a, r) => a + r.bytes, 0),
    dormantPlusAncientBytes: rows.filter((r) => r.class === "dormant" || r.class === "ancient").reduce((a, r) => a + r.bytes, 0),
    reclaimableBytes: rows.filter((r) => r.planEligible).reduce((a, r) => a + r.bytes, 0),
    byClass: {},
  };
  for (const r of rows) {
    totals.byClass[r.class] = totals.byClass[r.class] || { count: 0, bytes: 0 };
    totals.byClass[r.class].count++;
    totals.byClass[r.class].bytes += r.bytes;
  }
  return {
    home, thresholds: T, generatedAt: new Date(now).toISOString(),
    adminEvidenceSources: patterns.map((p) => ({ pattern: p.pattern, evidence: p.evidence })),
    workspaces: rows, totals,
  };
}

function printScan(r) {
  console.log(`winkit dormancy scan — home ${r.home} — thresholds active<${r.thresholds.quietDays}d quiet<${r.thresholds.dormantDays}d dormant<${r.thresholds.ancientDays}d ancient`);
  console.log(`admin evidence: ${r.adminEvidenceSources.length ? r.adminEvidenceSources.map((x) => `${x.pattern} (${x.evidence})`).join("; ") : "none found (env unset, no admin keys in config) — protecting default + active only"}\n`);
  const head = ["WORKSPACE", "CLASS", "SIZE", "FILES", "JOURNALS", "LAST ACTIVITY", "CKPT", "FLAGS"];
  console.log(head.join("  "));
  console.log("-".repeat(96));
  for (const w of r.workspaces) {
    const flags = [w.isDefault ? "default" : "", w.isAdminFlagged ? "admin" : "", w.planEligible ? "PLAN-ELIGIBLE" : ""].filter(Boolean).join(",");
    console.log([
      w.id.slice(0, 30).padEnd(30), w.class.padEnd(8), `${humanBytes(w.bytes)} (${w.bytes})`.padEnd(18),
      String(w.fileCount).padStart(5), `${w.journals.count} (${(w.lastActivity || "").slice(0, 10)})`.padEnd(16),
      (w.lastActivity || "never").slice(0, 10), w.checkpoint ? "yes" : "-", flags,
    ].join("  "));
  }
  const T = r.totals;
  console.log("-".repeat(96));
  console.log(`${T.workspaceCount} workspace(s), total ${humanBytes(T.totalBytes)} (${T.totalBytes} B)`);
  for (const [c, v] of Object.entries(T.byClass)) console.log(`  ${c}: ${v.count} workspace(s), ${humanBytes(v.bytes)} (${v.bytes} B)`);
  console.log(`dormant+ancient: ${humanBytes(T.dormantPlusAncientBytes)} (${T.dormantPlusAncientBytes} B) | reclaimable if archived (plan-eligible): ${humanBytes(T.reclaimableBytes)} (${T.reclaimableBytes} B)`);
}

/* ───────────────────────── plan ───────────────────────── */

async function buildPlan(scan, dateStr) {
  const targets = [], protectedList = [];
  for (const w of scan.workspaces) {
    if (!w.planEligible) { protectedList.push({ id: w.id, class: w.class, bytes: w.bytes, reasons: w.protectedReasons }); continue; }
    const sourceDir = w.sourceDirNote || path.join(scan.home, "workspaces", w.id);
    const { files, skippedLinks } = collectFiles(sourceDir);
    const manifest = [];
    for (const f of files) manifest.push({ rel: f.rel, size: f.size, sha256: await sha256File(f.abs) });
    targets.push({
      id: w.id, class: w.class, bytes: w.bytes, lastActivity: w.lastActivity,
      sourceDir, targetDir: path.join(scan.home, "archive", `${w.id}-${dateStr}`),
      files: manifest, skippedLinks,
    });
  }
  return {
    tool: "25-dormancy", version: 1, home: scan.home, generatedAt: new Date().toISOString(),
    thresholds: scan.thresholds,
    targets,
    protected: protectedList,
    totals: { targetCount: targets.length, targetBytes: targets.reduce((a, t) => a + t.bytes, 0), fileCount: targets.reduce((a, t) => a + t.files.length, 0) },
  };
}

function printPlan(plan, outPath) {
  console.log(`archive plan — ${plan.totals.targetCount} target(s), ${plan.totals.fileCount} file(s), ${humanBytes(plan.totals.targetBytes)} (${plan.totals.targetBytes} B)`);
  for (const t of plan.targets) {
    console.log(`  PLAN ${t.id} (${t.class}) ${humanBytes(t.bytes)} → ${t.targetDir} [${t.files.length} file(s)${t.skippedLinks.length ? `, ${t.skippedLinks.length} symlink(s) skipped: ${t.skippedLinks.join(", ")}` : ""}]`);
  }
  for (const p of plan.protected) console.log(`  PROTECTED ${p.id} (${p.class}): ${p.reasons.join("; ")}`);
  console.log(`plan written: ${outPath}\n(no files moved or deleted — apply copies only)`);
}

/* ───────────────────────── apply ───────────────────────── */

async function applyPlan(plan, home) {
  const results = [];
  let anyMismatch = false;
  for (const t of plan.targets) {
    const sourceDir = path.resolve(t.sourceDir);
    const targetDir = path.resolve(t.targetDir);
    if (!within(path.join(home, "archive"), targetDir)) {
      results.push({ id: t.id, status: "REFUSED", detail: "targetDir escapes <home>/archive", files: [] });
      anyMismatch = true;
      continue;
    }
    if (!within(path.join(home, "workspaces"), sourceDir) && sourceDir !== path.resolve(home, "workspace")) {
      results.push({ id: t.id, status: "REFUSED", detail: "sourceDir escapes <home>/workspaces", files: [] });
      anyMismatch = true;
      continue;
    }

    // Idempotence: a previous apply whose manifest still verifies is skipped wholesale.
    const manifestPath = path.join(targetDir, "ARCHIVE-MANIFEST.json");
    let prior = null;
    try { prior = JSON.parse(await fsp.readFile(manifestPath, "utf8")); } catch {}
    if (prior && prior.workspaceId === t.id && Array.isArray(prior.files) && prior.files.every((f) => f.status === "OK")) {
      let verified = true;
      for (const f of prior.files) {
        try { if ((await sha256File(path.join(targetDir, f.rel))) !== f.sha256) { verified = false; break; } } catch { verified = false; break; }
      }
      if (verified) {
        results.push({ id: t.id, status: "SKIP", detail: "already archived and verified (idempotent)", files: prior.files.map((f) => ({ rel: f.rel, status: "OK" })) });
        continue;
      }
    }

    await fsp.mkdir(targetDir, { recursive: true });
    const fileResults = [];
    for (const f of t.files) {
      const src = path.resolve(sourceDir, f.rel);
      const dest = path.resolve(targetDir, f.rel);
      let status;
      if (!within(sourceDir, src) || !within(targetDir, dest)) status = "REFUSED";
      else {
        let st = null;
        try { st = await fsp.lstat(src); } catch {}
        if (!st || st.isSymbolicLink() || !st.isFile()) status = "MISMATCH-SOURCE";
        else if ((await sha256File(src)) !== f.sha256) status = "MISMATCH-SOURCE";
        else {
          let destOk = false;
          try { destOk = (await sha256File(dest)) === f.sha256; } catch {}
          if (!destOk) {
            await fsp.mkdir(path.dirname(dest), { recursive: true });
            await fsp.copyFile(src, dest); // COPY only — originals are never moved/deleted
            destOk = (await sha256File(dest)) === f.sha256;
          }
          status = destOk ? "OK" : "MISMATCH-DEST";
        }
      }
      if (status !== "OK") anyMismatch = true;
      fileResults.push({ rel: f.rel, size: f.size, sha256: f.sha256, status });
    }
    const manifest = {
      tool: "25-dormancy", version: 1, workspaceId: t.id, class: t.class,
      sourceDir, targetDir, appliedAt: new Date().toISOString(),
      note: "Copy-only archive. Originals untouched; deletion after verification is a human step.",
      files: fileResults,
      totals: { files: fileResults.length, ok: fileResults.filter((x) => x.status === "OK").length, bytes: fileResults.filter((x) => x.status === "OK").reduce((a, x) => a + x.size, 0) },
    };
    await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    results.push({ id: t.id, status: manifest.totals.ok === fileResults.length ? "OK" : "MISMATCH", detail: `${manifest.totals.ok}/${fileResults.length} files verified → ${targetDir}`, files: fileResults });
  }
  return { results, anyMismatch };
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage:
  node scripts/dormancy.mjs scan  [--home H] [--quiet-days 7] [--dormant-days 30] [--ancient-days 90] [--json]
  node scripts/dormancy.mjs plan  [--home H] [--out plan.json] [--json] [--quiet-days N --dormant-days N --ancient-days N]
  node scripts/dormancy.mjs apply [--home H] --plan plan.json [--json]
Default command: scan. Default home: $WINKIT_HOME or ~/.winkit. apply copies+verifies only; originals untouched.`;

function parseArgs(argv) {
  const cmd = argv.find((a) => !a.startsWith("-")) || "scan";
  const F = { cmd, home: null, out: null, plan: null, json: false, ...DEFAULTS };
  const num = (v, name) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`--${name} needs a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => { if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`); return argv[++i]; };
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const inline = eq > 0 ? a.slice(eq + 1) : null;
    const val = () => (inline !== null ? inline : take());
    switch (key) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--home": F.home = val(); break;
      case "--out": F.out = val(); break;
      case "--plan": F.plan = val(); break;
      case "--quiet-days": F.quietDays = num(val(), "quiet-days"); break;
      case "--dormant-days": F.dormantDays = num(val(), "dormant-days"); break;
      case "--ancient-days": F.ancientDays = num(val(), "ancient-days"); break;
      case "scan": case "plan": case "apply": break;
      default: throw new Error(`unknown flag: ${a}`);
    }
  }
  if (!["scan", "plan", "apply"].includes(cmd)) throw new Error(`unknown command: ${cmd}`);
  if (!(F.quietDays >= 0 && F.quietDays <= F.dormantDays && F.dormantDays <= F.ancientDays)) {
    throw new Error("need 0 <= --quiet-days <= --dormant-days <= --ancient-days");
  }
  F.home = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  F.thresholds = { quietDays: F.quietDays, dormantDays: F.dormantDays, ancientDays: F.ancientDays };
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  if (F.cmd === "apply") {
    if (!F.plan) { console.error(`apply requires --plan <plan.json>\n\n${USAGE}`); return 2; }
    let plan;
    try { plan = JSON.parse(fs.readFileSync(path.resolve(F.plan), "utf8")); }
    catch (e) { console.error(`cannot read plan ${F.plan}: ${e.code || e.message}`); return 2; }
    if (plan.tool !== "25-dormancy" || plan.version !== 1 || !Array.isArray(plan.targets) || !plan.home) {
      console.error("refusing: plan file is not a 25-dormancy v1 plan"); return 2;
    }
    const home = path.resolve(plan.home);
    if (F.home !== home && process.env.WINKIT_HOME === undefined && argv.includes("--home")) {
      console.error(`refusing: --home ${F.home} does not match plan home ${home}`); return 2;
    }
    const { results, anyMismatch } = await applyPlan(plan, home);
    if (F.json) console.log(JSON.stringify({ command: "apply", home, results }, null, 2));
    else {
      console.log(`winkit dormancy apply — home ${home} (copy+verify only; originals untouched)`);
      for (const r of results) {
        console.log(`  ${r.status} ${r.id}: ${r.detail}`);
        for (const f of r.files || []) console.log(`    ${f.status.padEnd(16)} ${f.rel}`);
      }
      console.log(anyMismatch ? "\ncompleted WITH MISMATCHES — see above; originals still untouched." : "\nall targets verified. Originals untouched — deletion (if any) is a separate human step after reviewing ARCHIVE-MANIFEST.json files.");
    }
    return anyMismatch ? 1 : 0;
  }

  let st;
  try { st = fs.lstatSync(F.home); } catch { console.error(`home not found: ${F.home}`); return 1; }
  if (!st.isDirectory()) { console.error(`home is not a directory: ${F.home}`); return 1; }

  const scan = scanHome(F.home, F.thresholds);
  if (F.cmd === "scan") {
    if (F.json) console.log(JSON.stringify({ command: "scan", ...scan }, null, 2));
    else printScan(scan);
    return 0;
  }

  // plan
  const plan = await buildPlan(scan, yyyymmdd());
  const outPath = path.resolve(F.out || path.join(F.home, `dormancy-plan-${yyyymmdd()}.json`));
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  await fsp.writeFile(outPath, JSON.stringify(plan, null, 2));
  if (F.json) console.log(JSON.stringify(plan, null, 2));
  else printPlan(plan, outPath);
  return 0;
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("dormancy error:", e && e.message ? e.message : e); process.exit(1); },
);
