#!/usr/bin/env node
/* Operator catalog pipeline: refresh assets/providers-catalog.json from
   models.dev (MIT) through the same validation + canary the browser picker
   uses (assets/catalog-pipeline.js). Nothing is written unless the payload
   validates AND passes canary vs the current bundled last-good snapshot.
   Rollback: git revert the refresh commit, or re-run with
   --from <prior-snapshot.json> --write (validated the same way).
   Usage:
     node ops/scripts/catalog-refresh.mjs [--check] [--report <file.md>]
     node ops/scripts/catalog-refresh.mjs --write [--report <file.md>]
     node ops/scripts/catalog-refresh.mjs --from <api.json|snapshot.json> --write
     node ops/scripts/catalog-refresh.mjs --write --accept-host-changes
       (explicit operator accept after diff review: the ONLY way an API-host
       change moves the bundled baseline; waives no other canary)
   Exit: 0 ok/no-change, 1 fetch-or-schema failure, 2 canary rejection. */
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pipe = require("../../assets/catalog-pipeline.js");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const snapshotPath = join(root, "assets", "providers-catalog.json");
const args = process.argv.slice(2);
const write = args.includes("--write");
const forceRollback = args.includes("--force-rollback"); // operator rollback: bypass canary only, schema still enforced
const acceptHostChanges = args.includes("--accept-host-changes"); // explicit accept: host changes only
const fromIdx = args.indexOf("--from");
const reportIdx = args.indexOf("--report");
const fromFile = fromIdx >= 0 ? args[fromIdx + 1] : null;
const reportFile = reportIdx >= 0 ? args[reportIdx + 1] : null;
const MAX_BYTES = 16 * 1024 * 1024;

async function loadPayload() {
  if (fromFile) return JSON.parse(readFileSync(fromFile, "utf8"));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch("https://models.dev/api.json", { signal: ctl.signal });
    if (!r.ok) throw new Error("models.dev HTTP " + r.status);
    const text = await r.text();
    if (text.length > MAX_BYTES) throw new Error("models.dev payload exceeds " + MAX_BYTES + " bytes");
    return JSON.parse(text);
  } finally { clearTimeout(timer); }
}

function report(lines) {
  const text = lines.join("\n") + "\n";
  process.stdout.write(text);
  if (reportFile) writeFileSync(reportFile, text);
}

const bundledJson = JSON.parse(readFileSync(snapshotPath, "utf8"));
const bundled = pipe.validateSnapshot(bundledJson);
const bundledFreshness = pipe.catalogFreshness(bundledJson.fetched);
if (!bundled.ok) {
  report(["# Catalog refresh: bundled snapshot itself is invalid", ...bundled.errors.map((e) => "- " + e)]);
  process.exit(1);
}

let payload;
try { payload = await loadPayload(); }
catch (e) { report(["# Catalog refresh failed: " + String(e.message || e)]); process.exit(1); }

// Accept either raw models.dev api.json or a prior bundled snapshot (rollback).
const live = payload && Array.isArray(payload.providers)
  ? pipe.validateSnapshot(payload)
  : pipe.validateModelsDev(payload);
if (!live.ok) {
  report(["# Catalog refresh rejected: schema validation failed", ...live.errors.slice(0, 50).map((e) => "- " + e)]);
  process.exit(1);
}

const gate = pipe.canary(bundled.providers, live.providers, { acceptApiHostChanges: acceptHostChanges });
const d = gate.diff;
const lines = [
  "# Catalog refresh diff (models.dev, MIT)",
  "",
  "- Providers: " + d.providersBefore + " -> " + d.providersAfter +
    " (+" + d.providersAdded.length + " / -" + d.providersRemoved.length + ")",
  "- Models: " + d.modelsBefore + " -> " + d.modelsAfter +
    " (+" + d.modelsAdded + " / -" + d.modelsRemoved + ", " + d.priceChanges + " price changes)",
  "- Bundled snapshot freshness: " + bundledFreshness.state +
    (bundledFreshness.ageDays != null ? " (" + bundledFreshness.ageDays + "d old, fetched " + bundledJson.fetched + ")" : "") +
    (bundledFreshness.state === "expired" || bundledFreshness.state === "stale"
      ? " — ALERT: scheduled refresh missed cycles; this refresh must land or be investigated" : ""),
  "- Price flips: " + d.paidToFree + " paid->free, " + d.freeToPaid + " free->paid; context collapses: " + d.contextCollapses,
  "- Doc host changes: " + d.docHostChanges.length +
    (d.docHostChanges.length ? " — " + d.docHostChanges.map((c) => c.id + " " + c.from + " -> " + c.to).join("; ") : ""),
  "- API host changes: " + d.apiHostChanges.length +
    (d.apiHostChanges.length ? " — " + d.apiHostChanges.map((c) => c.id + " " + c.from + " -> " + c.to).join("; ") : ""),
  "- Env-name owner changes: " + d.envOwnerChanges.length +
    (d.envOwnerChanges.length ? " — " + d.envOwnerChanges.map((c) => c.env + " [" + c.from.join(",") + "] -> [" + c.to.join(",") + "]").join("; ") : ""),
  ...(d.providersAdded.length ? ["- Added: " + d.providersAdded.join(", ")] : []),
  ...(d.providersRemoved.length ? ["- Removed: " + d.providersRemoved.join(", ")] : []),
  ...(live.warnings.length ? ["- Warnings: " + live.warnings.join("; ")] : []),
];
if (!gate.ok && !forceRollback) {
  lines.push("", "**Canary REJECTED — bundled last-good kept.**", ...gate.reasons.map((r) => "- " + r),
    "API-host changes move the baseline only on explicit accept: review the diff above, then re-run with --accept-host-changes. Operator rollback of a bad snapshot: re-run with --from <prior> --write --force-rollback.");
  report(lines);
  process.exit(2);
}
lines.push("", gate.ok
  ? "Canary passed." + (acceptHostChanges && d.apiHostChanges.length ? " API-host changes explicitly accepted by operator (--accept-host-changes)." : "")
  : "**Canary bypassed via --force-rollback (operator rollback).** " + gate.reasons.join("; "));
const unchanged = d.providersAdded.length === 0 && d.providersRemoved.length === 0 &&
  d.modelsAdded === 0 && d.modelsRemoved === 0 && d.priceChanges === 0 &&
  d.apiHostChanges.length === 0 && d.apiPathChanges.length === 0 && d.fieldChanges === 0 &&
  d.envOwnerChanges.length === 0;
if (!write) {
  lines.push(unchanged ? "No changes. (dry run; pass --write to update the snapshot)" : "Changes available. (dry run; pass --write to update the snapshot)");
  report(lines);
  process.exit(0);
}
if (unchanged) { lines.push("No changes; snapshot untouched."); report(lines); process.exit(0); }
const snapshot = {
  source: "models.dev (MIT)",
  fetched: new Date().toISOString().slice(0, 10),
  providers: live.providers,
};
const tmp = snapshotPath + ".tmp-" + process.pid;
writeFileSync(tmp, JSON.stringify(snapshot));
renameSync(tmp, snapshotPath); // atomic: readers never see a torn snapshot
lines.push("Snapshot written atomically to assets/providers-catalog.json (" + live.stats.providers + " providers, " + live.stats.models + " models).");
report(lines);
