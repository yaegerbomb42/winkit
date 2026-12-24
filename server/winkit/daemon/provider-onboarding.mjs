/**
 * Agent-assisted provider onboarding (James, 2026-12-23).
 *
 * Preferred UX: "Set up providers and keys" — the user uploads/pastes a
 * keys file straight to the daemon import endpoint. Key values never
 * enter model context, chat, trajectory, or journal; the agent only
 * orchestrates by upload_id and confirms from a masked grouped report.
 * Chat-paste interception is the fallback for keys typed into a prompt.
 *
 * Bulk rules (standing): validate every key; ONE active key per
 * provider (first valid); extras are vault-stored INACTIVE backups.
 * No rotation/pooling to evade rate limits — a backup is promoted
 * only when the active key is revoked/invalid, with a journal note.
 * Identical keys dedupe. Ambiguous bare keys are reported back as a
 * question (masked), never guessed into a provider.
 *
 * This module is pure parsing/redaction/policy. Storage, validation
 * calls, and routes live in public/winkit.mjs.
 */
import { ADMIN_PROVIDER_DEFAULTS, ADMIN_CONNECTOR_DEFAULTS } from "./admin-auth.mjs";
import { redactString, redactValue, isSecretKey } from "../shared/redact.mjs";

/** Extra providers beyond the admin 13 that onboarding can configure. */
export const ONBOARDING_EXTRA_PROVIDERS = [
  { id: "cerebras", label: "Cerebras", kind: "chat" },
  { id: "anthropic", label: "Anthropic", kind: "chat" },
  { id: "openai", label: "OpenAI", kind: "chat" },
];

export function onboardingProvider(providerId) {
  const id = String(providerId || "").toLowerCase();
  const chat = ADMIN_PROVIDER_DEFAULTS.find((p) => p.id === id);
  if (chat) return { id: chat.id, label: chat.label, kind: "chat" };
  const conn = ADMIN_CONNECTOR_DEFAULTS.find((c) => c.id === id);
  if (conn) return { id: conn.id, label: conn.label, kind: "connector" };
  return ONBOARDING_EXTRA_PROVIDERS.find((p) => p.id === id) || null;
}

const ENV_ALIASES = {
  LITELLM: "litellm-pool", LITELLM_POOL: "litellm-pool", POOL: "litellm-pool",
  GROQ: "groq", MISTRAL: "mistral", NVIDIA: "nvidia", NIM: "nvidia",
  OPENROUTER: "openrouter", OPEN_ROUTER: "openrouter",
  GEMINI: "gemini", GOOGLE: "gemini", GOOGLE_AI: "gemini", GOOGLE_GEMINI: "gemini",
  ZAI: "zai", Z_AI: "zai", GLM: "zai",
  SILICONFLOW: "siliconflow", SILICON_FLOW: "siliconflow",
  CLOUDFLARE: "cloudflare", CF: "cloudflare", WORKERS_AI: "cloudflare",
  BEDROCK: "bedrock", AWS_BEDROCK: "bedrock",
  CRUSOE: "crusoe", RADIUM: "radium",
  NEWSAPI: "newsapi", NEWS_API: "newsapi",
  CEREBRAS: "cerebras", ANTHROPIC: "anthropic", CLAUDE: "anthropic",
  OPENAI: "openai",
};

/** Unambiguous bare-key prefixes. `sk-` alone is deliberately absent. */
const PREFIX_PROVIDERS = [
  [/^gsk_[A-Za-z0-9_-]{16,}$/, "groq"],
  [/^sk-or-[A-Za-z0-9_-]{16,}$/, "openrouter"],
  [/^sk-ant-[A-Za-z0-9_-]{16,}$/, "anthropic"],
  [/^AIza[0-9A-Za-z_-]{20,}$/, "gemini"],
  [/^nvapi-[A-Za-z0-9_-]{16,}$/, "nvidia"],
  [/^csk-[A-Za-z0-9_-]{16,}$/, "cerebras"],
];
const AMBIGUOUS_BARE = /^sk-[A-Za-z0-9_-]{16,}$/;

export function providerFromEnvName(rawName) {
  let name = String(rawName || "").trim().toUpperCase().replace(/[.-]/g, "_");
  name = name.replace(/_\d+$/, ""); // GROQ_API_KEY_2
  const stem = name.replace(/_(API_KEY|API_TOKEN|ACCESS_TOKEN|TOKEN|KEY)$/, "").replace(/_\d+$/, "");
  return ENV_ALIASES[stem] || ENV_ALIASES[name] || null;
}

export function providerFromKeyPrefix(key) {
  const k = String(key || "").trim();
  for (const [re, id] of PREFIX_PROVIDERS) if (re.test(k)) return id;
  return null;
}

