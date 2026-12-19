/**
 * Free / bring-your-own-key provider catalog + key validation (Winkit v2 lane C).
 *
 * One catalog for the six model-supply routes the v2 bar offers inline:
 * Gemini, OpenRouter, Groq, Mistral, Cerebras, Ollama (local). Free terms
 * were checked against provider docs via secondary sources on 2026-12-19;
 * anything not confirmed on the provider's own page is labeled as reported,
 * and limits that providers only show per-account are never invented here.
 *
 * Honest status as of that check:
 *  - gemini / openrouter / groq: a real ongoing free tier exists.
 *  - cerebras: NO permanent free tier — one-time $5 trial credit, 30 days,
 *    payment method required. Labeled "trial", never "free".
 *  - mistral: NO free API usage — Free mode is browser-only; API keys return
 *    HTTP 402 until pay-as-you-go/paid plan. Labeled "not-free"; a paid key
 *    still configures fine.
 *  - ollama: local, no key, no quota; cost is your hardware + download.
 *
 * Validation hits each provider's model-list endpoint with the key in a
 * header (never in a URL, never logged, never echoed in errors) and reports
 * which catalog free models the key can actually see. A models list proves
 * the key is accepted; it does not prove quota remains — a 429/402 at call
 * time is still possible and is translated by the gateway, not hidden here.
 */

export const FREE_PROVIDERS_VERIFIED_AT = "2026-12-19";

export const FREE_PROVIDERS = [
  {
    id: "gemini",
    label: "Google Gemini",
    protocol: "gemini-native",
    authScheme: "header",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    freeStatus: "free",
    defaultModel: "gemini-3.8-flash",
    freeModels: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"],
    limitsNote:
      "Free tier per Google Cloud project (not per key), no billing card needed. Google does not publish fixed free limits; your project's RPM/TPM/RPD are shown in AI Studio (developer reports ~20 requests/day on the main Flash model, ~500/day on Flash-Lite — reported, unverified). Free-tier prompts may be used to improve Google products.",
    keyHint: "AIza…",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai-chat",
    authScheme: "bearer",
    baseUrl: "https://openrouter.ai/api/v1",
    freeStatus: "free",
    defaultModel: "openrouter/free",
    // Live list rotates; validation filters the provider's own /models
    // response for :free ids instead of trusting this snapshot.
    freeModels: ["openrouter/free"],
    limitsNote:
      "Models ending in :free cost $0/token, capped at 20 requests/min and 50 requests/day (1,000/day once the account has bought $10 of credits, ever). Daily counter resets 00:00 UTC; failed attempts count.",
    keyHint: "sk-or-…",
  },
  {
    id: "groq",
    label: "Groq",
    protocol: "openai-chat",
    authScheme: "bearer",
    baseUrl: "https://api.groq.com/openai/v1",
    freeStatus: "free",
    defaultModel: "openai/gpt-oss-120b",
    freeModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    limitsNote:
      "Free plan, per organization: each chat model 10 requests/min, 100 requests/day, 8K tokens/min, 200K tokens/day (Groq rate-limits page read 2026-12-15; limits were cut from 30/min + 1,000/day earlier in December, so expect change). Llama chat models left the free plan in 2026.",
    keyHint: "gsk_…",
  },
  {
    id: "mistral",
    label: "Mistral",
    protocol: "openai-chat",
    authScheme: "bearer",
    baseUrl: "https://api.mistral.ai/v1",
    freeStatus: "not-free",
    defaultModel: "mistral-large-latest",
    freeModels: [],
    limitsNote:
      "No free API usage as of 2026-11: Free mode covers browser products only, and API keys return HTTP 402 until pay-as-you-go credits or a paid plan are added. A paid Mistral key works here; do not plan on it being free.",
    keyHint: "",
  },
  {
    id: "cerebras",
    label: "Cerebras",
    protocol: "openai-chat",
    authScheme: "bearer",
    baseUrl: "https://api.cerebras.ai/v1",
    freeStatus: "trial",
    defaultModel: "gpt-oss-120b",
    freeModels: [],
    trialModels: ["gpt-oss-120b", "qwen-3.8-27b"],
    limitsNote:
      "No permanent free tier: new accounts get a one-time $5 trial credit (payment method required) that expires after 30 days, then access pauses until credits are bought. Trial rate limits are tight (gpt-oss-120b: 5 requests/min, 1M tokens/day).",
    keyHint: "csk-…",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    protocol: "openai-chat",
    authScheme: "none",
    baseUrl: "http://127.0.0.1:11434/v1",
    freeStatus: "local",
    defaultModel: "",
    freeModels: [],
    limitsNote:
      "Runs on your machine: no key, no quota, no per-token cost. The cost is the one-time model download (GBs) and your hardware's speed. The helper installer picks a model for your RAM/VRAM tier.",
    keyHint: "",
  },
];

export function freeProvider(id) {
  return FREE_PROVIDERS.find((p) => p.id === String(id || "").toLowerCase()) || null;
}

