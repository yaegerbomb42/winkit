#!/usr/bin/env node
// 51-retention — unified retention manager across ALL winkit backup stores.
//
//   node scripts/retention.mjs plan  [--ws-dest D …] [--core-dest D …] [--home H]
//                                      [--keep-last 5] [--daily-days 7] [--weekly-weeks 4] [--now ISO] [--out plan.json] [--json]
//   node scripts/retention.mjs apply --plan plan.json [--json]     (plan is required; there is no bare apply)
//
// Stores discovered (identified by their manifest files, per kind):
//   ws42    <ws-dest>/<workspace>/manifests/<takenAt>.json + <ws-dest>/_blobs/        (sprint/42)
//   vmhome78 <vmhome-dest>/<homeKey>/manifests/<takenAt>.json + <vmhome-dest>/_blobs/ (sprint/78)
//           series per VM-home tree key (satellite id or pool slot-<n>); manifests must carry
//           kind "winkit-vmhome-backup" (discriminator — anything else halts plan/apply, loudly)
//           (fallback: single <ws-dest>/<workspace>/manifest.json when no manifests/ dir)
//   core46  <core-dest>/<timestamp>/manifest.json + <core-dest>/_blobs/                (sprint/46) — one series
//   home16  <home>/snapshots/<stamp>-<sha7>/manifest.json + files/<rel>                (sprint/16) — one series;
//           the snapshot DIRECTORY is the deletion unit (its files/ tree is its payload)
//   arch25  <home>/archive/<id>-<YYYYMMDD>/ARCHIVE-MANIFEST.json                       (sprint/25) — series per <id>;
//           the archive directory is the deletion unit
// A store whose root/dirs are absent is reported absent, never an error. Blob dirs are
// PER-STORE: reclaim is always computed against the owning store's _blobs only (if two
// stores ever shared one _blobs dir, each still decides from its own kept manifests —
// and would need the other store's kept set too; don't share blob dirs across kinds).
//
// Policy (union of keep rules, per series): keep last N by takenAt (--keep-last, default 5),
// plus the newest manifest of each UTC day younger than --daily-days (default 7), plus the
// newest of each Mon-start UTC week younger than --weekly-weeks*7 days (default 4w), plus
// ALWAYS the newest manifest of the series. Everything else is a delete candidate.
// Timestamps: takenAt | createdAt | appliedAt | archive dirname date | file mtime (recorded).
//
// Safety: plan is read-only. apply executes ONLY a generated plan file, re-discovers the
// stores, refuses on any unparseable manifest (halting, listed), refuses a stale plan
// (decisions changed since planning), deletes ONLY plan-listed units, then recomputes the
// referenced-blob set and deletes only plan-listed blobs still unreferenced, and finally
// hash-verifies every kept manifest. Exit codes: 0 ok · 1 refusal/failure · 2 usage.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const DAY = 86_400_000;
const SHA_RE = /^[0-9a-f]{64}$/;

/* ───────────────────────── helpers ───────────────────────── */

async function sha256File(p) {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(p)) h.update(chunk);
  return h.digest("hex");
}
const within = (base, p) => {
  const a = path.resolve(p), b = path.resolve(base);
  return a === b || a.startsWith(b + path.sep);
};
function dirBytes(root) {
  let bytes = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) { bytes += st.size; continue; }
    if (st.isDirectory()) { try { for (const e of fs.readdirSync(p)) stack.push(path.join(p, e)); } catch (e) { if (e.code !== "ENOENT") console.error(`[retention] unreadable dir skipped in size walk: ${p} (${e.code || e.message})`); } continue; }
    if (st.isFile()) bytes += st.size;
  }
  return bytes;
}
function subdirs(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => path.join(abs, e.name)).sort(); }
  catch { return []; }
}
function entryRefs(manifest) {
  const refs = [], sizes = new Map();
  for (const f of manifest.files || []) {
    const sha = String(f?.sha256 || "").toLowerCase();
    if (SHA_RE.test(sha)) {
      refs.push(sha);
      const sz = f.size ?? f.bytes;
      if (Number.isFinite(sz)) sizes.set(sha, sz);
    }
  }
  return { refs, sizes };
}
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
function mondayOf(ms) {
  const d = new Date(ms);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  return midnight - dow * DAY;
}

