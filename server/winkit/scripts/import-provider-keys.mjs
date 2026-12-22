#!/usr/bin/env node
// Imports provider API keys into the host SecretVault for the admin account.
//   node scripts/import-provider-keys.mjs [--env-file <path>] [--owner <email>]
// Reads keys from the process environment, or from the file given with --env-file.
// Never prints key values; prints only provider names and fingerprints.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomicSync } from "./lib/atomic-write.mjs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

// Batch-3 (builder-62): minimal local logCatch (logging-only; Batch-1 daemon semantics).
function logCatch(tag, err, extra = "") {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:import-provider-keys:${tag}]${extra ? " " + extra : ""} ${err && err.code ? err.code + " " : ""}${msg}`);
}

const args = process.argv.slice(2);
const argOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
// Node itself consumes --env-file before the script runs and loads that file into process.env,
// so recover the requested path from the raw command line as well.
const rawArgs = (() => {
  try {
    return fs.readFileSync("/proc/self/cmdline", "utf8").split("\0").filter(Boolean);
  } catch {
    return process.argv;
  }
})();
const envFile = (() => {
  const all = [...rawArgs, ...args];
  for (let i = 0; i < all.length; i++) {
    if (all[i] === "--env-file" && all[i + 1]) return all[i + 1];
    if (all[i].startsWith("--env-file=")) return all[i].slice("--env-file=".length);
  }
  return undefined;
})();

const FORBIDDEN = [path.join(os.homedir(), ".config", "omnexx", "keys.env"), "api_keys.md"];
if (envFile) {
  const resolved = path.resolve(envFile);
  if (FORBIDDEN.some((f) => resolved === path.resolve(f) || path.basename(resolved) === "api_keys.md" || resolved.includes(path.join(".config", "omnexx")))) {
    console.error("import-provider-keys: refusing to read a protected secrets file; pass a dedicated env file instead");
    process.exit(2);
  }
}

function parseEnvFile(file) {
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const fileVars = envFile ? parseEnvFile(path.resolve(envFile)) : {};
if (!envFile && fs.existsSync(".env.local")) Object.assign(fileVars, parseEnvFile(".env.local"));
const lookup = (name) => process.env[name] || fileVars[name] || "";

const { PROVIDER_DEFAULTS, PROVIDER_ENV_KEYS, resolveProviderBaseUrl } = await import("../shared/providers.mjs");
// Derived from shared/providers.mjs (single source of truth): identity,
// protocol, base URL and default model can never drift from the catalog.
// Cloudflare additionally needs CLOUDFLARE_ACCOUNT_ID for its URL path;
// without it the template base is stored and validation will say so.
const PROVIDERS = Object.entries(PROVIDER_ENV_KEYS).map(([id, envs]) => {
  const d = PROVIDER_DEFAULTS.find((p) => p.id === id);
  return {
    id: d.id, label: d.label, protocol: d.protocol, authScheme: d.authScheme,
    baseUrl: resolveProviderBaseUrl(d, { accountId: lookup("CLOUDFLARE_ACCOUNT_ID") }) || d.baseUrl,
    model: d.model, envs,
  };
});

const home = path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));

async function adminOwner() {
  const wanted = (argOf("--owner") || lookup("WINKIT_ADMIN_EMAIL")).trim().toLowerCase();
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const r = wanted ? await pool.query("select id, role from users where email = $1", [wanted]) : await pool.query("select id, role from users where role = 'admin' order by created_at limit 1");
      return r.rows[0]?.id ?? null;
    } finally {
      await pool.end();
    }
  }
  try {
    const data = JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8"));
    const users = data.users || [];
    const u = wanted ? users.find((x) => x.email === wanted) : users.find((x) => x.role === "admin");
    return u?.id ?? null;
  } catch {
    return null;
  }
}

function masterKey() {
  if (process.env.WINKIT_VAULT_KEY) {
    const s = process.env.WINKIT_VAULT_KEY.trim();
    if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
    const b = Buffer.from(s, "base64");
    if (b.length === 32) return b;
    throw new Error("WINKIT_VAULT_KEY must be 32 bytes");
  }
  const file = path.join(home, "vault.key");
  let existing = null;
  try {
    existing = fs.readFileSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (existing) {
    // Never regenerate over an existing key: that would silently orphan every vaulted secret.
    if (existing.length !== 32) throw new Error("vault.key is corrupt (" + existing.length + " bytes, expected 32); refusing to overwrite it");
    return existing;
  }
  const k = crypto.randomBytes(32);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, k, { mode: 0o600 });
  return k;
}

// Vault v2 envelope — same on-disk format as src/lib/server/vault.ts:
// per-entry DEK wrapped by a versioned KEK, keyring current+previous, AAD
// bound to "<owner>:<name>", v1 readable + migrated on write. Keep in lockstep.
const kekIdFor = (key) => Buffer.from(crypto.hkdfSync("sha256", key, "winkit-vault-v2", "kek-id", 8)).toString("hex");
function parseVaultKey(raw) {
  const t = String(raw).trim();
  if (/^[0-9a-f]{64}$/i.test(t)) return Buffer.from(t, "hex");
  const b = Buffer.from(t, "base64");
  return b.length === 32 ? b : null;
}
function keyring() {
  const ring = [{ kekId: kekIdFor(masterKey()), key: masterKey() }];
  let previous = null;
  if (process.env.WINKIT_VAULT_KEY_PREVIOUS) {
    previous = parseVaultKey(process.env.WINKIT_VAULT_KEY_PREVIOUS);
    if (!previous) throw new Error("WINKIT_VAULT_KEY_PREVIOUS must be 32 bytes");
  } else if (!process.env.WINKIT_VAULT_KEY) {
    try {
      const k = fs.readFileSync(path.join(home, "vault.key.previous"));
      if (k.length !== 32) throw new Error("vault.key.previous is corrupt (" + k.length + " bytes, expected 32)");
      previous = k;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  if (previous && !ring.some((r) => r.kekId === kekIdFor(previous))) ring.push({ kekId: kekIdFor(previous), key: previous });
  return ring;
}
function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function unseal(key, sealed, aad) {
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(sealed.data, "base64")), d.final()]);
}
const valueAad = (id) => "winkit-vault:v2:value:" + id;
const wrapAad = (kekId, id) => "winkit-vault:v2:wrap:" + kekId + ":" + id;
function encryptEntry(id, value, updatedAt, current) {
  const dek = crypto.randomBytes(32);
  return {
    ...seal(dek, Buffer.from(String(value), "utf8"), valueAad(id)),
    kekId: current.kekId,
    wrappedDek: seal(current.key, dek, wrapAad(current.kekId, id)),
    updatedAt,
  };
}
function fingerprint(value) {
  const fpKey = Buffer.from(crypto.hkdfSync("sha256", masterKey(), "winkit-vault-v2", "fingerprint", 32));
  return crypto.createHmac("sha256", fpKey).update(String(value)).digest("hex").slice(0, 12);
}
let existingRecords = {};
let existingLegacy = null;
function readVault() {
  const file = path.join(home, "vault.enc");
  if (!fs.existsSync(file)) return { v: 2, secrets: {} };
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed.alg !== "aes-256-gcm") throw new Error("unsupported vault format");
  const ring = keyring();
  if (parsed.v === 2) {
    existingRecords = parsed.entries || {};
    const secrets = {};
    for (const [id, record] of Object.entries(existingRecords)) {
      const kek = ring.find((r) => r.kekId === record.kekId);
      if (!kek) throw new Error("vault entry " + id + " is wrapped under unknown kek " + record.kekId + "; set WINKIT_VAULT_KEY_PREVIOUS to the previous master key");
      const dek = unseal(kek.key, record.wrappedDek, wrapAad(record.kekId, id));
      secrets[id] = { value: unseal(dek, record, valueAad(id)).toString("utf8"), updatedAt: record.updatedAt };
    }
    return { v: 2, secrets };
  }
  if (parsed.v !== 1) throw new Error("unsupported vault format");
  let lastError = null;
  for (const { key } of ring) {
    try {
      const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parsed.iv, "base64"));
      d.setAuthTag(Buffer.from(parsed.tag, "base64"));
      const data = JSON.parse(Buffer.concat([d.update(Buffer.from(parsed.data, "base64")), d.final()]).toString("utf8"));
      existingLegacy = data.secrets || {};
      return { v: 1, secrets: { ...existingLegacy } };
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error("vault decrypt failed");
}

function writePrivate(file, data) {
  writeFileAtomicSync(file, data, { mode: 0o600, dirMode: 0o700 });
}

function writeVault(data) {
  const ring = keyring();
  const current = ring[0];
  const out = { ...existingRecords };
  let migrated = 0;
  if (existingLegacy) {
    for (const [id, entry] of Object.entries(existingLegacy)) {
      if (!out[id] && data.secrets[id]) out[id] = encryptEntry(id, data.secrets[id].value, data.secrets[id].updatedAt, current);
      migrated++;
    }
  }
  for (const [id, entry] of Object.entries(data.secrets)) {
    // Re-encrypt only slots the import touched (updatedAt changed) or new
    // slots; untouched entries keep their ciphertext verbatim.
    if (!out[id] || out[id].updatedAt !== entry.updatedAt) {
      out[id] = encryptEntry(id, entry.value, entry.updatedAt, current);
    }
  }
  let rewrapped = 0;
  for (const [id, record] of Object.entries(out)) {
    if (record.kekId === current.kekId) continue;
    const old = ring.find((r) => r.kekId === record.kekId);
    if (!old) continue; // unknown KEK: preserve verbatim, fail closed on read
    try {
      const dek = unseal(old.key, record.wrappedDek, wrapAad(record.kekId, id));
      out[id] = { ...record, kekId: current.kekId, wrappedDek: seal(current.key, dek, wrapAad(current.kekId, id)) };
      rewrapped++;
    } catch (e) {
      // Corrupt wrapped DEK: preserve verbatim; reads of this entry fail closed.
      logCatch("rewrap-corrupt", e, id);
    }
  }
  writePrivate(path.join(home, "vault.enc"), JSON.stringify({ v: 2, alg: "aes-256-gcm", kekId: current.kekId, entries: out }));
  const auditFile = path.join(home, "vault-audit.jsonl");
  const fd = fs.openSync(auditFile, "a", 0o600);
  try {
    if (migrated) fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), action: "migrate", count: migrated, kekId: current.kekId }) + "\n");
    if (rewrapped) fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), action: "rewrap", count: rewrapped, kekId: current.kekId }) + "\n");
    fs.writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), action: "import", kekId: current.kekId }) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.chmodSync(auditFile, 0o600); } catch (e) { logCatch("audit-chmod", e); }
}

// Fail fast on a corrupt key even when there is nothing to import: never regenerate over it.
if (!process.env.WINKIT_VAULT_KEY) {
  try {
    const k = fs.readFileSync(path.join(home, "vault.key"));
    if (k.length !== 32) throw new Error("vault.key is corrupt (" + k.length + " bytes, expected 32); refusing to overwrite it");
  } catch (e) {
    if (e.code !== "ENOENT") {
      console.error("import-provider-keys: " + e.message);
      process.exit(1);
    }
  }
}

if (IS_MAIN) {
  const owner = await adminOwner();
  if (!owner) {
    console.error("import-provider-keys: admin account not found; run npm run seed:admin first");
    process.exit(1);
  }

  const profilesFile = path.join(home, "providers.json");
  let profiles = { v: 1, profiles: {}, active: {} };
  try {
    profiles = { v: 1, profiles: {}, active: {}, ...JSON.parse(fs.readFileSync(profilesFile, "utf8")) };
  } catch (e) { logCatch("writeVault", e); }
  const vault = readVault();
  vault.secrets ||= {};

  let imported = 0;
  for (const p of PROVIDERS) {
    const key = p.envs.map(lookup).find((v) => v && v.trim());
    if (!key) continue;
    const value = key.trim();
    let profile = Object.values(profiles.profiles).find((x) => x.owner === owner && x.providerId === p.id);
    const now = new Date().toISOString();
    if (!profile) {
      profile = { id: "prof_" + crypto.randomBytes(8).toString("hex"), owner, label: p.label, providerId: p.id, protocol: p.protocol, authScheme: p.authScheme, baseUrl: p.baseUrl, model: p.model, models: [], createdAt: now, updatedAt: now };
      profiles.profiles[profile.id] = profile;
    }
    vault.secrets[owner + ":profile:" + profile.id] = { value, updatedAt: now };
    if (!profiles.active[owner]) profiles.active[owner] = profile.id;
    imported++;
    console.log("imported " + p.id + " -> profile " + profile.id + " (fingerprint " + fingerprint(value) + ")");
  }
  if (imported) {
    writeVault(vault);
    writePrivate(profilesFile, JSON.stringify(profiles, null, 2));
  }
  console.log("import-provider-keys: " + imported + " provider key(s) stored for the admin account");
}
