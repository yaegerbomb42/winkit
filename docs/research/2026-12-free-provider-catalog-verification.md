# Free Provider Catalog Verification — December 2026

**Scope.** Verify the December 2026 free tier of 11 providers against their own docs/pricing pages, then diff
the result against Winkit's in-repo catalogs.

**Method.** Public docs and pricing pages only. No API keys were used, no accounts were created, no requests
were sent to any provider endpoint. Where a provider does not publish a number, this report says so rather than
filling the gap from a blog. Every row carries the page it came from and the date this session read it
(2026-12-20, via search index snapshots whose own read dates are quoted where they differ).

**Confidence labels used throughout:**

| Label | Meaning |
|---|---|
| **docs** | Read off the provider's own docs/pricing page (or a verbatim quote of it). |
| **3rd-party** | A third party's dated read of the provider page. Not re-verified by this session — no sign-in used. |
| **estimate** | Arithmetic or judgment by this session, explicitly not a provider claim. |

**The one structural finding up front.** Four of the eleven "free providers" in the shared brief are not free
tiers at all in December 2026: **Mistral** (no API access on Free since ~2026-11-05), **Cerebras** (card-gated
30-day trial, no permanent tier), **Together** (no free tier, $15 minimum first purchase), and **HuggingFace**
(free accounts lost their included inference credits on 2026-10-15). A fifth, **SiliconFlow**, is only free on
its mainland-China site, gated behind Chinese-ID real-name verification. That leaves six usable free lanes —
Gemini, OpenRouter, Groq, NVIDIA NIM, Cloudflare Workers AI, Z.AI — and one paid-but-cheap lane, SiliconFlow
international.

---

## 1. Verification table

### 1.1 Google Gemini

| Field | Value | Source | Label |
|---|---|---|---|
| Free model IDs | `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, Gemma 4 | Gemini API pricing page, "Free of charge" column | docs |
| Not free | `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`, `gemini-3.1-pro-preview` | Pricing page | docs |
| Deprecated | `gemini-2.5-pro` → routes to 3.8 Flash; `gemini-2.5-flash` → routes to 3.5 Flash-Lite, since 2026-12-01 | Pricing page | docs |
| Context window | 1M input on 3.x/4.x; max output 65,536 | Pricing / model pages | 3rd-party |
| Tool calling | Yes — `functionDeclarations` on native, `tools` on the OpenAI-compat surface | API docs | docs |
| RPM / TPM / RPD | **Not published per model.** Google says limits depend on tier + account and "can be viewed in Google AI Studio"; "Specified rate limits are not guaranteed and actual capacity may vary" | Rate-limits page (read 2026-12-09) | docs |
| Published exceptions | Decision 1: 200 RPM / 50K TPM / 10K RPD. `gemini-live-1`: 5 RPM / 65K TPM / 20 RPD | Rate-limits page | docs |
| Observed 3.x free limits | 3.8-flash ≈ 5 RPM / 250K TPM / **20 RPD**; 3.5/3.1-flash-lite ≈ 15 RPM / 250K TPM / **500 RPD** | Third-party read of AI Studio on one project | 3rd-party |
| Reset clock | **RPD resets at midnight Pacific**, not local midnight, not 24h-from-first-request | Rate-limits page | docs |
| Limits are per… | **Project, not key.** A second key in the same project buys nothing | Rate-limits page | docs |
| Card required | No, for the free tier. Some projects need mobile verification → `403 FREE_TIER_VERIFICATION_REQUIRED` | Terms / billing FAQ | 3rd-party |
| Data training | Free tier = **"Unpaid Services"**. Google uses content and responses to improve its products and ML; human reviewers may read; data is disconnected from account/key/project first. Terms say plainly: *"Do not submit sensitive, confidential, or personal information to the Unpaid Services."* Paid tier inverts this | Gemini API Terms + pricing page | docs |
| Automated agent use | Nothing in the Additional Terms restricts calling the API from your own orchestration software. "Automated or programmatic means" appears only in the Search-grounding section (no scraping the Links) | Terms; Google forum staff reply 2026-11-24 | docs |
| Multiple accounts | **Prohibited** as a limit-evasion tactic. Google forum has a user self-disclosing exactly this and acknowledging it violates ToS + Prohibited Use Policy | Forum thread 2026-09-16 | docs |
| 429 format | `429 RESOURCE_EXHAUSTED`, error detail carries a retry delay; spend-based limits also return 429 | Rate-limits page | docs |
| OpenAI-compatible endpoint | `https://generativelanguage.googleapis.com/v1beta/openai/` | API docs | docs |
| Native endpoint | `https://generativelanguage.googleapis.com/v1beta` | API docs | docs |

> **Regional caveat (matters if Winkit ever hosts for others):** in EEA/UK/CH, if you *make an API client
> available to users* in those regions you must use Paid Services only. Free-tier terms describe the API as
> professional/business use, 18+.

### 1.2 OpenRouter (`:free`)

