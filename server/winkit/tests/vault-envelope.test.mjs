// Vault v2 envelope: per-entry DEK wrapped by a versioned KEK, keyring
// rotation (current + previous), audit log, HMAC fingerprints, v1 migration,
// per-entry corruption isolation. Plaintext key bytes must never appear in
// stored artifacts or the audit log.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const { SecretVault } = await import("../src/lib/server/vault.ts");
const daemon = await import("../public/winkit.mjs");

const SECRET_A = "sk-vault-envelope-alpha-0123456789";
const SECRET_B = "sk-vault-envelope-bravo-9876543210";

function scanHomeFor(home, needle) {
  const hits = [];
  for (const name of fs.readdirSync(home)) {
    const file = path.join(home, name);
    if (fs.statSync(file).isFile() && fs.readFileSync(file).includes(needle)) hits.push(name);
  }
  return hits;
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of ["WINKIT_VAULT_KEY", "WINKIT_VAULT_KEY_PREVIOUS"]) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try { return fn(); } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("vault v2: per-entry envelope, no plaintext in artifacts, HMAC fingerprint", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-v2-");
    const v = new SecretVault(home);
    const { fingerprint } = v.set("user-1", "profile:p1", SECRET_A);
    v.set("user-1", "profile:p2", SECRET_B);
    assert.equal(v.get("user-1", "profile:p1"), SECRET_A);
    assert.equal(v.get("user-1", "profile:p2"), SECRET_B);
    assert.equal(v.get("user-2", "profile:p1"), null);
    const env = JSON.parse(fs.readFileSync(path.join(home, "vault.enc"), "utf8"));
    assert.equal(env.v, 2);
    assert.equal(env.alg, "aes-256-gcm");
    assert.match(env.kekId, /^[0-9a-f]{16}$/);
    const entries = Object.values(env.entries);
    assert.equal(entries.length, 2);
    for (const e of entries) {
      assert.equal(e.kekId, env.kekId);
      assert.ok(e.wrappedDek?.data && e.data && e.iv && e.tag);
    }
    // Distinct DEKs: wrapped DEK ciphertexts differ per entry.
    assert.notEqual(entries[0].wrappedDek.data, entries[1].wrappedDek.data);
    assert.deepEqual(scanHomeFor(home, SECRET_A), []);
    assert.deepEqual(scanHomeFor(home, SECRET_B), []);
    // Fingerprint is keyed, not an unsalted hash anyone can confirm offline.
    assert.notEqual(fingerprint, crypto.createHash("sha256").update(SECRET_A).digest("hex").slice(0, 12));
    assert.equal(fingerprint.length, 12);
    assert.equal(v.fingerprint(SECRET_A), fingerprint);
    assert.equal(fs.statSync(path.join(home, "vault.enc")).mode & 0o777, 0o600);
  });
});

test("vault v1 file migrates to v2 on first write, secrets preserved", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-v1-");
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const key = crypto.randomBytes(32);
    fs.writeFileSync(path.join(home, "vault.key"), key, { mode: 0o600 });
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = { v: 1, secrets: { "user-1:profile:p1": { value: SECRET_A, updatedAt: "2026-01-01T00:00:00.000Z" } } };
    const enc = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
    fs.writeFileSync(path.join(home, "vault.enc"), JSON.stringify({
      v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"),
      tag: c.getAuthTag().toString("base64"), data: enc.toString("base64"),
    }), { mode: 0o600 });
    const v = new SecretVault(home);
    assert.equal(v.get("user-1", "profile:p1"), SECRET_A, "v1 still readable");
    v.set("user-1", "profile:p2", SECRET_B);
    const env = JSON.parse(fs.readFileSync(path.join(home, "vault.enc"), "utf8"));
    assert.equal(env.v, 2, "write migrates the file to v2");
    assert.equal(v.get("user-1", "profile:p1"), SECRET_A);
    assert.equal(v.get("user-1", "profile:p2"), SECRET_B);
    const audit = fs.readFileSync(path.join(home, "vault-audit.jsonl"), "utf8");
    assert.match(audit, /"action":"migrate"/);
    assert.deepEqual(scanHomeFor(home, SECRET_A), []);
  });
});

test("vault rotation (file key): rewrap under new KEK, old key retired, audit trail", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-rotate-");
    const v = new SecretVault(home);
    v.set("user-1", "profile:p1", SECRET_A);
    v.set("user-1", "profile:p2", SECRET_B);
    const before = JSON.parse(fs.readFileSync(path.join(home, "vault.enc"), "utf8"));
    const oldKey = fs.readFileSync(path.join(home, "vault.key"));
    const result = v.rotateMasterKey();
    assert.notEqual(result.kekId, before.kekId);
    assert.equal(result.rewrapped, 2);
    const after = JSON.parse(fs.readFileSync(path.join(home, "vault.enc"), "utf8"));
    assert.equal(after.kekId, result.kekId);
    for (const e of Object.values(after.entries)) assert.equal(e.kekId, result.kekId);
    assert.equal(v.get("user-1", "profile:p1"), SECRET_A);
    assert.equal(v.get("user-1", "profile:p2"), SECRET_B);
    assert.ok(!fs.readFileSync(path.join(home, "vault.key")).equals(oldKey), "master key actually changed");
    assert.equal(fs.existsSync(path.join(home, "vault.key.previous")), false, "previous key retired after rewrap");
    const audit = fs.readFileSync(path.join(home, "vault-audit.jsonl"), "utf8");
    assert.match(audit, /"action":"rotate"/);
    assert.deepEqual(scanHomeFor(home, SECRET_A), []);
    assert.deepEqual(scanHomeFor(home, SECRET_B), []);
  });
});