/* ───────────────────────── discovery ───────────────────────── */

function readManifestRecord(manifestAbs, { kind, storeRoot, seriesId, deleteAbs, deleteKind, tsFallback }) {
  let manifest = null, problem = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestAbs, "utf8"));
    if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.files)) throw new Error("no files[] array");
  } catch (e) { problem = `${manifestAbs}: ${e.message}`; }
  let st = null;
  try { st = fs.lstatSync(manifestAbs); } catch {}
  let takenAtMs = null, tsSource = null;
  if (manifest) {
    for (const key of ["takenAt", "createdAt", "appliedAt"]) {
      const v = Date.parse(manifest[key] || "");
      if (Number.isFinite(v)) { takenAtMs = v; tsSource = key; break; }
    }
  }
  if (takenAtMs === null && tsFallback) { takenAtMs = tsFallback.ms; tsSource = tsFallback.source; }
  if (takenAtMs === null && st) { takenAtMs = st.mtimeMs; tsSource = "mtime"; }
  const { refs, sizes } = manifest ? entryRefs(manifest) : { refs: [], sizes: new Map() };
  return {
    id: manifestAbs, kind, storeRoot, seriesId,
    takenAtMs, takenAtISO: takenAtMs !== null ? new Date(takenAtMs).toISOString() : null, tsSource,
    pathAbs: manifestAbs, deleteAbs, deleteKind,
    refs, sizes,
    ownBytes: deleteKind === "dir" ? dirBytes(deleteAbs) : 0,
    broken: !!problem, problem,
    manifest: problem ? null : manifest,
  };
}

