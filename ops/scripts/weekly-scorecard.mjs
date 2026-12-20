#!/usr/bin/env node
// Weekly strategist scorecard generator.
//
//   node ops/scripts/weekly-scorecard.mjs --input metrics.json
//       [--previous last-week.json] [--targets targets.json]
//       [--week 2026-W51] [--json] [--out FILE]
//   node ops/scripts/weekly-scorecard.mjs --template
//
// Input is either { week?, metrics?, previous?, targets? } or a flat
// { metricName: value } object (treated as metrics).
// Verdict: PASS only when every scorecard metric is measured and none is
// worsening or below target; UNCERTAIN when any metric is missing; FAIL when
// a measured metric moves the wrong way or misses its target.
//
// Exit codes: 0 PASS, 1 FAIL, 2 UNCERTAIN.

import fs from "node:fs";
import path from "node:path";
import { buildWeeklyScorecard, formatWeeklyScorecard } from "./lib/scorecards.mjs";
import { SCORECARD_METRICS } from "../../server/winkit/daemon/runs/intelligence/strategy-core.mjs";

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { opts._.push(arg); continue; }
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq >= 0) { opts[body.slice(0, eq)] = body.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next == null || next.startsWith("--")) { opts[body] = true; continue; }
    opts[body] = next;
    i++;
  }
  return opts;
}

const flag = (opts, name) => opts[name] === true || opts[name] === "true";
const EXIT = { PASS: 0, FAIL: 1, UNCERTAIN: 2 };

function readJson(file, what) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { throw new Error(`cannot read ${what} ${file}: ${e.message}`); }
}

function template() {
  return {
    week: "YYYY-Www",
    _directions: Object.fromEntries(SCORECARD_METRICS.map(([metric, direction]) => [metric, direction === "up" ? "higher is better" : "lower is better"])),
    metrics: Object.fromEntries(SCORECARD_METRICS.map(([metric]) => [metric, null])),
    targets: Object.fromEntries(SCORECARD_METRICS.map(([metric]) => [metric, null])),
  };
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log("usage: node ops/scripts/weekly-scorecard.mjs --input metrics.json [--previous prev.json] [--targets targets.json] [--week STR] [--json] [--out FILE]\n       node ops/scripts/weekly-scorecard.mjs --template");
    return;
  }
  if (flag(opts, "template")) {
    console.log(JSON.stringify(template(), null, 2));
    return;
  }
  if (typeof opts.input !== "string" || !opts.input) throw new Error("--input FILE is required (or use --template)");

  const raw = readJson(opts.input, "scorecard input");
  const isWrapped = raw && typeof raw === "object" && (raw.metrics || raw.previous || raw.targets);
  const input = {
    week: (typeof opts.week === "string" ? opts.week : null) ?? (isWrapped ? raw.week ?? null : null),
    metrics: isWrapped ? raw.metrics ?? {} : raw,
    previous: typeof opts.previous === "string" ? readJson(opts.previous, "previous week") : (isWrapped ? raw.previous ?? {} : {}),
    targets: typeof opts.targets === "string" ? readJson(opts.targets, "targets") : (isWrapped ? raw.targets ?? {} : {}),
  };

  const card = buildWeeklyScorecard(input);
  const markdown = formatWeeklyScorecard(card);
  if (typeof opts.out === "string" && opts.out) {
    const file = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, flag(opts, "json") ? JSON.stringify(card, null, 2) + "\n" : markdown + "\n");
  }
  if (flag(opts, "json")) console.log(JSON.stringify(card, null, 2));
  else console.log(markdown);
  process.exitCode = EXIT[card.verdict] ?? EXIT.UNCERTAIN;
}

try { main(process.argv.slice(2)); }
catch (e) {
  console.error(`error: ${e?.message || e}`);
  process.exitCode = EXIT.FAIL;
}
