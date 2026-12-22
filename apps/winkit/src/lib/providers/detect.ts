/**
 * Provider identity, wire protocols and the 3-stage "Paste-to-Add" pre-parser (docs/notes/03).
 * Isomorphic so the browser, API routes and tests share one implementation.
 * The catalog itself lives in shared/providers.mjs (single source of truth);
 * this module re-exports it typed and adds parsing/picker logic.
 */
import {
  PROVIDER_DEFAULTS as SHARED_PROVIDER_DEFAULTS,
  CATALOG_PROVIDER_IDS as SHARED_CATALOG_PROVIDER_IDS,
  PROVIDER_ENV_KEYS,
  RETIRED_MODELS,
  RETIRED_PROVIDERS,
  resolveProviderBaseUrl,
} from "../../../shared/providers.mjs";
import { redactPreservingPlaceholders } from "../../../shared/redact.mjs";

export type BuiltInProviderId =
  | "anthropic"
  | "openai"
  | "gemini"
  | "openrouter"
  | "xai"
  | "deepseek"
  | "groq"
  | "zai"
  | "cloudflare"
  | "cerebras"
  | "nvidia"
  | "mistral"
  | "together"
  | "fireworks"
  | "cohere"
  | "vercel"
  | "mercury"
  | "siliconflow"
  | "bedrock"
  | "radium"
  | "ollama"
  | "lmstudio"
  | "custom";
export type WireProtocol = "anthropic" | "openai-chat" | "openai-responses" | "gemini-native";
export type AuthScheme = "bearer" | "header" | "query" | "none";

export type ProviderDefaults = {
  id: BuiltInProviderId;
  label: string;
  protocol: WireProtocol;
  authScheme: AuthScheme;
  baseUrl: string;
  model: string;
  models: string[];
  local?: boolean;
  /** Placeholder shown in the API-key field (never a real key). */
  keyHint?: string;
  /** Base URL contains {account_id} (Cloudflare): a second credential field. */
  requiresAccountId?: boolean;
};

export const PROVIDER_DEFAULTS = SHARED_PROVIDER_DEFAULTS as ProviderDefaults[];

// https://inference-docs.cerebras.ai/support/deprecation
// https://openrouter.ai/collections/free-models
export function validateCatalog(entries: ProviderDefaults[]) {
  const ids = new Set<string>();
  for (const p of entries) {
    const invalid = p.models.some(m => !m || /\s/.test(m) ||
      (RETIRED_MODELS[p.id] ?? []).includes(m));
    if (ids.has(p.id) || invalid || new Set(p.models).size !== p.models.length ||
      (!p.local && p.id !== "custom" && (!p.models.includes(p.model) || new URL(p.baseUrl).protocol !== "https:"))) {
      throw new Error("Invalid provider catalog entry: " + p.id);
    }
    ids.add(p.id);
  }
}
validateCatalog(PROVIDER_DEFAULTS);

export const providerDefaults = (id: string): ProviderDefaults => PROVIDER_DEFAULTS.find((p) => p.id === id) ?? PROVIDER_DEFAULTS[PROVIDER_DEFAULTS.length - 1];

export type Confidence = "high" | "medium" | "low";

export type ProviderDraft = {
  providerId: BuiltInProviderId;
  protocol: WireProtocol;
  authScheme: AuthScheme;
  baseUrl: string;
  model: string;
  /** Placeholder such as {{SECRET_0}} or empty. Never a raw key after pre-parsing. */
  secretRef: string;
  headers: Record<string, string>;
  label: string;
};

export type PreParseResult = {
  draft: ProviderDraft;
  confidence: Confidence;
  redactedInput: string;
  /** Maps placeholders to secrets. Kept in memory only; never sent to an LLM. */
  secretMap: Record<string, string>;
  notes: string[];
};