| Field | Value | Source | Label |
|---|---|---|---|
| Free model IDs | Any slug ending `:free`, plus the router `openrouter/free`. The list rotates constantly and must be read live from `/models` | Free-models collection (read 2026-12-05) | docs |
| Context window | Per model; not a property of the free tier | — | docs |
| Tool calling | Model-dependent. Most current `:free` chat models accept `tools`; the router can pick a model that doesn't | Collection + model pages | 3rd-party |
| RPM | **20** | Limits page | docs |
| RPD | **50**; **1,000** once the account has bought ≥10 credits (granted from 9 credits to absorb top-up rounding) | Limits page | docs |
| TPM / TPD | Not published for free variants | Limits page | docs |
| Reset clock | **UTC day**; counter exposed as `free_model_daily_requests` on `GET /api/v1/key` | Limits page | 3rd-party |
| Failed attempts | **Count toward the daily cap** | Free-models collection | docs |
| Card required | No. Free plan lists no payment options | FAQ | docs |
| Negative balance | **402 even on free models** if account balance is negative | Limits page | docs |
| Multiple accounts | *"Making additional accounts or API keys will not affect your rate limits, as we govern capacity globally."* | Limits page | docs |
| Data training | Not stated on the limits page; per-model provider policies apply | — | unverified |
| 429 format | `429`, message "Rate limit exceeded", `error_type: rate_limit_exceeded`. Free-model 429s carry `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. **Honour `Retry-After` when present** | Limits page | docs |
| Prompt-injection/quality trap | `openrouter/free` can route a real task to a tiny model. Winkit already found this live (empty answers 3/3) and ranks it last | In-repo observation, `index.html:459` | docs (in-repo) |
| OpenAI-compatible endpoint | `https://openrouter.ai/api/v1` | Docs | docs |

### 1.3 Groq

| Field | Value | Source | Label |
|---|---|---|---|
| Free chat models | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | Rate-limits page (read 2026-12-14) | docs |
| Retired for Free + Developer | `llama-3.3-70b-versatile`, `llama-3.1-8b-instant` — **shut down 2026-08-16** | Rate-limits / deprecations | docs |
| Context window | 131K on all three free chat models | Rate-limits page | docs |
| Tool calling | Yes, OpenAI-style `tools` / `tool_choice` on gpt-oss and qwen | API docs | docs |
| RPM | **30** (gpt-oss-120b, gpt-oss-20b, qwen3.8-27b); 3 on gpt-oss-safeguard-20b | Rate-limits page | docs |
| RPD | **1,000** (chat); 14,400 (prompt-guard); 100 (orpheus TTS) | Rate-limits page | docs |
| TPM / TPD | **8K TPM / 200K TPD** on the three chat models | Rate-limits page | docs |
| Reset clock | Daily window; `x-ratelimit-reset-requests` gives time-to-reset (e.g. `2m59.56s`) | Rate-limits page | docs |
| Limits are per… | **Organization**, not key. Five keys share one 30 RPM budget | Docs | docs |
| Card required | No, on the Free plan | Docs | docs |
| Data training | Not asserted on the rate-limits page | — | unverified |
| 429 format | `429 Too Many Requests`. **`retry-after` is sent only on a 429.** `x-ratelimit-*` headers always present | Rate-limits page | docs |
| OpenAI-compatible endpoint | `https://api.groq.com/openai/v1` | Docs | docs |

### 1.4 Cerebras

| Field | Value | Source | Label |
|---|---|---|---|
| Permanent free tier | **None.** *"Cerebras doesn't currently offer a no-cost tier that renews automatically or a per-model always-free allowance."* | Rate-limits FAQ | docs |
| What you actually get | **$5 credit, expires 30 days after grant**, only after adding a **verified payment method**. Skip the card and Playground + API stay inactive | Rate-limits FAQ (read 2026-12-14) | docs |
| Free-trial models | Every model in the Shared Inference catalog — in practice `gpt-oss-120b`, `qwen-3.8-27b`, `inkling-2-small` | Rate-limits page | docs |
| Free-trial limits, `gpt-oss-120b` | **5 RPM**, 30K uncached TPM, 90K total TPM, 1M TPH, **1M TPD** | Rate-limits page | docs |
| Free-trial limits, `qwen-3.8-27b` | 300 RPM, 150K uncached TPM, 750K total TPM, no hourly/daily cap (temporarily elevated from 450K) | Rate-limits page | docs |
| Context window | 131K (`gpt-oss-120b`); Qwen 3.8 27B is **64K on free trial** / 128K paid | Model pages | docs |
| Tool calling | Yes on gpt-oss-120b | Model page | docs |
| Reset clock | N/A — credit-expiry model, not a daily bucket | Rate-limits FAQ | docs |
| Card required | **Yes.** Hard requirement before any API call | Rate-limits FAQ | docs |
| Data training | Not asserted on the rate-limits page | — | unverified |
| 429 format | 429 identifies **which bucket** was exceeded (uncached TPM vs total TPM) | Rate-limits page | docs |
| OpenAI-compatible endpoint | `https://api.cerebras.ai/v1` | Docs | docs |

### 1.5 Mistral