function discoverStores(F) {
  const stores = [], problems = [];
  const pushRecords = (store, records) => {
    store.records.push(...records);
    for (const r of records) if (r.problem) problems.push(r.problem);
  };

  // ── 42 workspaces dest(s)
  for (const destAbs of F.wsDests) {
    const store = { kind: "ws42", root: destAbs, present: fs.existsSync(destAbs), blobDir: path.join(destAbs, "_blobs"), records: [] };
    if (store.present) {
      for (const wsDir of subdirs(destAbs)) {
        const ws = path.basename(wsDir);
        const mansDir = path.join(wsDir, "manifests");
        let files = [];
        try { files = fs.readdirSync(mansDir).filter((n) => n.endsWith(".json")).sort().map((n) => path.join(mansDir, n)); } catch (e) { if (e.code !== "ENOENT") console.error(`[retention] manifests dir unreadable: ${mansDir} (${e.code || e.message})`); }
        if (!files.length) {
          const single = path.join(wsDir, "manifest.json");
          try { fs.lstatSync(single); files = [single]; } catch {}
        }
        pushRecords(store, files.map((p) => readManifestRecord(p, { kind: "ws42", storeRoot: destAbs, seriesId: ws, deleteAbs: p, deleteKind: "file" })));
      }
    }
    stores.push(store);
  }

  // ── 78 vm-home dest(s): series per VM-home tree key (manifest kind is the discriminator)
  for (const destAbs of F.vmhomeDests || []) {
    const store = { kind: "vmhome78", root: destAbs, present: fs.existsSync(destAbs), blobDir: path.join(destAbs, "_blobs"), records: [] };
    if (store.present) {
      for (const wsDir of subdirs(destAbs)) {
        const key = path.basename(wsDir);
        const mansDir = path.join(wsDir, "manifests");
        let files = [];
        try { files = fs.readdirSync(mansDir).filter((n) => n.endsWith(".json")).sort().map((n) => path.join(mansDir, n)); } catch (e) { if (e.code !== "ENOENT") console.error(`[retention] manifests dir unreadable: ${mansDir} (${e.code || e.message})`); }
        if (!files.length) {
          const single = path.join(wsDir, "manifest.json");
          try { fs.lstatSync(single); files = [single]; } catch {}
        }
        for (const p of files) {
          const rec = readManifestRecord(p, { kind: "vmhome78", storeRoot: destAbs, seriesId: key, deleteAbs: p, deleteKind: "file" });
          if (rec.manifest && rec.manifest.kind !== "winkit-vmhome-backup") {
            problems.push(`${p}: not a vmhome78 manifest (kind=${JSON.stringify(rec.manifest.kind ?? null)}; use --ws-dest for 42 stores)`);
            continue;
          }
          pushRecords(store, [rec]);
        }
      }
    }
    stores.push(store);
  }

  // ── 46 core dest(s): one series per dest
  for (const destAbs of F.coreDests) {
    const store = { kind: "core46", root: destAbs, present: fs.existsSync(destAbs), blobDir: path.join(destAbs, "_blobs"), records: [] };
    if (store.present) {
      const recs = [];
      for (const dir of subdirs(destAbs)) {
        if (path.basename(dir) === "_blobs") continue;
        const p = path.join(dir, "manifest.json");
        try { fs.lstatSync(p); } catch { continue; }
        recs.push(readManifestRecord(p, { kind: "core46", storeRoot: destAbs, seriesId: "core", deleteAbs: p, deleteKind: "file" }));
      }
      pushRecords(store, recs);
    }
    stores.push(store);
  }

  // ── 16 home snapshots: one series, unit = snapshot dir
  {
    const root = path.join(F.homeAbs, "snapshots");
    const store = { kind: "home16", root, present: fs.existsSync(root), blobDir: null, records: [] };
    if (store.present) {
      const recs = [];
      for (const dir of subdirs(root)) {
        const p = path.join(dir, "manifest.json");
        try { fs.lstatSync(p); } catch { continue; }
        recs.push(readManifestRecord(p, { kind: "home16", storeRoot: F.homeAbs, seriesId: "home-snapshots", deleteAbs: dir, deleteKind: "dir" }));
      }
      pushRecords(store, recs);
    }
    stores.push(store);
  }

  // ── 25 archives: series per workspace id, unit = archive dir
  {
    const root = path.join(F.homeAbs, "archive");
    const store = { kind: "arch25", root, present: fs.existsSync(root), blobDir: null, records: [] };
    if (store.present) {
      const recs = [];
      for (const dir of subdirs(root)) {
        const p = path.join(dir, "ARCHIVE-MANIFEST.json");
        try { fs.lstatSync(p); } catch { continue; }
        const name = path.basename(dir);
        const m = name.match(/^(.*)-(\d{4})(\d{2})(\d{2})$/);
        const seriesId = m ? m[1] : name;
        const tsFallback = m ? { ms: Date.UTC(Number(m[2]), Number(m[3]) - 1, Number(m[4])), source: "dirname-date" } : null;
        recs.push(readManifestRecord(p, { kind: "arch25", storeRoot: F.homeAbs, seriesId, deleteAbs: dir, deleteKind: "dir", tsFallback }));
      }
      pushRecords(store, recs);
    }
    stores.push(store);
  }

  return { stores, problems };
}

/* ───────────────────────── policy ───────────────────────── */

