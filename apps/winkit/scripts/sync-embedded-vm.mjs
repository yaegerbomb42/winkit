#!/usr/bin/env node
// Regenerates EMBEDDED_VM_FILES in public/winkit.mjs from the real sources in vm/.
//
// The daemon prefers vm/<name> when the checkout ships it, but the embedded copies are the
// fallback used from a packaged install (npm package, single-file download). They drift
// silently unless they are regenerated, so this script rewrites the literal from disk and
// `npm test` asserts the two stay identical.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAEMON = path.join(ROOT, "public", "winkit.mjs");
const VM_DIR = path.join(ROOT, "vm");
const MARKER = "export const EMBEDDED_VM_FILES = ";

const VM_FILES = [
  "winkit_daemon.py",
  "computer-mcp.cjs",
  "browser-mcp.cjs",
  "plugins-mcp.cjs",
  "contexts-mcp.cjs",
  "library-mcp.cjs",
  "models-mcp.cjs",
  "pretool-hook.cjs",
];

export function buildEmbeddedMap(vmDir = VM_DIR) {
  const out = {};
  for (const name of VM_FILES) out[name] = fs.readFileSync(path.join(vmDir, name), "utf8");
  return out;
}

if (IS_MAIN) {
  const source = fs.readFileSync(DAEMON, "utf8");
  const lines = source.split("\n");
  const idx = lines.findIndex((l) => l.startsWith(MARKER));
  if (idx === -1) {
    console.error("EMBEDDED_VM_FILES literal not found in " + DAEMON);
    process.exit(1);
  }

  const map = buildEmbeddedMap();
  lines[idx] = MARKER + JSON.stringify(map) + ";";
  fs.writeFileSync(DAEMON, lines.join("\n"));

  const total = Object.values(map).reduce((n, s) => n + s.length, 0);
  console.log("synced " + Object.keys(map).length + " embedded VM files (" + total + " chars) into public/winkit.mjs");

}