const cleanValue = (v) => {
  let s = String(v ?? "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
  return s.replace(/,$/, "").trim();
};
const looksLikeKey = (s) => s.length >= 8 && s.length <= 4000 && !/\s/.test(s);

function makeCollector() {
  const entries = [];
  const seen = new Set();
  const unknown = [];
  const ambiguous = [];
  let duplicates = 0;
  let cloudflareAccountId = "";
  return {
    add(providerId, apiKey, sourceName = "") {
      const key = cleanValue(apiKey);
      if (!looksLikeKey(key)) return;
      const provider = onboardingProvider(providerId);
      if (!provider) return;
      const dedupe = provider.id + "\0" + key;
      if (seen.has(dedupe)) { duplicates++; return; }
      seen.add(dedupe);
      entries.push({
        providerId: provider.id, label: provider.label, kind: provider.kind,
        apiKey: key, accountId: "", sourceName: sourceName || provider.id,
        masked: "••••••••",
      });
    },
    addUnknown(name) { if (name && !unknown.includes(name)) unknown.push(name); },
    addAmbiguous(name) {
      ambiguous.push({
        name: name || "(bare key)",
        candidates: ["openai", "mistral", "siliconflow", "openrouter"],
        question: "This key's prefix (sk-) is used by several providers. Which provider is it for? "
          + "Re-upload it as PROVIDER_API_KEY=<redacted> or tell me the provider name — do not paste the key in chat.",
      });
    },
    setCloudflareAccountId(v) { cloudflareAccountId = cleanValue(v); },
    finish() {
      if (cloudflareAccountId) {
        for (const e of entries) if (e.providerId === "cloudflare" && !e.accountId) e.accountId = cloudflareAccountId;
      }
      // Pool first (default route), then stable input order.
      entries.sort((a, b) => Number(b.providerId === "litellm-pool") - Number(a.providerId === "litellm-pool"));
      return { entries, unknown, ambiguous, duplicates };
    },
  };
}

function collectJsonEntry(k, v, c) {
  const upper = k.toUpperCase().replace(/[.-]/g, "_");
  if (upper === "CLOUDFLARE_ACCOUNT_ID" && typeof v === "string") { c.setCloudflareAccountId(v); return; }
  const id = providerFromEnvName(k) || onboardingProvider(k.toLowerCase())?.id;
  if (typeof v === "string") {
    if (id) c.add(id, v, upper);
    else if (looksLikeKey(cleanValue(v))) c.addUnknown(upper);
  } else if (Array.isArray(v) && id) {
    for (const item of v) if (typeof item === "string") c.add(id, item, upper);
  } else {
    collectFromJson(v, c, upper);
  }
}

function collectFromJson(node, c, hintName = "") {
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === "string") collectBare(item, c, hintName);
      else collectFromJson(item, c, hintName);
    }
    return;
  }
  if (!node || typeof node !== "object") return;
  const providerField = node.provider || node.providerId || node.name || node.service;
  const keyField = node.apiKey || node.api_key || node.key || node.token || node.value || node.secret;
  if (providerField && typeof keyField === "string") {
    const id = providerFromEnvName(providerField) || onboardingProvider(String(providerField).toLowerCase())?.id;
    if (id) c.add(id, keyField, String(providerField));
    else c.addUnknown(String(providerField).toUpperCase());
    return;
  }
  for (const [k, v] of Object.entries(node)) collectJsonEntry(k, v, c);
}

function collectBare(token, c, name = "") {
  const key = cleanValue(token);
  if (!looksLikeKey(key)) return false;
  const id = providerFromKeyPrefix(key);
  if (id) { c.add(id, key, name || "bare key"); return true; }
  if (AMBIGUOUS_BARE.test(key)) { c.addAmbiguous(name); return true; }
  return false;
}

function collectCsvLine(line, c) {
  const csv = /^"?([A-Za-z][A-Za-z0-9_.-]*)"?, *"?([^",\s]+)"?$/.exec(line);
  if (!csv || line.includes("=")) return false;
  const [, name, value] = csv;
  if (/^(provider|name|service)$/i.test(name) && /^(key|api_?key|value|token)$/i.test(value)) return true;
  if (name.toUpperCase() === "CLOUDFLARE_ACCOUNT_ID") { c.setCloudflareAccountId(value); return true; }
  const id = providerFromEnvName(name) || onboardingProvider(name.toLowerCase())?.id;
  if (id) { c.add(id, value, name.toUpperCase()); return true; }
  if (collectBare(value, c, name.toUpperCase())) return true;
  if (looksLikeKey(cleanValue(value))) c.addUnknown(name.toUpperCase());
  return true;
}