| Field | Value | Source | Label |
|---|---|---|---|
| Free API tier | **Removed.** Free mode covers Vibe + Studio only. *"Creating API keys and using the API require billing activation and pay-as-you-go."* Live since ~**2026-11-05** | Usage-and-limits page (read 2026-11-20) | docs |
| Symptom | Key creation may still succeed; **every call returns `402` code `2314`** until PAYG is enabled with prepaid credits | Docs | docs |
| Model IDs | `mistral-small-latest` (256K), `mistral-large-4` (1M), `codestral-latest`, `ministral-3` | Pricing page | docs |
| Tool calling | Yes | Model pages | docs |
| RPM / TPM | **Not published anywhere.** Per-workspace: requests/second, tokens/minute, tokens/month, shown in Admin Panel → API → Limits | Docs | docs |
| Legacy numbers | The widely-copied "1 RPS / 500K TPM / 1B tokens per month" comes from the 2024 free API tier; that help article now 404s | Docs | docs |
| Card required | Yes — prepaid credits or a paid plan | Docs | docs |
| Data training | Not asserted | — | unverified |
| **ToS — the blocker** | Since 2026-08-05 (EU 2026-08-07) the consumer terms **exclude Mistral AI Studio and API access**; API use falls under **Commercial Terms**, for "the organization, company or other entity you represent". **Individuals cannot use the API for personal projects** | Terms (read 2026-10-11) | docs |
| Errors | `402/2314` free mode · `402/2300` monthly cap hit · `429` rate limit | Docs | docs |
| OpenAI-compatible endpoint | `https://api.mistral.ai/v1` | Docs | docs |

> This is a **product-level** problem, not a label problem: Winkit's stated user is an individual running a
> personal agent. Mistral's current terms say that user may not use this API at all.

### 1.6 NVIDIA NIM (build.nvidia.com)

| Field | Value | Source | Label |
|---|---|---|---|
| Free credits | **Gone.** *"We no longer use a credit-based system for build.nvidia.com"* (staff, 2025-09-10). Replaced by rate limits; trial "is not limited by a time period" | Developer forum | docs |
| Free model IDs | Models marked **Free Endpoint**, incl. `nvidia/nemotron-3-ultra-550b-a55b`, `deepseek-ai/deepseek-v4.1-flash`, `mistralai/mistral-large-4-1t-a52b`, `zai-org/glm-5.3-flash`, `minimaxai/minimax-m3.1-flash`, `meta/llama-3.3-70b-instruct` | build.nvidia.com (read 2026-12-16) | docs |
| Retired free endpoints | `openai/gpt-oss-120b` (2026-09-03), `openai/gpt-oss-20b` (2026-11-18) → requests now **`410 Gone`** | help-center FAQ yaml | docs |
| Context window | 128K (Llama 3.3 70B); 1,048,576 (DeepSeek V4.1 Flash); up to 1M (Nemotron 3 Ultra) | Model pages | 3rd-party |
| Tool calling | Model-dependent; several free endpoints expose tools | Model pages | 3rd-party |
| RPM | **"Up to 40 requests per minute (RPM) for most models"** — stated in the help-center FAQ yaml | build.nvidia.com FAQ (read 2026-12-16) | docs |
| RPD / TPM | Not published. No separate token quota; the per-request ceiling is the model's context window | FAQ | docs |
| Reset clock | Not published; per-minute sliding | — | unverified |
| Card required | No. Email sign-in, joins the NVIDIA Developer Program. SMS verification sometimes required | Signup flow | 3rd-party |
| **ToS — the constraint** | NVIDIA API Trial Terms §1.2: access "for limited trial purposes only"; excludes use in production. §1.4: without a subscription you "may only use the API Service for internal testing and evaluation purposes, not in production" | Trial Terms PDF | docs |
| Data training | §3.3: NVIDIA collects User Content and Generated Content **to improve its products, including AI models**. §2.6: don't submit confidential/sensitive/personal/card data | Trial Terms | docs |
| Multiple accounts | Discouraged and pointless — the limit is per account, escalation requests are not granted, and the trial terms let NVIDIA set use limits | Forum + Terms | docs |
| 429 format | `429`; no documented `Retry-After` | — | unverified |
| OpenAI-compatible endpoint | `https://integrate.api.nvidia.com/v1` | Docs | docs |

### 1.7 Cloudflare Workers AI

