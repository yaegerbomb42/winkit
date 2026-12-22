#!/usr/bin/env node
/**
 * Step 54 — provider adapter conformance scorecard (offline, no keys).
 * Reads the bundled models.dev catalog snapshot and prints exact
 * adapter-coverage tiers + metadata gaps. `--json` for machine output,
 * `--from <path>` to score a different catalog snapshot.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  adapterScorecard,
  formatScorecardMarkdown,
} from "../../server/winkit/shared/adapter-conformance.mjs";

const args = process.argv.slice(2);
const fromIdx = args.indexOf("--from");
const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = fromIdx >= 0
  ? path.resolve(args[fromIdx + 1])
  : path.resolve(here, "../../assets/providers-catalog.json");

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const card = adapterScorecard(catalog);
console.log(args.includes("--json") ? JSON.stringify(card, null, 2) : formatScorecardMarkdown(card));