function decideSeries(records, policy, now) {
  const sorted = [...records].sort((a, b) => (b.takenAtMs - a.takenAtMs) || b.id.localeCompare(a.id));
  const reasons = new Map(sorted.map((r) => [r.id, new Set()]));
  sorted.forEach((r, i) => { if (i < policy.keepLast) reasons.get(r.id).add(`last-${policy.keepLast}`); });
  if (sorted.length) reasons.get(sorted[0].id).add("newest");

  const dailyBest = new Map();
  for (const r of sorted) {
    if (now - r.takenAtMs < policy.dailyDays * DAY) {
      const k = isoDay(r.takenAtMs);
      if (!dailyBest.has(k)) dailyBest.set(k, r);
    }
  }
  for (const r of dailyBest.values()) reasons.get(r.id).add("daily");

  const weeklyBest = new Map();
  for (const r of sorted) {
    if (now - r.takenAtMs < policy.weeklyWeeks * 7 * DAY) {
      const k = mondayOf(r.takenAtMs);
      if (!weeklyBest.has(k)) weeklyBest.set(k, r);
    }
  }
  for (const r of weeklyBest.values()) reasons.get(r.id).add("weekly");

  return sorted.map((r) => {
    const rs = [...reasons.get(r.id)].sort();
    return { record: r, decision: rs.length ? "keep" : "delete", reasons: rs.length ? rs : ["expired"] };
  });
}

function buildPlan(F, discovered) {
  const policy = { keepLast: F.keepLast, dailyDays: F.dailyDays, weeklyWeeks: F.weeklyWeeks };
  const now = F.nowMs;
  const storesOut = [];
  const totals = { manifestsKept: 0, manifestsDeleted: 0, casBlobsToReclaim: 0, casBytesToReclaim: 0, dirUnitsToDelete: 0, dirBytesToReclaim: 0 };

  for (const store of discovered.stores) {
    const bySeries = new Map();
    for (const r of store.records) {
      if (!bySeries.has(r.seriesId)) bySeries.set(r.seriesId, []);
      bySeries.get(r.seriesId).push(r);
    }
    const seriesOut = [];
    const keptRefs = new Set();
    const deletedRefs = new Map(); // sha -> manifest-claimed size
    let storeDirsBytes = 0;

    for (const seriesId of [...bySeries.keys()].sort()) {
      const decided = decideSeries(bySeries.get(seriesId), policy, now);
      for (const d of decided) {
        if (d.decision === "keep") { totals.manifestsKept++; for (const s of d.record.refs) keptRefs.add(s); }
        else {
          totals.manifestsDeleted++;
          if (d.record.deleteKind === "dir") { totals.dirUnitsToDelete++; totals.dirBytesToReclaim += d.record.ownBytes; storeDirsBytes += d.record.ownBytes; }
          for (const [sha, sz] of d.record.sizes) if (!deletedRefs.has(sha)) deletedRefs.set(sha, sz);
        }
      }
      seriesOut.push({
        seriesId,
        manifests: decided.map((d) => ({
          id: d.record.id, takenAt: d.record.takenAtISO, tsSource: d.record.tsSource,
          ageDays: Math.round(((now - d.record.takenAtMs) / DAY) * 10) / 10,
          decision: d.decision, reasons: d.reasons,
          pathAbs: d.record.pathAbs, deleteAbs: d.record.deleteAbs, deleteKind: d.record.deleteKind,
          ownBytes: d.record.ownBytes, refs: d.record.refs,
        })),
      });
    }

    // CAS reclaim (per-store _blobs only): blobs referenced ONLY by deleted manifests.
    const reclaim = [];
    if (store.blobDir) {
      for (const [sha, claimedSize] of deletedRefs) {
        if (keptRefs.has(sha)) continue;
        const blobAbs = path.join(store.blobDir, sha);
        let bytes = claimedSize ?? 0;
        try { const st = fs.lstatSync(blobAbs); if (st.isFile() && !st.isSymbolicLink()) bytes = st.size; else continue; } catch { continue; }
        reclaim.push({ sha256: sha, bytes, blobAbs });
      }
      reclaim.sort((a, b) => a.sha256.localeCompare(b.sha256));
      totals.casBlobsToReclaim += reclaim.length;
      totals.casBytesToReclaim += reclaim.reduce((a, x) => a + x.bytes, 0);
    }

    storesOut.push({
      kind: store.kind, root: store.root, present: store.present,
      blobDir: store.blobDir, series: seriesOut,
      reclaimBlobs: reclaim, dirBytesToReclaim: storeDirsBytes,
    });
  }

  return {
    tool: "51-retention", version: 1,
    generatedAt: new Date(now).toISOString(), now: new Date(now).toISOString(),
    policy,
    home: F.homeAbs, wsDests: F.wsDests, coreDests: F.coreDests, vmhomeDests: F.vmhomeDests || [],
    stores: storesOut, totals,
  };
}