function collectEnvLine(line, c) {
  const m = /^(?:export +)?"?([A-Za-z][A-Za-z0-9_.-]*)"? *[:=] *(\S.*)$/.exec(line);
  if (!m) return false;
  const name = m[1].toUpperCase().replace(/[.-]/g, "_");
  const value = cleanValue(m[2]);
  if (name === "CLOUDFLARE_ACCOUNT_ID") { c.setCloudflareAccountId(value); return true; }
  const id = providerFromEnvName(name);
  if (id) { c.add(id, value, name); return true; }
  if (collectBare(value, c, name)) return true;
  if (value) c.addUnknown(name);
  return true;
}

function collectProseLine(line, c) {
  const prose = /^([A-Za-z][A-Za-z ]{1,30})[: ]+(\S+)$/.exec(line);
  if (!prose) return false;
  const id = providerFromEnvName(prose[1].trim().replace(/\s+/g, "_"))
    || onboardingProvider(prose[1].trim().toLowerCase())?.id;
  if (id && looksLikeKey(cleanValue(prose[2]))) {
    c.add(id, prose[2], prose[1].trim().toUpperCase());
    return true;
  }
  return false;
}

/**
 * Parse a bulk keys paste/file: .env lines, JSON (map/array/nested),
 * CSV (provider,key or NAME,value, optional header), or bare
 * prefixed keys. Returns every distinct key (duplicates counted),
 * unknown names, and masked ambiguity questions. Never throws.
 */
export function parseProviderKeyBulk(text) {
  const raw = String(text ?? "").slice(0, 1024 * 1024);
  const c = makeCollector();
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      collectFromJson(JSON.parse(trimmed), c);
      return c.finish();
    } catch { /* fall through to line parsing */ }
  }
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/,$/, "");
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    if (collectCsvLine(line, c)) continue;
    if (collectEnvLine(line, c)) continue;
    if (collectProseLine(line, c)) continue;
    collectBare(line, c);
  }
  return c.finish();
}

/**
 * Chat-paste fallback: pull provider keys out of a user prompt BEFORE
 * it reaches model context or the journal, replacing each with a
 * masked placeholder. Only env assignments for known providers and
 * unambiguous prefixed bare keys are extracted; ordinary prose and
 * ambiguous sk- keys are left (redaction still applies downstream).
 */
export function extractProviderKeysFromPrompt(text) {
  const original = String(text ?? "");
  const c = makeCollector();
  let out = original.replace(
    /(?:export\s+)?\b([A-Za-z][A-Za-z0-9_.-]*)\s*=\s*("[^"\n]+"|'[^'\n]+'|\S+)/g,
    (whole, name, value) => {
      const upper = name.toUpperCase().replace(/[.-]/g, "_");
      if (upper === "CLOUDFLARE_ACCOUNT_ID") { c.setCloudflareAccountId(cleanValue(value)); return "[cloudflare account id saved]"; }
      const id = providerFromEnvName(name);
      if (!id || !looksLikeKey(cleanValue(value))) return whole;
      c.add(id, value, upper);
      return "[provider key saved to vault: " + onboardingProvider(id).label + " ••••••••]";
    },
  );
  out = out.replace(/\b(?:gsk_|sk-or-|sk-ant-|nvapi-|csk-)[A-Za-z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{20,}\b/g, (key) => {
    const id = providerFromKeyPrefix(key);
    if (!id) return key;
    c.add(id, key, "bare key");
    return "[provider key saved to vault: " + onboardingProvider(id).label + " ••••••••]";
  });
  const { entries, unknown, ambiguous, duplicates } = c.finish();
  return { text: entries.length ? out : original, entries, unknown, ambiguous, duplicates, found: entries.length > 0 };
}

/**
 * Journal/trajectory redaction for run events: provider-key tool
 * inputs (apiKey/envText/keys/content) and any secret-shaped string
 * are masked before persistence or streaming. Never mutates input.
 */
const PROVIDER_SECRET_FIELDS = /^(api_?key|env_?text|keys|key_?text|content|upload_?content|secret|token)$/i;
export function redactProviderSecretsDeep(value, depth = 0) {
  if (typeof value === "string") return redactString(value);
  if (!value || typeof value !== "object") return value;
  if (depth > 12) return "[redacted]";
  if (Array.isArray(value)) return value.map((v) => redactProviderSecretsDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = (PROVIDER_SECRET_FIELDS.test(k) || isSecretKey(k)) && typeof v === "string"
      ? "••••••••"
      : redactProviderSecretsDeep(v, depth + 1);
  }
  return out;
}
export function redactRunEventForJournal(ev) {
  const out = redactProviderSecretsDeep(redactValue(ev));
  // Claude session_id is a resume identifier, not a credential. Masking it
  // made the dashboard store bullets and send them back as --resume <bullets>.
  if (out && typeof out === "object" && ev && typeof ev.session_id === "string"
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ev.session_id)) {
    out.session_id = ev.session_id;
  }
  return out;
}

