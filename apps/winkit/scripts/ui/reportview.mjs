// 70-report — pure view logic for the store-inventory report page (no DOM, no I/O).
//
// Input contracts (both normalized):
//   A) sprint/68 snapshot JSON:
//      {tool:"68-storehealth",version:1,takenAt,home,
//       stores:[{kind,path,bytes,manifests,blobs,credentialBearing,encrypted,encryption,newestManifestAt}],
//       rollup:{totalBackupBytes,riskList:["kind:path",…]}}
//   B) sprint/60 --json inventory:
//      {generatedAt,home,
//       stores:[{kind,path,bytes,manifestCount,blobs,credentialBearing,encryption,newestManifestAt,…}],
//       rollup:{totalBackupBytes,unencryptedCredentialBearing:[{kind,path,evidence}]}}
// Optional second argument: a sprint/68 `check --json` result
//   {findings:[{level,rule,store,detail}],health:[…],verdict:"PASS"|"PASS-WITH-WARNINGS"|"FAIL",…}
// used only to enrich the view model (verdict + findings + health lists passed through).
//
// Honesty rules:
//   * unknown store kinds are KEPT verbatim (never dropped, never re-labelled)
//   * missing/invalid bytes → null (never coerced to 0); missing counts → null
//   * ageDays is derived from the snapshot's own timestamp (deterministic replay),
//     null when newestManifestAt is missing/unparseable
//   * age buckets are INCLUSIVE at the stated boundary: fresh7d = age ≤ 7d,
//     week30d = 7d < age ≤ 30d, stale = age > 30d; null age → unknown bucket
//   * size shares are over backup bytes only (state-home excluded), grouped by kind;
//     the largest slice absorbs rounding so shares sum to 100.0 (±0.05 rounding)

const DAY_MS = 86_400_000;
const BACKUP_KINDS = new Set(["home16", "arch25", "ws42", "core46", "wkenc", "plain-backup", "unknown-dest"]);

function numOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

