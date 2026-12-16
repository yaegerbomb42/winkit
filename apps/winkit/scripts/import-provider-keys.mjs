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

const PROVIDERS = [
  { id: "anthropic", label: "Anthropic", protocol: "anthropic", authScheme: "header", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", envs: ["ANTHROPIC_API_KEY"] },
  { id: "openai", label: "OpenAI", protocol: "openai-responses", authScheme: "bearer", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1", envs: ["OPENAI_API_KEY"] },
  { id: "gemini", label: "Gemini", protocol: "gemini-native", authScheme: "header", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-pro", envs: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY_1"] },
  { id: "openrouter", label: "OpenRouter", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-pro", envs: ["OPENROUTER_API_KEY_PAID", "OPENROUTER_API_KEY", "OPENROUTER_API_KEY_1"] },
  { id: "groq", label: "Groq", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", envs: ["GROQ_API_KEY", "GROQ_API_KEY_1"] },
  { id: "xai", label: "xAI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.x.ai/v1", model: "grok-4", envs: ["XAI_API_KEY"] },
  { id: "nvidia", label: "NVIDIA NIM", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://integrate.api.nvidia.com/v1", model: "nvidia/llama-3.3-nemotron-super-49b-v1", envs: ["NVIDIA_API_KEY", "NVIDIA_API_KEY_1"] },
  { id: "inception", label: "Inception Mercury", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.inceptionlabs.ai/v1", model: "mercury-coder-small", envs: ["INCEPTION_API_KEY", "INCEPTION_API_KEY_1", "INCEPTION_API_KEY_2"] },
  { id: "mistral", label: "Mistral", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest", envs: ["MISTRAL_API_KEY", "MISTRAL_API_KEY_1"] },
  { id: "cerebras", label: "Cerebras", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cerebras.ai/v1", model: "llama-3.3-70b", envs: ["CEREBRAS_API_KEY", "CEREBRAS_API_KEY_1"] },
  { id: "cohere", label: "Cohere", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cohere.ai/compatibility/v1", model: "command-a-03-2025", envs: ["COHERE_API_KEY"] },
  { id: "together", label: "Together AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", envs: ["TOGETHER_API_KEY"] },
  { id: "siliconflow", label: "SiliconFlow", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.siliconflow.com/v1", model: "deepseek-ai/DeepSeek-V3", envs: ["SILICONFLOW_API_KEY"] },
];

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
