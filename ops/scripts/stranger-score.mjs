#!/usr/bin/env node
// Stranger-test scorecard: run the headless P0 stranger test (real daemon,
// pairing, run, library/replay; stubbed Ollama + agent CLI) and grade it
// honestly.
//
//   node ops/scripts/stranger-score.mjs [--json] [--out FILE] [--keep]
//                                       [--timeout-ms N]
//   node ops/scripts/stranger-score.mjs --from-json result.json [--json]
//
// The scorecard reports two verdicts:
//   wiring  PASS/FAIL/UNCERTAIN  what this headless test can actually prove
//   live    PASS/FAIL/UNCERTAIN  the real-stranger claim; UNCERTAIN whenever
//                               the model, VM or browser were stubbed
//
// Exit code follows the wiring verdict (0 PASS, 1 FAIL, 2 UNCERTAIN) so a
// green run is never claimed when nothing was measured.

import fs from "node:fs";
import path from "node:path";
import { buildStrangerScorecard, formatStrangerScorecard } from "./lib/scorecards.mjs";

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

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log("usage: node ops/scripts/stranger-score.mjs [--json] [--out FILE] [--keep] [--timeout-ms N]\n       node ops/scripts/stranger-score.mjs --from-json result.json [--json]");
    return;
  }

  let result;
  if (typeof opts["from-json"] === "string" && opts["from-json"]) {
    const file = opts["from-json"];
    try { result = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (e) { throw new Error(`cannot read stranger result ${file}: ${e.message}`); }
  } else {
    // Imported lazily: the scorecard rules stay usable (and testable) without
    // the heavyweight stranger harness in the module graph.
    const { runStrangerTest } = await import("../../server/winkit/scripts/stranger-test.mjs");
    const timeoutMs = Number(opts["timeout-ms"]);
    result = await runStrangerTest({
      keep: flag(opts, "keep"),
      ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    });
  }

  const card = buildStrangerScorecard(result);
  const markdown = formatStrangerScorecard(card);
  if (typeof opts.out === "string" && opts.out) {
    const file = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, flag(opts, "json") ? JSON.stringify(card, null, 2) + "\n" : markdown + "\n");
  }
  if (flag(opts, "json")) console.log(JSON.stringify(card, null, 2));
  else console.log(markdown);
  process.exitCode = EXIT[card.wiring] ?? EXIT.UNCERTAIN;
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`error: ${e?.message || e}`);
  process.exitCode = EXIT.FAIL;
});