// Cross-platform installer checks: shell syntax, a deterministic read-only
// check run, PowerShell structure, the platform guide and forbidden terms.
//
// Run with: node --test tests/platform-install.test.mjs   (Node 22, no deps)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WINKIT_ROOT = path.resolve(HERE, "..");

const FILES = {
  shell: path.join(WINKIT_ROOT, "scripts", "install.sh"),
  powershell: path.join(WINKIT_ROOT, "scripts", "install.ps1"),
  platforms: path.join(WINKIT_ROOT, "docs", "PLATFORMS.md"),
  self: fileURLToPath(import.meta.url),
};

const read = (file) => fs.readFileSync(file, "utf8");

// `node` is guaranteed for the check run even when the surrounding PATH is
// minimal: the test process itself is running on Node.
const nodeDir = path.dirname(process.execPath);
const CHECK_ENV = {
  ...process.env,
  PATH: [nodeDir, process.env.PATH].filter(Boolean).join(path.delimiter),
};

test("install.sh passes bash -n", () => {
  const result = spawnSync("bash", ["-n", FILES.shell], { encoding: "utf8" });
  assert.equal(result.status, 0, `bash -n failed:\n${result.stderr}`);
});

test("install.sh --help documents --check and --dry-run", () => {
  const result = spawnSync("bash", [FILES.shell, "--help"], { encoding: "utf8", env: CHECK_ENV });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--check/);
  assert.match(result.stdout, /--dry-run/);
  assert.match(result.stdout, /macOS/);
  assert.match(result.stdout, /Linux/);
});

test("install.sh --dry-run --check succeeds without Docker and changes nothing", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-check-"));
  try {
    const result = spawnSync("bash", [FILES.shell, "--dry-run", "--check"], {
      encoding: "utf8",
      env: { ...CHECK_ENV, HOME: home, WINKIT_PREFIX: path.join(home, ".winkit") },
      timeout: 30_000,
    });
    assert.equal(
      result.status,
      0,
      `expected exit 0\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
    assert.match(result.stdout, /Winkit platform check/i);
    assert.match(result.stdout, /dry run/i);
    assert.match(result.stdout, /\bnode\b/i);
    assert.match(result.stdout, /\bdocker\b/i);
    assert.match(result.stdout, /winkit status/);
    assert.match(result.stdout, /winkit doctor/);
    assert.doesNotMatch(result.stdout, /\bsudo\b/);
    assert.deepEqual(fs.readdirSync(home), [], "check mode must not write anything");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("install.ps1 declares DryRun, Check, Help and Helper with safe defaults", () => {
  const text = read(FILES.powershell);

  assert.match(text, /\[CmdletBinding\(\)\]/);
  assert.match(text, /param\s*\(/);
  assert.match(text, /\$ErrorActionPreference\s*=\s*'Stop'/);

  const paramBlock = text.match(/param\s*\(([\s\S]*?)\n\)/);
  assert.ok(paramBlock, "install.ps1 must have a param block");
  const switches = [...paramBlock[1].matchAll(/\[switch\]\$(\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(switches, ["Check", "DryRun", "Help", "Helper"]);

  assert.match(text, /WSL2/i);
  assert.match(text, /Docker Desktop/i);
  assert.match(text, /Node/i);
  assert.match(text, /-Check/);
  assert.match(text, /-DryRun/);
  assert.match(text, /-Help/);

  // No self-elevation and no dynamic code execution.
  assert.doesNotMatch(text, /Invoke-Expression|\biex\b/);
  assert.doesNotMatch(text, /Start-Process[^\n]*-Verb\s+['"]?RunAs/i);
});

test("PLATFORMS.md covers macOS, Windows, Linux, iPhone and Android", () => {
  const text = read(FILES.platforms);

  for (const platform of ["macOS", "Windows", "Linux", "iPhone", "Android"]) {
    assert.match(text, new RegExp(`^## .*${platform}`, "m"), `missing section for ${platform}`);
  }

  assert.match(text, /WSL2/);
  assert.match(text, /Docker Desktop/);
  assert.match(text, /Add to Home Screen/i);
  assert.match(text, /Install app/i);
  assert.match(text, /PWA/);
  assert.match(text, /install\.sh/);
  assert.match(text, /install\.ps1/);
  assert.match(text, /winkit status/);
  assert.match(text, /computer-use VM/i);
  assert.match(text, /static host/i);
});

test("no forbidden terms appear in the install files", () => {
  // Built at runtime so this test file never contains a literal match.
  const forbidden = ["swarm" + "connect", "swarm" + "agents"];
  for (const file of Object.values(FILES)) {
    const lower = read(file).toLowerCase();
    for (const term of forbidden) {
      assert.ok(
        !lower.includes(term),
        `${path.basename(file)} contains a forbidden term`,
      );
    }
  }
});