test("vault rotation (env KMS): previous key decrypts, rewrap, then previous droppable", () => {
  const oldKey = crypto.randomBytes(32).toString("base64");
  const newKey = crypto.randomBytes(32).toString("base64");
  const home = tmp("winkit-vault-env-");
  withEnv({ WINKIT_VAULT_KEY: oldKey }, () => {
    new SecretVault(home).set("user-1", "profile:p1", SECRET_A);
  });
  // New current key alone cannot read entries wrapped under the old KEK:
  // fail closed with a named, actionable error (not an opaque GCM failure).
  withEnv({ WINKIT_VAULT_KEY: newKey }, () => {
    assert.throws(() => new SecretVault(home).get("user-1", "profile:p1"), /kek|WINKIT_VAULT_KEY_PREVIOUS/i);
  });
  withEnv({ WINKIT_VAULT_KEY: newKey, WINKIT_VAULT_KEY_PREVIOUS: oldKey }, () => {
    const v = new SecretVault(home);
    assert.equal(v.get("user-1", "profile:p1"), SECRET_A, "keyring reads previous-KEK entries");
    const r = v.rewrapToCurrentKey();
    assert.equal(r.rewrapped, 1);
  });
  withEnv({ WINKIT_VAULT_KEY: newKey }, () => {
    assert.equal(new SecretVault(home).get("user-1", "profile:p1"), SECRET_A, "previous key no longer needed");
  });
  assert.deepEqual(scanHomeFor(home, SECRET_A), []);
});

test("vault corruption is isolated per entry and fail-closed, never silently dropped", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-corrupt-");
    const v = new SecretVault(home);
    v.set("user-1", "profile:p1", SECRET_A);
    v.set("user-1", "profile:p2", SECRET_B);
    const file = path.join(home, "vault.enc");
    const env = JSON.parse(fs.readFileSync(file, "utf8"));
    const entry = env.entries["user-1:profile:p1"];
    const raw = Buffer.from(entry.data, "base64");
    raw[0] ^= 1;
    entry.data = raw.toString("base64");
    fs.writeFileSync(file, JSON.stringify(env), { mode: 0o600 });
    assert.throws(() => v.get("user-1", "profile:p1"));
    assert.equal(v.get("user-1", "profile:p2"), SECRET_B, "one corrupt entry does not kill the vault");
    // A later write must preserve the corrupt entry verbatim, not drop it.
    v.set("user-1", "profile:p3", "sk-vault-envelope-charlie-55555");
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(after.entries["user-1:profile:p1"], "corrupt entry preserved for recovery");
    assert.equal(v.get("user-1", "profile:p2"), SECRET_B);
  });
});

test("vault entries are AAD-bound to owner+name (transplant fails)", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-aad-");
    const v = new SecretVault(home);
    v.set("user-1", "profile:p1", SECRET_A);
    v.set("user-1", "profile:p2", SECRET_B);
    const file = path.join(home, "vault.enc");
    const env = JSON.parse(fs.readFileSync(file, "utf8"));
    const a = env.entries["user-1:profile:p1"];
    env.entries["user-1:profile:p1"] = env.entries["user-1:profile:p2"];
    env.entries["user-1:profile:p2"] = a;
    fs.writeFileSync(file, JSON.stringify(env), { mode: 0o600 });
    assert.throws(() => v.get("user-1", "profile:p1"));
    assert.throws(() => v.get("user-1", "profile:p2"));
  });
});

test("vault audit log records mutations without secret material, mode 0600", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-audit-");
    const v = new SecretVault(home);
    v.set("user-1", "profile:p1", SECRET_A);
    assert.equal(v.transferOwner("user-1", "user-9"), 1);
    assert.equal(v.get("user-9", "profile:p1"), SECRET_A);
    assert.equal(v.delete("user-9", "profile:p1"), true);
    const auditFile = path.join(home, "vault-audit.jsonl");
    assert.equal(fs.statSync(auditFile).mode & 0o777, 0o600);
    const lines = fs.readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.action), ["set", "transfer", "delete"]);
    for (const l of lines) {
      assert.ok(l.ts && l.kekId);
      assert.ok(!JSON.stringify(l).includes(SECRET_A));
    }
    assert.deepEqual(scanHomeFor(home, SECRET_A), []);
  });
});

test("vault corrupt file: reads and writes fail closed, file untouched", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-garbage-");
    const v = new SecretVault(home);
    v.set("user-1", "profile:p1", SECRET_A);
    const file = path.join(home, "vault.enc");
    fs.writeFileSync(file, "{not json", { mode: 0o600 });
    assert.throws(() => v.get("user-1", "profile:p1"));
    assert.throws(() => v.set("user-1", "profile:p2", SECRET_B));
    assert.equal(fs.readFileSync(file, "utf8"), "{not json", "failed write never clobbers the vault");
  });
});

test("daemon and app vault implementations share the v2 format", () => {
  withEnv({}, () => {
    const home = tmp("winkit-vault-daemon-");
    const v = new SecretVault(home);
    v.set("local", "profile:p1", SECRET_A);
    assert.equal(daemon.vaultGet("local", "profile:p1", home), SECRET_A);
    daemon.vaultSet("local", "profile:p2", SECRET_B, home);
    assert.equal(v.get("local", "profile:p2"), SECRET_B);
    assert.equal(daemon.readVault(home).secrets["local:profile:p1"].value, SECRET_A);
    assert.equal(daemon.vaultDelete("local", "profile:p2", home), true);
    assert.equal(v.get("local", "profile:p2"), null);
    assert.deepEqual(scanHomeFor(home, SECRET_A), []);
    assert.deepEqual(scanHomeFor(home, SECRET_B), []);
  });
});
