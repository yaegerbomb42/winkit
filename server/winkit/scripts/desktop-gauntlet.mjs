#!/usr/bin/env node
/**
 * Desktop gauntlet CLI — deterministic fixture benchmark.
 *
 *   npm run gauntlet:desktop [-- --json]
 *
 * Runs the reference policies against the mock fixture desktop and prints
 * the report. Scores are predetermined fixture results, NOT measured model
 * competence; a real-model adapter onto shared/computer-scene SceneV1 +
 * DesktopBroker is required before any competence claim.
 */
import { runDesktopGauntlet, reportToJson, reportToMarkdown } from "../src/lib/desktopGauntlet.ts";

const report = await runDesktopGauntlet({ generatedAt: new Date().toISOString() });
console.log(process.argv.includes("--json") ? reportToJson(report) : reportToMarkdown(report));
process.exit(report.gates.pass ? 0 : 1);