/** Secure import card descriptor (CEO2 UI renders this; values never in it). */
export function providerImportCard() {
  return {
    kind: "provider-import",
    title: "Set up providers and keys",
    copy: "Add one bootstrap key first (Gemini or OpenRouter, both have free tiers), "
      + "then upload or paste all your other keys here. Keys go straight to your encrypted vault — "
      + "the agent never sees the values, and nothing is saved in chat or the trajectory. "
      + "One active key per provider; extras stay as inactive backups (never rotated to dodge rate limits).",
    bootstrap: [
      { providerId: "gemini", label: "Google Gemini", note: "Free tier; good first key." },
      { providerId: "openrouter", label: "OpenRouter", note: "Free :free models; good first key." },
    ],
    accepts: ["file", "env", "json", "csv"],
    ways: ["catalog-get-key", "secure-file-import", "agent-paste-all", "manual-per-provider"],
    catalog: providerSetupCatalog(),
    uploadEndpoint: "/providers/import-upload",
    importEndpoint: "/providers/import",
    agentTool: "import_provider_file",
    states: ["idle", "uploaded-masked-preview", "validating", "grouped-report", "ambiguous-question", "error"],
  };
}

/** Per-account import rate limiter (in-memory; daemon restart resets). */
export function createImportRateLimiter({ limit = 10, windowMs = 10 * 60_000, now = Date.now } = {}) {
  const buckets = new Map();
  return {
    hit(key) {
      const t = now();
      const k = String(key || "anonymous");
      const arr = (buckets.get(k) || []).filter((x) => t - x < windowMs);
      if (arr.length >= limit) {
        buckets.set(k, arr);
        return { ok: false, retryAfterMs: windowMs - (t - arr[0]) };
      }
      arr.push(t);
      buckets.set(k, arr);
      return { ok: true, remaining: limit - arr.length };
    },
  };
}

/** Group per-key results into the masked report the user/agent sees. */
export function groupImportResults(results) {
  const groups = new Map();
  for (const r of results || []) {
    if (!r.providerId) continue;
    if (!groups.has(r.providerId)) {
      groups.set(r.providerId, { providerId: r.providerId, label: r.label || r.providerId, active: 0, backup: 0, invalid: 0, duplicate: 0 });
    }
    const g = groups.get(r.providerId);
    if (r.status === "active") g.active++;
    else if (r.status === "backup") g.backup++;
    else if (r.status === "duplicate") g.duplicate++;
    else g.invalid++;
  }
  return [...groups.values()];
}

/**
 * One-click sign-in / get-key deep links per provider (verified
 * 2026-12-23 against provider docs/pages). UI renders these as
 * "Get a key" buttons next to manual per-provider entry; the other
 * ways in are secure file import and consented agent paste-all.
 * litellm-pool is self-hosted (no public key page).
 */
export const PROVIDER_KEY_LINKS = {
  "litellm-pool": null,
  groq: "https://console.groq.com/keys",
  mistral: "https://console.mistral.ai/api-keys",
  nvidia: "https://build.nvidia.com/settings/api-keys",
  openrouter: "https://openrouter.ai/settings/keys",
  gemini: "https://aistudio.google.com/apikey",
  zai: "https://z.ai/manage-apikey/apikey-list",
  siliconflow: "https://cloud.siliconflow.com/account/ak",
  cloudflare: "https://dash.cloudflare.com/profile/api-tokens",
  bedrock: "https://console.aws.amazon.com/bedrock/home#/api-keys",
  crusoe: "https://console.crusoecloud.com",
  radium: "https://deploy.radium.cloud/keys",
  newsapi: "https://newsapi.org/account",
  cerebras: "https://cloud.cerebras.ai",
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
};
export function providerKeyLink(providerId) {
  return PROVIDER_KEY_LINKS[String(providerId || "").toLowerCase()] ?? null;
}
/** Catalog rows for the sleek multi-way setup UI (CEO2 S4). */
export function providerSetupCatalog() {
  const rows = [
    ...ADMIN_PROVIDER_DEFAULTS.map((p) => ({ providerId: p.id, label: p.label, kind: "chat", note: p.note })),
    ...ADMIN_CONNECTOR_DEFAULTS.map((c) => ({ providerId: c.id, label: c.label, kind: "connector", note: c.note })),
    ...ONBOARDING_EXTRA_PROVIDERS.map((p) => ({ providerId: p.id, label: p.label, kind: p.kind, note: "" })),
  ];
  return rows.map((r) => ({
    ...r,
    keyUrl: providerKeyLink(r.providerId),
    ways: ["get-key-link", "manual", "secure-file-import", "agent-paste-all"],
  }));
}
