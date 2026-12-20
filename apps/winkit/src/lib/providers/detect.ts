/**
 * Provider identity, wire protocols and the 3-stage "Paste-to-Add" pre-parser (docs/notes/03).
 * Isomorphic and dependency-free so the browser, API routes and tests share one implementation.
 */

export type BuiltInProviderId =
  | "anthropic"
  | "openai"
  | "gemini"
  | "openrouter"
  | "xai"
  | "deepseek"
  | "groq"
  | "cerebras"
  | "nvidia"
  | "mistral"
  | "together"
  | "fireworks"
  | "cohere"
  | "vercel"
  | "mercury"
  | "zai"
  | "cloudflare"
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
  /**
   * Honest free-tier facts, verified 2026-12-19/20 against provider docs
   * (docs/research/2026-12-free-provider-catalog-verification.md, PR #153).
   * status: "free" = ongoing no-card tier; "trial" = time-boxed credit;
   * "not-free" = paid only; "local" = your hardware. Never label trial or
   * paid lanes "free" in UI copy.
   */
  freeTier?: { status: "free" | "trial" | "not-free" | "local"; card: boolean; note: string };
  /** Placeholder shown in the API-key field (never a real key). */
  keyHint?: string;
};

export const PROVIDER_DEFAULTS: ProviderDefaults[] = [
  { id: "anthropic", label: "Anthropic", protocol: "anthropic", authScheme: "header", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"], keyHint: "sk-ant-…" },
  { id: "openai", label: "OpenAI", protocol: "openai-responses", authScheme: "bearer", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1", models: ["gpt-4.1", "gpt-5", "gpt-4o", "o4-mini"], keyHint: "sk-…" },
  { id: "gemini", label: "Google Gemini", protocol: "gemini-native", authScheme: "header", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.8-flash", models: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"], keyHint: "AIza…", freeTier: { status: "free", card: false, note: "Free tier per project; limits in AI Studio; resets midnight PT; free-tier content may train Google products" } },
  { id: "openrouter", label: "OpenRouter", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", models: ["openrouter/free"], keyHint: "sk-or-…", freeTier: { status: "free", card: false, note: ":free models 20/min, 50/day (1,000/day after ~$10 credits); resets 00:00 UTC" } },
  { id: "xai", label: "xAI (Grok)", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.x.ai/v1", model: "grok-4", models: ["grok-4", "grok-code-fast-1"], keyHint: "xai-…" },
  { id: "deepseek", label: "DeepSeek", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", models: ["deepseek-chat", "deepseek-reasoner"], keyHint: "sk-…" },
  { id: "groq", label: "Groq", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"], keyHint: "gsk_…", freeTier: { status: "free", card: false, note: "Free plan per organization; dated reads disagree (30/min+1,000/day vs 10/min+100/day) — expect change" } },
  { id: "cerebras", label: "Cerebras", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cerebras.ai/v1", model: "gpt-oss-120b", models: ["gpt-oss-120b", "qwen-3.8-27b"], keyHint: "csk-…", freeTier: { status: "trial", card: true, note: "No permanent free tier: $5 trial credit, 30 days, verified payment method required" } },
  { id: "nvidia", label: "NVIDIA NIM", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://integrate.api.nvidia.com/v1", model: "meta/llama-3.3-70b-instruct", models: ["meta/llama-3.3-70b-instruct", "deepseek-ai/deepseek-v4.1-flash", "nvidia/nemotron-3-ultra-550b-a55b"], keyHint: "nvapi-…", freeTier: { status: "free", card: false, note: "Free Endpoint models ~40/min; trial terms: evaluation only, not production; content may train NVIDIA models" } },
  { id: "mistral", label: "Mistral", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-latest", models: ["mistral-small-latest", "mistral-large-4", "codestral-latest"], freeTier: { status: "not-free", card: true, note: "No free API tier (402 without prepaid credits); API terms are business-customers only" } },
  { id: "together", label: "Together", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.together.xyz/v1", model: "openai/gpt-oss-120b", models: ["openai/gpt-oss-120b", "Prism-ML/Ternary-Bonsai-27B"], freeTier: { status: "not-free", card: true, note: "No free tier or trial; $15 minimum first purchase" } },
  { id: "fireworks", label: "Fireworks", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", models: ["accounts/fireworks/models/llama-v3p3-70b-instruct", "accounts/fireworks/models/deepseek-r1"], keyHint: "fw_…" },
  { id: "cohere", label: "Cohere", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cohere.com/compatibility/v1", model: "command-a-03-2025", models: ["command-a-03-2025", "command-r-plus-08-2024"] },
  { id: "vercel", label: "Vercel AI Gateway", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://ai-gateway.vercel.sh/v1", model: "openai/gpt-4.1", models: ["openai/gpt-4.1", "anthropic/claude-sonnet-4.5", "google/gemini-3.8-flash"], keyHint: "vck_…" },
  { id: "mercury", label: "Mercury", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.inceptionlabs.ai/v1", model: "mercury-2", models: ["mercury-2", "mercury-coder"] },
  { id: "zai", label: "Z.AI (GLM)", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-4.7-flash", models: ["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"], freeTier: { status: "free", card: false, note: "glm-4.7-flash $0, 200K context, email-only signup; concurrency-limited (limits unpublished)" } },
  { id: "cloudflare", label: "Cloudflare Workers AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1", model: "@cf/openai/gpt-oss-120b", models: ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"], freeTier: { status: "free", card: false, note: "10,000 Neurons/day free, resets 00:00 UTC; replace {account_id} in the base URL with your Cloudflare account id" } },
  { id: "ollama", label: "Ollama (Local)", protocol: "openai-chat", authScheme: "none", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder", models: [], local: true, freeTier: { status: "local", card: false, note: "Runs on your machine; no key, no quota" } },
  { id: "lmstudio", label: "LM Studio", protocol: "openai-chat", authScheme: "none", baseUrl: "http://localhost:1234/v1", model: "local-model", models: [], local: true },
  { id: "custom", label: "Custom OpenAI-Compatible", protocol: "openai-chat", authScheme: "bearer", baseUrl: "", model: "", models: [] },
];

// https://inference-docs.cerebras.ai/support/deprecation
// https://openrouter.ai/collections/free-models
export function validateCatalog(entries: ProviderDefaults[]) {
  const ids = new Set<string>();
  for (const p of entries) {
    const invalid = p.models.some(m => !m || /\s/.test(m) ||
      (p.id === "cerebras" && ["llama-3.3-70b", "qwen-3-32b", "llama3.1-8b", "llama-3.1-8b"].includes(m)) ||
      // Retired ids (PR #153, checked 2026-12-20): Groq free Llama/Qwen shut
      // down 2026-08-16, Gemini 2.5 deprecated 2026-12-01, Together Turbo
      // removed from serverless 2026-10-22. Never ship these as defaults.
      ["llama-3.3-70b-versatile", "qwen/qwen3-32b", "gemini-2.5-pro", "gemini-2.5-flash", "meta-llama/Llama-3.3-70B-Instruct-Turbo"].includes(m));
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
  { re: /api\.cerebras\.ai/i, providerId: "cerebras" },
  { re: /integrate\.api\.nvidia\.com/i, providerId: "nvidia" },
  { re: /api\.mistral\.ai/i, providerId: "mistral" },
  { re: /api\.together\.xyz/i, providerId: "together" },
  { re: /api\.fireworks\.ai/i, providerId: "fireworks" },
  { re: /api\.cohere\.com/i, providerId: "cohere" },
  { re: /ai-gateway\.vercel\.sh/i, providerId: "vercel" },
  { re: /inceptionlabs/i, providerId: "mercury" },
  { re: /api\.z\.ai/i, providerId: "zai" },
  { re: /api\.cloudflare\.com/i, providerId: "cloudflare" },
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
export const CATALOG_PROVIDER_IDS: BuiltInProviderId[] = [
  "anthropic", "openai", "gemini", "openrouter", "xai", "deepseek", "groq", "cerebras",
  "nvidia", "mistral", "together", "fireworks", "cohere", "vercel", "zai", "cloudflare", "ollama", "custom",
];

export const catalogProviders = (): ProviderDefaults[] =>
  CATALOG_PROVIDER_IDS.map((id) => providerDefaults(id));

/** Case-insensitive label/id search for the provider picker. */
export function searchProviders(query: string): ProviderDefaults[] {
  const q = query.trim().toLowerCase();
  const all = catalogProviders();
  if (!q) return all;
  return all.filter((p) => p.label.toLowerCase().includes(q) || p.id.includes(q));
}

export type KeyEntry = { apiKey?: string; baseUrl?: string; model?: string; label?: string };

/** Validates a one-step key entry before any network call. Returns an error string or null. */
export function validateKeyEntry(id: BuiltInProviderId, entry: KeyEntry): string | null {
  const d = providerDefaults(id);
  if (d.authScheme !== "none" && !entry.apiKey?.trim()) return "Paste an API key first.";
  if (id === "cloudflare" && (entry.baseUrl ?? d.baseUrl).includes("{account_id}")) {
    return "Replace {account_id} in the base URL with your Cloudflare account id.";
  }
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
    baseUrl: normalizeBaseUrl(entry.baseUrl?.trim() || d.baseUrl, d.protocol),
    model: entry.model?.trim() || models[0] || d.model,
    models,
    label: entry.label?.trim() || d.label,
    ...(entry.apiKey?.trim() ? { apiKey: entry.apiKey.trim() } : {}),
    activate: true,
  };
}