const KEY_PATTERNS: { re: RegExp; providerId: BuiltInProviderId }[] = [
  { re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, providerId: "anthropic" },
  { re: /\bsk-or-v1-[A-Za-z0-9_-]{16,}/g, providerId: "openrouter" },
  { re: /\bsk-proj-[A-Za-z0-9_-]{16,}/g, providerId: "openai" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}/g, providerId: "gemini" },
  { re: /\bgsk_[A-Za-z0-9]{16,}/g, providerId: "groq" },
  { re: /\bxai-[A-Za-z0-9]{16,}/g, providerId: "xai" },
  { re: /\bcsk-[A-Za-z0-9_-]{16,}/g, providerId: "cerebras" },
  { re: /\bnvapi-[A-Za-z0-9_-]{16,}/g, providerId: "nvidia" },
  { re: /\bfw_[A-Za-z0-9_-]{16,}/g, providerId: "fireworks" },
  { re: /\bvck_[A-Za-z0-9_-]{16,}/g, providerId: "vercel" },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, providerId: "openai" },
];

/**
 * Exact hostnames only. Substring matching mislabels spoofs:
 * https://api.anthropic.com@evil.example/ has host evil.example, and a
 * provider name in an unrelated host's path is not that provider.
 */
const HOST_PROVIDERS: Record<string, BuiltInProviderId> = {
  "api.anthropic.com": "anthropic",
  "openrouter.ai": "openrouter",
  "api.openai.com": "openai",
  "generativelanguage.googleapis.com": "gemini",
  "api.groq.com": "groq",
  "api.x.ai": "xai",
  "api.deepseek.com": "deepseek",
  "api.z.ai": "zai",
  "api.cloudflare.com": "cloudflare",
  "api.cerebras.ai": "cerebras",
  "integrate.api.nvidia.com": "nvidia",
  "api.mistral.ai": "mistral",
  "api.together.xyz": "together",
  "api.fireworks.ai": "fireworks",
  "api.cohere.com": "cohere",
  "ai-gateway.vercel.sh": "vercel",
  "api.inceptionlabs.ai": "mercury",
  "api.siliconflow.com": "siliconflow",
  "api.radium.cloud": "radium",
};

/** Regional Bedrock hosts (Mantle + runtime) name the bedrock provider. */
export function providerIdForHost(hostname: string): BuiltInProviderId | null {
  const host = String(hostname || "").toLowerCase();
  if (HOST_PROVIDERS[host]) return HOST_PROVIDERS[host];
  if (/^bedrock-mantle\.[a-z0-9-]+\.api\.aws$/.test(host)) return "bedrock";
  if (/^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return "bedrock";
  return null;
}

/** Retired provider for a pasted endpoint, if any (never save these). */
export function retiredProviderForUrl(raw: string) {
  try {
    const host = new URL(String(raw || "")).hostname.toLowerCase();
    return Object.values(RETIRED_PROVIDERS).find((r) => r.host === host) ?? null;
  } catch { return null; }
}

/** Env var name -> provider, from the shared catalog (GROQ_API_KEY -> groq). */
const ENV_NAME_PROVIDERS: Record<string, BuiltInProviderId> = Object.fromEntries(
  Object.entries(PROVIDER_ENV_KEYS).flatMap(([id, names]) =>
    names.map((name) => [name, id as BuiltInProviderId])),
);

/** Strips endpoint suffixes so the base URL is what adapters append their paths to. */
export function normalizeBaseUrl(url: string, protocol?: WireProtocol): string {
  let u = url.trim().replace(/[)\].,;'"]+$/, "");
  // A base URL is persisted on the profile and shown back in the edit form,
  // so it must never carry secrets: strip embedded credentials and any
  // query/fragment (the paste path already does; the catalog/custom entry
  // path reaches storage through here only). Query auth cannot work as a
  // base anyway — adapters append paths after it.
  const parsed = (() => { try { return new URL(u); } catch { return null; } })();
  if (parsed) {
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      // URL serialization percent-encodes the Cloudflare {account_id}
      // template placeholder; restore it so resolution still finds it.
      u = parsed.toString().replace(/%7Baccount_id%7D/gi, "{account_id}");
    }
  } /* not a URL: fall through to string handling */
  u = u.replace(/\/+$/, "");
  u = u.replace(/\/(chat\/completions|responses|messages|models)$/i, "");
  u = u.replace(/\/models\/[^/]+:(stream)?generateContent$/i, "");
  if (protocol === "anthropic") u = u.replace(/\/v1$/i, "");
  return u;
}

