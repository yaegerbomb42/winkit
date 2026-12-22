#!/usr/bin/env node
/* Step 98 — THIRD_PARTY_NOTICES generator + license-policy gate.
   --write  regenerate THIRD_PARTY_NOTICES.md from both lockfiles
   --check  (default) fail on policy violations or a stale notices file */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  REVIEWED_EXCEPTIONS, collectPackages, evaluatePolicy, mergePackages, renderNotices,
} from "./lib/oss-attribution.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const packages = mergePackages(["apps", "server"].map((tree) =>
  collectPackages(JSON.parse(readFileSync(join(root, tree, "winkit", "package-lock.json"), "utf8")), tree)));
const rendered = renderNotices(packages);
const noticesPath = join(root, "THIRD_PARTY_NOTICES.md");

if (process.argv.includes("--write")) {
  writeFileSync(noticesPath, rendered);
  console.log(`oss-attribution: wrote THIRD_PARTY_NOTICES.md (${packages.length} packages)`);
}

const result = evaluatePolicy(packages, REVIEWED_EXCEPTIONS);
console.log(
  `oss-attribution: ${packages.length} packages allow ${result.counts.allow} ` +
  `review ${result.counts.review} (recorded ${result.reviewed.length}) ` +
  `deny ${result.counts.deny} unknown ${result.counts.unknown} ` +
  `violations ${result.violations.length}`);
for (const v of result.violations) {
  console.error(`  VIOLATION ${v.name}@${v.version} ${v.license} -> ${v.verdict}`);
}

let stale = false;
try {
  stale = readFileSync(noticesPath, "utf8") !== rendered;
} catch {
  stale = true;
}
if (stale && !process.argv.includes("--write")) {
  console.error("  STALE THIRD_PARTY_NOTICES.md: run node ops/scripts/oss-notices.mjs --write");
}
process.exit(result.ok && !stale ? 0 : 1);