function printPlan(plan) {
  console.log(`retention plan @ ${plan.now} — keep last ${plan.policy.keepLast}, daily ${plan.policy.dailyDays}d, weekly ${plan.policy.weeklyWeeks}w (union; newest always kept)`);
  let anyPresent = false;
  for (const s of plan.stores) {
    if (!s.present) { console.log(`\n[${s.kind}] ${s.root} — ABSENT (no store found here)`); continue; }
    anyPresent = true;
    console.log(`\n[${s.kind}] ${s.root}${s.blobDir ? ` blobs: ${s.blobDir}` : ""}`);
    if (!s.series.length) console.log("  (no manifests)");
    for (const ser of s.series) {
      console.log(`  series ${ser.seriesId}:`);
      for (const m of ser.manifests) {
        console.log(`    ${m.decision.toUpperCase().padEnd(6)} ${m.takenAt} age=${String(m.ageDays).padStart(6)}d [${m.reasons.join(",")}] ${path.relative(s.root, m.pathAbs)}`);
      }
    }
    for (const b of s.reclaimBlobs) console.log(`  RECLAIM-BLOB ${b.sha256.slice(0, 16)}… ${b.bytes} B`);
    if (s.dirBytesToReclaim) console.log(`  RECLAIM-DIRS ${s.dirBytesToReclaim} B in deleted snapshot/archive dirs`);
  }
  if (!anyPresent) console.log("\nno stores found (no --ws-dest/--core-dest/--vmhome-dest given or roots absent; <home>/snapshots and <home>/archive empty/absent)");
  const T = plan.totals;
  console.log(`\ntotals: keep ${T.manifestsKept} manifest(s), delete ${T.manifestsDeleted}; reclaim ${T.casBlobsToReclaim} blob(s)/${T.casBytesToReclaim} B + ${T.dirUnitsToDelete} dir unit(s)/${T.dirBytesToReclaim} B`);
  console.log("dry-run only — nothing deleted. Apply with: node scripts/retention.mjs apply --plan <plan.json>");
}

/* ───────────────────────── apply ───────────────────────── */

async function verifyKeptRecord(r) {
  const errors = [];
  const m = r.manifest;
  if (!m) return [`${r.id}: no manifest`];
  if (r.kind === "ws42" || r.kind === "core46" || r.kind === "vmhome78") {
    const blobsAbs = path.join(r.storeRoot, "_blobs");
    for (const f of m.files || []) {
      const sha = String(f.sha256 || "").toLowerCase();
      if (!SHA_RE.test(sha)) { errors.push(`${r.seriesId}:${f.rel} bad sha in manifest`); continue; }
      const p = path.join(blobsAbs, sha);
      let st = null;
      try { st = fs.lstatSync(p); } catch {}
      if (!st || st.isSymbolicLink() || !st.isFile()) { errors.push(`${r.seriesId}:${f.rel} blob missing/not-regular`); continue; }
      if ((await sha256File(p)) !== sha) errors.push(`${r.seriesId}:${f.rel} blob hash mismatch`);
    }
  } else if (r.kind === "home16") {
    for (const f of m.files || []) {
      const rel = f.path || f.rel;
      if (typeof rel !== "string" || rel.split(/[\\/]/).some((s) => s === "..")) { errors.push(`${r.seriesId}:${rel} unsafe path`); continue; }
      const p = path.join(r.deleteAbs, "files", rel);
      let st = null;
      try { st = fs.lstatSync(p); } catch {}
      if (!st || !st.isFile() || st.isSymbolicLink()) { errors.push(`${r.seriesId}:${rel} snapshot file missing`); continue; }
      if ((await sha256File(p)) !== String(f.sha256 || "").toLowerCase()) errors.push(`${r.seriesId}:${rel} hash mismatch`);
    }
  } else if (r.kind === "arch25") {
    for (const f of m.files || []) {
      const rel = f.rel || f.path;
      if (typeof rel !== "string" || rel.split("/").some((s) => s === ".." || s === "")) { errors.push(`${r.seriesId}:${rel} unsafe path`); continue; }
      const p = path.join(r.deleteAbs, rel);
      let st = null;
      try { st = fs.lstatSync(p); } catch {}
      if (!st || !st.isFile() || st.isSymbolicLink()) { errors.push(`${r.seriesId}:${rel} archived file missing`); continue; }
      if ((await sha256File(p)) !== String(f.sha256 || "").toLowerCase()) errors.push(`${r.seriesId}:${rel} hash mismatch`);
    }
  }
  return errors;
}

