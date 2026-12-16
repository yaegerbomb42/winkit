#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const args = process.argv.slice(2);
  const cmd = args[0] || "help";
  const root = process.cwd();

  function run(c, cwd = root) {
    return execSync(c, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }

  if (cmd === "pack") {
    const ctx = JSON.parse(fs.readFileSync(args[1] || "-", "utf8"));
    // minimal: print bets
    console.log(JSON.stringify({ bets: 5 }, null, 2));
    process.exit(0);
  }

  if (cmd === "cleanup") {
    // remove worktrees dir
    const wt = path.join(root, ".winkit", "worktrees");
    if (fs.existsSync(wt)) fs.rmSync(wt, { recursive: true, force: true });
    console.log("cleaned");
    process.exit(0);
  }

  console.log("usage: tournament.mjs [pack|cleanup]");
}
