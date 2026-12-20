/**
 * Free / bring-your-own-key provider catalog + key validation (Winkit v2 lane C).
 *
 * Validation for the free/BYO model-supply routes: Gemini, OpenRouter,
 * Groq, Z.AI, Cloudflare Workers AI, Mistral, Cerebras, Ollama (local).
 * Catalog facts are derived from shared/providers.mjs (single source of
 * truth, checked 2026-12-20); this module owns only validation logic.
 * anything not confirmed on the provider's own page is labeled as reported,
 * and limits that providers only show per-account are never invented here.
 *
 * Honest status as of that check:
 *  - gemini / openrouter / groq / zai / cloudflare: a real ongoing free tier
 *    exists (Cloudflare also needs the account id, a second credential).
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

import { PROVIDER_DEFAULTS, FREE_TIER, PROVIDERS_VERIFIED_AT, resolveProviderBaseUrl } from "./providers.mjs";

export const FREE_PROVIDERS_VERIFIED_AT = PROVIDERS_VERIFIED_AT;

/** Providers offered as free/BYO routes, in display order. Facts come from
 *  shared/providers.mjs FREE_TIER — edit there, never here. */
const FREE_PROVIDER_IDS = ["gemini", "openrouter", "groq", "zai", "cloudflare", "mistral", "cerebras", "ollama"];

export const FREE_PROVIDERS = FREE_PROVIDER_IDS.map((id) => {
  const d = PROVIDER_DEFAULTS.find((p) => p.id === id);
  const f = FREE_TIER[id];
  return {
    id: d.id,
    label: d.label,
    protocol: d.protocol,
    authScheme: d.authScheme,
    baseUrl: id === "ollama" ? "http://127.0.0.1:11434/v1" : d.baseUrl,
    freeStatus: f.status,
    defaultModel: id === "ollama" ? "" : d.model,
    freeModels: [...f.freeModels],
    ...(f.trialModels ? { trialModels: [...f.trialModels] } : {}),
    ...(d.requiresAccountId ? { requiresAccountId: true } : {}),
    limitsNote: f.note,
    keyHint: d.keyHint || "",
  };
});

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
      ...(p.requiresAccountId ? { requiresAccountId: true } : {}),
      limitsNote: p.limitsNote,
      keyHint: p.keyHint,
    })),
  };
}

function modelsRequest(provider, apiKey, accountId) {
  if (provider.id === "gemini") {
    return { url: `${provider.baseUrl}/models`, headers: { "x-goog-api-key": apiKey } };
  }
  if (provider.id === "ollama") {
    return { url: "http://127.0.0.1:11434/api/tags", headers: {} };
  }
  const base = resolveProviderBaseUrl(provider, { accountId });
  return { url: `${base}/models`, headers: { authorization: `Bearer ${apiKey}` } };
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

/**
 * Model-list bodies are untrusted (a compromised/misrouted endpoint, a
 * captive portal, a proxy error page): never buffer one without bound.
 * Cap matches the provider probe (src/lib/providers/probe.ts). The model
 * count returned to callers is likewise capped (estimate: real catalogs
 * list hundreds, not tens of thousands); free-model intersection runs on
 * the full parsed list before the cap so a free id late in a long list
 * is never dropped.
 */
export const MAX_MODELS_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_MODELS_RETURNED = 1000;
const MAX_MODEL_ID_CHARS = 256;

/** Read a response body with a hard byte cap. Returns the text, or null
 * when the body exceeds the cap (stream cancelled past the cap).
 * Falls back to res.json() for body-less test doubles. */
async function readBodyCapped(res, maxBytes = MAX_MODELS_BODY_BYTES) {
  if (!res.body || typeof res.body.getReader !== "function") {
    if (typeof res.json === "function") {
      const json = await res.json().then((j) => j, () => undefined);
      return json === undefined ? "" : JSON.stringify(json);
    }
    return "";
  }
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body.cancel().then(() => true, () => false);
    return null;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().then(() => true, () => false);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Best-effort body cancel so an error response never holds the socket. */
async function cancelBody(res) {
  if (res.body && typeof res.body.cancel === "function") {
    await res.body.cancel().then(() => true, () => false);
  }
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
  if (provider.requiresAccountId && !String(deps.accountId || "").trim()) {
    return { ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: 0, models: [], freeModels: [], error: `${provider.label} needs your Cloudflare account id as well as the API token — the account id goes in the URL path` };
  }
  const fetchFn = deps.fetch || fetch;
  const { url, headers } = modelsRequest(provider, key, deps.accountId);
  let res;
  try {
    // redirect:"error" — fetch strips Authorization cross-origin but NOT
    // custom key headers (x-goog-api-key), so following a redirect could
    // hand the key to whatever host the endpoint names. Catalog baseUrls
    // never legitimately redirect a model list.
    res = await fetchFn(url, { headers, redirect: "error", signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
  } catch (e) {
    const detail = provider.id === "ollama"
      ? "Ollama did not answer at http://127.0.0.1:11434 — is it installed and running? (the helper installer sets it up)"
      : `could not reach ${provider.label} (${String(e?.name || "network error")}) — check your connection and retry`;
    return { ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: 0, models: [], freeModels: [], error: detail };
  }
  if (!res.ok) {
    await cancelBody(res);
    return {
      ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: res.status,
      models: [], freeModels: [],
      error: STATUS_MEANING[res.status] || `${provider.label} returned HTTP ${res.status} for the model list`,
    };
  }
  const text = await readBodyCapped(res).then((t) => t, () => "");
  if (text === null) {
    return {
      ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: res.status,
      models: [], freeModels: [],
      error: `${provider.label} returned a model list larger than ${MAX_MODELS_BODY_BYTES} bytes — refusing to buffer it; the endpoint may be misrouted`,
    };
  }
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  if (!json || typeof json !== "object") {
    // A 200 with a non-JSON body (captive portal, proxy error page) does
    // not prove the key was accepted — never report it as such.
    return {
      ok: false, providerId: provider.id, freeStatus: provider.freeStatus, status: res.status,
      models: [], freeModels: [],
      error: `${provider.label} answered HTTP ${res.status} but not with a model list — the key was not proven accepted; check the connection and retry`,
    };
  }
  const allModels = extractModelIds(provider, json).filter((id) => id.length <= MAX_MODEL_ID_CHARS);
  const freeModels = freeModelsFromList(provider, allModels).slice(0, MAX_MODELS_RETURNED);
  const models = allModels.slice(0, MAX_MODELS_RETURNED);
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
