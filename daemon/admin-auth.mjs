/**
 * Personal admin account (James-directed pivot, 2026-12-22).
 *
 * One admin account, seeded from the environment — the email is never
 * committed to tracked files:
 *   WINKIT_ADMIN_EMAIL          the admin email (required to seed/setup)
 *   WINKIT_ADMIN_PASSWORD_HASH  scrypt hash (preferred; seed on boot)
 *   WINKIT_ADMIN_PASSWORD       plaintext alternative for seed-on-boot;
 *                               hashed immediately, never logged/stored
 *   WINKIT_ADMIN_SETUP_TOKEN    enables first-run setup: POST /admin/setup
 *                               with this token + email + chosen password
 *
 * Storage reuses the Next auth store shape (~/.winkit/auth.json, 0600,
 * users[] with scrypt passwordHash, role/tier/computeMode) so seed-admin,
 * the Next login routes, and this daemon module all see the same admin.
 * Sessions are the daemon SessionStore's (scope "admin", unbound), which
 * isHostOperator already treats as host authority for provider vault
 * writes and runs. Admin sessions carry the user's sessionEpoch at mint
 * time; rotating the password (or re-promoting a demoted account) bumps
 * the epoch, and authenticate() re-validates epoch + role on every
 * request, so a rotated-out or demoted admin's 30d session dies at once
 * instead of living out its TTL. A same-credential re-seed (every boot)
 * must NOT bump, or restarts would log the admin out. Provider keys
 * never pass through this module's store:
 * profiles land in providers.json (no secret) and keys in the encrypted
 * vault, exactly like configureFreeProvider.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class AdminAuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };

export const normalizeAdminEmail = (email) => String(email ?? "").trim().toLowerCase();
export const isValidAdminEmail = (email) => /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;

export function hashAdminPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 128 * SCRYPT.N * SCRYPT.r * 2,
  });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export function verifyAdminPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64");
  try {
    const actual = crypto.scryptSync(String(password ?? ""), Buffer.from(salt, "base64"), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2,
    });
    return expected.length > 0 && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const DUMMY_HASH = hashAdminPassword(crypto.randomBytes(12).toString("hex"));

export function adminPasswordProblem(password) {
  if (typeof password !== "string" || password.length < 8) return "password must be at least 8 characters";
  if (password.length > 256) return "password is too long";
  return null;
}

/* ───────────── auth.json store (shared shape with src/lib/server/auth.ts) ───────────── */

function authFile(home) {
  return path.join(home, "auth.json");
}

// Absent auth.json is the only empty store (first run). A present but
// unreadable/misshapen file fails closed: reading it as empty would
// reopen first-run setup and let the next upsert overwrite the file,
// wiping every user and session. The operator fixes or removes the
// file; nothing here ever overwrites a store it could not parse.
function loadAuth(home) {
  let raw;
  try {
    raw = fs.readFileSync(authFile(home), "utf8");
  } catch (e) {
    if (e && e.code === "ENOENT") return { v: 1, users: [], sessions: [] };
    throw new AdminAuthError(503, "auth store is corrupt or unreadable; refusing to treat it as empty (fix or remove auth.json)");
  }
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new AdminAuthError(503, "auth store is corrupt (invalid JSON); refusing to treat it as empty (fix or remove auth.json)");
  }
  if (!j || typeof j !== "object" || Array.isArray(j)
    || (j.users !== undefined && !Array.isArray(j.users))
    || (j.sessions !== undefined && !Array.isArray(j.sessions))) {
    throw new AdminAuthError(503, "auth store is corrupt (unexpected shape); refusing to treat it as empty (fix or remove auth.json)");
  }
  return { v: 1, users: j.users ?? [], sessions: j.sessions ?? [] };
}

function saveAuth(home, data) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = authFile(home);
  const tmp = file + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