| Field | Value | Source | Label |
|---|---|---|---|
| Free allocation | **10,000 Neurons/day**, on both Workers Free and Workers Paid | Pricing page (updated 2026-11-12) | docs |
| Reset clock | **Daily at 00:00 UTC.** Unused Neurons do not carry over | Pricing page | docs |
| Over the limit (Free) | "further operations will fail with an error" — no overage billing on Free | Pricing page | docs |
| Over the limit (Paid) | **$0.011 per 1,000 Neurons** above 10,000/day. Workers Paid has a ~$5/mo account minimum | Pricing page | docs |
| Free-eligible model IDs | `@cf/openai/gpt-oss-120b`, `@cf/openai/gpt-oss-20b`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `@cf/meta/llama-3.1-8b-instruct-fp8-fast`, `@cf/zai-org/glm-4.7-flash` | Pricing page | docs |
| Paid-only models | `@cf/moonshotai/kimi-k2.6`, `kimi-k2.7-code`, `@cf/zai-org/glm-5.2`, `glm-5.3`, `glm-5.3-flash`, `@cf/deepseek-ai/deepseek-v4-pro-0813` | Pricing page | docs |
| Context window | 131K on `glm-4.7-flash`; ~128K on gpt-oss-120b | Model pages | 3rd-party |
| Tool calling | Yes on gpt-oss and glm-4.7-flash | Model pages | 3rd-party |
| RPM | **300 req/min** for text generation, "unless the model requires the Workers Paid plan". Paid-only models: 20/min (50 with prepaid AI Gateway credits) | Workers AI limits page | docs |
| Card required | No. *"Workers AI's free allowance on the Workers Free plan needs no credit card"* | cloudflare.com/products/workers-ai | docs |
| Data training | Not asserted for Workers AI inference | — | unverified |
| Error format | `3036` / 429 daily free allocation used up · `3040` / 429 capacity exceeded · `5035` / 403 model requires Workers Paid | Workers AI errors page | docs |
| Auth shape | Bearer token **plus Account ID in the path** — `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | Docs | docs |

> **Caveat:** Cloudflare's paid-only model list changed twice inside December 2026 in the sources read here.
> Any catalog entry must be re-read from `/models` at validate time, never hardcoded.

### 1.8 Hugging Face Inference Providers

| Field | Value | Source | Label |
|---|---|---|---|
| Free-tier inference credits | **None.** Removed **2026-10-15** (was $0.10/mo). Free users must purchase credits or upgrade to PRO | Pricing docs (PR #2865) | docs |
| PRO | $9/mo → **$2.00/mo** included compute credits | Pricing page | docs |
| Team / Enterprise | $20/user/mo, $500/user/mo → $2.00/seat/mo pooled | Pricing page | docs |
| Billing model | Pass-through at the underlying provider's rate, **no HF markup** | Pricing docs | docs |
| Model IDs | 200+ partner models; per-provider pricing returned by `/v1/models` | Docs | docs |
| Tool calling | Provider-dependent | — | unverified |
| Rate limits | Governed by credits + the serving provider, not a HF RPM | Docs | docs |
| Card required | Yes for compute billing (card is the only supported method) | Docs | 3rd-party |
| OpenAI-compatible endpoint | `https://router.huggingface.co/v1` (token needs **Make calls to Inference Providers** permission) | Docs | docs |

**Verdict: not a free provider in Dec 2026.** Any catalog entry labelling it free would be false.

### 1.9 Together AI

