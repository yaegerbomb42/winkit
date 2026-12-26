#!/usr/bin/env node
// Mirror the pure core-loop modules from the daemon (source of truth) into the
// static site. `--check` fails when the copies drift.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Browser copies are .js: not every static host maps .mjs to a JavaScript type.
export const FILES = {
  "preflight.js": "server/winkit/daemon/loop/preflight.mjs",
  "rails.js": "server/winkit/daemon/loop/rails.mjs",
  "harness.js": "server/winkit/daemon/loop/harness.mjs",
  "receipt.js": "server/winkit/daemon/loop/receipt.mjs",
  "result-budget.js": "server/winkit/daemon/tools/result-budget.mjs",
};
export const mirrored = (name) =>
  fs.readFileSync(path.join(root, FILES[name]), "utf8")
    .replace("../tools/result-budget.mjs", "./result-budget.js")
    .replace(/(from "\.\/[\w-]+)\.mjs"/g, '$1.js"');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  let drift = 0;
  for (const name of Object.keys(FILES)) {
    const target = path.join(root, "assets/loop", name);
    const want = mirrored(name);
    if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === want) continue;
    if (check) { console.error("drift: assets/loop/" + name); drift++; } else fs.writeFileSync(target, want);
  }
  process.exit(drift ? 1 : 0);
}