async function applyPlanFile(F) {
  let plan;
  try { plan = JSON.parse(fs.readFileSync(F.planAbs, "utf8")); }
  catch (e) { throw Object.assign(new Error(`cannot read plan ${F.planAbs}: ${e.code || e.message}`), { code: 1 }); }
  if (plan.tool !== "51-retention" || plan.version !== 1 || !Array.isArray(plan.stores) || !plan.policy) {
    throw Object.assign(new Error("refusing: not a 51-retention v1 plan"), { code: 1 });
  }

  // Re-discover from the plan's own roots; halt on ANY unparseable manifest.
  const F2 = {
    homeAbs: path.resolve(plan.home),
    wsDests: (plan.wsDests || []).map((p) => path.resolve(p)),
    coreDests: (plan.coreDests || []).map((p) => path.resolve(p)),
    vmhomeDests: (plan.vmhomeDests || []).map((p) => path.resolve(p)),
  };
  const discovered = discoverStores(F2);
  if (discovered.problems.length) {
    const err = Object.assign(new Error(`unparseable manifest(s) — halting, nothing deleted:\n${discovered.problems.map((p) => "  " + p).join("\n")}`), { code: 1 });
    err.refused = true;
    throw err;
  }

  // Rebuild decisions with the plan's policy+now and require an exact match (stale-plan guard).
  const rebuilt = buildPlan({ ...F2, ...plan.policy, nowMs: Date.parse(plan.now) }, discovered);
  const planDecisions = new Map();
  for (const s of plan.stores) for (const ser of s.series) for (const m of ser.manifests) planDecisions.set(m.id, m.decision);
  const freshDecisions = new Map();
  for (const s of rebuilt.stores) for (const ser of s.series) for (const m of ser.manifests) freshDecisions.set(m.id, m.decision);

  const diffs = [];
  for (const [id, dec] of planDecisions) if (freshDecisions.get(id) !== dec) diffs.push(`${id}: plan=${dec} now=${freshDecisions.get(id) || "gone"}`);
  for (const [id, dec] of freshDecisions) if (!planDecisions.has(id)) diffs.push(`${id}: not in plan (new=${dec})`);
  if (diffs.length) {
    const err = Object.assign(new Error(`stale plan — stores changed since planning (${diffs.length} diff(s)):\n${diffs.slice(0, 10).map((d) => "  " + d).join("\n")}\nRe-run plan first; nothing deleted.`), { code: 1 });
    err.refused = true;
    throw err;
  }

  const deletedManifests = [], deletedDirs = [], deletedBlobs = [], blobSkipped = [];
  // Fresh record lookup by id for delete targets + store roots.
  const freshById = new Map();
  for (const s of discovered.stores) for (const r of s.records) freshById.set(r.id, r);

  for (const s of plan.stores) {
    if (!s.present) continue;
    for (const ser of s.series) for (const m of ser.manifests) {
      if (m.decision !== "delete") continue;
      const rec = freshById.get(m.id);
      if (!rec) continue; // already gone (decision match above says this can't happen silently)
      // Path re-validation against the store's allowed parent.
      const allowedParent = rec.kind === "home16" ? path.join(F2.homeAbs, "snapshots")
        : rec.kind === "arch25" ? path.join(F2.homeAbs, "archive") : rec.storeRoot;
      if (!within(allowedParent, rec.deleteAbs)) throw Object.assign(new Error(`refusing: delete target escapes its store: ${rec.deleteAbs}`), { code: 1 });
      if (rec.deleteKind === "dir") { await fsp.rm(rec.deleteAbs, { recursive: true, force: true }); deletedDirs.push(rec.deleteAbs); }
      else { await fsp.unlink(rec.deleteAbs); deletedManifests.push(rec.deleteAbs); }
    }
  }

  // Recompute referenced blobs from KEPT manifests only; delete plan-listed blobs still unreferenced.
  for (const s of plan.stores) {
    if (!s.blobDir || !(s.reclaimBlobs || []).length) continue;
    const keptRefs = new Set();
    for (const ser of s.series) for (const m of ser.manifests) {
      if (m.decision !== "keep") continue;
      const rec = freshById.get(m.id);
      if (rec) for (const sha of rec.refs) keptRefs.add(sha);
    }
    for (const b of s.reclaimBlobs) {
      if (keptRefs.has(b.sha256)) { blobSkipped.push(b.sha256); continue; }
      const blobAbs = path.join(s.blobDir, b.sha256);
      if (!within(s.blobDir, blobAbs)) { blobSkipped.push(b.sha256); continue; }
      const st = fs.lstatSync(blobAbs, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || !st.isFile()) { blobSkipped.push(b.sha256); continue; }
      await fsp.unlink(blobAbs);
      deletedBlobs.push(b.blobAbs);
    }
  }

  // Post-state verification: every kept manifest's payloads must still hash-verify.
  const verifyErrors = [];
  for (const s of rebuilt.stores) for (const ser of s.series) for (const m of ser.manifests) {
    if (m.decision !== "keep") continue;
    const rec = freshById.get(m.id);
    if (rec) verifyErrors.push(...await verifyKeptRecord(rec));
  }

  return { deletedManifests, deletedDirs, deletedBlobs, blobSkipped, verifyErrors, plan };
}