| Field | Value | Source | Label |
|---|---|---|---|
| Free tier | **None.** *"Together AI does not currently offer free trials"* | Billing docs (read 2026-11-30) | docs |
| Minimum first purchase | **$15** (raised from $5 on **2026-10-07**); later purchases $5 | Billing docs | docs |
| Zero-priced models | `Prism-ML/Ternary-Bonsai-27B` at $0 in/out — **only usable once the account holds credits** | Pricing page | docs |
| Retired | `meta-llama/Llama-3.3-70B-Instruct-Turbo` — **deprecated, removed from serverless 2026-10-22**. Also gone: `moonshotai/Kimi-K2.6`, `Kimi-K2.7-Code` | Deprecations page | docs |
| Context window | Per model; not published as a tier property | — | docs |
| Tool calling | Yes on gpt-oss-120b and family | Model pages | 3rd-party |
| RPM / TPM | **Unpublished.** Serverless is best-effort; 429/503 under load. Provisioned throughput is the paid route to a fixed limit | Rate-limits page | docs |
| Reset clock | N/A (prepaid balance, credits don't expire) | Billing docs | docs |
| Card required | Yes (card, or ACH taking 1–3 business days) | Billing docs | docs |
| Data training | Prompt storage was **on by default** as late as 2026-11-20; stored prompts *may* be used for product improvement. An admin can disable it in Organization → Privacy. Passthrough models only work while prompt storage is on | Docs | docs |
| OpenAI-compatible endpoint | `https://api.together.xyz/v1` | Docs | docs |

### 1.10 SiliconFlow

| Field | Value | Source | Label |
|---|---|---|---|
| International site (.com, Singapore entity) | **$1 free credits** on signup, then PAYG | Pricing/docs (read 2026-10-07) | docs |
| Mainland site (.cn) | Genuinely free models: `Qwen/Qwen3-8B`, `Qwen/Qwen2.5-7B-Instruct` (Free), `Qwen3.5-4B`, `GLM-4-9B-0414`, `GLM-Z1-9B-0414`, `deepseek-ai/DeepSeek-R1-0528-Qwen3-8B` (Free), `Xing4.0-29B`, plus embedding/OCR/rerank/TTS | .cn pricing (read 2026-11-23) | docs |
| **The gate** | Free models on .cn require **real-name verification, and online personal verification accepts only Chinese-issued documents** (resident ID / Foreign Permanent Resident ID) | .cn verification flow | docs |
| Context window | 262K on Qwen3-8B; 32K on R1-Distill-Qwen-7B | Model pages | 3rd-party |
| Tool calling | Yes on Qwen3 family | Model pages | 3rd-party |
| RPM / TPM | L0 (new account): **1,000 RPM / 40,000 TPM**. Rises with monthly spend L1–L5 to 10,000 RPM / 2M TPM. **Free-model limits are fixed** and do not scale with tier | Docs (read 2026-10-23) | docs |
| Limits are per… | **Account, and per model.** Hitting the ceiling on one model doesn't throttle others. Multiple keys buy nothing | Docs | docs |
| Reset clock | Per-minute sliding | — | docs |
| Card required | No (but .cn needs Chinese ID) | Signup flow | docs |
| Data training | International terms: will not access interaction data, no obligation to store it, uses it only to serve | Terms | docs |
| 429 format | `429 Too Many Requests` | Error-code FAQ | docs |
| OpenAI-compatible endpoint | `https://api.siliconflow.com/v1` (.com) · `https://api.siliconflow.cn/v1` (.cn) | Docs | docs |

### 1.11 Z.AI

| Field | Value | Source | Label |
|---|---|---|---|
| Free model IDs | `glm-4.7-flash` (**200K context, 128K max output**, 30B-A3B MoE, MIT weights, tools), `glm-4.5-flash`, `glm-4.6v-flash` (vision) — all $0 in/cached/out | docs.z.ai pricing (read 2026-12-16) | docs |
| Not free | `glm-5.3-flash` is **paid**, despite the "Flash" name. GLM-5.4/5.3/5.2/5.1, GLM-4.7, GLM-4.6 are per-token | Pricing page | docs |
| Context window | 1M on GLM-5.3 family; **200K on GLM-4.7 / 4.7-Flash / 4.6**; 128K on GLM-4.5 series | Docs | docs |
| Tool calling | Yes; for self-hosted serving you must enable the `glm47` tool-call parser or calls arrive as plain text | Model card | docs |
| RPM / TPM | **Not published.** Limits are **concurrency-based**, per account and per model, shown at `z.ai/manage-apikey/rate-limits`. Z.ai quotes no numbers because quotas differ per account | Rate-limits docs | docs |
| Observed concurrency | ~1 concurrent request for `glm-4.7-flash` | Community report | 3rd-party |
| Reset clock | N/A (concurrency slots, released when a call finishes) | Docs | docs |
| Card required | No. International z.ai is **email-only**; `bigmodel.cn` wants a **Chinese phone number** and is a separate account | Signup flows | 3rd-party |
| Data training | Not asserted on the pricing page | — | unverified |
| **ToS constraints** | Coding Plan: no account sharing, no reselling/proxying/using it to power capabilities for others; violations can restrict benefits or freeze accounts (>3 violations may ban). Plan is non-refundable and must be cancelled ≥3 days before renewal | Z.ai usage policy | docs |
| Error format | `429/1302` rate limit (yours) · `429/1305` service overloaded · `400/1211` unknown model · `400/1261` prompt too long · `401/1000` auth failed | Docs | docs |
| OpenAI-compatible endpoint | `https://api.z.ai/api/paas/v4` (PAYG) · `https://api.z.ai/api/coding/paas/v4` (Coding Plan only) · `https://api.z.ai/api/anthropic` (Anthropic Messages format) | Docs | docs |
| Key split | Since **2026-10-16** standard API keys and Coding Plan keys are separate; the **key type decides billing**, not the endpoint | Docs | docs |

---

## 2. Where Winkit's catalog actually lives

There is no single catalog. There are **four** definitions, already drifted:

| # | Path | Role | State |
|---|---|---|---|
| C1 | `index.html:253-324` (`PROVIDERS`) | Live GitHub Pages site; the one users actually hit | **Most current.** Has `notFree` flags, per-provider `paceMs`, dated honesty notes |
| C2 | `apps/winkit/src/lib/providers/detect.ts:43-59` (`PROVIDER_DEFAULTS`) | Pages static export / Next app; drives picker, key validation, save payloads | **Stale** — Gemini 2.5, Groq Llama 3.3, Together Llama Turbo |
| C3 | `server/winkit/src/lib/providers/detect.ts:43-59` | Deployable daemon source of truth (mirrors `winkit-source`) | **Partially updated** — newer Gemini/Groq/Cerebras, stale NVIDIA/Together/Mistral |
| C4 | `apps/winkit/scripts/import-provider-keys.mjs:70-84` + `server/winkit/scripts/import-provider-keys.mjs:59-73` | Admin bulk key import | **Stale and inconsistent with C2/C3** — has SiliconFlow, `llama-3.3-70b` for Cerebras, `nvidia/llama-3.3-nemotron-super-49b-v1` |

Supporting logic that encodes free-tier *policy* (not model IDs):

- `apps/winkit/shared/provider-health.mjs:3` — `FREE_LIMITS = { rpm: 20, rpd: 50 }`, applied **only** when host is `openrouter.ai`.
- `apps/winkit/src/lib/ignition.ts:250-256` — `FREE_PATHS`, the first-run "no paid account" list.
- `apps/winkit/shared/model-capabilities.mjs:26-30` — family→context-window registry.
- `apps/winkit/tests/provider-catalog.test.mjs` — asserts the C2 catalog (16 providers, exact order).

---

## 3. Discrepancy list

Severity: **Critical** = routes a new user into a dead end on first run · **High** = a model id that returns
404/410 or a false "free" claim · **Medium** = wrong limits/pacing or a missing free lane · **Low** = labeling.

| # | Sev | Where | What the repo says | What is true (Dec 2026) | Fix |
|---|---|---|---|---|---|
| D1 | **Critical** | `apps/winkit/src/lib/ignition.ts:253` | Cerebras in `FREE_PATHS`: *"Free tier, fastest inference"* | No permanent free tier; $5/30-day trial requiring a **verified payment method**; API inactive without a card | Remove from `FREE_PATHS`, or relabel `"$5 trial · card required"` and move below Ollama |
| D2 | **Critical** | `apps/winkit/src/lib/providers/detect.ts:48` | Groq default `llama-3.3-70b-versatile`; models `[…, qwen/qwen3-32b]` | Both dead for Free: Llama 3.3 70B shut down **2026-08-16**; `qwen/qwen3-32b` not on the free list. Free chat models are `openai/gpt-oss-120b`, `gpt-oss-20b`, `qwen/qwen3.8-27b` | Replace with the three gpt-oss/qwen3.8 ids (C3 already correct) |
| D3 | **High** | `apps/winkit/src/lib/providers/detect.ts:44` | Gemini `gemini-2.5-pro`, `gemini-2.5-flash` | Both deprecated; since **2026-12-01** they silently route to 3.8 Flash / 3.5 Flash-Lite at those models' rates. Also both are *paid* on the 2.5 line | Move to 3.8-flash / 3.5-flash-lite / 4-hydrogen |
| D4 | **High** | `detect.ts:52` (both copies), `import-provider-keys.mjs:82` / `:71` | Together default `meta-llama/Llama-3.3-70B-Instruct-Turbo` | **Removed from serverless 2026-10-22.** Also Together has no free tier at all ($15 minimum first purchase) | Repoint default; mark `notFree` |
| D5 | **High** | `apps/winkit` vs `server/winkit` `detect.ts` | Four entries differ (gemini, openrouter, groq, cerebras) + the Cerebras deprecation list | Neither copy is right on its own. C3 is newer but still carries stale NVIDIA/Together/Mistral | Land one canonical table, re-export both |
| D6 | **High** | `apps/winkit/tests/provider-catalog.test.mjs:58-64` | Asserts `catalogSavePayload("cerebras", …, ["llama-3.3-70b","qwen-3-32b"])` | Test fixtures pin retired ids; fixing C2 without touching the test leaves a passing test asserting a dead world | Update fixtures in the same patch |
| D7 | **Medium** | `index.html:284` | Groq: *"10 requests/minute, 100/day, 8,000 tokens/minute"* | **30 RPM / 1,000 RPD / 8K TPM / 200K TPD** | Correct note; `paceMs: 7000` can drop to ~2000 (30 RPM ⇒ 1 req/2s) |
| D8 | **Medium** | `apps/winkit/shared/provider-health.mjs:37` | Free budget applied only when `host === 'openrouter.ai'` | Groq, Gemini, Cloudflare and Z.AI have real per-minute/per-day budgets too. With no limit entry the lane gets no rpm/rpd tracking and no daily reset | Generalise `FREE_LIMITS` to a host→budget map |
| D9 | **Medium** | `apps/winkit/shared/provider-health.mjs:3` | `{rpm:20, rpd:50}` | Correct for OpenRouter's base tier, but the **1,000 RPD** tier (≥10 credits, granted from 9) is unreachable — a user who has bought credits is paced 20× too tightly | Add a paid-credit tier, or read `free_model_daily_requests` |
| D10 | **Medium** | catalog-wide | Cloudflare Workers AI, Z.AI, SiliconFlow absent from C2/C3 | All three are real free lanes (Z.AI and Cloudflare need no card). SiliconFlow is in C4 only | Add Z.AI + Cloudflare; treat SiliconFlow as `.com` $1-credit / `.cn` ID-gated |
| D11 | **Medium** | `detect.ts:50` (both) | NVIDIA `deepseek-ai/deepseek-r1`; `meta/llama-3.3-70b-instruct` | gpt-oss free endpoints retired (**410 Gone**). Llama 3.3 70B still a free endpoint. DeepSeek R1 free-endpoint status unverified this session | Refresh from `/models`; keep validate-time intersection |
| D12 | **Medium** | `ignition.ts:250-256` | NVIDIA not a `FREE_PATH` | It *is* a recurring free lane (~40 RPM, no card) — but Trial Terms restrict it to evaluation/prototyping and exclude production | Add only with an explicit "eval-only, not production" note, or leave out deliberately |
| D13 | **Medium** | `detect.ts:51` + `index.html:289-299` | Mistral presented as a normal provider in the picker (`notFree` exists only in `index.html`) | Free mode has **no API access** (402/2314 since ~2026-11-05), and since 2026-08-05 the **API is business-customers-only** — an individual using it for a personal project is outside the Commercial Terms | Add a `notFree` + `personalUseBlocked` flag to the shared type; surface the ToS line in the picker |
| D14 | **Low** | `detect.ts:45` | OpenRouter models include `google/gemini-2.5-pro`, `deepseek/deepseek-chat-v3.1`, `qwen/qwen3-coder`, `moonshotai/kimi-k2` | These are **paid** slugs offered by a provider Winkit treats as a free lane; at least some are past their free window (Kimi K2 unverified) | Keep `openrouter/free` + live `:free` intersection; drop hardcoded paid slugs from the free lane |
| D15 | **Low** | `index.html:272` | *"…rising to 1,000/day after buying $10 of credits once"* | Docs say the higher ceiling is granted **from 9 credits** to absorb top-up rounding | Say "about $10"; it's already ~right |
| D16 | **Low** | `index.html:254-263` | Gemini free list omits `gemini-4-hydrogen` and `gemini-3.6-flash` | Both are free per the pricing page. Omission is conservative, not wrong | Optional add; Hydrogen is the only free Gemini 4 model |
| D17 | **Low** | `detect.ts:68` vs server copy | Cerebras banned ids `[llama-3.3-70b, qwen-3-32b]` vs `[… + llama3.1-8b, llama-3.1-8b]` | Cosmetic drift in a guard list | Unify; ideally derive from a dated constant |
| D18 | **Low** | `apps/winkit/scripts/import-provider-keys.mjs:80` | Cerebras model `llama-3.3-70b`; NVIDIA `nvidia/llama-3.3-nemotron-super-49b-v1` | Both stale (Cerebras retired `llama-3.3-70b`; see `detect.ts:68`) | Point at C3's table instead of a private copy |

### 3.1 The structural discrepancy

D5, D9, D18 and `provider-health.mjs` are all symptoms of one thing: **free-tier facts are copied, not shared.**
Four files carry provider identity, three carry free-tier policy, and the tests pin the copies. Every provider
change becomes a four-file edit that is easy to half-do — which is exactly what happened between C2 and C3.

The smaller fix that prevents D2–D18 recurring:

1. One `shared/providers.mjs` exporting `PROVIDERS` (identity + models + dated `freeTier{}` block) and
   `FREE_BUDGETS` (host → rpm/rpd/tpm/tpd/reset-clock).
2. `detect.ts` and `import-provider-keys.mjs` **re-export** it, never restate it.
3. A `catalog:verify` script (offline, no keys) that fails when a `verifiedOn` date is older than 90 days —
   so staleness is a red gate, not a slow drift.
4. Validate-time `/models` intersection stays exactly as `index.html` already does it. Never trust a hardcoded
   list at runtime; the hardcoded list is a *ranking hint*, the endpoint is the truth.

---

## 4. Patch-ready corrected catalog table

Proposed `PROVIDER_DEFAULTS` rows. Additions are marked **+**; everything else is a replacement of the
existing line. `freeTier` is a new field — nothing in the current type carries limits, reset clock, card
requirement or ToS constraints, which is why `index.html` had to invent `notFree` and `paceMs` locally.

| Provider | `protocol` | `baseUrl` | `model` | `models[]` | `freeTier` |
|---|---|---|---|---|---|
| `gemini` | `gemini-native` | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.8-flash` | `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-4-hydrogen`, `gemini-3.6-flash` | `{ free: true, card: false, limits: "per-project, AI Studio only", reset: "midnight PT", trains: true, multiAccount: "prohibited" }` |
| `openrouter` | `openai-chat` | `https://openrouter.ai/api/v1` | `openrouter/free` | `openrouter/free` + live `:free` | `{ free: true, card: false, rpm: 20, rpd: 50, rpdFunded: 1000, reset: "UTC day", multiAccount: "no effect" }` |
| `groq` | `openai-chat` | `https://api.groq.com/openai/v1` | `openai/gpt-oss-120b` | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | `{ free: true, card: false, rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000, reset: "daily, org-wide", retryAfter: "429 only" }` |
| `cerebras` | `openai-chat` | `https://api.cerebras.ai/v1` | `gpt-oss-120b` | `gpt-oss-120b`, `qwen-3.8-27b` | `{ free: false, trial: "$5 / 30 days", card: true, rpm: 5, tpd: 1000000, trains: "unstated" }` |
| `nvidia` | `openai-chat` | `https://integrate.api.nvidia.com/v1` | `meta/llama-3.3-70b-instruct` | `meta/llama-3.3-70b-instruct`, `deepseek-ai/deepseek-v4.1-flash`, `nvidia/nemotron-3-ultra-550b-a55b` | `{ free: true, card: false, rpm: 40, reset: "per-minute", tos: "evaluation only — not production", trains: true }` |
| `mistral` | `openai-chat` | `https://api.mistral.ai/v1` | `mistral-small-latest` | `mistral-small-latest`, `mistral-large-4`, `codestral-latest` | `{ free: false, card: true, rpm: "unpublished", tos: "business customers only", err402: "2314" }` |
| `together` | `openai-chat` | `https://api.together.xyz/v1` | `openai/gpt-oss-120b` | `openai/gpt-oss-120b`, `Prism-ML/Ternary-Bonsai-27B` | `{ free: false, minPurchase: 15, rpm: "unpublished", trains: "prompt storage on by default" }` |
| **+** `cloudflare` | `openai-chat` | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | `@cf/openai/gpt-oss-120b` | `@cf/openai/gpt-oss-120b`, `@cf/openai/gpt-oss-20b`, `@cf/zai-org/glm-4.7-flash`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `{ free: true, card: false, unit: "10,000 Neurons/day", rpm: 300, reset: "00:00 UTC", err: "3036/429" }` |
| **+** `zai` | `openai-chat` | `https://api.z.ai/api/paas/v4` | `glm-4.7-flash` | `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash` | `{ free: true, card: false, limits: "concurrency, unpublished", ctx: 200000, err: "429/1302" }` |
| **+** `siliconflow` | `openai-chat` | `https://api.siliconflow.com/v1` | `Qwen/Qwen3-8B` | `Qwen/Qwen3-8B`, `deepseek-ai/DeepSeek-R1-0528-Qwen3-8B` | `{ free: "partial", credits: 1, rpm: 1000, tpm: 40000, note: "free models on .cn need Chinese ID" }` |
| `huggingface` | — | — | — | — | **Do not add as free.** Free accounts have had no included inference credits since 2026-10-15. Add only as BYO-paid if requested |
| `ollama` | `openai-chat` | `http://localhost:11434/v1` | `qwen2.5-coder` | *(live)* | `{ free: true, card: false, local: true }` |
| `lmstudio` / `custom` | `openai-chat` | unchanged | unchanged | unchanged | `{ free: true, local: true }` / n/a |

Corresponding `FREE_PATHS` (`ignition.ts:250`) proposal — ordered by real time-to-first-token:

1. `ollama` — no key, no account, no limit (keep first for a machine-capable user)
2. `groq` — no card, 30 RPM, 200K TPD
3. `gemini` — no card, but light models are ~20–500 RPD
4. `zai` — no card, 200K context, concurrency-limited
5. `cloudflare` — no card, 10,000 Neurons/day
6. `openrouter` — no card, 50 RPD (the tightest of the six)
7. `nvidia` — eval-only, ~40 RPM, keep out of the default happy path
8. *(remove)* `cerebras` — card-gated trial, not a free path

---

## 5. Add / keep / remove, with reasoning

| Provider | Verdict | Reasoning |
|---|---|---|
| **Gemini** | **Keep, refresh** | Still the strongest free tier for context (1M) and the only one with a genuinely large daily budget on the light models. Two costs: free-tier prompts train Google's products, and the RPD wall on 3.8-flash is ~20/day — a 24h run *will* hit it. Own the reset clock (midnight PT), don't guess it. |
| **OpenRouter** | **Keep** | Best breadth-per-key. 50 RPD is the binding constraint; the `:free` list must be read live. Keep `openrouter/free` ranked last (repo already learned this the hard way). |
| **Groq** | **Keep, fix** | The best free lane that needs no card and has a 1,000 RPD ceiling. Currently shipping dead model ids — this is the highest-value single fix in the repo. |
| **Z.AI** | **Add** | `glm-4.7-flash` at $0 with a 200K context and native tools is the best free *agent* model found in this sweep, and needs only an email. The catch is concurrency (~1), which suits a predictive-paced harness better than a per-day cap does. |
| **Cloudflare Workers AI** | **Add** | No card, 10,000 Neurons/day resets on a clean UTC boundary, and 300 RPM — an order of magnitude more requests/min than any other free lane. Adds one wrinkle: an Account ID in the URL path, so the profile needs a second credential field. |
| **NVIDIA NIM** | **Keep, demote** | Real and recurring, but the Trial Terms say evaluation/prototyping only and exclude production, and NVIDIA trains on submitted content. Right for a "try a big model once" affordance; wrong as a default 24h engine. |
| **Cerebras** | **Keep, delabel** | Excellent hardware, honest docs, no free tier. It belongs in the catalog as a *paid/trial* option (index.html already says so) and must come out of `FREE_PATHS`. |
| **Mistral** | **Keep, label hard** | Two independent blockers: no API on Free mode (402/2314), and Commercial Terms that exclude individuals using the API for personal projects. The second one is a terms problem for Winkit's own audience, not just a pricing note. |
| **Together** | **Keep, delabel** | No free tier; $15 first purchase. Worth keeping for users who already hold credits. |
| **SiliconFlow** | **Keep as optional, .com only** | The .cn free model list is real but gated behind Chinese-ID verification, so it is unusable for most of Winkit's audience. The .com site is a $1-credit PAYG lane. Do not advertise as free. |
| **HuggingFace** | **Do not add (as free)** | Free accounts lost included inference credits on 2026-10-15; PRO is $9/mo for $2 of credits. Labeling it free would be false. |

### 5.1 The pacing insight worth carrying into routing

Free lanes fail in three different shapes, and the current governor only models one:

| Shape | Providers | What the harness must do |
|---|---|---|
| **Per-day request cap** | OpenRouter (50), Gemini light (~500), Groq (1,000) | Track a local daily counter and reset it on the provider's own clock (UTC vs midnight PT — they differ by 7–8h) |
| **Per-day token budget** | Groq (200K TPD), Cloudflare (10,000 Neurons) | Cheap per-turn token accounting; a single large tool result can eat a day |
| **Concurrency slot** | Z.AI (~1), SiliconFlow (per-model) | *Never* fire parallel turns at these; a queue of 1 is the correct client design |

`provider-health.mjs` today implements the first shape for one host. The 24h promise depends on the other two.

---

## 6. What this report did not do

- **No keys, no accounts, no requests.** Every rate limit above is from a published page, not a measured 429.
  Anything that needs a signed-in console (Gemini's real per-project numbers, Z.AI's concurrency, Mistral's
  workspace limits) is marked 3rd-party or unpublished.
- **No live `/models` intersection.** Model ids here are from pricing/docs pages; the authoritative list is each
  provider's `/models` at validate time — which is what the repo already does and should keep doing.
- **Gemini free-tier RPM/TPM/RPD for 3.x/4.x remain unpublished by Google.** The 20 RPD / 500 RPD figures are a
  third party's dated read of one AI Studio project and should be treated as a starting guess to be replaced by
  a measured 429, not as a spec.
- **Unverified this session:** whether `deepseek-ai/deepseek-r1` is still a free NVIDIA endpoint; whether
  `moonshotai/kimi-k2` is still free on OpenRouter; whether any Groq model other than the three listed carries
  a free allowance; data-training terms for Groq, Cerebras, Cloudflare, Z.AI, Mistral, SiliconFlow (not stated
  on the pages read).
