// Unit tests for scripts/vaultaudit.mjs pure helpers (boot probes are CLI-only, --probe).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { classifyFallback, modeCheck, classifyVaultKeyFormat, fingerprintFile, scrubOutput } from "../scripts/vaultaudit.mjs";

test("classifyFallback: vault key is env-or-file-generate-on-write, fail-at-use", () => {
  const c = classifyFallback("WINKIT_VAULT_KEY");
  assert.equal(c.kind, "env-or-file-generate-on-write");
  assert.match(c.chain.join(" "), /vault\.key/);
  assert.match(c.failMode, /fail-at-use/);
});

test("classifyFallback: auth secret regenerates silently, webhook token has no fallback", () => {
  assert.equal(classifyFallback("WINKIT_AUTH_SECRET").kind, "env-or-file-generate-on-web-import");
  assert.match(classifyFallback("WINKIT_AUTH_SECRET").failMode, /silent-regenerate/);
  assert.equal(classifyFallback("WINKIT_WEBHOOK_TOKEN").kind, "env-only-no-fallback");
  assert.equal(classifyFallback("SLACK_BOT_TOKEN").kind, "env-or-vault");
  assert.equal(classifyFallback("WINKIT_NOT_A_VAR").kind, "unknown");
});

test("modeCheck: 0600 passes, group/world bits fail", () => {
  assert.equal(modeCheck(0o100600).ok, true);
  assert.equal(modeCheck(0o100600).status, "PASS");
  assert.equal(modeCheck(0o100644).ok, false);
  assert.equal(modeCheck(0o100640).status, "FAIL");
  assert.equal(modeCheck(0o100604).ok, false);
});

test("classifyVaultKeyFormat: hex64 / base64-32 / invalid (values not echoed)", () => {
  assert.equal(classifyVaultKeyFormat("ab".repeat(32)), "hex64");
  assert.equal(classifyVaultKeyFormat(Buffer.alloc(32, 7).toString("base64")), "base64-32");
  assert.equal(classifyVaultKeyFormat("too-short"), "invalid");
  assert.equal(classifyVaultKeyFormat(""), "invalid");
});

test("fingerprintFile: exists/size/mode/hash only, stable across reads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vaultaudit-test-"));
  try {
    const f = path.join(dir, "vault.key");
    const content = Buffer.alloc(32, 9);
    fs.writeFileSync(f, content, { mode: 0o600 });
    const a = fingerprintFile(f);
    const b = fingerprintFile(f);
    assert.equal(a.exists, true);
    assert.equal(a.size, 32);
    assert.equal(a.mode, 0o600);
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.sha256, crypto.createHash("sha256").update(content).digest("hex"));
    assert.equal(fingerprintFile(path.join(dir, "missing")).exists, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scrubOutput: redacts pairing codes and fake values", () => {
  const out = scrubOutput("link http://127.0.0.1:7777/#pair=SUPERSECRETCODE123 and FAKEVALUE999", ["FAKEVALUE999"]);
  assert.ok(!out.includes("SUPERSECRETCODE123"));
  assert.ok(!out.includes("FAKEVALUE999"));
  assert.match(out, /pair=<redacted>/);
});