function printApply(r) {
  console.log("retention apply — executed plan:");
  for (const p of r.deletedManifests) console.log(`  DELETED-MANIFEST ${p}`);
  for (const p of r.deletedDirs) console.log(`  DELETED-DIR ${p}`);
  for (const p of r.deletedBlobs) console.log(`  DELETED-BLOB ${p}`);
  for (const s of r.blobSkipped) console.log(`  KEPT-BLOB (became/stayed referenced) ${String(s).slice(0, 16)}…`);
  if (r.verifyErrors.length) {
    console.log(`post-verify FAIL — ${r.verifyErrors.length} error(s):`);
    for (const e of r.verifyErrors.slice(0, 20)) console.log(`  ${e}`);
  } else {
    console.log(`post-verify PASS — all kept manifests hash-verify. Deleted ${r.deletedManifests.length} manifest file(s), ${r.deletedDirs.length} dir unit(s), ${r.deletedBlobs.length} blob(s).`);
  }
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage:
  node scripts/retention.mjs plan  [--ws-dest D …] [--core-dest D …] [--vmhome-dest D …] [--home H] [--keep-last 5] [--daily-days 7] [--weekly-weeks 4] [--now ISO] [--out plan.json] [--json]
  node scripts/retention.mjs apply --plan plan.json [--json]
Defaults: keep last 5 per series + daily 7d + weekly 4w (union); newest always kept. plan is dry-run/read-only.`;

function parseArgs(argv) {
  const F = { cmd: null, wsDests: [], coreDests: [], vmhomeDests: [], home: null, keepLast: 5, dailyDays: 7, weeklyWeeks: 4, now: null, out: null, plan: null, json: false, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "plan" || a === "apply") && !F.cmd) { F.cmd = a; continue; }
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    const num = (v, name) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`--${name} needs a number`); return n; };
    switch (key) {
      case "--json": F.json = true; break;
      case "--help": case "-h": F.help = true; break;
      case "--ws-dest": F.wsDests.push(path.resolve(take())); break;
      case "--core-dest": F.coreDests.push(path.resolve(take())); break;
      case "--vmhome-dest": F.vmhomeDests.push(path.resolve(take())); break;
      case "--home": F.home = take(); break;
      case "--keep-last": F.keepLast = Math.floor(num(take(), "keep-last")); break;
      case "--daily-days": F.dailyDays = num(take(), "daily-days"); break;
      case "--weekly-weeks": F.weeklyWeeks = num(take(), "weekly-weeks"); break;
      case "--now": F.now = take(); break;
      case "--out": F.out = take(); break;
      case "--plan": F.plan = take(); break;
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  if (!F.cmd) F.cmd = "plan";
  if (F.keepLast < 0 || F.dailyDays < 0 || F.weeklyWeeks < 0) throw new Error("--keep-last/--daily-days/--weekly-weeks must be >= 0");
  { // One dest, one kind: the same root passed under two store flags would double-discover every manifest.
    const seenKind = new Map();
    for (const [label, list] of [["--ws-dest", F.wsDests], ["--core-dest", F.coreDests], ["--vmhome-dest", F.vmhomeDests]]) {
      for (const p of list) {
        if (seenKind.has(p) && seenKind.get(p) !== label) throw new Error(`dest passed to multiple store flags (${p}: ${seenKind.get(p)} and ${label}) — use exactly one kind per dest`);
        seenKind.set(p, label);
      }
    }
  }
  F.homeAbs = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  F.nowMs = F.now ? Date.parse(F.now) : Date.now();
  if (!Number.isFinite(F.nowMs)) throw new Error(`--now is not a date: ${F.now}`);
  F.planAbs = F.plan ? path.resolve(F.plan) : null;
  return F;
}

async function main(argv) {
  let F;
  try { F = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  if (F.help) { console.log(USAGE); return 0; }

  try {
    if (F.cmd === "apply") {
      if (!F.planAbs) { console.error(`apply requires --plan <plan.json>\n\n${USAGE}`); return 2; }
      const r = await applyPlanFile(F);
      if (F.json) {
        console.log(JSON.stringify({
          command: "apply", deletedManifests: r.deletedManifests, deletedDirs: r.deletedDirs,
          deletedBlobs: r.deletedBlobs, blobSkipped: r.blobSkipped,
          verifyErrors: r.verifyErrors, verdict: r.verifyErrors.length ? "FAIL" : "PASS",
        }, null, 2));
      } else printApply(r);
      return r.verifyErrors.length ? 1 : 0;
    }

    const discovered = discoverStores(F);
    if (discovered.problems.length) {
      console.error(`plan REFUSED — unparseable manifest(s), nothing decided:\n${discovered.problems.map((p) => "  " + p).join("\n")}`);
      if (F.json) console.log(JSON.stringify({ command: "plan", refused: true, problems: discovered.problems }, null, 2));
      return 1;
    }
    const plan = buildPlan(F, discovered);
    if (F.out) {
      const outAbs = path.resolve(F.out);
      await fsp.mkdir(path.dirname(outAbs), { recursive: true });
      await fsp.writeFile(outAbs, JSON.stringify(plan, null, 2));
    }
    if (F.json) console.log(JSON.stringify(plan, null, 2));
    else {
      printPlan(plan);
      if (F.out) console.log(`plan written: ${path.resolve(F.out)}`);
    }
    return 0;
  } catch (e) {
    if (e.code === 1 || /refusing|unparseable|not found|stale plan/.test(String(e.message || ""))) {
      console.error(`${F.cmd} REFUSED — ${e.message}`);
      return 1;
    }
    throw e;
  }
}

if (IS_MAIN) main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (e) => { console.error("retention error:", e && e.message ? e.message : e); process.exit(1); },
);
