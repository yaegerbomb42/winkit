#!/usr/bin/env node
/**
 * Runner for the fixture-only worker e2e task suites (tests/task-suites.test.mjs).
 * Spawns the node test runner with the TS loader registration the suites need
 * (they import src/lib/playbooks.ts), inheriting stdio and propagating the
 * exit code. Fixtures only — no network, no real provider keys.
 */
import { spawn } from "node:child_process";

const child = spawn(
  process.execPath,
  ["--import", "./tests/register-ts-loader.mjs", "--test", "tests/task-suites.test.mjs"],
  { stdio: "inherit" },
);
child.on("error", (e) => { console.error(e); process.exit(1); });
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