function protocolFromUrl(parsed: URL): WireProtocol | null {
  const path = parsed.pathname;
  if (/\/responses\/?$/i.test(path)) return "openai-responses";
  if (/\/chat\/completions\/?$/i.test(path)) return "openai-chat";
  if (/\/v1\/messages\/?$/i.test(path) || parsed.hostname === "api.anthropic.com") return "anthropic";
  if (/generatecontent/i.test(path) || parsed.hostname === "generativelanguage.googleapis.com") return "gemini-native";
  return null;
}

/**
 * Stage A: deterministic pre-parser. Detects key prefixes, curl headers, URLs and model fields,
 * and replaces every detected secret with a {{SECRET_n}} placeholder.
 */
export function preParseProviderInput(input: string): PreParseResult {
  const notes: string[] = [];
  const secretMap: Record<string, string> = {};
  let redacted = String(input ?? "");
  let providerFromKey: BuiltInProviderId | null = null;
  let secretCount = 0;

  const remember = (secret: string) => {
    const existing = Object.entries(secretMap).find(([, v]) => v === secret);
    if (existing) return existing[0];
    const ref = "{{SECRET_" + secretCount++ + "}}";
    secretMap[ref] = secret;
    return ref;
  };

  // Every copy goes: a secret pasted in a header and again in a body must
  // not survive in redactedInput, which Stage B sends to an LLM.
  const redactAll = (secret: string) => {
    const ref = remember(secret);
    redacted = redacted.split(secret).join(ref);
    return ref;
  };
  // Credentials that are not provider API keys (URL userinfo passwords,
  // Basic blobs, cookies): remove from the Stage B view without capturing
  // them as a key the adapters would send as Bearer/header auth.
  const redactOnly = (value: string) => {
    if (value && !value.includes("{{")) redacted = redacted.split(value).join("{{REDACTED}}");
  };
  const looksLikePlaceholder = (v: string) =>
    v.startsWith("{{") || /^(your[-_]|xxx|\.\.\.|<|\$\{)/i.test(v);
  let assignedSecretRef = "";

  for (const { re, providerId } of KEY_PATTERNS) {
    redacted = redacted.replace(re, (m) => {
      if (!providerFromKey) providerFromKey = providerId;
      return remember(m);
    });
  }

  // Credential shapes that are not this provider's API key (payment/GitHub/
  // HuggingFace/AWS/Slack/npm keys, JWTs, PEM private keys): remove from
  // the Stage B view without capturing them as a key adapters would send
  // to the provider. An unterminated PEM block redacts to end of input.
  redacted = redacted.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    "{{REDACTED}}",
  );
  for (const re of [
    /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
    /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
    /\bhf_[A-Za-z0-9]{20,}/g,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
    /\bnpm_[A-Za-z0-9]{20,}/g,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  ]) redacted = redacted.replace(re, "{{REDACTED}}");

  // Credential query/fragment params (?token=, ?auth=, ?access_key=, #key=):
  // run before assignments so the value stops at & instead of swallowing
  // the rest of the query string. Session ids are removed, not captured.
  const QUERY_CREDENTIAL_NAMES = new Set([
    "key", "api_key", "apikey", "access_key", "accesskey",
    "access_token", "accesstoken", "auth_token", "authtoken",
    "token", "auth", "secret", "password", "session_id", "sessionid", "session",
    "sig", "signature", "credential", "credentials", "passwd",
    "private_key", "client_secret", "x_api_key",
  ]);
  let queryCredential = false;
  for (const q of redacted.matchAll(/[?&#;]([\w-]{1,64})=([^&\s"'#]+)/g)) {
    const name = q[1].toLowerCase().replace(/-/g, "_");
    if (!QUERY_CREDENTIAL_NAMES.has(name)) continue;
    if (looksLikePlaceholder(q[2]) || q[2].length < 8) continue;
    // Session ids and request signatures are not provider keys: remove
    // them without capturing.
    if (name.startsWith("session") || name === "sig" || name === "signature") { redactOnly(q[2]); continue; }
    queryCredential = true;
    const ref = redactAll(q[2]);
    if (!assignedSecretRef) assignedSecretRef = ref;
  }

  // Named assignments with unknown key formats: GROQ_API_KEY=...,
  // x-api-key: ... -- the name identifies the provider even when the key
  // Generic names also qualify: {"key": ...}, OPENAI_KEY=, secretKey:, auth:,
  // Authorization: <raw>. A name qualifies when its last word segment
  // (camelCase/snake_case/hyphen split) is key/token/secret/password/
  // passwd/auth/authorization/credential(s), or it carries secret/
  // password/passwd as a segment (secretValue). Segment matching
  // keeps MAX_TOKENS/tokenCount (budgets), authScheme and monkey readable.
  for (const m of redacted.matchAll(/\b([A-Za-z][\w-]{0,63})["']?\s*[:=]\s*["']?([^\s"',}\]]{8,})/g)) {
    const [, name, value] = m;
    const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]+/).filter(Boolean);
    const last = words[words.length - 1];
    const qualifies =
      ["key", "token", "secret", "password", "passwd", "auth", "authorization", "credential", "credentials"].includes(last) ||
      words.some((w) => ["secret", "password", "passwd"].includes(w));
    if (!qualifies) continue;
    if (looksLikePlaceholder(value)) continue;
    const ref = redactAll(value);
    if (!assignedSecretRef) assignedSecretRef = ref;
    if (!providerFromKey) providerFromKey = ENV_NAME_PROVIDERS[name.toUpperCase()] ?? null;
  }

  // Bare "Authorization: Bearer …" / "Bearer …" lines outside curl -H form.
  for (const m of [...redacted.matchAll(/\bBearer[\s:=]+([A-Za-z0-9._~+/=-]{8,})/g)]) {
    if (looksLikePlaceholder(m[1])) continue;
    const ref = redactAll(m[1]);
    if (!assignedSecretRef) assignedSecretRef = ref;
  }

  // URL userinfo passwords, bare Basic auth and Cookie headers carry
  // credentials none of the passes above see; all would otherwise reach
  // Stage B verbatim in redactedInput.
  for (const m of redacted.matchAll(/\bhttps?:\/\/[^\s/@:"']+:([^\s/@:"']+)@/gi)) {
    if (!looksLikePlaceholder(m[1])) redactOnly(m[1]);
  }
  for (const m of redacted.matchAll(/\bBasic\s+(?=[A-Za-z0-9+/=]*[0-9+/=])([A-Za-z0-9+/]{12,}={0,2})/g)) {
    redactOnly(m[1]);
  }
  for (const m of redacted.matchAll(/\b(?:Set-)?Cookie\s*:\s*["']?([^\r\n"']+)/gi)) {
    redactOnly(m[1].trim());
  }
  // curl -u user:pass / --user=user:pass: the password is not a provider key.
  for (const m of redacted.matchAll(/(?:^|\s)(?:-u|--user)(?:\s+|=)["']?[^:\s"']+:([^\s"']+)/g)) {
    if (!looksLikePlaceholder(m[1])) redactOnly(m[1]);
  }

  // curl style headers: -H "Authorization: Bearer X", -H "x-api-key: X", -H "x-goog-api-key: X"
  const headers: Record<string, string> = {};
  let headerSecret = "";
  let authScheme: AuthScheme | null = null;
  for (const m of redacted.matchAll(/-H\s+["']([^:"']+)\s*:\s*([^"']+)["']/gi)) {
    const name = m[1].trim();
    let value = m[2].trim();
    const bearer = value.match(/^Bearer\s+(.+)$/i);
    if (bearer) {
      value = bearer[1].trim();
      authScheme = "bearer";
    } else if (/^(x-api-key|api-key|x-goog-api-key)$/i.test(name)) {
      authScheme = "header";
    }
    if (/^\{\{SECRET_\d+\}\}$/.test(value)) headerSecret = value;
    else if (value.includes("{{REDACTED}}") || value.includes("{{SECRET_")) { /* already handled above */ }
    else if (/authorization|api-?key|auth|token|secret|password|cookie/i.test(name)) {
      // Unknown key format in an auth header: still treat it as a secret.
      if (value.length >= 8 && !looksLikePlaceholder(value)) {
        headerSecret = redactAll(value);
      }
    }
    headers[name.toLowerCase()] = /^\{\{SECRET_\d+\}\}$/.test(value) || headerSecret ? headerSecret || value : value;
  }

  if (queryCredential) authScheme = "query";

  const urlMatch = redacted.match(/https?:\/\/[^\s"'<>]+/i);
  let baseUrl = "";
  let protocolFromEndpoint: WireProtocol | null = null;
  let providerFromHost: BuiltInProviderId | null = null;
  if (urlMatch) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(urlMatch[0].replace(/[)\].,;'"]+$/, ""));
    } catch { parsed = null; /* fall through to string handling below */ }
    if (parsed) {
      protocolFromEndpoint = protocolFromUrl(parsed);
      if (parsed.username || parsed.password) {
        // Credentials embedded in the URL are never kept in a stored baseUrl.
        notes.push("Stripped credentials embedded in the pasted URL.");
        parsed.username = "";
        parsed.password = "";
      }
      parsed.search = "";
      parsed.hash = "";
      baseUrl = normalizeBaseUrl(parsed.toString());
      providerFromHost =
        providerIdForHost(parsed.hostname) ??
        (parsed.port === "11434" ? "ollama" : parsed.port === "1234" ? "lmstudio" : null);
    } else {
      baseUrl = normalizeBaseUrl(urlMatch[0].replace(/([?&])key=\{\{SECRET_\d+\}\}/i, "").replace(/[?&]$/, ""));
    }
  }

  const modelMatch =
    redacted.match(/"(?:model|model_name|modelId)"\s*:\s*"([^"]+)"/i) ||
    redacted.match(/\bmodel\s*[:=]\s*["']?([A-Za-z0-9._:\-\/]+)["']?/i) ||
    redacted.match(/models\/([A-Za-z0-9._-]+):(stream)?generateContent/i);
  const model = modelMatch ? modelMatch[1] : "";

  // A known host wins; an unknown (proxy) host does not erase a known key's
  // identity — the pasted endpoint is kept either way.
  const providerId: BuiltInProviderId = providerFromHost ?? providerFromKey ?? "custom";
  if (providerFromHost && providerFromKey && providerFromHost !== providerFromKey) {
    notes.push(`Endpoint host is ${providerFromHost} but the key looks like ${providerFromKey}; kept the endpoint.`);
  } else if (!providerFromHost && providerFromKey && baseUrl) {
    notes.push(`Key looks like ${providerFromKey}; kept your pasted endpoint.`);
  }
  const defaults = providerDefaults(providerId);
  const protocol: WireProtocol = protocolFromEndpoint ?? defaults.protocol;
  if (!baseUrl) baseUrl = defaults.baseUrl;
  baseUrl = normalizeBaseUrl(baseUrl, protocol);

  const refs = Object.keys(secretMap);
  const secretRef = headerSecret || assignedSecretRef || refs[0] || "";
  const local = !!defaults.local || /^https?:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal|\[::1\])/i.test(baseUrl);
  const scheme: AuthScheme = authScheme ?? (secretRef ? defaults.authScheme === "none" ? "bearer" : defaults.authScheme : local ? "none" : defaults.authScheme);

  let confidence: Confidence = "low";
  if ((secretRef || scheme === "none") && baseUrl && (providerId !== "custom" || model)) confidence = "high";
  else if (baseUrl || secretRef) confidence = "medium";
  if (providerId === "custom" && !model) notes.push("No model detected; choose one after probing.");

  return {
    draft: {
      providerId,
      protocol,
      authScheme: scheme,
      baseUrl,
      model: model || defaults.model,
      secretRef,
      headers: {},
      label: defaults.label,
    },
    confidence,
    // Final sweep through the one shared redactor: this module's own shape
    // list drifted behind it and leaked pplx-/ya29./glpat-/whsec_/wks_
    // shapes, signed-URL params and Token/ApiKey auth to Stage B.
    redactedInput: redactPreservingPlaceholders(redacted),
    secretMap,
    notes,
  };
}

/** Puts secrets back into a draft produced from redacted input (Stage B output). */
export function rehydrateSecrets<T extends { secretRef?: string; apiKey?: string }>(draft: T, secretMap: Record<string, string>): T & { apiKey: string } {
  const ref = draft.secretRef || "";
  const apiKey = secretMap[ref] ?? (draft.apiKey && secretMap[draft.apiKey]) ?? "";
  return { ...draft, apiKey };
}

/** JSON schema for Stage B extraction (secret-free input only). */
export const EXTRACTED_PROVIDER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["providerId", "protocol", "baseUrl", "model"],
  properties: {
    providerId: { type: "string", enum: PROVIDER_DEFAULTS.map((p) => p.id) },
    protocol: { type: "string", enum: ["anthropic", "openai-chat", "openai-responses", "gemini-native"] },
    authScheme: { type: "string", enum: ["bearer", "header", "query", "none"] },
    baseUrl: { type: "string" },
    model: { type: "string" },
    secretRef: { type: "string", description: "A {{SECRET_n}} placeholder from the redacted input" },
    label: { type: "string" },
  },
} as const;

export function fingerprintSecret(secret: string): string {
  // Non-reversible short fingerprint for display; the real hash is computed server-side with SHA-256.
  let h = 0x811c9dc5;
  for (let i = 0; i < secret.length; i++) {
    h ^= secret.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/* ───────────── catalog picker + one-step key entry ───────────── */

/** Providers offered in the picker, in display order (extras stay paste-detectable). */
export const CATALOG_PROVIDER_IDS = SHARED_CATALOG_PROVIDER_IDS as BuiltInProviderId[];

export const catalogProviders = (): ProviderDefaults[] =>
  CATALOG_PROVIDER_IDS.map((id) => providerDefaults(id));

/** Case-insensitive label/id search for the provider picker. */
export function searchProviders(query: string): ProviderDefaults[] {
  const q = query.trim().toLowerCase();
  const all = catalogProviders();
  if (!q) return all;
  return all.filter((p) => p.label.toLowerCase().includes(q) || p.id.includes(q));
}

export type KeyEntry = { apiKey?: string; baseUrl?: string; model?: string; label?: string; accountId?: string };

/** Validates a one-step key entry before any network call. Returns an error string or null. */
export function validateKeyEntry(id: BuiltInProviderId, entry: KeyEntry): string | null {
  const d = providerDefaults(id);
  if (d.authScheme !== "none" && !entry.apiKey?.trim()) return "Paste an API key first.";
  if (d.requiresAccountId && !entry.accountId?.trim()) return "Paste your Cloudflare account id too — it goes in the URL path.";
  if (id === "custom") {
    const url = entry.baseUrl?.trim() ?? "";
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return "Enter a valid base URL (https://…).";
    if (!entry.model?.trim()) return "Enter a model id.";
  }
  return null;
}

/**
 * Builds the saveProfile payload for a catalog pick. The raw key rides along
 * exactly once (host vault storage); it is never persisted client-side.
 */
export function catalogSavePayload(id: BuiltInProviderId, entry: KeyEntry, probedModels: string[] = []) {
  const d = providerDefaults(id);
  const models = probedModels.length ? probedModels : d.models;
  return {
    providerId: d.id,
    protocol: d.protocol,
    authScheme: d.authScheme,
    baseUrl: normalizeBaseUrl(entry.baseUrl?.trim() || resolveProviderBaseUrl(d, { accountId: entry.accountId }) || d.baseUrl, d.protocol),
    model: entry.model?.trim() || models[0] || d.model,
    models,
    label: entry.label?.trim() || d.label,
    ...(entry.apiKey?.trim() ? { apiKey: entry.apiKey.trim() } : {}),
    activate: true,
  };
}
