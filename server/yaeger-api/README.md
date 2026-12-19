# yaeger-api

The VPS API behind `https://147-224-158-118.sslip.io/api` — LLM routing (tiered model aliases over Groq/Mistral/NVIDIA key pools), auth bridge, and generic storage/API endpoints. The site it backs is Winkit-only (`../../apps/winkit/`); the Winkit daemon itself is a separate service (`server/winkit/`).

- `server.mjs` — the monolith (HTTP API; ~2,500 lines, ESM, no exports). Zero runtime dependencies.
- `docker-compose.yml` — `yaeger-api` (node:22-alpine, sources bind-mounted read-only, `:3099` on `172.17.0.1`) + `litellm` (defined, currently **not run**; health reports `litellm:false`, direct pools serve traffic).
- State: `yaeger_data` docker volume (`/data`). Secrets: VPS `.env` only — see `.env.example` for names.

> Accuracy note (from reading the code): all LLM traffic is forwarded to
> `LITELLM_URL` under the four `smart-*` tier aliases. The `GROQ_*` /
> `MISTRAL_*` / `NVIDIA_*` env keys are **inventoried and masked** by
> `buildKeyPoolInventory()` for the status endpoints below; they are not
> called directly by this process. `/api/health` nonetheless reports static
> headline counts `{groq:15, mistral:14, nvidia:8}` — use `/api/v1/status`,
> `/api/providers` or `/api/keys` for the live inventory.

## File layout