const lockError = (e) => new AdminAuthError(503, "auth store lock unavailable (" + String(e?.code || e?.message || "error") + "); refusing unlocked write");
const lockTimeoutError = () => new AdminAuthError(503, "auth store is locked by another process; refusing unlocked write (retry, or remove a stale auth.json.lock)");

/* ───────────── auth.json cross-process RMW lock ─────────────
 * Three processes write auth.json (daemon admin-auth, Next
 * FileAuthBackend, seed-admin script). Every read-modify-write holds
 * auth.json.lock, created O_EXCL ("wx"), across load->mutate->save.
 * Contention waits a bounded time, then fails closed — an unlocked
 * write is never the fallback. A lock is stolen only when provably
 * stale: same-host owner pid dead, or lock older than the stale bound
 * (critical sections are load+save, milliseconds; a holder older than
 * that crashed or wedged). Steal is rename-verify-restore so a fresh
 * lock that replaced the stale one in the race window is put back,
 * never displaced. Release unlinks only our own token. Reads stay
 * unlocked: saves are atomic renames, so readers see a complete old
 * or new file. The protocol is duplicated in each writer (daemon,
 * Next auth.ts both mirrors, seed-admin both mirrors) because they
 * cannot import each other; tests/auth-rmw-lock.test.mjs guards parity.
 * Not a network-filesystem lock: same-host processes only.
 */
const heldAuthLocks = new Set();

/** Best-effort cleanup; false if it already failed, verdict unchanged. */
function bestEffortSync(fn) {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

function authLockTiming() {
  const clamp = (v, dflt, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(hi, Math.max(lo, n)) : dflt;
  };
  return {
    timeoutMs: clamp(process.env.WINKIT_AUTH_LOCK_TIMEOUT_MS, 10_000, 0, 60_000),
    staleMs: clamp(process.env.WINKIT_AUTH_LOCK_STALE_MS, 30_000, 100, 600_000),
  };
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!e && e.code === "EPERM";
  }
}

function acquireAuthLock(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const lock = authFile(home) + ".lock";
  if (heldAuthLocks.has(lock)) return null; // re-entrant: same call stack, sync code cannot interleave
  const { timeoutMs, staleMs } = authLockTiming();
  const token = crypto.randomBytes(12).toString("hex");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx", 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, hostname: os.hostname(), token, createdAt: new Date().toISOString() }));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      heldAuthLocks.add(lock);
      return { lock, token };
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw lockError(e);
    }
    // Someone else holds it. Inspect before deciding to wait or steal.
    let stat = null;
    let raw = null;
    try {
      stat = fs.statSync(lock);
      raw = fs.readFileSync(lock, "utf8");
    } catch {
      // Holder released between create and inspect; retry at once.
      if (Date.now() >= deadline) throw lockTimeoutError();
      continue;
    }
    let owner = null;
    try { owner = JSON.parse(raw); } catch { owner = null; }
    const ageMs = Date.now() - stat.mtimeMs;
    const deadSameHost = !!owner && owner.hostname === os.hostname()
      && Number.isInteger(owner.pid) && owner.pid > 0 && !pidAlive(owner.pid);
    if (ageMs > staleMs || (deadSameHost && ageMs > 1_000)) {
      // Steal by rename: exactly one stealer wins the rename. If the
      // renamed content is not the stale lock we inspected, a fresh
      // holder replaced it in the race window — restore it untouched.
      const renamed = lock + ".stale." + process.pid + "." + crypto.randomBytes(6).toString("hex");
      try {
        fs.renameSync(lock, renamed);
      } catch {
        if (Date.now() >= deadline) throw lockTimeoutError();
        continue;
      }
      let displaced = null;
      try { displaced = fs.readFileSync(renamed, "utf8"); } catch { displaced = null; }
      if (displaced !== raw) {
        bestEffortSync(() => fs.linkSync(renamed, lock)); // slot may already be retaken
      }
      bestEffortSync(() => fs.unlinkSync(renamed));
      if (Date.now() >= deadline) throw lockTimeoutError();
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw lockTimeoutError();
    sleepSync(Math.min(remaining, 10 + Math.floor(Math.random() * 15)));
  }
}

