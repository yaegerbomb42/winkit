/**
 * THE provider catalog — single source of truth (CEO cycle 3).
 *
 * Free-tier facts used to be copied across four drifted files
 * (root index.html PROVIDERS, apps+server detect.ts, free-providers.mjs,
 * import-provider-keys.mjs, ignition FREE_PATHS). They now live here and
 * everywhere else re-exports or derives:
 *   - src/lib/providers/detect.ts        re-exports PROVIDER_DEFAULTS
 *   - src/lib/ignition.ts                re-exports FREE_PATHS
 *   - shared/free-providers.mjs          derives FREE_PROVIDERS from FREE_TIER
 *   - scripts/import-provider-keys.mjs   derives its table from PROVIDER_ENV_KEYS
 *   - root index.html                    cannot import (single-file client), so
 *     tests/winkit-v2-ui.test.mjs asserts its notes/models/pace match FREE_TIER
 *
 * This file exists identically in apps/winkit/shared/ and
 * server/winkit/shared/ (the two trees mirror); a no-drift test asserts the
 * copies are byte-identical. Edit both, or edit one and copy it over.
 *
 * Facts checked 2026-12-20 against provider docs/pricing pages
 * (docs/research/2026-12-free-provider-catalog-verification.md). Free tiers
 * change without notice: model lists here are a ranking hint, and every
 * validate path intersects them with the provider's live /models list.
 * Never trust this list at runtime over the endpoint.
 */

export const PROVIDERS_VERIFIED_AT = "2026-12-21";

/** Cloudflare Workers AI needs the account id in the URL path (second credential). */
export const CLOUDFLARE_BASE_TEMPLATE =
  "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1";

export function cloudflareBaseUrl(accountId) {
  const id = String(accountId || "").trim();
  if (!id) return null;
  return CLOUDFLARE_BASE_TEMPLATE.replace("{account_id}", encodeURIComponent(id));
}

/** Resolve a provider base URL, substituting {account_id} when required. */
export function resolveProviderBaseUrl(provider, { accountId } = {}) {
  const base = typeof provider === "string" ? provider : provider?.baseUrl || "";
  if (!base.includes("{account_id}")) return base;
  return cloudflareBaseUrl(accountId);
}

