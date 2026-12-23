import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirror audit 2026-12-23 (queued triage after #776): server
// vaultMasterKey creates vault.key with flag "wx" and, on EEXIST,
// returns the winner's key — two daemons racing first-run converge on
// one master key. The apps daemon used atomicWrite (tmp + rename),
// which silently overwrites the winner's vault.key: entries already
// encrypted under the winner key become undecryptable, and the two
// daemons hold different master keys for the same ~/.winkit home.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vault-key-home-"));
delete process.env.WINKIT_VAULT_KEY;
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
function fnSource(file, name) {
  const src = fs.readFileSync(file, "utf8");
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} present in ${file}`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} body closed in ${file}`);
  return src.slice(start, end + 3);
}

test("apps vaultMasterKey is byte-identical to server (wx create-or-read-winner)", () => {
  const server = fnSource(path.join(here, "..", "public", "winkit.mjs"), "vaultMasterKey");
  const apps = fnSource(
    path.join(here, "..", "..", "..", "apps", "winkit", "public", "winkit.mjs"),
    "vaultMasterKey",
  );
  assert.equal(apps, server);
  assert.match(apps, /flag: "wx"/);
  assert.doesNotMatch(apps, /atomicWrite\(file, k\)/);
});

test("apps vaultMasterKey creates 32-byte 0600 key once and re-reads it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vault-key-"));
  const k1 = daemon.vaultMasterKey(home);
  assert.equal(k1.length, 32);
  const file = path.join(home, "vault.key");
  assert.deepEqual(fs.readFileSync(file), k1);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(daemon.vaultMasterKey(home), k1);
});

test("apps vaultMasterKey returns existing winner key unchanged", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vault-key-"));
  const winner = Buffer.alloc(32, 7);
  fs.writeFileSync(path.join(home, "vault.key"), winner, { mode: 0o600 });
  assert.deepEqual(daemon.vaultMasterKey(home), winner);
  assert.deepEqual(fs.readFileSync(path.join(home, "vault.key")), winner);
});

test("apps vaultMasterKey create=false on missing key returns empty, writes nothing", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vault-key-"));
  assert.equal(daemon.vaultMasterKey(home, false).length, 0);
  assert.equal(fs.existsSync(path.join(home, "vault.key")), false);
});

test("apps vaultMasterKey corrupt existing key throws, never overwrites", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vault-key-"));
  fs.writeFileSync(path.join(home, "vault.key"), Buffer.alloc(10, 1), { mode: 0o600 });
  assert.throws(() => daemon.vaultMasterKey(home), /vault\.key is corrupt/);
  assert.equal(fs.readFileSync(path.join(home, "vault.key")).length, 10);
});
