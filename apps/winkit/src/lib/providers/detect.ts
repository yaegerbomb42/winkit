/**
 * Provider identity, wire protocols and the 3-stage "Paste-to-Add" pre-parser (docs/notes/03).
 * Isomorphic so the browser, API routes and tests share one implementation.
 * The catalog itself lives in shared/providers.mjs (single source of truth);
 * this module re-exports it typed and adds parsing/picker logic.
 */
import {
  PROVIDER_DEFAULTS as SHARED_PROVIDER_DEFAULTS,
  CATALOG_PROVIDER_IDS as SHARED_CATALOG_PROVIDER_IDS,
  RETIRED_MODELS,
  resolveProviderBaseUrl,
} from "../../../shared/providers.mjs";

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

const HOST_HINTS: { re: RegExp; providerId: BuiltInProviderId }[] = [
  { re: /api\.anthropic\.com/i, providerId: "anthropic" },
  { re: /openrouter\.ai/i, providerId: "openrouter" },
  { re: /api\.openai\.com/i, providerId: "openai" },
  { re: /generativelanguage\.googleapis\.com/i, providerId: "gemini" },
  { re: /api\.groq\.com/i, providerId: "groq" },
  { re: /api\.x\.ai/i, providerId: "xai" },
  { re: /api\.deepseek\.com/i, providerId: "deepseek" },
  { re: /api\.z\.ai/i, providerId: "zai" },
  { re: /api\.cloudflare\.com/i, providerId: "cloudflare" },
  { re: /api\.cerebras\.ai/i, providerId: "cerebras" },
  { re: /integrate\.api\.nvidia\.com/i, providerId: "nvidia" },
  { re: /api\.mistral\.ai/i, providerId: "mistral" },
  { re: /api\.together\.xyz/i, providerId: "together" },
  { re: /api\.fireworks\.ai/i, providerId: "fireworks" },
  { re: /api\.cohere\.com/i, providerId: "cohere" },
  { re: /ai-gateway\.vercel\.sh/i, providerId: "vercel" },
  { re: /inceptionlabs/i, providerId: "mercury" },
  { re: /api\.siliconflow\.com/i, providerId: "siliconflow" },
  { re: /:11434\b/, providerId: "ollama" },
  { re: /:1234\b/, providerId: "lmstudio" },
];

/** Strips endpoint suffixes so the base URL is what adapters append their paths to. */
export function normalizeBaseUrl(url: string, protocol?: WireProtocol): string {
  let u = url.trim().replace(/[)\].,;'"]+$/, "").replace(/\/+$/, "");
  u = u.replace(/\/(chat\/completions|responses|messages|models)$/i, "");
  u = u.replace(/\/models\/[^/]+:(stream)?generateContent$/i, "");
  if (protocol === "anthropic") u = u.replace(/\/v1$/i, "");
  return u;
}

function protocolFromUrl(url: string): WireProtocol | null {
  if (/\/responses\/?$/i.test(url)) return "openai-responses";
  if (/\/chat\/completions\/?$/i.test(url)) return "openai-chat";
  if (/\/v1\/messages\/?$/i.test(url) || /anthropic/i.test(url)) return "anthropic";
  if (/generatecontent/i.test(url) || /generativelanguage/i.test(url)) return "gemini-native";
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

  for (const { re, providerId } of KEY_PATTERNS) {
    redacted = redacted.replace(re, (m) => {
      if (!providerFromKey) providerFromKey = providerId;
      return remember(m);
    });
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
    else if (/authorization/i.test(name) || /api-key/i.test(name)) {
      // Unknown key format in an auth header: still treat it as a secret.
      if (value.length >= 8) {
        const ref = remember(value);
        redacted = redacted.replace(value, ref);
        headerSecret = ref;
      }
    }
    headers[name.toLowerCase()] = /^\{\{SECRET_\d+\}\}$/.test(value) || headerSecret ? headerSecret || value : value;
  }

  // key= query parameter
  const q = redacted.match(/[?&]key=([^\s"'&]+)/i);
  if (q) {
    authScheme = "query";
    if (!/^\{\{SECRET_\d+\}\}$/.test(q[1]) && q[1].length >= 8) {
      const ref = remember(q[1]);
      redacted = redacted.replace(q[1], ref);
    }
  }

  const urlMatch = redacted.match(/https?:\/\/[^\s"'<>]+/i);
  let baseUrl = "";
  let protocolFromEndpoint: WireProtocol | null = null;
  let providerFromHost: BuiltInProviderId | null = null;
  if (urlMatch) {
    protocolFromEndpoint = protocolFromUrl(urlMatch[0].replace(/[?].*$/, ""));
    baseUrl = normalizeBaseUrl(urlMatch[0].replace(/([?&])key=\{\{SECRET_\d+\}\}/i, "").replace(/[?&]$/, ""));
    providerFromHost = HOST_HINTS.find((h) => h.re.test(baseUrl))?.providerId ?? "custom";
  }

  const modelMatch =
    redacted.match(/"(?:model|model_name|modelId)"\s*:\s*"([^"]+)"/i) ||
    redacted.match(/\bmodel\s*[:=]\s*["']?([A-Za-z0-9._:\-\/]+)["']?/i) ||
    redacted.match(/models\/([A-Za-z0-9._-]+):(stream)?generateContent/i);
  const model = modelMatch ? modelMatch[1] : "";

  const providerId: BuiltInProviderId = providerFromHost ?? providerFromKey ?? "custom";
  const defaults = providerDefaults(providerId);
  const protocol: WireProtocol = protocolFromEndpoint ?? defaults.protocol;
  if (!baseUrl) baseUrl = defaults.baseUrl;
  baseUrl = normalizeBaseUrl(baseUrl, protocol);

  const refs = Object.keys(secretMap);
  const secretRef = headerSecret || refs[0] || "";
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
    redactedInput: redacted,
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