export const PROVIDER_DEFAULTS = [
  { id: "anthropic", label: "Anthropic", protocol: "anthropic", authScheme: "header", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5", models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"], keyHint: "sk-ant-…" },
  { id: "openai", label: "OpenAI", protocol: "openai-responses", authScheme: "bearer", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1", models: ["gpt-4.1", "gpt-5", "gpt-4o", "o4-mini"], keyHint: "sk-…" },
  { id: "gemini", label: "Google Gemini", protocol: "gemini-native", authScheme: "header", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.8-flash", models: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"], keyHint: "AIza…" },
  { id: "openrouter", label: "OpenRouter", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", models: ["openrouter/free"], keyHint: "sk-or-…" },
  { id: "xai", label: "xAI (Grok)", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.x.ai/v1", model: "grok-4", models: ["grok-4", "grok-code-fast-1"], keyHint: "xai-…" },
  { id: "deepseek", label: "DeepSeek", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", models: ["deepseek-chat", "deepseek-reasoner"], keyHint: "sk-…" },
  { id: "groq", label: "Groq", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"], keyHint: "gsk_…" },
  { id: "zai", label: "Z.AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-4.7-flash", models: ["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"] },
  { id: "cloudflare", label: "Cloudflare Workers AI", protocol: "openai-chat", authScheme: "bearer", baseUrl: CLOUDFLARE_BASE_TEMPLATE, model: "@cf/openai/gpt-oss-120b", models: ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"], requiresAccountId: true },
  { id: "cerebras", label: "Cerebras", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cerebras.ai/v1", model: "gpt-oss-120b", models: ["gpt-oss-120b", "qwen-3.8-27b"], keyHint: "csk-…" },
  { id: "nvidia", label: "NVIDIA NIM", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://integrate.api.nvidia.com/v1", model: "nvidia/nemotron-3-ultra-550b-a55b", models: ["nvidia/nemotron-3-ultra-550b-a55b"], keyHint: "nvapi-…" },
  { id: "mistral", label: "Mistral", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest", models: ["mistral-large-latest", "codestral-latest", "mistral-medium-latest"] },
  { id: "together", label: "Together", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.together.xyz/v1", model: "openai/gpt-oss-120b", models: ["openai/gpt-oss-120b", "deepseek-ai/DeepSeek-R1"] },
  { id: "fireworks", label: "Fireworks", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", models: ["accounts/fireworks/models/llama-v3p3-70b-instruct", "accounts/fireworks/models/deepseek-r1"], keyHint: "fw_…" },
  { id: "cohere", label: "Cohere", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.cohere.com/compatibility/v1", model: "command-a-03-2025", models: ["command-a-03-2025", "command-r-plus-08-2024"] },
  { id: "vercel", label: "Vercel AI Gateway", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://ai-gateway.vercel.sh/v1", model: "openai/gpt-4.1", models: ["openai/gpt-4.1", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-pro"], keyHint: "vck_…" },
  { id: "mercury", label: "Mercury", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.inceptionlabs.ai/v1", model: "mercury-2", models: ["mercury-2", "mercury-coder"] },
  { id: "siliconflow", label: "SiliconFlow", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.siliconflow.com/v1", model: "Qwen/Qwen3-8B", models: ["Qwen/Qwen3-8B", "deepseek-ai/DeepSeek-R1-0528-Qwen3-8B"] },
  { id: "bedrock", label: "AWS Bedrock (Mantle)", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://bedrock-mantle.us-east-1.api.aws/v1", model: "openai.gpt-oss-120b", models: ["openai.gpt-oss-120b", "openai.gpt-oss-20b"] },
  { id: "radium", label: "Radium", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.radium.cloud/v1", model: "tycho-1.0", models: ["tycho-1.0"] },
  { id: "ollama", label: "Ollama (Local)", protocol: "openai-chat", authScheme: "none", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder", models: [], local: true },
  { id: "lmstudio", label: "LM Studio", protocol: "openai-chat", authScheme: "none", baseUrl: "http://localhost:1234/v1", model: "local-model", models: [], local: true },
  { id: "custom", label: "Custom OpenAI-Compatible", protocol: "openai-chat", authScheme: "bearer", baseUrl: "", model: "", models: [] },
];

/** Providers offered in the picker, in display order (extras stay paste-detectable). */
export const CATALOG_PROVIDER_IDS = [
  "anthropic", "openai", "gemini", "openrouter", "xai", "deepseek", "groq", "zai",
  "cloudflare", "cerebras", "nvidia", "mistral", "together", "fireworks", "cohere",
  "vercel", "bedrock", "radium", "ollama", "custom",
];

/**
 * Free-tier facts per provider that has (or is mistaken for having) one.
 * status: "free" | "trial" | "not-free" | "local". Only "free"/"local" may
 * appear in FREE_PATHS. paceMs is the root client's request pacing.
 */
export const FREE_TIER = {
  gemini: {
    status: "free", cardRequired: false, paceMs: 7000,
    freeModels: ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.1-flash-lite", "gemini-4-hydrogen", "gemini-3.6-flash"],
    note: "Free tier per Google Cloud project (not per key), no billing card needed. Google does not publish fixed free limits; your project's RPM/TPM/RPD are shown in AI Studio (developer reports ~20 requests/day on the main Flash model, ~500/day on Flash-Lite — reported, unverified). Free-tier prompts may be used to improve Google products. Daily limits reset at midnight Pacific.",
  },
  openrouter: {
    status: "free", cardRequired: false, paceMs: 3500,
    freeModels: ["openrouter/free"],
    note: "Models ending in :free cost $0/token, capped at 20 requests/min and 50 requests/day (1,000/day once the account has bought about $10 of credits, ever). Daily counter resets 00:00 UTC; failed attempts count. The free list rotates and is read live from /models at validate time.",
  },
  groq: {
    status: "free", cardRequired: false, paceMs: 2000,
    freeModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"],
    note: "Free plan, per organization (not per key), no card: 30 requests/minute, 1,000 requests/day, 8,000 tokens/minute and 200,000 tokens/day per chat model. Llama chat models left the free plan in 2026.",
  },
  zai: {
    status: "free", cardRequired: false, paceMs: 3000,
    freeModels: ["glm-4.7-flash", "glm-4.5-flash", "glm-4.6v-flash"],
    note: "Free Flash models, no card (email signup): glm-4.7-flash has a 200K context window. Limits are concurrency-based and unpublished (roughly 1 concurrent request reported) — Winkit paces and never parallelises turns on it. glm-5.3-flash is paid despite the name and is not offered.",
  },
  cloudflare: {
    status: "free", cardRequired: false, paceMs: 1000,
    freeModels: ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
    note: "Workers AI free allocation: 10,000 Neurons/day on the Workers Free plan, no card, resetting 00:00 UTC; further calls fail until reset. Needs two credentials: an API token plus your Cloudflare account id (it goes in the URL path). The free-eligible model list changes, so it is intersected with the live /models list at validate time.",
  },
  cerebras: {
    status: "trial", cardRequired: true, paceMs: 3000,
    freeModels: [], trialModels: ["gpt-oss-120b", "qwen-3.8-27b"],
    note: "No permanent free tier: new accounts get a one-time $5 trial credit (verified payment method required) that expires after 30 days, then access pauses until credits are bought. Trial rate limits are tight (gpt-oss-120b: 5 requests/min, 1M tokens/day).",
  },
  mistral: {
    status: "not-free", cardRequired: true, paceMs: 1200,
    freeModels: [],
    note: "No free API usage: Free mode covers browser products only, and API keys return HTTP 402 until pay-as-you-go credits or a paid plan are added. A paid Mistral key works here; do not plan on it being free.",
  },
  together: {
    status: "not-free", cardRequired: true, paceMs: 1200,
    freeModels: [],
    note: "No free tier and no free trial; $15 minimum first purchase. Listed for users who already hold credits. Prompt storage has been on by default — check Organization privacy settings.",
  },
  nvidia: {
    status: "free", cardRequired: false, paceMs: 2000,
    freeModels: ["nvidia/nemotron-3-ultra-550b-a55b"],
    note: "Free Endpoints at up to ~40 requests/min, no card — but NVIDIA's Trial Terms limit use to internal testing/evaluation, not production, and submitted content may be used to improve NVIDIA products. Kept out of the default first-run paths for that reason.",
  },
  siliconflow: {
    status: "not-free", cardRequired: false, paceMs: 1200,
    freeModels: [],
    note: "International site: $1 signup credit, then pay-as-you-go. The genuinely free models on the mainland-China site require Chinese-ID real-name verification, so they are not advertised as free here.",
  },
  bedrock: {
    status: "not-free", cardRequired: true, paceMs: 1200,
    freeModels: [],
    note: "Paid AWS usage (startup credits can offset it, but it is not a free tier). Mantle is OpenAI-compatible with a Bedrock API key as bearer token; the default endpoint is us-east-1 — edit the base URL to your key's region (bedrock-mantle.<region>.api.aws/v1) and enable model access there. Short-term Bedrock keys expire within 12 hours; long-term keys are exploration-only per AWS. Live-verified 2026-12-21: openai.gpt-oss-120b replied through the daemon.",
  },
  radium: {
    status: "trial", cardRequired: false, paceMs: 1000,
    freeModels: [], trialModels: ["tycho-1.0"],
    note: "Not free: new accounts get $25 trial credit, then Tycho is $0.10/M input + $1.50/M output (cached input $0.02/M), 128K context, text-only, positioned for classification/extraction/routing — not multi-step coding. Live-verified working 2026-12-21 (tycho-1.0).",
  },
  ollama: {
    status: "local", cardRequired: false, paceMs: 0,
    freeModels: [],
    note: "Runs on your machine: no key, no quota, no per-token cost. The cost is the one-time model download (GBs) and your hardware's speed.",
  },
  lmstudio: {
    status: "local", cardRequired: false, paceMs: 0,
    freeModels: [],
    note: "Runs on your machine: no key, no quota, no per-token cost. The cost is the one-time model download (GBs) and your hardware's speed.",
  },
};

/** Retired model ids that must never re-enter a catalog (guard list, dated 2026-12-20). */
export const RETIRED_MODELS = {
  cerebras: ["llama-3.3-70b", "qwen-3-32b", "llama3.1-8b", "llama-3.1-8b"],
  groq: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "qwen/qwen3-32b"],
  together: ["meta-llama/Llama-3.3-70B-Instruct-Turbo"],
  // Live-probed 2026-12-23: llama-3.3-70b-instruct EOL 2026-08-26 (HTTP 410),
  // deepseek-r1 HTTP 404 on integrate.api.nvidia.com; nemotron-3-ultra verified ok.
  nvidia: ["meta/llama-3.3-70b-instruct", "deepseek-ai/deepseek-r1"],
};

/**
 * First-run paths a user with no paid account can actually finish, ordered
 * by time-to-first-token. Cerebras is deliberately absent (card-required
 * trial, not free); NVIDIA is absent (trial terms: evaluation only).
 */
export const FREE_PATHS = [
  { providerId: "groq", label: "Groq", note: "Free tier, very fast open models", getKey: "console.groq.com/keys" },
  { providerId: "gemini", label: "Google Gemini", note: "Free tier with generous daily limits", getKey: "aistudio.google.com/apikey" },
  { providerId: "zai", label: "Z.AI", note: "Free GLM-4.7-Flash, 200K context, no card", getKey: "z.ai/manage-apikey/apikey-list" },
  { providerId: "cloudflare", label: "Cloudflare Workers AI", note: "10,000 free Neurons/day, no card (needs account id)", getKey: "dash.cloudflare.com/profile/api-tokens" },
  { providerId: "openrouter", label: "OpenRouter", note: "Free models with a :free suffix", getKey: "openrouter.ai/keys" },
  { providerId: "ollama", label: "Ollama (Local)", note: "No key, no account — runs on your machine", getKey: "ollama.com/download" },
];

/** Env var names import-provider-keys reads per provider (names only, never values). */
export const PROVIDER_ENV_KEYS = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY_1"],
  openrouter: ["OPENROUTER_API_KEY_PAID", "OPENROUTER_API_KEY", "OPENROUTER_API_KEY_1"],
  groq: ["GROQ_API_KEY", "GROQ_API_KEY_1"],
  zai: ["ZAI_API_KEY", "Z_AI_API_KEY"],
  cloudflare: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_WORKERS_AI_TOKEN"],
  xai: ["XAI_API_KEY"],
  nvidia: ["NVIDIA_API_KEY", "NVIDIA_API_KEY_1"],
  mercury: ["INCEPTION_API_KEY", "INCEPTION_API_KEY_1", "INCEPTION_API_KEY_2"],
  mistral: ["MISTRAL_API_KEY", "MISTRAL_API_KEY_1"],
  cerebras: ["CEREBRAS_API_KEY", "CEREBRAS_API_KEY_1"],
  cohere: ["COHERE_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  siliconflow: ["SILICONFLOW_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  vercel: ["AI_GATEWAY_API_KEY"],
  bedrock: ["AWS_BEARER_TOKEN_BEDROCK"],
  radium: ["RADIUM_API_KEY"],
};

/**
 * Providers that used to work and must never be offered as live/free again.
 * GitHub Models was fully retired 2026-07-30 (playground, catalog, inference
 * API and BYOK); models.github.ai now answers a plain "OK" with no models.
 * Kept here so paste detection can say so honestly instead of saving a dead
 * profile. Verified 2026-12-21.
 */
export const RETIRED_PROVIDERS = {
  "github-models": {
    label: "GitHub Models",
    host: "models.github.ai",
    retiredAt: "2026-07-30",
    note: "GitHub Models was fully retired on 2026-07-30 — its inference API no longer serves models. Use OpenRouter free, Groq, Gemini, or a local Ollama lane instead. Nothing was saved.",
  },
};

export const providerById = (id) =>
  PROVIDER_DEFAULTS.find((p) => p.id === String(id || "").toLowerCase()) || null;