function releaseAuthLock(handle) {
  if (!handle) return;
  heldAuthLocks.delete(handle.lock);
  // Already stolen/removed is fine: nothing of ours to release.
  bestEffortSync(() => {
    const owner = JSON.parse(fs.readFileSync(handle.lock, "utf8"));
    if (owner && owner.token === handle.token) fs.unlinkSync(handle.lock);
  });
}

export function withAuthStoreLock(home, fn) {
  const handle = acquireAuthLock(home);
  try {
    return fn();
  } finally {
    releaseAuthLock(handle);
  }
}

const epochOf = (u) => (Number.isInteger(u?.sessionEpoch) && u.sessionEpoch > 0 ? u.sessionEpoch : 0);

const publicUser = (u) => u && ({
  id: u.id, email: u.email, role: u.role, tier: u.tier,
  computeMode: u.computeMode, createdAt: u.createdAt, updatedAt: u.updatedAt,
  // Not a secret: the session minter stamps it into the session record so
  // authenticate() can tell a pre-rotation session from a current one.
  sessionEpoch: epochOf(u),
});

function findAdmin(home) {
  return loadAuth(home).users.find((u) => u.role === "admin") || null;
}

function upsertAdminLocked(home, email, passwordHash) {
  const data = loadAuth(home);
  const now = new Date().toISOString();
  let user = data.users.find((u) => u.email === email);
  const action = user ? "updated" : "created";
  if (!user) {
    user = {
      id: "usr_admin_" + crypto.createHash("sha256").update(email).digest("hex").slice(0, 16),
      email, createdAt: now,
    };
    data.users.push(user);
  }
  // Revoke outstanding admin sessions when the credential actually
  // changes or a demoted account is re-promoted. Identical hash + role
  // (boot-time env re-seed) leaves the epoch alone.
  const credentialChanged = action === "updated" && (user.passwordHash !== passwordHash || user.role !== "admin");
  Object.assign(user, {
    passwordHash, role: "admin", tier: "paid", computeMode: "vps", updatedAt: now,
    sessionEpoch: credentialChanged ? epochOf(user) + 1 : epochOf(user),
  });
  saveAuth(home, data);
  return { user: publicUser(user), action };
}

function upsertAdmin(home, email, passwordHash) {
  return withAuthStoreLock(home, () => upsertAdminLocked(home, email, passwordHash));
}

/** Public status: never leaks the admin email or any credential material. */
export function adminStatus({ home, env = process.env } = {}) {
  const seedEmail = normalizeAdminEmail(env.WINKIT_ADMIN_EMAIL);
  let admin;
  try {
    admin = findAdmin(home);
  } catch {
    // Fail closed: a corrupt store is not "setup required" and must
    // never advertise setup as available.
    return {
      configured: false,
      setupRequired: false,
      setupAvailable: false,
      seedConfigured: isValidAdminEmail(seedEmail),
      storeError: true,
    };
  }
  return {
    configured: !!admin,
    setupRequired: !admin,
    setupAvailable: !admin && isValidAdminEmail(seedEmail) && String(env.WINKIT_ADMIN_SETUP_TOKEN || "").length >= 16,
    seedConfigured: isValidAdminEmail(seedEmail),
  };
}

/**
 * Seed/refresh the admin from env on boot. Hash env wins over plaintext.
 * No-op (seeded:false) when email or credential env is absent/invalid.
 */
