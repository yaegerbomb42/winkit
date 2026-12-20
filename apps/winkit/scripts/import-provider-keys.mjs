#!/usr/bin/env node
// Imports provider API keys into the host SecretVault for the admin account.
//   node scripts/import-provider-keys.mjs [--env-file <path>] [--owner <email>]
// Reads keys from the process environment, or from the file given with --env-file.
// Never prints key values; prints only provider names and fingerprints.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

// Batch-3 (builder-62): minimal local logCatch (logging-only; Batch-1 daemon semantics).
function logCatch(tag, err) {
  if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return;
  const raw = String((err && err.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:import-provider-keys:${tag}] ${err && err.code ? err.code + " " : ""}${msg}`);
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

function readVault() {
  const file = path.join(home, "vault.enc");
  if (!fs.existsSync(file)) return { v: 1, secrets: {} };
  const env = JSON.parse(fs.readFileSync(file, "utf8"));
  const d = crypto.createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(env.iv, "base64"));
  d.setAuthTag(Buffer.from(env.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(env.data, "base64")), d.final()]).toString("utf8"));
}

function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

function writeVault(data) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", masterKey(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
  writePrivate(path.join(home, "vault.enc"), JSON.stringify({ v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: enc.toString("base64") }));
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
    console.log("imported " + p.id + " -> profile " + profile.id + " (fingerprint " + crypto.createHash("sha256").update(value).digest("hex").slice(0, 12) + ")");
  }
  if (imported) {
    writeVault(vault);
    writePrivate(profilesFile, JSON.stringify(profiles, null, 2));
  }
  console.log("import-provider-keys: " + imported + " provider key(s) stored for the admin account");

}