export function formatBytes(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "unknown";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** Normalize either input shape into internal store records. Returns {stores, generatedAt, source}. */
export function normalizeSnapshot(input) {
  if (!input || typeof input !== "object") throw new Error("snapshot must be a JSON object");
  const rawStores = Array.isArray(input.stores) ? input.stores : null;
  if (!rawStores) throw new Error("snapshot has no stores[] array (expected sprint/68 snapshot or sprint/60 inventory JSON)");

  const is68 = input.tool === "68-storehealth";
  const generatedAt = input.takenAt || input.generatedAt || null;
  const genMs = generatedAt ? Date.parse(generatedAt) : NaN;

  const stores = rawStores.map((s) => {
    if (!s || typeof s !== "object") return null;
    const kind = typeof s.kind === "string" && s.kind ? s.kind : "unknown-kind";
    const pth = typeof s.path === "string" ? s.path : "";
    const encryption = typeof s.encryption === "string" ? s.encryption : (s.encrypted === true ? "encrypted-bundle" : "unknown");
    const newestMs = s.newestManifestAt ? Date.parse(s.newestManifestAt) : NaN;
    const ageDays = Number.isFinite(genMs) && Number.isFinite(newestMs)
      ? Math.round(((genMs - newestMs) / DAY_MS) * 10) / 10
      : null;
    return {
      kind,
      path: pth,
      bytes: numOrNull(s.bytes),
      manifests: numOrNull(s.manifests ?? s.manifestCount),
      blobs: numOrNull(s.blobs),
      credentialBearing: s.credentialBearing === true,
      encrypted: encryption === "encrypted-bundle",
      encryptionLabel: encryption,
      newestManifestAt: typeof s.newestManifestAt === "string" ? s.newestManifestAt : null,
      ageDays,
    };
  }).filter(Boolean);

  // Deterministic order: bytes desc (nulls last), then kind, then path.
  stores.sort((a, b) =>
    (b.bytes ?? -1) - (a.bytes ?? -1) ||
    a.kind.localeCompare(b.kind) ||
    a.path.localeCompare(b.path));

  return { stores, generatedAt, source: is68 ? "68-snapshot" : "60-inventory" };
}

function normalizeRiskList(input) {
  const out = [];
  const seen = new Set();
  const r68 = input.rollup?.riskList;
  const r60 = input.rollup?.unencryptedCredentialBearing;
  if (Array.isArray(r68)) {
    for (const r of r68) {
      if (typeof r !== "string") continue;
      const i = r.indexOf(":");
      const kind = i > 0 ? r.slice(0, i) : "unknown";
      const p = i > 0 ? r.slice(i + 1) : r;
      const key = `${kind}:${p}`;
      if (!seen.has(key)) { seen.add(key); out.push({ kind, path: p, evidence: [] }); }
    }
  }
  if (Array.isArray(r60)) {
    for (const r of r60) {
      if (!r || typeof r !== "object") continue;
      const kind = typeof r.kind === "string" ? r.kind : "unknown";
      const p = typeof r.path === "string" ? r.path : "";
      const key = `${kind}:${p}`;
      if (!seen.has(key)) { seen.add(key); out.push({ kind, path: p, evidence: Array.isArray(r.evidence) ? r.evidence.map(String) : [] }); }
    }
  }
  out.sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
  return out;
}

/**
 * snapshotToViewModel(snapshotJson, healthCheckJson?) → render-ready view model.
 * verdict: 'FAIL' (health FAIL or non-empty risk list) >
 *          'WARN' (no backup stores exist, per 68 NO-BACKUPS-EXIST semantics) >
 *          'PASS' (all-clear). Health PASS-WITH-WARNINGS alone → WARN.
 */
export function snapshotToViewModel(input, healthCheckJson) {
  const { stores, generatedAt, source } = normalizeSnapshot(input);
  const riskList = normalizeRiskList(input);

  const stateHome = stores.find((s) => s.kind === "state-home") || null;
  const backupStores = stores.filter((s) => BACKUP_KINDS.has(s.kind));
  const kindCounts = {};
  for (const s of stores) kindCounts[s.kind] = (kindCounts[s.kind] || 0) + 1;

  const sumField = (list, f) => list.reduce((a, s) => a + (s[f] ?? 0), 0);
  const rollupBackup = numOrNull(input.rollup?.totalBackupBytes);
  const backupBytes = rollupBackup !== null ? rollupBackup : sumField(backupStores, "bytes");

  // Age buckets over backup-kind stores only. Boundaries documented above.
  const ageBuckets = { fresh7d: 0, week30d: 0, stale: 0, unknown: 0 };
  for (const s of backupStores) {
    if (s.ageDays === null) ageBuckets.unknown++;
    else if (s.ageDays <= 7) ageBuckets.fresh7d++;
    else if (s.ageDays <= 30) ageBuckets.week30d++;
    else ageBuckets.stale++;
  }

  // Size shares by kind over backup bytes.
  const byKind = new Map();
  for (const s of backupStores) {
    const cur = byKind.get(s.kind) || { kind: s.kind, bytes: 0 };
    cur.bytes += s.bytes ?? 0;
    byKind.set(s.kind, cur);
  }
  let sizeShares = [...byKind.values()].sort((a, b) => b.bytes - a.bytes || a.kind.localeCompare(b.kind));
  if (backupBytes > 0 && sizeShares.length) {
    let assigned = 0;
    sizeShares = sizeShares.map((s, i) => {
      let pct;
      if (i === sizeShares.length - 1) pct = Math.round((100 - assigned) * 10) / 10;
      else pct = Math.round((s.bytes / backupBytes) * 1000) / 10;
      assigned = Math.round((assigned + pct) * 10) / 10;
      return { kind: s.kind, bytes: s.bytes, pct };
    });
  } else {
    sizeShares = sizeShares.map((s) => ({ ...s, pct: 0 }));
  }

  const health = healthCheckJson && typeof healthCheckJson === "object" ? {
    verdict: typeof healthCheckJson.verdict === "string" ? healthCheckJson.verdict : null,
    findings: Array.isArray(healthCheckJson.findings) ? healthCheckJson.findings : [],
    checks: Array.isArray(healthCheckJson.health) ? healthCheckJson.health : [],
  } : null;

  const verdict = health?.verdict === "FAIL" || riskList.length > 0
    ? "FAIL"
    : backupStores.length === 0 || health?.verdict === "PASS-WITH-WARNINGS"
      ? "WARN"
      : "PASS";

  return {
    generatedAt,
    source,
    totals: {
      backupBytes,
      stateHomeBytes: stateHome ? stateHome.bytes : null,
      stores: stores.length,
      backupStores: backupStores.length,
      manifests: sumField(stores, "manifests"),
      blobs: sumField(stores, "blobs"),
      credentialBearingStores: stores.filter((s) => s.credentialBearing).length,
      kindCounts,
    },
    riskList,
    stores,
    ageBuckets,
    sizeShares,
    verdict,
    health,
  };
}

/** Synthetic demo snapshot resembling today's real home (state-home only; backups ABSENT). */
export function demoSnapshot(nowISO = new Date().toISOString()) {
  return {
    tool: "68-storehealth", version: 1, takenAt: nowISO, home: "~/.winkit",
    stores: [{
      kind: "state-home", path: "~/.winkit", bytes: 115526292, manifests: 1, blobs: 0,
      credentialBearing: true, encrypted: false, encryption: "plaintext-store",
      newestManifestAt: nowISO,
    }],
    rollup: { totalBackupBytes: 0, riskList: [] },
  };
}