export function seedAdminFromEnv({ home, env = process.env } = {}) {
  const email = normalizeAdminEmail(env.WINKIT_ADMIN_EMAIL);
  if (!isValidAdminEmail(email)) return { seeded: false, reason: "WINKIT_ADMIN_EMAIL not set" };
  const hash = String(env.WINKIT_ADMIN_PASSWORD_HASH || "").trim();
  const password = String(env.WINKIT_ADMIN_PASSWORD || "");
  if (hash) {
    if (!/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(hash)) {
      return { seeded: false, reason: "WINKIT_ADMIN_PASSWORD_HASH is not a scrypt hash" };
    }
    return { seeded: true, ...upsertAdmin(home, email, hash) };
  }
  if (password) {
    const problem = adminPasswordProblem(password);
    if (problem) return { seeded: false, reason: problem };
    // Avoid churn when the stored hash already matches. The unchanged
    // check and the upsert are one locked RMW: two concurrent seeds of
    // the same credential must not each write a fresh hash and bump
    // the session epoch. Hashing happens before the lock.
    const freshHash = hashAdminPassword(password);
    return withAuthStoreLock(home, () => {
      const existing = loadAuth(home).users.find((u) => u.email === email);
      if (existing && existing.role === "admin" && verifyAdminPassword(password, existing.passwordHash)) {
        return { seeded: true, action: "unchanged", user: publicUser(existing) };
      }
      return { seeded: true, ...upsertAdminLocked(home, email, freshHash) };
    });
  }
  return { seeded: false, reason: "no admin credential env set" };
}

/** First-run setup: only with the env setup token, only before an admin exists. */
export function setupAdmin({ home, env = process.env, email: emailRaw, password, setupToken } = {}) {
  const seedEmail = normalizeAdminEmail(env.WINKIT_ADMIN_EMAIL);
  const expectedToken = String(env.WINKIT_ADMIN_SETUP_TOKEN || "");
  if (!isValidAdminEmail(seedEmail) || expectedToken.length < 16) {
    throw new AdminAuthError(503, "admin setup is not enabled on this daemon (set WINKIT_ADMIN_EMAIL and WINKIT_ADMIN_SETUP_TOKEN)");
  }
  const email = normalizeAdminEmail(emailRaw);
  const tokenOk = typeof setupToken === "string"
    && setupToken.length === expectedToken.length
    && crypto.timingSafeEqual(Buffer.from(setupToken), Buffer.from(expectedToken));
  if (!tokenOk) throw new AdminAuthError(403, "invalid setup token");
  if (email !== seedEmail) throw new AdminAuthError(403, "email does not match the seeded admin email");
  const problem = adminPasswordProblem(password);
  if (problem) throw new AdminAuthError(400, problem);
  const passwordHash = hashAdminPassword(password);
  // Existence check + create are one locked RMW: two concurrent setups
  // must not both pass the check and overwrite each other's password.
  return withAuthStoreLock(home, () => {
    if (findAdmin(home)) throw new AdminAuthError(409, "admin already configured");
    return upsertAdminLocked(home, email, passwordHash).user;
  });
}

/** Returns the public admin user, or null. Always runs scrypt (timing). */
export function authenticateAdmin({ home, email: emailRaw, password } = {}) {
  const email = normalizeAdminEmail(emailRaw);
  const user = loadAuth(home).users.find((u) => u.email === email && u.role === "admin") || null;
  const ok = verifyAdminPassword(password, user?.passwordHash ?? DUMMY_HASH);
  return user && ok ? publicUser(user) : null;
}

export function adminUserById({ home, id } = {}) {
  let user;
  try {
    user = loadAuth(home).users.find((u) => u.id === id && u.role === "admin") || null;
  } catch {
    return null; // corrupt store: no admin identity to surface
  }
  return publicUser(user);
}

/**
 * Is an admin session minted at `epoch` still authoritative? Re-reads the
 * store so password rotation (epoch bump), demotion, and deletion all
 * revoke immediately. Sessions minted before epochs existed carry no
 * epoch and read as 0, so deploying this does not log anyone out — the
 * first rotation after deploy revokes them. Fail-closed: an unreadable
 * store reads as no admin, and the operator token remains the recovery
 * path.
 */
