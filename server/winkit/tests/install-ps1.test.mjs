// install.ps1 parity with the install.sh hardening (#443): the printed
// WSL2 curl command must never carry a cleartext/credentialed base URL,
// -Check must fail honestly when npm/node/WSL2 are missing and report git,
// and -Helper must not crash when winget leaves ollama off PATH.
//
// pwsh is not available on the CI/dev VM, so these tests are structural
// plus behavioral over the guard regexes extracted verbatim from
// install.ps1 (the regexes ARE the guard; PowerShell -match and JS RegExp
// agree on the constructs used). Windows execution itself is unproven here.
//
// Run with: node --test tests/install-ps1.test.mjs   (Node 22, no deps)

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PS1 = fs.readFileSync(path.resolve(HERE, "..", "scripts", "install.ps1"), "utf8");

// Extract a single-quoted PowerShell regex literal assigned to $name.
function psRegex(name) {
  const m = PS1.match(new RegExp(`\\$${name}\\s*=\\s*'([^']+)'`));
  assert.ok(m, `install.ps1 must define $${name} as a single-quoted regex`);
  return new RegExp(m[1]);
}

test("install.ps1 honors WINKIT_INSTALL_BASE_URL and validates it before printing any curl command", () => {
  assert.match(PS1, /\$env:WINKIT_INSTALL_BASE_URL/, "env override must be read");
  assert.match(PS1, /function Resolve-InstallUrl/);
  // Validation runs in the dispatch path before Helper/Check/Plan output.
  const validateAt = PS1.indexOf("$InstallUrl = Resolve-InstallUrl");
  assert.ok(validateAt > 0, "dispatch must resolve/validate the install URL");
  for (const marker of ["exit (Invoke-Helper", "exit (Invoke-Check", "Write-Plan -State"]) {
    assert.ok(PS1.indexOf(marker) > validateAt, `validation must precede ${marker}`);
  }
  // A refused base exits nonzero instead of printing the command.
  assert.match(PS1, /if \(\$null -eq \$InstallUrl\) \{ exit 1 \}/);
});

test("base URL guard: https only, http loopback-only with exact host boundary, no credentials", () => {
  const credentials = psRegex("CredentialedUrlPattern");
  const https = psRegex("HttpsUrlPattern");
  const loopback = psRegex("LoopbackHttpPattern");
  const allowed = (url) =>
    !/\s/.test(url) && !credentials.test(url) && (https.test(url) || loopback.test(url));

  for (const ok of [
    "https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts",
    "https://mirror.example.com/winkit/scripts",
    "http://127.0.0.1:8080/scripts",
    "http://localhost/scripts",
    "http://[::1]:9000/scripts",
  ]) {
    assert.ok(allowed(ok), `should allow ${ok}`);
  }
  for (const bad of [
    "http://mirror.example.com/scripts", // cleartext non-loopback
    "http://localhost.evil.example/scripts", // host-boundary escape
    "http://127.0.0.1.evil.example/scripts",
    "http://[::1].evil.example/scripts",
    "https://user:secret@mirror.example.com/scripts", // embedded credentials
    "http://user@localhost/scripts",
    "ftp://mirror.example.com/scripts",
    "https://mirror.example.com/scri pts", // whitespace
    "//mirror.example.com/scripts", // scheme-relative
  ]) {
    assert.ok(!allowed(bad), `should refuse ${bad}`);
  }
});

test("base URL charset refuses shell metacharacters (URL is printed inside a bash -lc command)", () => {
  const charset = psRegex("SafeUrlPattern");
  assert.ok(charset.test("https://mirror.example.com/a-b_c.d~e/scripts?x=1&y=2".replace("&", "%26")));
  for (const bad of [
    'https://mirror.example.com/$(id)',
    'https://mirror.example.com/`id`',
    'https://mirror.example.com/";id;"',
    "https://mirror.example.com/';id",
    "https://mirror.example.com/a|bash",
    "https://mirror.example.com/a;id",
  ]) {
    assert.ok(!charset.test(bad), `should refuse ${bad}`);
  }
});

test("mirror base is forwarded into WSL so install.sh fetches modules from the same mirror", () => {
  // Without this, a mirror only serves install.sh and the piped installer
  // silently falls back to the upstream default for every module.
  assert.match(PS1, /WINKIT_INSTALL_BASE_URL=\{0\}/);
});

test("-Check reports npm and git, and fails honestly when npm or WSL2 is missing", () => {
  assert.match(PS1, /Write-Row -Label 'npm'/);
  assert.match(PS1, /Write-Row -Label 'git'/);
  assert.match(PS1, /Get-ToolState -Name 'npm'/);
  assert.match(PS1, /Get-ToolState -Name 'git'/);
  // npm missing joins node in the hard-failure condition (installer runs npm ci).
  assert.match(PS1, /\$hasHardFailure = \$true/);
  const checkBody = PS1.slice(PS1.indexOf("function Invoke-Check"), PS1.indexOf("# --- P0 helper"));
  assert.match(checkBody, /Npm\.Found/, "-Check must consider npm state");
  assert.match(checkBody, /Wsl\.Found/, "-Check must consider WSL state");
  assert.match(
    checkBody,
    /if \(-not \$State\.Wsl\.Found\) \{\s*\$hasHardFailure = \$true/,
    "missing WSL2 (the only daemon path on Windows) must fail -Check, not exit 0",
  );
});

test("node found but version unreadable is reported honestly, not as too old", () => {
  assert.match(PS1, /version could not be read/);
});

test("-Helper refreshes PATH after winget install and fails honestly if ollama is still missing", () => {
  const helperBody = PS1.slice(PS1.indexOf("function Invoke-Helper"));
  const wingetAt = helperBody.indexOf("winget install");
  const refreshAt = helperBody.indexOf("GetEnvironmentVariable('Path'");
  const pullAt = helperBody.indexOf("ollama pull $model");
  assert.ok(wingetAt > 0 && refreshAt > wingetAt, "PATH refresh must follow winget install");
  assert.ok(pullAt > refreshAt, "PATH refresh must precede ollama pull");
  assert.match(helperBody, /open a new terminal and re-run -Helper/);
});

test("install.ps1 still has no dynamic execution or self-elevation", () => {
  assert.doesNotMatch(PS1, /Invoke-Expression|\biex\b/);
  assert.doesNotMatch(PS1, /Start-Process[^\n]*-Verb\s+['"]?RunAs/i);
});