/** Catalog view safe to serve to the browser: no secrets, terms labeled. */
export function freeProviderCatalog() {
  return {
    verifiedAt: FREE_PROVIDERS_VERIFIED_AT,
    providers: FREE_PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      protocol: p.protocol,
      authScheme: p.authScheme,
      baseUrl: p.baseUrl,
      freeStatus: p.freeStatus,
      defaultModel: p.defaultModel,
      freeModels: [...p.freeModels],
      ...(p.trialModels ? { trialModels: [...p.trialModels] } : {}),
      limitsNote: p.limitsNote,
      keyHint: p.keyHint,
    })),
  };
}

function modelsRequest(provider, apiKey) {
  if (provider.id === "gemini") {
    return { url: `${provider.baseUrl}/models`, headers: { "x-goog-api-key": apiKey } };
  }
  if (provider.id === "ollama") {
    return { url: "http://127.0.0.1:11434/api/tags", headers: {} };
  }
  return { url: `${provider.baseUrl}/models`, headers: { authorization: `Bearer ${apiKey}` } };
}

function extractModelIds(provider, json) {
  if (!json || typeof json !== "object") return [];
  if (provider.id === "ollama") {
    return (Array.isArray(json.models) ? json.models : []).map((m) => String(m?.name || m?.model || "")).filter(Boolean);
  }
  if (provider.id === "gemini") {
    return (Array.isArray(json.models) ? json.models : [])
      .map((m) => String(m?.name || "").replace(/^models\//, ""))
      .filter(Boolean);
  }
  const rows = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
  return rows.map((m) => String(m?.id || m?.name || "")).filter(Boolean);
}

/** Which of the provider's models are free for this key, from the live list. */
export function freeModelsFromList(provider, modelIds) {
  const ids = [...new Set(modelIds || [])];
  if (provider.id === "openrouter") {
    const free = ids.filter((id) => id.endsWith(":free"));
    return ["openrouter/free", ...free.filter((id) => id !== "openrouter/free")];
  }
  if (provider.id === "ollama") return ids; // everything pulled locally is free to run
  return provider.freeModels.filter((id) => ids.includes(id));
}

const STATUS_MEANING = {
  400: "the provider rejected the request shape",
  401: "the provider rejected this key (401) — check it was copied whole and belongs to this provider",
  402: "the provider wants payment (402) — this key has no usable credit/free allowance right now",
  403: "the provider refused this key (403) — it may lack permission, need verification, or be region-blocked",
  429: "rate limited (429) — the key may be fine, but the free allowance is exhausted for now; wait and retry",
};

/**
 * Validate a key against the provider's model-list endpoint.
 * Returns { ok, providerId, freeStatus, status, models, freeModels, error }.
 * The key is used only in the request header; it never appears in the
 * result, in errors, or in any log line this module produces (it logs none).
 * `deps.fetch` is injectable for tests; no network happens in unit tests.
 */
export async function validateProviderKey(providerId, apiKey, deps = {}) {
  const provider = freeProvider(providerId);
  if (!provider) return { ok: false, providerId: String(providerId || ""), status: 0, models: [], freeModels: [], error: `unknown provider "${String(providerId || "")}" (expected one of: ${FREE_PROVIDERS.map((p) => p.id).join(", ")})` };
  const key = String(apiKey || "").trim();
  if (provider.authScheme !== "none" && !key) {
    return { ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: 0, models: [], freeModels: [], error: `${provider.label} needs an API key to validate` };
  }
  const fetchFn = deps.fetch || fetch;
  const { url, headers } = modelsRequest(provider, key);
  let res;
  try {
    res = await fetchFn(url, { headers, signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
  } catch (e) {
    const detail = provider.id === "ollama"
      ? "Ollama did not answer at http://127.0.0.1:11434 — is it installed and running? (the helper installer sets it up)"
      : `could not reach ${provider.label} (${String(e?.name || "network error")}) — check your connection and retry`;
    return { ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: 0, models: [], freeModels: [], error: detail };
  }
  if (!res.ok) {
    return {
      ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: res.status,
      models: [], freeModels: [],
      error: STATUS_MEANING[res.status] || `${provider.label} returned HTTP ${res.status} for the model list`,
    };
  }
  const json = await res.json().catch(() => null);
  const models = extractModelIds(provider, json);
  const freeModels = freeModelsFromList(provider, models);
  return {
    ok: true, providerId: provider.id, freeStatus: provider.freeStatus, status: res.status,
    models, freeModels,
    error: null,
    note: provider.freeStatus === "not-free"
      ? "Key accepted, but Mistral has no free API usage — calls will 402 until credits/a paid plan are added."
      : provider.freeStatus === "trial"
        ? "Key accepted. Cerebras access is a time-boxed trial credit, not a permanent free tier."
        : "Key accepted. A model list does not prove quota remains; free limits still apply per the catalog note.",
  };
}