export function adminSessionStillValid({ home, id, epoch } = {}) {
  if (!id) return false;
  let user;
  try {
    user = loadAuth(home).users.find((u) => u.id === id) || null;
  } catch {
    return false; // corrupt store denies the session, never throws into authenticate()
  }
  if (!user || user.role !== "admin") return false;
  const minted = Number.isInteger(epoch) && epoch > 0 ? epoch : 0;
  return minted === epochOf(user);
}

/* ───────────── verified provider defaults (one key each, honest use) ───────────── */

/**
 * James's verified provider set (2026-12-22), pool first: the LiteLLM
 * endpoint is the default test/run route. Defaults are prefilled so the
 * admin pastes each key exactly once; keys go to the encrypted vault.
 * NewsAPI is intentionally absent: it is not an LLM provider.
 */
export const ADMIN_PROVIDER_DEFAULTS = [
  { id: "litellm-pool", label: "LiteLLM Pool", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://litellm.winkit.live/v1", defaultModel: "pool", note: "Default route. Reasoning model: budget max_tokens well above visible output." },
  { id: "groq", label: "Groq", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.groq.com/openai/v1", defaultModel: "openai/gpt-oss-120b", note: "Free tier 8k TPM: proof asks fit, full harness needs TPM-aware budgeting." },
  { id: "mistral", label: "Mistral", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.mistral.ai/v1", defaultModel: "codestral-latest", note: "No free API usage; paid/credit key required." },
  { id: "nvidia", label: "NVIDIA NIM", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://integrate.api.nvidia.com/v1", defaultModel: "nvidia/nemotron-3-ultra-550b-a55b", note: "Free endpoints, evaluation terms." },
  { id: "openrouter", label: "OpenRouter", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://openrouter.ai/api/v1", defaultModel: "nvidia/nemotron-3-ultra-550b-a55b:free", note: ":free models capped per day." },
  { id: "gemini", label: "Google Gemini", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", defaultModel: "gemini-3.8-flash", note: "Thinking tokens count against output budget." },
  { id: "zai", label: "Z.AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.z.ai/api/paas/v4", defaultModel: "glm-4.5-flash", note: "Free Flash models, concurrency-limited." },
  { id: "siliconflow", label: "SiliconFlow", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.siliconflow.com/v1", defaultModel: "deepseek-ai/DeepSeek-V3.2", note: "Pay-as-you-go after signup credit." },
  { id: "cloudflare", label: "Cloudflare Workers AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1", defaultModel: "@cf/openai/gpt-oss-120b", requiresAccountId: true, note: "Needs account id plus API token." },
  { id: "bedrock", label: "AWS Bedrock (Mantle)", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://bedrock-mantle.us-east-1.api.aws/v1", defaultModel: "openai.gpt-oss-120b", note: "Paid AWS; edit region host if your key is elsewhere." },
  { id: "crusoe", label: "Crusoe", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.inference.crusoecloud.com/v1", defaultModel: "zai-org/GLM-5.4", note: "Verified 2026-12-22." },
  { id: "radium", label: "Radium", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.radium.cloud/v1", defaultModel: "hal-2.0", note: "Trial credit, then paid." },
];

export function adminProviderDefault(id) {
  return ADMIN_PROVIDER_DEFAULTS.find((p) => p.id === String(id || "").toLowerCase()) || null;
}

/**
 * Build the vault profile for one admin provider. Base URL is pinned to
 * the provider's canonical host (Bedrock region hosts allowed) so a
 * pasted key can never be redirected to a lookalike endpoint.
 */
export function buildAdminProviderProfile(providerId, { model = "", baseUrl = "", accountId = "" } = {}) {
  const provider = adminProviderDefault(providerId);
  if (!provider) throw new AdminAuthError(400, `unknown admin provider "${String(providerId || "")}"`);
  let resolved = provider.baseUrl;
  if (provider.requiresAccountId) {
    const acct = String(accountId || "").trim();
    if (!acct) throw new AdminAuthError(400, `${provider.label} needs your account id as well as the API token`);
    resolved = resolved.replace("{account_id}", encodeURIComponent(acct));
  }
  const requested = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (requested && requested !== resolved) {
    let ok = false;
    try {
      const u = new URL(requested);
      const canonical = new URL(resolved);
      ok = u.protocol === "https:"
        && (u.hostname === canonical.hostname
          || (provider.id === "bedrock" && /^bedrock-mantle\.[a-z0-9-]+\.api\.aws$/.test(u.hostname)));
    } catch { ok = false; }
    if (!ok) throw new AdminAuthError(400, `base URL must stay on ${provider.label}'s canonical host`);
    resolved = requested;
  }
  const chosenModel = String(model || "").trim() || provider.defaultModel;
  return {
    id: "admin-" + provider.id,
    owner: "local",
    label: provider.label,
    providerId: provider.id,
    protocol: provider.protocol,
    authScheme: provider.authScheme,
    baseUrl: resolved,
    model: chosenModel,
    models: [chosenModel],
    tierModels: {},
    enabled: true,
  };
}

/**
 * Validate an admin provider key against its /models endpoint. Key rides
 * in the Authorization header only, redirects refused, body capped.
 * A model list proves acceptance, not remaining quota.
 */
export async function validateAdminProviderKey(providerId, apiKey, { accountId = "", baseUrl = "", model = "", fetch: fetchFn = fetch, timeoutMs = 15_000 } = {}) {
  const profile = buildAdminProviderProfile(providerId, { accountId, baseUrl, model });
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, status: 0, models: [], error: `${profile.label} needs an API key` };
  let res;
  try {
    res = await fetchFn(profile.baseUrl + "/models", {
      headers: { authorization: `Bearer ${key}`, "user-agent": "winkit-admin/1.0" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, status: 0, models: [], error: `could not reach ${profile.label} (${String(e?.name || "network error")})` };
  }
  if (!res.ok) {
    try { await res.body?.cancel?.(); } catch {}
    return { ok: false, status: res.status, models: [], error: `${profile.label} rejected this key (HTTP ${res.status})` };
  }
  let json = null;
  try { json = JSON.parse((await res.text()).slice(0, 4 * 1024 * 1024)); } catch { json = null; }
  const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : null;
  const models = rows ? [...new Set(rows.map((m) => String(m?.id || m?.name || "")).filter(Boolean))].slice(0, 1000) : [];
  if (!models.length) return { ok: false, status: res.status, models: [], error: `${profile.label} answered but listed no models; key not proven accepted` };
  return { ok: true, status: res.status, models, error: null, note: "Key accepted. A model list does not prove quota remains." };
}

/** Catalog merged with configured state (fingerprints only, never secrets). */
export function adminProviderCatalog(profiles = []) {
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  return ADMIN_PROVIDER_DEFAULTS.map((d) => {
    const p = byId.get("admin-" + d.id) || byId.get("free-" + d.id) || null;
    return {
      ...d,
      profileId: "admin-" + d.id,
      configured: !!(p && p.credentialMeta && p.credentialMeta.hasSecret),
      fingerprint: p?.credentialMeta?.fingerprint || null,
      configuredModel: p?.model || null,
      configuredBaseUrl: p?.baseUrl || null,
    };
  });
}

/* ───────────── bulk .env import (all 13, one paste) ─────────────
 * NewsAPI is a connector, not a chat model: vault-stored under
 * connector:newsapi, validated with the key in the X-Api-Key header
 * only (never in a URL, so it cannot land in access logs). */
export const ADMIN_CONNECTOR_DEFAULTS = [
  { id: "newsapi", label: "NewsAPI", kind: "connector", chat: false, baseUrl: "https://newsapi.org/v2", note: "News headlines connector — not a chat model. Key stored in the encrypted vault." },
];

const ADMIN_ENV_ALIASES = {
  LITELLM: "litellm-pool", LITELLM_POOL: "litellm-pool", POOL: "litellm-pool",
  GROQ: "groq", MISTRAL: "mistral", NVIDIA: "nvidia", OPENROUTER: "openrouter",
  GEMINI: "gemini", GOOGLE: "gemini", GOOGLE_AI: "gemini",
  ZAI: "zai", Z_AI: "zai", SILICONFLOW: "siliconflow", SILICON_FLOW: "siliconflow",
  CLOUDFLARE: "cloudflare", BEDROCK: "bedrock", AWS_BEDROCK: "bedrock",
  CRUSOE: "crusoe", RADIUM: "radium", NEWSAPI: "newsapi", NEWS_API: "newsapi",
};

/**
 * Parse a pasted .env block into admin provider entries. Pure: values
 * stay in the returned entries for the configure call, `masked` is the
 * only preview-safe field. Unknown names are reported, never stored.
 * Last duplicate wins. CLOUDFLARE_ACCOUNT_ID attaches to cloudflare.
 */
export function parseAdminEnvImport(text) {
  const byProvider = new Map();
  const unknown = [];
  let cloudflareAccountId = "";
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z][A-Za-z0-9_.-]*)\s*=\s*(.*)$/);
    if (!m) continue;
    const envName = m[1].toUpperCase().replace(/[.-]/g, "_");
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!value) continue;
    if (envName === "CLOUDFLARE_ACCOUNT_ID") { cloudflareAccountId = value; continue; }
    const stem = envName.replace(/_(API_KEY|API_TOKEN|ACCESS_TOKEN|TOKEN|KEY)$/, "");
    const providerId = ADMIN_ENV_ALIASES[stem] || ADMIN_ENV_ALIASES[envName] || null;
    if (!providerId) { if (!unknown.includes(envName)) unknown.push(envName); continue; }
    const connector = ADMIN_CONNECTOR_DEFAULTS.find((c) => c.id === providerId) || null;
    const chat = ADMIN_PROVIDER_DEFAULTS.find((p) => p.id === providerId) || null;
    byProvider.set(providerId, {
      providerId,
      kind: connector ? "connector" : "chat",
      label: (connector || chat).label,
      envName,
      apiKey: value,
      accountId: "",
      masked: "••••••••",
    });
  }
  const entries = [...byProvider.values()];
  const cf = entries.find((e) => e.providerId === "cloudflare");
  if (cf && cloudflareAccountId) cf.accountId = cloudflareAccountId;
  // Pool first: it is the default route after import.
  entries.sort((a, b) => (a.providerId === "litellm-pool" ? -1 : b.providerId === "litellm-pool" ? 1 : 0));
  return { entries, unknown };
}

/** Validate a NewsAPI key via top-headlines; key in header only. */
export async function validateNewsApiKey(apiKey, { fetch: fetchFn = fetch, timeoutMs = 15_000 } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, status: 0, error: "NewsAPI needs an API key" };
  let res;
  try {
    res = await fetchFn("https://newsapi.org/v2/top-headlines?country=us&pageSize=1", {
      headers: { "x-api-key": key, "user-agent": "winkit-admin/1.0" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, status: 0, error: `could not reach NewsAPI (${String(e?.name || "network error")})` };
  }
  let json = null;
  try { json = JSON.parse((await res.text()).slice(0, 1024 * 1024)); } catch { json = null; }
  if (!res.ok || json?.status !== "ok") {
    return { ok: false, status: res.status, error: `NewsAPI rejected this key (HTTP ${res.status})` };
  }
  return { ok: true, status: res.status, error: null, note: "Key accepted. NewsAPI is a headlines connector, not a chat model." };
}
