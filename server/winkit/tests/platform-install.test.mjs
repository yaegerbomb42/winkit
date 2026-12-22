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

/* ── first-run install.sh honesty/integrity ─────────────────────────────── */

// macOS ships bash 3.2, where expanding an empty array under `set -u`
// ("${arr[@]}") is an unbound-variable error (fixed in bash 4.4). The
// documented one-command helper install passes --helper with no extra
// flags, so helper_args is empty at both expansion sites. CI bash is 5.x
// and cannot reproduce the crash, so guard the expansion form statically
// and prove the forwarding behaviour below.
test("install.sh guards empty helper_args expansion for macOS bash 3.2 + set -u", () => {
  const text = read(FILES.shell);
  assert.match(text, /^set -euo pipefail$/m);
  const unguarded = text.match(/"\$\{helper_args\[@\]\}"/g) || [];
  const guarded = text.match(/\$\{helper_args\[@\]\+"\$\{helper_args\[@\]\}"\}/g) || [];
  assert.equal(
    unguarded.length,
    guarded.length,
    "every helper_args expansion must use the ${helper_args[@]+\"${helper_args[@]\"} guard",
  );
  assert.ok(guarded.length >= 2, "both helper forwarding sites must be guarded");
});

function stubCheckout(dir) {
  const scripts = path.join(dir, "scripts");
  fs.mkdirSync(path.join(scripts, "lib"), { recursive: true });
  fs.mkdirSync(path.join(dir, "shared"), { recursive: true });
  fs.copyFileSync(FILES.shell, path.join(scripts, "install.sh"));
  for (const f of ["install.mjs", "local-service.mjs", "lib/install-config.mjs", "lib/helper.mjs", "lib/atomic-write.mjs", "lib/timing.mjs", "lib/service-unit.mjs"]) {
    fs.writeFileSync(path.join(scripts, f), "");
  }
  for (const f of ["hardware.mjs", "ollama-catalog.mjs"]) {
    fs.writeFileSync(path.join(dir, "shared", f), "");
  }
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(path.join(dir, "public", "winkit.mjs"), "");
  fs.writeFileSync(
    path.join(scripts, "helper.mjs"),
    'console.log("HELPER-ARGV " + JSON.stringify(process.argv.slice(2)));\n',
  );
  return path.join(scripts, "install.sh");
}

test("install.sh --helper with no extra flags forwards zero args (checkout)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-helper-argv-"));
  try {
    const script = stubCheckout(dir);
    const bare = spawnSync("bash", [script, "--helper"], { encoding: "utf8", env: CHECK_ENV });
    assert.equal(bare.status, 0, bare.stderr);
    assert.match(bare.stdout, /HELPER-ARGV \[\]/);
    const withArgs = spawnSync("bash", [script, "--helper", "--model", "a b", "--no-vm"], {
      encoding: "utf8",
      env: CHECK_ENV,
    });
    assert.equal(withArgs.status, 0, withArgs.stderr);
    assert.match(withArgs.stdout, /HELPER-ARGV \["--model","a b","--no-vm"\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Piped install downloads code and executes it: the base URL must not be
// cleartext (or a non-http scheme) just because an env var says so.
// Loopback http stays allowed for a local dev mirror.
function pipedInstall({ base, extraArgs = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-piped-base-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const marker = path.join(dir, "curl-called");
  const stub = [
    "#!/bin/sh",
    `echo called >> ${JSON.stringify(marker)}`,
    'url=""; out=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done',
    'case "$url" in *//scripts/*|*//shared/*) echo "double slash in $url" >&2; exit 22;; esac',
    'case "$url" in */helper.mjs) printf \'console.log("HELPER-ARGV " + JSON.stringify(process.argv.slice(2)));\\n\' > "$out";;',
    '  *) printf \'console.log("INSTALLER-RAN");\\n\' > "$out";; esac',
    "",
  ].join("\n");
  fs.writeFileSync(path.join(bin, "curl"), stub, { mode: 0o755 });
  const result = spawnSync("bash", ["-s", "--", ...extraArgs], {
    cwd: dir,
    encoding: "utf8",
    input: read(FILES.shell),
    env: {
      ...CHECK_ENV,
      PATH: bin + path.delimiter + CHECK_ENV.PATH,
      WINKIT_INSTALL_BASE_URL: base,
    },
  });
  const curlCalled = fs.existsSync(marker);
  fs.rmSync(dir, { recursive: true, force: true });
  return { result, curlCalled };
}

test("piped install.sh refuses a cleartext or non-http download base before fetching", () => {
  for (const base of ["http://example.com/scripts", "file:///tmp/scripts", "ftp://example.com/scripts"]) {
    const { result, curlCalled } = pipedInstall({ base });
    assert.notEqual(result.status, 0, `${base} must be refused`);
    assert.match(result.stderr, /https/i, `${base} refusal must name https`);
    assert.equal(curlCalled, false, `${base}: nothing may be downloaded`);
    assert.doesNotMatch(result.stdout, /INSTALLER-RAN/);
  }
});

test("piped install.sh accepts https (trailing slash ok) and loopback http bases", () => {
  for (const base of ["https://example.com/scripts/", "http://127.0.0.1:8123/scripts", "http://localhost:8123/scripts"]) {
    const { result, curlCalled } = pipedInstall({ base, extraArgs: ["--helper"] });
    assert.equal(result.status, 0, `${base}:\n${result.stdout}\n${result.stderr}`);
    assert.equal(curlCalled, true);
    assert.match(result.stdout, /HELPER-ARGV \[\]/, `${base}: bare --helper forwards zero args piped too`);
  }
});

// --check is the read-only promise a stranger runs first: if a tool the
// install itself needs is missing, the check must say so and fail, not
// print "next steps" toward an install that cannot work.
test("install.sh --check fails honestly when npm is missing, and reports git", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-check-npm-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\necho v22.11.0\n", { mode: 0o755 });
    for (const tool of ["uname"]) {
      const src = ["/usr/bin", "/bin"].map((d) => path.join(d, tool)).find((p) => fs.existsSync(p));
      assert.ok(src, `${tool} needed for the check harness`);
      fs.symlinkSync(src, path.join(bin, tool));
    }
    const result = spawnSync("/bin/bash", [FILES.shell, "--check"], {
      encoding: "utf8",
      env: { PATH: bin, HOME: dir },
      timeout: 30_000,
    });
    assert.notEqual(result.status, 0, `--check must fail without npm:\n${result.stdout}`);
    assert.match(result.stdout + result.stderr, /npm/i);
    assert.match(result.stdout, /^\s*git\s/m, "--check must report git (the one-command install clones with it)");
    assert.doesNotMatch(result.stdout, /Next steps/, "no install next-steps when a required tool is missing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
