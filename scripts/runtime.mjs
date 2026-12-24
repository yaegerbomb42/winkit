#!/usr/bin/env node
// Winkit runtime CLI: status pill payload, snapshot, resume.
//   node scripts/runtime.mjs status [--json]
//   node scripts/runtime.mjs snapshot [--workspace default]
//   node scripts/runtime.mjs resume
// Logic lives in scripts/lib/runtime.mjs (injectable seams, unit-tested).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRuntimeCli } from "./lib/runtime.mjs";

async function main() {
  try {
    const r = await runRuntimeCli(process.argv.slice(2));
    process.exitCode = r.code ?? 0;
  } catch (e) {
    console.error(`runtime: ${String(e?.message || e)}`);
    process.exitCode = 2;
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}
if (invokedDirectly()) await main();
