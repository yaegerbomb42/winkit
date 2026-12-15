# Implementation Note 03: Multi-Provider Expansion & "Paste-to-Add" Onboarding

> Source: Architecture & code spec for `src/lib/providers/*`, `src/lib/settings.ts` (v2), `src/lib/agent.ts`, and `public/winkit.mjs`.

## Core Architectural Shift
1. **Decouple identity from wire protocol**: `BuiltInProviderId` (`anthropic | openai | gemini | openrouter | groq | xai | ollama | lmstudio | custom`) handles branding/defaults, while `WireProtocol` (`anthropic | openai-chat | openai-responses | gemini-native`) and `AuthScheme` (`bearer | header | query | none`) drive runtime transport.
2. **Canonical Streaming Contract**: Normalize all inbound/outbound calls through `CanonicalRequest` -> `ProviderAdapter` (`buildRequest`, `parseStream`, `listModels`) -> `CanonicalStreamEvent` -> `encodeAnthropicSSE` inside `public/winkit.mjs`.
3. **Host-Side Secret Vault**: Move API keys out of browser `localStorage` into OS keychain (`keytar`) or AES-256-GCM encrypted `~/.winkit/vault.enc` (`0600`), sending only `profileId` + `credentialMeta.fingerprint` to the browser.

---

## 1. Protocol Normalization Matrix
| Protocol | Endpoint | Thinking / Reasoning | Vision |
| :--- | :--- | :--- | :--- |
| `anthropic` | `POST /v1/messages` | `thinking` block + `signature` | `source: { type: "base64", media_type, data }` |
| `openai-chat` | `POST /v1/chat/completions` | `delta.reasoning_content` / `delta.reasoning` | `image_url: { url: "data:..." }` |
| `openai-responses` | `POST /v1/responses` | `reasoning` item + `encrypted_content` | `input_image: { image_url: "data:..." }` |
| `gemini-native` | `POST /v1beta/models/{model}:streamGenerateContent?alt=sse` | `part.thought` + `thoughtSignature` | `inlineData: { mimeType, data }` |

- `public/winkit.mjs` routes everything except direct Anthropic pass-through via `http://host.docker.internal:${PORT}/anthropic` (and rewrites `localhost`/`127.0.0.1` to `host.docker.internal` for local Anthropic proxies).

---

## 2. 3-Stage "Paste-to-Add" Onboarding Pipeline
1. **Stage A — Deterministic Pre-Parser (`preParseProviderInput`)**:
   - Sub-2ms local regex matching for key prefixes (`sk-ant-`, `sk-or-v1-`, `sk-proj-`, `AIza`, `gsk_`, `xai-`, `sk-`), `-H` curl headers, URLs (stripping `/chat/completions`, `/responses`, `/v1/messages`, `/models`), and `model` fields.
   - Replaces any detected secret with `{{SECRET_0}}` in `redactedInput` so Stage B never leaks credentials to the active LLM.
2. **Stage B — Secret-Redacted LLM Extraction (`EXTRACTED_PROVIDER_JSON_SCHEMA`)**:
   - Triggered only when `confidence !== "high"`. Uses strict JSON schema output on `redactedInput`, then runs `rehydrateSecrets(draft, secretMap)` locally in memory.
3. **Stage C — Server-Side Live Probe (`POST /api/providers/probe`)**:
   - URL & SSRF hygiene check (require HTTPS for public hosts; allow HTTP for loopback/`host.docker.internal`/RFC1918; block `169.254.169.254`).
   - Primary probe: `GET /models` (or `/v1/models`, `/v1beta/models`, Ollama `/api/tags`).
   - Fallback probe: 1-token completion (`max_tokens: 1`), auto-downgrading `openai-responses` -> `openai-chat` on 404.
   - Confirmation card before saving to vault.

---

## 3. Multi-Profile SettingsV2 & Preset Routing
- `SettingsV2` (`src/lib/settings.ts`): Stores `activeProfileId`, `utilityRoute`, `profiles: Record<string, ProviderProfile>`, and `presetRoutes: Record<string, ModelRoute>`.
- `resolveProviderRoute(settings, { presetId, override })` (`src/lib/providers/router.ts`): Precedence is `override` -> `TopographicField` `presetRoute` -> `activeProfileId`, with fallback profile support.
- One-time v1 -> v2 migration: `POST /api/providers/migrate-secrets` moves legacy keys into the host vault and strips plaintext keys from `localStorage`.