| Path | What it is |
|---|---|
| `server.mjs` | HTTP API monolith. Manual routing (`path === "/api/..."` checks in one big handler), in-memory `state`, CORS, LLM proxy/client, `/api/stream` SSE. Calls `server.listen(PORT, "0.0.0.0")` at import time; no exports. |
| `users.mjs` | Neutral auth user store: `getOrCreateUser(state, {email, username, uid})` (create-or-reuse by uid, then email; minting capped at 5,000) and read-only `findUser(state, uid)`, over `state.users`. |
| `rest-guard.mjs` / `rest-auth.mjs` | REST write validation + token buckets; signed session tokens for writes. |
| `metrics.mjs` / `log.mjs` | Prometheus counters/gauges; structured JSON logs. |
| `redis-client.mjs` / `redis-rate-limit.mjs` | Optional Redis-backed shared rate limits (dependency-free RESP client). |
| `package.json` | `{"type":"module"}`; **no dependencies**. Tests use Node built-ins only. |
| `docker-compose.yml` | `yaeger-api` (sources bind-mounted read-only, `yaeger_data:/data`, `172.17.0.1:3099:3099`) and the `litellm` service. |
| `litellm_config.yaml` | LiteLLM config mounted into the litellm container. |
| `.env.example` | Env var **names only** (see [Environment variables](#environment-variables)). Never commit a filled copy. |
| `test/` + `tests/` | `node:test` suites (see [Tests](#tests)): unit suites in `test/`, HTTP integration suites in `tests/` (`helpers/server.mjs` harness, `health-cors`, `notes-storage`, `gateway-mynow`, `auth-admin`, `misc-apps`, `misc-routes`, `errors`). |

## Behaviour that applies everywhere

- **Responses** are JSON (`Content-Type: application/json`) unless noted
  (`/ping` → `text/plain`, `/api/tts` → `audio/wav`, `/api/stream/feed` →
  `image/svg+xml`, `/api/stream` and streaming chat → `text/event-stream`).
- **Unknown path or wrong method → `404 {"error":"Not found"}`.** This API
  has no 405s: a route only exists for the exact method(s) listed; anything
  else falls through to the final 404.
- **Body parsing:** `readBody()` collects up to `MAX_BODY = 2,000,000`
  bytes; an empty body resolves to `{}`. Most routes use it bare, so
  malformed JSON → `400 {"error":"Invalid JSON"}`. A few routes use
  `.catch(() => ({}))` (marked † below) and instead treat malformed JSON
  as `{}` and continue with defaults. Bodies over 2 MB trigger
  `req.destroy()`; the intended `413 {"error":"Payload too large"}` races
  the destroyed socket, so clients usually observe a connection reset
  rather than the JSON (covered by a tolerant test in `tests/errors.test.mjs`).
- **Internal errors:** the top-level catch answers
  `err.status || 500` with `{"error": err.message}`. Errors thrown by the
  LiteLLM client for an upstream non-2xx carry `status: 502`.
- **LLM calls:** `callLiteLLM` POSTs `{model, messages, temperature, max_tokens}`
  (tokens clamped to ≤ 4096) to `${LITELLM_URL}/v1/chat/completions` with a
  12 s timeout per attempt. If the chosen tier fails and it isn't
  `smart-fast`, it retries once as `smart-fast`. Tier choice: explicit tier
  names pass through; requested model strings matching
  `reason|o1|o3|r1|thinking|70b|120b` → `smart-reasoning`,
  `code|coder|codestral|devstral|sonnet|claude` → `smart-code`,
  `creative|story|large` → `smart-creative`; otherwise `taskType` keywords
  (`fast|pulse|instant`, `code|3d|…`, `reasoning|gateway|plan|…`,
  `creative|journal|…`) and finally message-content keywords decide.
  Routes marked ‡ have **no fallback**: with no reachable LiteLLM they fail
  fast with a JSON 500 (e.g. `{"error":"fetch failed"}` when the URL is a
  closed port). Routes marked § catch the LLM error and return a canned
  200 fallback — both behaviours are pinned by tests.
- **State** is a single in-memory object (see [State file](#state-file)).

## CORS policy

`setCors` runs on **every** request (including 404s and preflights):

- If `Origin` is in `ALLOWED_ORIGINS`
  (`https://yaegerbomb42.github.io`, `http://localhost:5173`,
  `http://127.0.0.1:5173`, `http://localhost:4173`,
  `http://127.0.0.1:4173`, `http://127.0.0.1:18421`) **or** matches
  `^https?://(localhost|127\.0\.0\.1)(:\d+)?$`, it is reflected in
  `Access-Control-Allow-Origin`. Otherwise (including no `Origin` at all)
  the header is set to `https://yaegerbomb42.github.io` — disallowed
  origins are not rejected, they just get the fallback value.
- Always: `Vary: Origin`,
  `Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS`,
  `Access-Control-Allow-Headers: Content-Type,Authorization,X-Requested-With,x-roadmap-ai-key,x-user-email,x-is-admin,api-key,x-api-key,x-goog-api-key,anthropic-version,openai-beta`,
  `Access-Control-Max-Age: 86400`.
- **`OPTIONS` on any path (known or not) → `204` with an empty body**,
  before routing.

## HTTP routes

Request bodies are JSON unless stated. "Any" means the handler does not
check the method. Seed data referenced below is the in-code `loadState()`
defaults (used when `/data/state.json` is absent).

### Core, health and status

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/ping` | `200 text/plain` body `pong`. |
| GET | `/api/health`, `/health`, `/healthz` | Liveness: `{ok:true, status:"ok", service:"yaeger-api", litellm:<GET ${LITELLM_URL}/health/liveliness ok?>, tiers:[4 smart-*], providers:{groq:15,mistral:14,nvidia:8} (static), timestamp}`. |
| GET | `/api/healthcheck` | `{status:"ok"}` only. |
| GET | `/api/status` | `{ok:true, status:"online", service:"yaeger-api-unified", litellm:true (hard-coded), timestamp}`. |
| GET | `/api/v1/status` | Live pool: `{ok, status:"online", providers:{groq,mistral,nvidia} counts from env inventory, totalKeys, tiers, gateway:"https://147-224-158-118.sslip.io/api"}`. |
| GET | `/api/computers` | Static two-row fleet list (`oracle-vps-1`, `github-pages-edge`). |
| GET | `/api/apps` | `{ok, host, origin, namespaces:Object.keys(state.kv), tiers}`. |
| GET | `/api/storage` | `{totalBytes:10737418240, usedBytes:<JSON state length>, availableBytes, percent:1}`. |

### LLM chat and generation

Shared input handling (`normalizeMessages`): a non-empty `messages` array
of objects with a `content` field wins; otherwise the first non-empty of
`prompt|input|text|message|topic|customPrompt|trade|query` becomes a
single user message. No messages → `400 {"error":"messages array is required"}`
(chat routes) — checked before any upstream call.

| Method | Path | Purpose / response |
|---|---|---|
| POST | `/api/llm/chat` | Flattened proxy result `{content, model, routedTier, usage}`. ‡ |
| POST | `/api/chat/completions` | OpenAI-shaped completion `{id, object:"chat.completion", created, model, choices:[{message:{role:"assistant",content}}], usage, routedTier}`; with `{"stream":true}` it SSE-streams the upstream (status/headers forwarded, upstream error → JSON error). Missing messages with `stream:true` → inline `400`. ‡ |
| POST | `/api/chat` | Same as above plus duplicated `content`, `reply`, `text`, `message:{role,content}` fields. ‡ |
| POST | `/api/v1/chat/completions`, `/api/v1/intelligent`, `/api/v1/responses` | Same completion plus `output_text`. ‡ |
| POST | `/api/v1/messages` | Anthropic Messages adapter: converts `system` + `messages[].content` (string or text blocks) → LiteLLM; returns `{id:"msg_…", type:"message", role:"assistant", content:[{type:"text",text}], model, stop_reason:"end_turn", usage:{input_tokens:120, output_tokens:≈len/4}}`. ‡ |
| POST | `/api/v1/gemini…` (any sub-path) | Gemini `generateContent` adapter: `systemInstruction.parts` + `contents[].parts` (role `model` → `assistant`, default one "Hello" message) → `{candidates:[{content:{parts:[{text}],role:"model"}, finishReason:"STOP"}], modelVersion}`. ‡ |
| POST | `/api/studio/chat` | `{content, model, routedTier, usage, message:{role:"assistant", content}}`; missing input → `400 {"error":"prompt or messages is required"}`. ‡ |
| POST | `/api/generate`, `/generate`, `/api/topics` | Multi-variant generator, dispatched by body shape (next table). |
| POST | `/api/ai` | Roadmap assistant: `{query\|prompt, context≤4000, roadmapGoal?}` → `{text, answer, model, routedTier}`; empty query → `400 {"error":"Missing query."}`. ‡ |
| POST | `/api/roadmap-analysis` | `{entries[], goal}` → `{results, provider:"vps-litellm", model}`; per-entry fallback results if the LLM reply isn't a JSON array. ‡ |
| POST | `/api/board-agent/chat` | `{reply, content, model, routedTier}` (falls back to a user "Status check" message). ‡ |
| POST | `/api/mynow/insight` | Bare LLM result `{content, model, routedTier, usage}` reflecting current tallies/notes. ‡ |
| POST | `/api/monk/reflect` | `{reflection, model}` (one serene sentence). ‡ |
| POST | `/api/3d/generate` | `{scene, routedTier, model}`; scene is parsed JSON from the LLM, or `{name:prompt, objects:[]}` if unparseable. ‡ |
| POST | `/api/gateway/decompose` | See Gateway board. ‡ for the LLM call. |
| POST | `/api/alexa/simulate` | See Alexa. ‡ |

`/api/generate` variants, in dispatch order:

| Body shape | Behaviour / response |
|---|---|
| `{user_field, core_task, target_llm?}` | § SmartWorkAI prompt engine. Stores a prompt entry (`url_slug`, capped list of 60) and returns `{seo_metadata:{url_slug,page_title,meta_description,h1_heading,search_keywords}, user_facing_content:{prompt_title,difficulty_rating:"Intermediate",estimated_time_saved,rendered_prompt_text,how_to_use_instructions,example_input,expected_output_description}, limitInfo:{limit:100,remaining:99,resetTime,isPremium:true}}`. LLM-down fallback text embeds the field and task. |
| `{assetTypes[]}` or `{formats[]}` or `{quantity}` | § Bulk UI asset generator. `quantity` clamped 1–12 (default 4). Tries to parse a JSON array from the LLM; otherwise synthesizes assets `{id:"ast-…", title, asset_type, format, prompt, code_content}`. Returns `{success:true, profile:{credit_balance:5000,tier:"paid"}, assets}`. |
| `{classification, count?}` | § WhatIsBest generation (`count` clamped 1–5). Parses a JSON array of `{left_text,right_text,category?}` pairs or falls back to one `"<cls> Option A/B"` pair; stores each as a comparison. Returns `{success:true, comparisons, count}`. |
| anything else | Generic generation from `messages`/`prompt`/… (`/api/topics` forces tier `reasoning`): `{content, model, routedTier, usage, text, output}`. No input → `400 {"error":"prompt or messages is required"}`. ‡ |

### SmartWorkAI account/entitlement stubs

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/limit-status` | `{limit:100, remaining:99, resetTime:+24h, isPremium:true}`. |
| GET | `/api/prompts` | `{ok:true, data: state.smartworkPrompts[]}`. |
| GET | `/api/user` | `{profile:{id:"yaeger-studio", tier:"paid", credit_balance:5000}, assets:[]}`. |
| POST | `/api/checkout`, `/api/pack/generate`, `/api/dev-unlock` | `{ok:true, success:true, unlocked:true, entitlement:{pro:true, credits:5000}}` (body not read). |
| Any | `/api/entitlement`, `/api/packs`, `/api/pack/…` | `{ok:true, pro:true, credits:5000, packs:[]}`. (POST `/api/pack/generate` hits the row above first.) |
| Any | `/api/usage`, `/api/azure-balance`, `/api/v1/azure-credits`, `/api/v1/pricing`, `/api/v1/quota` | `{ok:true, balance:0, credits:"Groq+Mistral+NVIDIA Pool", usedRequests:<alexa queriesTotal>, tiers}`. |
| POST | `/api/auth/_log` | `{ok:true}` (handled before body parsing; a later Any-method branch also answers). |

### Gateway task board

Seeded with one done task `task-boot-1`. Stored tasks are capped at 100
(`state.gatewayTasks`).

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/gateway/board` | `{tasks:[…]}` newest first. |
| POST | `/api/gateway/board` | Creates `{id:"task-<8hex>", title≤140 (default "Untitled Task"), description≤1000, status⟩"open", agent:"unassigned", priority:"medium", result:"", createdAt}` → `201 {task}`. |
| PATCH | `/api/gateway/board/:id` | Merges body over the task, `id` forced to the path id → `{task}`; unknown id → `404 {"error":"Task not found"}`. |
| DELETE | `/api/gateway/board/:id` | Removes if present → always `200 {ok:true}`. |
| POST | `/api/gateway/decompose` | `{goal}` required (`400 {"error":"goal is required"}`). Asks the LLM for a JSON task list (parse failure → one task from the goal text), prepends created tasks. Returns `{created, routedTier, model}`. ‡ |
| Any | `/api/mcp/gateway-board` | `{tasks: state.gatewayTasks, messages:[]}` (see misc bridges). |

### MyNow tally and stats

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/mynow/tally` | `{tallies:[{id,label,count,color}×4 seeded focus/build/explore/chill], notes:<latest 20>}`. |
| POST | `/api/mynow/tally` | `{id}` increments that tally's `count` by 1 (unknown id: no-op). Optional `{note}` is stored `{id, text≤200, tag:id‖"focus", createdAt}` (notes capped at 50 internally). Returns the same shape as GET. |
| POST | `/api/mynow/insight` | ‡ bare LLM result (see LLM table). |
| GET | `/api/stats` | 24 h board: `{generatedAt, windowStart, windowEnd, buckets:[48×{t,yes,no,total,yesPct,carried}], totals:{yes,no,total,yesPct,noPct}, lastHour:{yes,no,total,yesPct\|null}, lastReportAt, recent:<latest 20 reports>}`. Bucket yes/no include a synthetic baseline (`14+(i%7)` / `6+(i%5)`) plus real reports in the bucket. |
| POST | `/api/report` | Stores `{id:Date.now(), hasTasks:Boolean(body.hasTasks ?? body.has_tasks ?? true), createdAt:Date.now()}` (cap 500) → `201 {ok:true, report}`. Body read is † (malformed JSON ⇒ `{}` ⇒ `hasTasks:true`). |

### Barcode stub

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/barcode/:code` | Stub: `{code, found:false, product:null, message:"Barcode lookup stub"}`. |

### Bucket

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/bucket` | `{items: state.bucketItems[]}` (seeded empty). |
| POST | `/api/bucket` | Stores `{...body, id:<8hex>, createdAt}` (body `id` is overwritten; cap 200) → `201 {item, items}`. |
| PATCH | `/api/bucket/:id` | Merges body, forces path `id` → `{item}`; unknown → `404 {"error":"Not found"}`. |
| DELETE | `/api/bucket/:id` | → `200 {ok:true}` whether or not the id existed. |

### Notes Vault, files, KV, calendar objects

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/notes?workspace=<ws>` | **Bare array** of notes in the workspace (default `regular`), newest first. Seeded with `n-boot-1`. |
| POST | `/api/notes` | `{content‖"", workspace‖"regular"}` → `201` with the note object directly (`{id:"note-<8hex>", content, workspace, createdAt, updatedAt}`; cap 300). |
| PATCH | `/api/notes/:id` | Merges body, forces `id`, bumps `updatedAt` → the note; unknown → `404 {"error":"Not found"}`. (There is no `GET /api/notes/:id`.) |
| DELETE | `/api/notes/:id` | → `200 {ok:true}` always. |
| GET | `/api/files?workspace=<ws>` | Bare array of file records in the workspace (seeded empty). |
| POST | `/api/files` † | `{name‖"attachment", size‖0, type‖"text/plain", workspace‖"regular"}` → `201 {success:true, file:{id:"file-<8hex>",…}}`. |
| GET | `/api/kv/:ns` | `{namespace, items:{…}}` for the namespace (created empty on first touch). |
| GET | `/api/kv/:ns/:key` | `{key, value:<stored value or null>}`. |
| GET | `/api/kv/` | `400 {"error":"Namespace required"}`. (`/api/kv` without the slash is a plain 404.) |
| POST\|PUT\|PATCH | `/api/kv/:ns` | Key is `body.key ‖ body.id ‖ <8hex>`; stores `body.value` unwrapped when present, otherwise the whole body (including its `key` field). → `{ok:true, namespace, key, value}`. |
| POST\|PUT\|PATCH | `/api/kv/:ns/:key` | Stores the whole body as the value under the path key. Same response. |
| DELETE | `/api/kv/:ns/:key` | Deletes the key → `{ok:true}`. |
| DELETE | `/api/kv/:ns` | Deletes the whole namespace → `{ok:true}`. |
| GET | `/api/objects` | `{objects: state.calObjects[]}` (lazily initialised empty). |
| POST | `/api/objects` † | `{id:"obj-<8hex>", ...body, updatedAt}` — note a body `id` **does** override the generated one here → `201 {ok:true, object, objects}`. |

### Roadmap, anxiety, clipper, monk, sphere

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/challenges/:ctx` | `{challenge}` seeded for `alone`/`around_people`; any other context falls back to `alone`. |
| POST | `/api/complete` | `{challengeId}` increments `completion_count` on the matching challenge (no-op if none) → `{success:true}`. |
| POST | `/api/clipper/process`, `/process` | § Returns `{status:"success", result_id:<8hex>, source_type:"youtube", clips:[{index,display_title,reason,start_seconds,end_seconds,quality:{resolution,fps,vcodec}}]}`; LLM-down fallback is three canned clips. Body read is †. |
| GET | `/api/monk/notes` | `{notes:<sorted desc by timestamp>, unified_stream:<texts joined " • ">, count}`. Seeded with `intro-1`. |
| POST | `/api/monk/notes` | `{text}` trimmed, required → else `400 {"error":"Thought cannot be empty"}`. Stores `{id:"note-<Date.now()>", text, timestamp:<epoch s>, created_at:<locale time>}` (cap 200) → `201 {status:"ok", note}`. |
| DELETE | `/api/monk/notes/:id` | → `{status:"ok", remaining:<count>}`. |
| POST | `/api/monk/reflect` | ‡ `{reflection, model}`. |
| GET | `/api/sphere/content` | `{items:[…]}` seeded with three nodes. |
| POST | `/api/sphere/content` | `{title‖"Node"≤80, description‖""≤240, content_type‖"project"}` → `201 {item:{id:"sp-<8hex>",…}, items}` (cap 100). |
| POST | `/api/vision/detect` | Mock: `{ok:true, detections:[], objects:[], summary:"Vision mock active (no vision model wired).", input:{hasImage:Boolean(body.image‖image_url‖frame)}}`. |

### Auth bridge and AdaptiveLearn progress

Auth here is demo-grade (see the security note at the end): register/login
create/reuse a user `{id:"u-<8hex>", email:<lowercased>, name, role:"admin",
learningStyle:"visual"}` merged with the neutral `state.users` profile
(`{uid:"user-…", email, username, is_admin, online_status, last_seen,
created_at}`), and return an HMAC-signed `token: "vps-jwt-<payload>.<sig>"`.

| Method | Path | Purpose / response |
|---|---|---|
| POST | `/api/auth/register` | `201 {ok, success, token, user}`. Email defaults to `yaeger@yaeger.local`. |
| POST | `/api/auth/login`, `/api/auth/signup` | Same, `200`. |
| GET | `/api/auth/me` | `{ok, success, user, apiKeys, poolCount}` — first registered adaptive user (or the `u-demo` fallback) merged with its user profile; `apiKeys` is gateway keys + live pool mapped to `{id,label,prefix}`; `poolCount` is the live pool size. |
| PATCH | `/api/auth/profile` | Demo echo: `{user:{id:"u-demo", email:"yaeger@local", ...body}}` (body fields win). |
| Any | `/api/auth/session` | `{user:{name:"Yaeger", email:"yaeger@local"}, expires:"2099-01-01T00:00:00.000Z"}`. |
| Any | `/api/auth/gate` | `{ok:true}`. |
| GET | `/api/progress/nodes` | Bare array of `Object.values(state.adaptiveProgress)`. |
| PUT | `/api/progress/nodes/:id` | Merges body into the node, forces `nodeId`, sets `updatedAt` → the node object. (Consequently `PUT …/has-catalog` writes a node literally named `has-catalog`.) |
| Any | `/api/progress/nodes/has-catalog` | `{hasCatalog: <any progress nodes?>}` (GET is the intended use). |
| POST | `/api/progress/nodes/seed-catalog` | `{ok:true, seeded:true}` (no-op stub). |
| POST | `/api/progress/nodes/reset` | Clears all progress → `{ok:true}`. |
| GET | `/api/progress/sessions` | Bare array (seeded empty). |
| POST | `/api/progress/sessions` | Stores `{id:"sess-<Date.now()>", ...body, createdAt}` → `201` with the session object directly. |
| Any | `/api/dashboard/stats` | Bare stats object (seeded `{streak:3, xp:420, lessonsCompleted:5, hoursLearned:2.5}`); `PUT` first merges the body. |
| Any | `/api/dashboard/achievements` | Bare array (seeded one entry); `POST` prepends the raw body, then returns the array (200). |
| Any | `/api/dashboard/analytics` | Bare `{weeklyMinutes:[…]}` (seeded); `PUT` merges. |
| Any | `/api/learner/context` | `{learningStyle:"visual", pace:"balanced", recentTopics:[…]}`. |
| Any | `/api/learner/style` | `{ok:true}`. |
| Any | `/api/ai/settings` | `{provider:"vps-litellm", model:"smart-reasoning"}`. |
| Any | `/api/ai/status` | `{online:true, provider:"vps-litellm", localLlm:{available:false, configured:false}}`. |
| Any | `/api/curriculum/lessons/:nodeId` | `{nodeId, title:"Module: <nodeId>", sections:[{id:"s1", title:"Core Concepts", content:"…"}]}`. |
| Any | `/api/adaptive/recommendations` | `{recommendations:[{id:"rec-1", title:…, reason:…}]}`. |
| POST | `/api/adaptive/analyze` | `{score:88, masteryDelta:6, feedback:"Solid comprehension.", input:<body>}`. |
| POST | `/api/adaptive/session-complete` | Increments `lessonsCompleted` and `xp` (+50); returns `{session:<body>, stats, nodes, newAchievements:[]}`. |

### Director: projects, keys, models, roles, router

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/needs-you` | `{items:[], count:0}`. |
| GET | `/api/telemetry/sessions` | `{sessions:[]}`. |
| Any | `/api/telemetry/comparison` | `{runs:[], models:[4 tiers], updatedAt}`. |
| GET | `/api/projects` | `{projects:[{id:"yaeger-hub", name:"Yaeger Showcase Arena", path:"/yaeger-hub", status:"ready", sourceKind:"local", createdAt, updatedAt}]}`. |
| Any | `/api/projects/:id/directives` | `{directives:[]}`. |
| Any | `/api/projects/:id/cycles` | `{cycles:[]}`. |
| Any | `/api/projects/:id/cycles/current` | `200` with JSON `null`. |
| Any | `/api/projects/:id/…settings…` (path contains `settings` or `cycle-settings`) | `200` JSON `null`. |
| Any | `/api/projects/:id/…comparison…` | `{runs:[]}`. |
| GET | `/api/keys` | `{keys:[...livePool, ...state.gatewayKeys, ...state.directorKeys], totalPoolKeys:<live pool size>}`. Seeded director key: `vps-litellm` / `sk-yaeger-****`. |
| POST | `/api/keys` | `{provider‖"custom", label‖"API Key"}` → `201 {key:{id:"key-<6hex>", provider, label, status:"healthy", maskedKey:"****"}, test:{ok:true, latencyMs:42}}`. |
| GET | `/api/models` | `{models:[{id:"smart-fast",provider:"groq+mistral",contextLength:131072,tier:"fast"}, smart-code, smart-reasoning, smart-creative]}`. |
| GET | `/api/roles` | `{roles:[{role:"planner",model:"smart-reasoning"}, coder/smart-code, fast/smart-fast, creative/smart-creative]}` (seeded). |
| POST | `/api/roles` | Upserts the raw body by its `role` field → `{role:<body>}`. |
| POST | `/api/roles/auto-pick` | `{roles}` (current list; body ignored). |
| Any | `/api/router/sessions` | `POST` stores `{id:"rs-<Date.now()>", ...body}` → `201 {session}`; other methods → `{sessions}`. |
| Any | `/api/router/aliases` | `POST` pushes the raw body; returns `{aliases}` either way. |

### Provider gateway (`/api/v1/*`, gateway keys, providers)

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/v1/models` | `{object:"list", data:[…]}` — tries `${LITELLM_URL}/v1/models` (no timeout); on any failure falls back to the four tier objects `{id, object:"model", owned_by:"gateway-litellm"}`. |
| Any | `/api/v1/memory` | `POST {text‖content}` stores `{id:"mem-<Date.now()>", text, createdAt}` → `201 {ok:true, item, memories}`; other methods → `{memories}` (seeded `mem-1`). |
| Any | `/api/auth/api-keys` | `GET` → `{keys:[...gatewayKeys, ...livePool], totalKeys}`. |
| POST | `/api/auth/api-keys` † | Mints `key:"sk-gateway-"+<24 hex>`; stores masked record `{id:"gw-<6hex>", label‖"Gateway Key", maskedKey:"<first12>••<last4>", provider:"gateway", status:"active", createdAt}` (cap 50) → `201 {ok:true, key, record, keys}`. The plaintext key is returned only here. |
| DELETE | `/api/auth/api-keys/:id` | Removes the record → `{ok:true, keys}`. |
| Any | `/api/providers` | `{providers:[{id:"groq",name:"Groq LPU Pool",keys:<count>,status:"healthy"}, mistral, nvidia], totalKeys:<pool size>, pool:[full masked inventory records]}`. |

(The `/api/v1/chat/completions`, `/intelligent`, `/responses`, `/messages`
and `/gemini…` POST adapters are in the LLM table above.)

### Loop (video explore/scrape and thumbnails)

These routes call external sites (YouTube, and adult CDNs for scrape) with
15 s upstream timeouts and one retry, so they are documented here but
**intentionally not exercised by the test suite** (they would be slow and
network-dependent in CI).

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/thumb?u=<url>` | Image proxy with an on-disk cache in `/tmp/thumb-cache` keyed by SHA-256 of the URL (oldest files pruned once there are >4000). Only hosts matching `*.phncdn.com`, `*.xnxx-cdn.com`, or exactly `i.ytimg.com` are allowed; anything else → `400 {"error":"thumb host not allowed"}`. Success → `200` image bytes with `thumbType()` sniffed `Content-Type`, `Cache-Control: public, max-age=86400`, `X-Thumb-Cache: hit\|miss`. Upstream non-OK → `502 {"error":"thumb upstream <status>"}`; fetch throw → `502 {"error":"thumb fetch failed"}`; >2 MiB → `413 {"error":"thumb too large"}`. |
| GET\|POST | `/api/explore`, `/api/scrape` | Video search. Query from body/query `q‖query‖category` (default `"amateur"`), `type=mp4‖full`, optional `seen[]` id exclusions. Results are cached in-memory for 5 min, mapped to `{..., score, contentType}` (score reassigned by rank), capped at 18, `_page` stripped. Explore scrapes YouTube and falls back to three stub videos §; scrape pools two adult sites and returns `[]` if all fail. `type=mp4` on scrape additionally resolves XNXX direct mp4s. → `{videos:[…]}`. |
| GET | `/api/virality` | `{nodes:[{id:"n1",label:"AI Agents",velocity:0.92}, WebGL/3D, Arcade], tracks:<loopTracks count>}`. |
| POST | `/api/track` † | Prepends `{...body, ts}` to loopTracks (cap 200) → `{ok:true}`. |

### Goals, SMS, OAuth and manifest dashboard

| Method | Path | Purpose / response |
|---|---|---|
| POST | `/api/send-sms` † | Logs `{...body, ts}` (cap 100); **sends nothing** → `{success:true, mode:"vps-log"}`. |
| Any | `/api/googleOAuth` | `{configured:false, mode:"local", message:"Using local browser calendar persistence."}`. |
| GET | `/api/metrics` | `{projects:[6 seeded manifest projects], system:{name:"YAEGER INFRA", loc:66038, hours:1209, progress:88}, last_updated}`. |
| GET | `/api/posts` | Bare array (seeded `post-1`). |
| POST | `/api/admin/posts` | `{title‖"Note", category‖"Thoughts", content‖""}` → `201 {success:true, posts}` with `{id:"post-<6hex>",…,createdAt}` prepended. |
| DELETE | `/api/admin/posts/:id` | → `{success:true, posts}`. |

### Smart Bot / Alexa and misc agent endpoints

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/alexa/metrics` | `{ok:true, ...state.alexaMetrics, activeModel:"groq/openai/gpt-oss-120b + mistral-small-latest"}` (seeded `queriesTotal:14`). |
| POST | `/api/alexa/simulate` | ‡ Runs the LLM (no catch → JSON 500 when down), updates rolling metrics/recent (cap 30) → `{ok:true, response, message, engine, routedTier, latencyMs}`. |
| POST | `/api/alexa` | Alexa envelope `{version:"1.0", response:{outputSpeech:{type:"PlainText",text}, shouldEndSession}}`. `LaunchRequest` (and any non-intent) answers the canned "Smart Bot is online…" speech with **no** LLM call; `IntentRequest` races the LLM against 6 s and falls back to canned speech on error; `SessionEndedRequest` sets `shouldEndSession:true`. |
| POST | `/api/board-agent/chat` | ‡ (see LLM table). |

### Admin users and user profiles

Profiles live in `state.users`, created lazily by the auth bridge
(`getOrCreateUser`, minting capped at 5,000; register answers `503` when
the store is full).

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/admin/users` | Admin-token guarded. `{success:true, users:[{id:uid, email, username}]}`. |
| GET | `/api/user/profile/:uid` | Read-only lookup → `{success:true, profile:<user>, ...<user>}`; unknown uid → `404 {"success":false,"error":"User not found"}` (never mints a user). |

### Nutrition, guinea cam, TTS and stream clips

| Method | Path | Purpose / response |
|---|---|---|
| POST | `/api/nutrition/parse`, `/api/nutrition/estimate` | § LLM estimate with fallback `{name:<query‖"banana">, calories:220, protein:10, carbs:26, fat:7, sugar:5}` → `{ok:true, items:[<nutrition>], ...<nutrition>}`. |
| Any | `/api/nutrition/…` (other) | `{items:[], results:[]}`. |
| GET | `/api/light/state` | Bare light state (seeded `{on:true, color:"#ffd166", brightness:80}`). |
| POST | `/api/light` † | Merges body into the light state → `{ok:true, state}`. |
| Any | `/api/stream/status`, `/api/stream/health` | `{ok:true, status:"online", activity:"Bits & Bytes resting calmly", motion:"STATIONARY", light:<state>}`. |
| GET | `/api/stream/feed` | Static SVG placeholder (`image/svg+xml`, `Cache-Control: no-store`). |
| Any | `/api/tts` | `200 audio/wav`: a fixed 0.15 s silent PCM WAV (8 kHz, 1200 samples), `Cache-Control: no-store`. Query/body ignored. |
| Any | `/api/stream/list-clips` | `{clips: state.guineaClips[]}`. |
| POST | `/api/stream/clip-it` | Prepends `{id:"clip-<Date.now()>", name:"Piggy Highlight", createdAt}` → `201 {ok:true, clip}`. |
| POST | `/api/stream/save-photo`, `/api/stream/save-clip`, `/api/stream/upload`, `/api/stream/upload-audio` | `{ok:true, saved:true, ts}` (no-ops). |
| Any | `/api/stream/audio-command`, `/api/stream/latest-audio` | `{ok:true, command:<queue head‖null>, queue}`. |
| POST | `/api/stream/send-audio` † | Prepends `{...body, ts}` to the audio queue (cap 20) → `{ok:true, queued:<body>}`. |

### Misc bridges: i18n, runtime, OurAI riddle, Aria RPC, sugar, WhatIsBest, funnel

| Method | Path | Purpose / response |
|---|---|---|
| Any | `/api/i18n/locales` | `{locales:["en","es","fr"]}`. |
| Any | `/api/i18n/…` (other) | `{}`. |
| Any | `/api/me` | Sugar totals (below) plus a user: with `Authorization` containing `sugar-vps-<name>`, `user:"<name>"` (string); otherwise `user:{id:"u-yaeger", email:"yaeger@local", name:"Yaeger", role:"admin"}`. Totals are sums over sugar entries (`today_added_total`, `today_total`, `today_carbs`, `today_protein`, `today_caffeine`, `today_ounces`, `today_calories`, `targets:{added:36,carbs:250,protein:140,caffeine:300,ounces:64,calories:2200}`). |
| Any | `/api/runtime/compute` | `{active:1, capacity:4, host:"147-224-158-118.sslip.io"}`. |
| Any | `/api/runtime/runs` / `/api/runtime/threads` | `{runs:[]}` / `{threads:[]}`. |
| Any | `/api/runtime/…` (other) | `{ok:true}`. |
| Any | `/api/mcp/gateway-board` | `{tasks: state.gatewayTasks, messages:[]}`. |
| Any | `/api/vm/status` | `{ok:true, status:"ready", mode:"oracle-vps"}`. |
| GET | `/api/stream` | **SSE, stays open.** Immediately sends one `data: {type:"init", current_step, step_initialized_at, hint_level:1, seconds_active:12, time_to_next_hint:48, ledger, step_attempts, total_attempts, active_users}` event, then holds the connection (registered in `ouraiClients`, removed on close). |
| Any | `/api/state` | OurAI riddle state: lazily initialises `{current_step:1, riddle:"I speak without a mouth…", answer:"echo", lore, ledger:[], step_initialized_at, step_attempts:0, total_attempts:0, active_users:1}`; `POST` † first merges the body. Returns the state object **including `answer`**. |
| POST | `/api/probe` † | Scores a riddle guess `{prompt, customUserId?}`. Initialises state if needed; always increments attempt counters. A guess containing the answer solves: prepends a ledger entry, advances `current_step`, swaps in the next riddle (`footsteps`). Otherwise it asks the LLM judge (catch → length-based proximity `clamp(len*4, 12, 85)` and a canned hint §). Returns `{proximity, hint_level, step_attempts, total_attempts, stepAdvanced, nextStep, nextRiddle, response}`. |
| POST | `/api/debug/accelerate` | `{ok:true, accelerated:true, hint_level:2}`. |
| POST | `/api/rpc` † | Aria Flow OS RPC dispatch on `{fn, args[]}` → `{result}` (lazily seeds 2 tasks and the demo user `{id:"u-aria", passphrase:"demo", handle:"yaeger", multiplier:1.5, settings:{theme:"obsidian"}}`). `fn`s: `getCurrentUser`; `loginUser`/`signupUser` (name from `args[0].passphrase‖args[0]‖"yaeger"`, returns `{result, token: ARIA_SESSION_TOKEN‖"aria-<uuid>"}`); `logoutUser` → `{result:true, cleared:true}`; `fetchUserTasks`; `fetchArchivedTasks`; `createUserTasks` (array or single, entries `{id:"aria-<6hex>", title, completed:false, priority, durationMin‖20, difficulty‖2, order}`); `toggleUserTask`; `decreaseMultiplier` (floor 1, 0.1 steps); `clearAllUserTasks` (archives tasks); `updateTaskOrder`/`updateUserSettings` → `{result:true}`; any `fn` starting with `curateTasksWith` → LLM-curated tasks with a one-task fallback §; anything else → `{result:[]}`. |
| POST | `/api/login` † | Sugar login: `{user:<body.name‖"Alex" trimmed+lowercased>, token:"sugar-vps-<user>"}`. |
| POST | `/api/logout` | `{ok:true}`. |
| Any | `/api/presence/heartbeat` | `{ok:true, user:"alex", online_users:["alex"]}`. |
| Any | `/api/entries`, `/api/entries/:id` | `POST` † stores `{id:Date.now(), food_item‖"Snack", sugar_grams‖6, carbs_grams‖18, protein_grams‖4, calories‖140, created_at}` (all numeric via `Number`) → `201 {entry}`; `DELETE /:id` (numeric) → `{deleted:<id>}`; anything else → `{entries:[…]}`. |
| POST | `/api/estimate` | § Sugar estimate: default `{food_item:<query‖"apple">, sugar_grams:12, carbs_grams:22, protein_grams:2, caffeine_mg:0, calories:95}`, shallow-merged with parsed LLM JSON when available. Returns the estimate object directly. |
| Any | `/api/leaderboard` | Sugar leaderboard `{active:[{user:"alex", total:<sum sugar_grams>, streak:3}], inactive:[], me:"alex", online_users:["alex"]}`. **Note:** a second, WhatIsBest-flavoured `/api/leaderboard?category=&limit=` handler exists further down `server.mjs`, but this sugar handler returns first for every request, so that branch is currently unreachable (verified by test). |
| Any | `/api/leaderboard/chart` | `{series:[], users:["alex"]}`. |
| Any | `/api/weeks/list` | `{weeks:[<today ISO date>]}`. |
| Any | `/api/weeks/:anything` | `{entries: state.sugarEntries, days:[]}`. |
| Any | `/api/feedback` | `POST` † prepends `{id:Date.now(), user:"alex", kind‖"note", body‖"", created_at}`; all methods → `{items}`. |
| POST | `/api/metrics/adjust` | `{ok:true}`. |
| Any | `/api/comparison/random`, `/comparison/random` | A random stored comparison (or a default row) plus `left_pct`/`right_pct` (rounded, may sum to 99–101). |
| Any | `/api/comparison/:id`, `/comparison/:id` | The comparison with that id, else the first stored one (or a default), plus `pair:[{id:"c1",name:left_text},{id:"c2",name:right_text}]` and pcts. |
| POST | `/api/vote`, `/vote` † | `{comparison_id, side}` — `side:"right"` increments right votes, anything else left; unknown id → first comparison. Returns `{success:true, comparison:<row+pcts‖null>, player:{xp:40, level:2, streak:2}}`. |
| Any | `/api/categories`, `/categories` | Bare array `[{category, count, total_votes}]` aggregated over comparisons. |
| POST | `/api/request`, `/request` † | Creates a `"<classification≤80‖Tech> Champion/Challenger"` comparison and a completed request record → `{success:true, comparisons:[item], category}`. |
| GET | `/api/requests` | `{requests: state.whatisbestRequests[]}`. |
| GET | `/api/seo-stats` | `{totalComparisons:<live count>, categories:3, totalVotes:117}` (last two are static literals). |
| Any | `/api/round-robin/…` | `{items: state.whatisbestComparisons}`. |
| POST | `/api/track-visit` † | `{utm_source‖source‖"direct", app‖"arena"}` (each ≤60 chars) increments funnel counters → `{ok:true, totalVisits}`. |
| GET | `/api/funnel` | `{...state.funnel, subscribersCount}` (seeded `{totalVisits:0, bySource:{}, byApp:{}, recent:[]}`). |
| POST | `/api/subscribe` † | `{email≤120}` must contain `@` → else `400 {"error":"Valid email required"}`. Dedupes by email → `201 {ok:true, count}`. |

† = body read with `.catch(() => ({}))` (malformed JSON ⇒ `{}`), § = LLM
failure caught with a canned 200 fallback, ‡ = no LLM fallback (JSON 500
when the upstream is unreachable).

## Environment variables

Names only — real values live in the VPS `.env` (mode `600`), never in git:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3099` | Listen port (bound on `0.0.0.0`). |
| `LITELLM_URL` | `http://litellm:4000` | LiteLLM base URL for health checks and all chat traffic. |
| `LITELLM_MASTER_KEY` | `""` | Bearer token sent to LiteLLM. |
| `ARIA_SESSION_TOKEN` | *(unset)* | Token returned by Aria `loginUser`/`signupUser`; when unset/empty a fresh `aria-<uuid>` is minted per login. |
| `GROQ_API_KEY`, `GROQ_API_KEY_1`…`_14` | `""` | Groq pool inventory (masked in status endpoints). The code accepts **any** `GROQ_API_KEY…` env name (`/^GROQ_API_KEY/i`), not just the listed suffixes. |
| `MISTRAL_API_KEY`, `MISTRAL_API_KEY_1`…`_11` | `""` | Mistral pool inventory, same matching rule. |
| `NVIDIA_API_KEY`, `NVIDIA_API_KEY_1`…`_8` | `""` | NVIDIA pool inventory, same matching rule. |

## State file

- Path is hard-coded: `/data/state.json` (the `yaeger_data` Docker volume
  in production). On a dev machine `/data` usually doesn't exist and isn't
  writable — `loadState()` then falls back to in-code defaults and every
  `saveState()` failure is caught and only logged (`saveState error: …` on
  stderr). The server runs perfectly well keyless and stateless locally.
- Load: `{...defaults, ...parsedFile}` (top-level keys only), then a
  one-time migration: pre-rename gateway board/memory/keys are carried
  forward to `gatewayTasks`/`gatewayMemory`/`gatewayKeys`, and retired
  game/realtime keys are pruned so they do not persist forever. Auth
  profiles start fresh in `state.users`. Defaults seed, among others: one
  gateway task, four MyNow tallies, the welcome note/files, three sphere
  items, two anxiety challenges, six manifest projects, three WhatIsBest
  comparisons, director roles/keys, and initial funnel/KV maps.
- Save: `mkdirSync("/data", {recursive:true})`, write
  `/data/state.json.tmp.<pid>`, rename over `state.json` (atomic-ish).
  Called after almost every mutation. **Tests never rely on persistence**:
  each spawned server starts from defaults and is killed afterwards.

## Run locally

```bash
cp .env.example .env   # fill what you have; dev works keyless for non-LLM routes
node --env-file=.env server.mjs   # PORT from .env (default 3099)
curl localhost:3099/api/health
```

Without a reachable LiteLLM, LLM routes either return their documented
fallbacks or fail fast with a JSON 500 — everything else works.

## Tests

```bash
cd server/yaeger-api
npm test              # zero-dependency (node:test); no install step needed
```

`tests/helpers/server.mjs` is the shared harness: it finds a free port
(`net` listen 0), spawns `process.execPath server.mjs` with cwd
`server/yaeger-api` and env `{PORT, LITELLM_URL:"http://127.0.0.1:9", …}`
(closed port ⇒ health reports `litellm:false` and LLM routes fail fast;
every `*_API_KEY`/`ARIA_SESSION_TOKEN` var emptied ⇒ deterministic empty
pools), waits up to 10 s for the child to log `listening`, and exposes
`{base, port, req, raw, stop}`. `req` is a fetch helper with a 5 s
`AbortSignal.timeout` (so no route can hang a test); `raw` is a
`node:http` helper for arbitrary-header (CORS) and socket-error cases.
Each test file shares **one** spawned server via `before`/`after`; `stop()`
SIGTERMs the child (SIGKILL after 3 s) and is idempotent, so no orphan
`server.mjs` processes survive a run. Child stdout/stderr is captured,
not forwarded (the swallowed `saveState` errors would spam otherwise).

Suite map:

| File | Covers |
|---|---|
| `health-cors.test.mjs` | `/ping`, `/api/health` (+`/health`, `/healthz`), `/api/status`, `/api/healthcheck`, CORS reflection/fallback, OPTIONS 204 + `Vary`, 404s, wrong methods, broad no-hang list. |
| `notes-storage.test.mjs` | Notes CRUD + workspace filter, bucket CRUD, storage envelope, files, KV incl. its value-unwrapping quirks, cal objects. |
| `gateway-mynow.test.mjs` | Gateway board CRUD + decompose validation, MyNow tally increments/notes, `/api/stats` bucket math, `/api/report`, manifest metrics/posts. |
| `auth-admin.test.mjs` | `/api/auth/me` + login/register/signup, gateway API keys, `/api/models`, `/api/v1/models|status`, `/api/providers`, keys/roles/router, entitlement/usage stubs, admin users + profile lookup. |
| `misc-apps.test.mjs` | Monk, sphere, challenges/`/api/complete`, vision mock, nutrition fallback, guinea light/stream/TTS/clips, clipper fallback, `/api/generate` variants 1–3, Alexa launch/metrics. |
| `misc-routes.test.mjs` | Progress/dashboard/learner/adaptive, director project stubs, sugar entries/leaderboard/`/api/me`/weeks/feedback/estimate, WhatIsBest, funnel/subscribe, Aria RPC, OurAI state/probe, assorted stubs (track, sms, OAuth, virality, i18n, runtime, computers, v1 memory). |
| `errors.test.mjs` | Invalid-JSON 400s, oversized-body behaviour, missing-input 400s, LLM routes failing fast with JSON 500 against the dead upstream, thumb host guard, `/api/stream` SSE init event. |
| `test/*.test.mjs` | Unit + integration: `users` (profile store + cap), `rest-guard` (KV/progress validation, buckets, metrics), `rest-auth` (session write gate), `redis` (shared limiter), `ops` (health/readiness, smoke gate, shutdown persistence), `server` (stub-LiteLLM HTTP integration). |

Notes on running:

- Run `npm test` from `server/yaeger-api` (it runs `test/*.test.mjs` and
  `tests/*.test.mjs` serially).
- Tests assume `/data` is absent/unwritable (true on dev machines and CI):
  if `./data` persistence ever becomes writable, state would leak between
  spawns and seed assertions could drift.
- LLM-backed routes are only ever pointed at the dead
  `http://127.0.0.1:9` upstream. Routes that would call real external
  networks (explore/scrape) are not tested; `/api/thumb` is only tested
  through its host-allowlist rejection.

## Deploy

```bash
make deploy-api    # = node ops/scripts/vps.mjs deploy yaeger-api
```

Rsyncs sources (never `.env`), takes a timestamped `server.mjs.bak.*` on the VPS first, recreates only the `yaeger-api` container, then health-checks `/api/health`. Rollback: restore the newest `.bak` and re-run compose (see `../../ops/AGENTS.md`).

Notes: bridge auth is demo-grade (`/api/auth/me` returns a smoke admin user; Aria RPC session token via `ARIA_SESSION_TOKEN`). Treat everything this API serves as public **except** `/api/admin/*`: those routes require `YAEGER_ADMIN_TOKEN` (`x-admin-token` header or `Authorization: Bearer`) and deny everyone when the token is unset (fail-closed).

## REST write guards

`rest-guard.mjs` validates and throttles the HTTP writes that mutate shared state:

- `PUT /api/progress/nodes/:id`: id `[A-Za-z0-9_-]` ≤64, body ≤8 KB, 2 000 node cap.
- `POST /api/progress/sessions`: body ≤32 KB, newest 1 000 kept.
- `/api/kv/:ns/:key`: namespace `[a-z0-9_-]` ≤32, key `[A-Za-z0-9._:-]` ≤64,
  value ≤64 KB, 2 000 keys/namespace, 200 namespaces, per-IP bucket 120 + 2/s.
- Dashboard stats/analytics/achievements: JSON size caps.

## Operations

- `GET /api/system/metrics` (alias `/metrics`) returns Prometheus text: request
  counts, REST rejections/rate limits, plus gauges for users, gateway tasks,
  KV namespaces, state size, uptime and memory. Set `METRICS_TOKEN` to require
  `Authorization: Bearer <token>` (or `?token=…`) for the scrape.
- `LOG_LEVEL=debug|info|warn|error` controls structured JSON logs
  (`log.mjs`): one object per line with `t`, `level`, `event` and small fields.
- `YAEGER_STATE_FILE` overrides `/data/state.json` (used by integration tests).

### Scaling limit

State is a single in-process object persisted to one JSON file. Running more
than one API instance would split that state; the Redis limiter only shares
rate-limit budgets, not state.

## Sessions for REST writes

`POST /api/session {userId?, username?}` returns an HMAC-SHA256 token
(`token`, `sub`, `expiresAtMs`). Send it as `Authorization: Bearer <token>` on
progress / KV writes. No database lookup, no cookies.

- `REST_AUTH_MODE=off|warn|enforce` (default **warn**): warn accepts the write but
  replies `X-REST-Auth: missing|invalid`, counts it, and gives clients a safe
  rollout window; enforce returns `401 {code:"auth_required"}`.
- `REST_SESSION_SECRET` (>=16 chars) must match across instances. Unset =
  random per boot (dev only); the server logs a warning.
- Tokens expire after 12 h; the gateway rejects tampered, expired, or
  over-long-lived claims. Clients cache/refresh the token.
- Per-identity budgets: when a token is present the REST buckets are keyed by
  `sub` instead of IP.

## Shared limits with Redis (optional)

Set `REDIS_URL=redis://host:6379` (or `rediss://`) to move REST rate limits to
fixed one-minute windows via atomic `INCR`/`PEXPIRE`
(`redis-rate-limit.mjs`, `redis-client.mjs` — a dependency-free RESP client).
If Redis is unavailable every request falls back to the local token bucket, the
failure is logged once per 30 s, and `/readyz` reports `redis: down`.


## Health, readiness and the deploy gate

- `GET /healthz` — liveness only.
- `GET /readyz` — `{checks:{state:"ok|read-only", redis:"off|connecting|up|down"}}`,
  `503` when Redis was configured but is down.
- `GET /api/system/metrics` — Prometheus text (`METRICS_TOKEN` optional).
- `X-Request-Id` is echoed (sanitized) or generated and included in error logs.
- `SIGTERM`/`SIGINT` flush `state.json`, then exit 0.
- `make check-api API_URL=http://127.0.0.1:3099` runs `ops/scripts/check-api.mjs`:
  ping, healthz, readyz, metrics, gateway status, session, KV validation/write
  and request-id echo. Exit code 1 on any FAIL.

## Testing & CI

`.github/workflows/yaeger-api-ci.yml` runs on every PR/push touching `server/yaeger-api/**`:

1. `npm ci` (lockfile-pinned; the package has no dependencies), syntax checks
   on all server modules.
2. `npm test` — unit + HTTP integration suites, including `test/server.test.mjs`
   against a stub LiteLLM upstream (health/status truthfulness, security
   headers, HMAC-signed bridge tokens, KV round-trips, 400/404/413 handling,
   per-IP AI rate limits, 5xx sanitization, graceful SIGTERM shutdown).
3. Deploy smoke gate: boots the server and runs `ops/scripts/check-api.mjs`.
Failed runs surface the failing assertions plus the last 30 log lines as check annotations.

### New environment variables

See `.env.example`: `AUTH_SECRET` (HMAC secret for bridge tokens), `RATE_GLOBAL_MAX`, `RATE_LLM_MAX` (per-IP per-minute budgets), `DATA_FILE` (state path).
