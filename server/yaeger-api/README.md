# yaeger-api

The VPS API behind `https://147-224-158-118.sslip.io/api` — LLM routing (tiered model aliases over Groq/Mistral/NVIDIA key pools), rooms/realtime (`/ws`, `/socket.io/` via `realtime.mjs`), auth bridge, leaderboard, storage and game APIs used by the Pages apps in `../../apps/`.

- `server.mjs` — the monolith (HTTP API; ~2,350 lines, ESM, no exports). `realtime.mjs` — WebSocket rooms.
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
| `realtime.mjs` | Socket.IO + raw `ws`. Exports `setupRealtime(server, {state, saveState, callLiteLLM, ALLOWED_ORIGINS})` → `{io, wss, getRoomCount}`, plus pure helpers `getOrCreatePuckUser(state, …)` and `ensureMyAIState(state)`. |
| `package.json` | `{"type":"module"}`; only runtime deps are `socket.io` and `ws`. Tests use Node built-ins only. |
| `docker-compose.yml` | `yaeger-api` (sources + `node_modules` bind-mounted read-only, `yaeger_data:/data`, `172.17.0.1:3099:3099`) and the (currently not-run) `litellm` service. |
| `litellm_config.yaml` | LiteLLM config mounted into the litellm container. |
| `.env.example` | Env var **names only** (see [Environment variables](#environment-variables)). Never commit a filled copy. |
| `tests/` | `node:test` suites (see [Tests](#tests)): `helpers/server.mjs` harness, `health-cors`, `scores-rooms`, `notes-storage`, `swarm-mynow`, `auth-admin`, `misc-apps`, `misc-routes`, `errors`, `realtime`. |

## Behaviour that applies everywhere

- **Responses** are JSON (`Content-Type: application/json`) unless noted
  (`/ping` → `text/plain`, `/api/tts` → `audio/wav`, `/api/stream/feed` →
  `image/svg+xml`, `/api/stream` and streaming chat → `text/event-stream`,
  `/socket.io/*` → Socket.IO).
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
  (`fast|pulse|game|…`, `code|3d|…`, `reasoning|swarm|plan|…`,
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
| GET | `/api/health`, `/health`, `/healthz` | Liveness: `{ok:true, status:"ok", service:"yaeger-api", litellm:<GET ${LITELLM_URL}/health/liveliness ok?>, tiers:[4 smart-*], providers:{groq:15,mistral:14,nvidia:8} (static), rooms:<getRoomCount()>, timestamp}`. |
| GET | `/api/healthcheck` | `{status:"ok"}` only. |
| GET | `/api/status` | `{ok:true, status:"online", service:"yaeger-api-unified", activeMatches:<getRoomCount()>, queueStatus:{waiting:0}, litellm:true (hard-coded), timestamp}`. |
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
| POST | `/api/generate-narration` | `{narration, text, content, model, routedTier, usage}` (prompt defaults to `"Narrate the scene."`). ‡ |
| POST | `/api/generate`, `/generate`, `/api/topics` | Multi-variant generator, dispatched by body shape (next table). |
| POST | `/api/ai` | Roadmap assistant: `{query\|prompt, context≤4000, roadmapGoal?}` → `{text, answer, model, routedTier}`; empty query → `400 {"error":"Missing query."}`. ‡ |
| POST | `/api/roadmap-analysis` | `{entries[], goal}` → `{results, provider:"vps-litellm", model}`; per-entry fallback results if the LLM reply isn't a JSON array. ‡ |
| POST | `/api/board-agent/chat` | `{reply, content, model, routedTier}` (falls back to a user "Status check" message). ‡ |
| POST | `/api/mynow/insight` | Bare LLM result `{content, model, routedTier, usage}` reflecting current tallies/notes. ‡ |
| POST | `/api/monk/reflect` | `{reflection, model}` (one serene sentence). ‡ |
| POST | `/api/3d/generate` | `{scene, routedTier, model}`; scene is parsed JSON from the LLM, or `{name:prompt, objects:[]}` if unparseable. ‡ |
| POST | `/api/swarm/decompose` | See Swarm board. ‡ for the LLM call. |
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

### SwarmConnect board

Seeded with one done task `task-boot-1`. Stored tasks are capped at 100.

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/swarm/board` | `{tasks:[…]}` newest first. |
| POST | `/api/swarm/board` | Creates `{id:"task-<8hex>", title≤140 (default "Untitled Task"), description≤1000, status⟩"open", agent:"unassigned", priority:"medium", result:"", createdAt}` → `201 {task}`. |
| PATCH | `/api/swarm/board/:id` | Merges body over the task, `id` forced to the path id → `{task}`; unknown id → `404 {"error":"Task not found"}`. |
| DELETE | `/api/swarm/board/:id` | Removes if present → always `200 {ok:true}`. |
| POST | `/api/swarm/decompose` | `{goal}` required (`400 {"error":"goal is required"}`). Asks the LLM for a JSON task list (parse failure → one task from the goal text), prepends created tasks. Returns `{created, routedTier, model}`. ‡ |

### MyNow tally and stats

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/mynow/tally` | `{tallies:[{id,label,count,color}×4 seeded focus/build/explore/chill], notes:<latest 20>}`. |
| POST | `/api/mynow/tally` | `{id}` increments that tally's `count` by 1 (unknown id: no-op). Optional `{note}` is stored `{id, text≤200, tag:id‖"focus", createdAt}` (notes capped at 50 internally). Returns the same shape as GET. |
| POST | `/api/mynow/insight` | ‡ bare LLM result (see LLM table). |
| GET | `/api/stats` | 24 h board: `{generatedAt, windowStart, windowEnd, buckets:[48×{t,yes,no,total,yesPct,carried}], totals:{yes,no,total,yesPct,noPct}, lastHour:{yes,no,total,yesPct\|null}, lastReportAt, recent:<latest 20 reports>}`. Bucket yes/no include a synthetic baseline (`14+(i%7)` / `6+(i%5)`) plus real reports in the bucket. |
| POST | `/api/report` | Stores `{id:Date.now(), hasTasks:Boolean(body.hasTasks ?? body.has_tasks ?? true), createdAt:Date.now()}` (cap 500) → `201 {ok:true, report}`. Body read is † (malformed JSON ⇒ `{}` ⇒ `hasTasks:true`). |

### Games: scores, missions, multiplayer lobby

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/games/scores?game=<slug>` | `{scores:[…]}` — entries `{id:<8hex>, game, player, score:number, meta, createdAt}`, filtered by exact `game` when given, first 30 returned. Seed rows: stickshot/yaeger/4200, pulsebreaker/1850, dweebs/960. |
| POST | `/api/games/scores` | Body `{game‖"stickshot", player‖"anonymous" (≤24 chars), score‖0 via Number(…), meta‖"" (≤40 chars)}` → `201 {entry}`. All scores are re-sorted desc and capped at 100 stored. |
| POST | `/api/games/mission` | `{game‖"stickshot", level?}` → `{mission, routedTier, model}`; mission defaults to FRACTURE-42 and is shallow-merged with parsed LLM JSON when available. ‡ |
| GET | `/api/mp/rooms?game=<slug>` | Public `/mp` lobby: `{rooms:[{code, game, status, maxPlayers, players:[{name,host,ready}] (connected only), createdAt}], count}`; `game` filter is case-insensitive. Empty until a Socket.IO client creates a room. |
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
learningStyle:"visual"}` merged with a puck-off profile, and return
`token: "vps-jwt-" + base64("<uid>:<email>")`. Nothing verifies this token.

| Method | Path | Purpose / response |
|---|---|---|
| POST | `/api/auth/register` | `201 {ok, success, token, user}`. Email defaults to `yaeger@yaeger.local`. |
| POST | `/api/auth/login`, `/api/auth/signup` | Same, `200`. |
| GET | `/api/auth/me` | `{ok, success, user, apiKeys, poolCount}` — first registered adaptive user (or the `u-demo` fallback) merged with its puck profile; `apiKeys` is gateway keys + live pool mapped to `{id,label,prefix}`; `poolCount` is the live pool size. |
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
| GET | `/api/keys` | `{keys:[...livePool, ...state.swarmconnectKeys, ...state.directorKeys], totalPoolKeys:<live pool size>}`. Seeded director key: `vps-litellm` / `sk-yaeger-****`. |
| POST | `/api/keys` | `{provider‖"custom", label‖"API Key"}` → `201 {key:{id:"key-<6hex>", provider, label, status:"healthy", maskedKey:"****"}, test:{ok:true, latencyMs:42}}`. |
| GET | `/api/models` | `{models:[{id:"smart-fast",provider:"groq+mistral",contextLength:131072,tier:"fast"}, smart-code, smart-reasoning, smart-creative]}`. |
| GET | `/api/roles` | `{roles:[{role:"planner",model:"smart-reasoning"}, coder/smart-code, fast/smart-fast, creative/smart-creative]}` (seeded). |
| POST | `/api/roles` | Upserts the raw body by its `role` field → `{role:<body>}`. |
| POST | `/api/roles/auto-pick` | `{roles}` (current list; body ignored). |
| Any | `/api/router/sessions` | `POST` stores `{id:"rs-<Date.now()>", ...body}` → `201 {session}`; other methods → `{sessions}`. |
| Any | `/api/router/aliases` | `POST` pushes the raw body; returns `{aliases}` either way. |

### SwarmConnect gateway (`/api/v1/*`, gateway keys, providers)

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/v1/models` | `{object:"list", data:[…]}` — tries `${LITELLM_URL}/v1/models` (no timeout); on any failure falls back to the four tier objects `{id, object:"model", owned_by:"swarmconnect-litellm"}`. |
| Any | `/api/v1/memory` | `POST {text‖content}` stores `{id:"mem-<Date.now()>", text, createdAt}` → `201 {ok:true, item, memories}`; other methods → `{memories}` (seeded `mem-1`). |
| Any | `/api/auth/api-keys` | `GET` → `{keys:[...gatewayKeys, ...livePool], totalKeys}`. |
| POST | `/api/auth/api-keys` † | Mints `key:"sk-swarm-"+<24 hex>`; stores masked record `{id:"sw-<6hex>", label‖"SwarmConnect Gateway Key", maskedKey:"<first12>••<last4>", provider:"swarmconnect", status:"active", createdAt}` (cap 50) → `201 {ok:true, key, record, keys}`. The plaintext key is returned only here. |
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

### PuckOff and user profiles

Puck users are created lazily by `getOrCreatePuckUser` (defaults:
`zoins:1500, free_packs:3, icons:[Standard Striker], xp:250, rank_points:1000, …`).

| Method | Path | Purpose / response |
|---|---|---|
| GET | `/api/admin/rooms` | `{rooms: state.puckoffRooms (seeded arena-1), playersOnline:<getRoomCount()‖1>, totalRooms, totalTimePlayedSeconds:3600}`. |
| GET | `/api/admin/users` | `{success:true, users:[{id:uid, email, username, icons, freePacks}]}`. |
| GET | `/api/admin/revenue` | `{success:true, totalRevenue:"0.00", transactions:[]}`. |
| POST | `/api/admin/simulate-purchase` † | `{email, uid?}` → creates/finds the user, `free_packs+1`, `zoins+500` → `{success:true, user}`. |
| GET | `/api/inventory/:email` | Creates the user for that email if needed → `{icons, freePacks:free_packs, zoins}`. |
| POST | `/api/claim-packs` † | `{email, count‖1}` → `free_packs = max(0, (free_packs‖1) − count)` → `{success:true, remainingPacks}`. |
| GET | `/api/user/profile/:uid` | Creates/finds by uid → `{success:true, profile:<user>, ...<user>}`. |
| Any | `/api/user/saveInventory`, `/api/user/pucks/update`, `/api/user/resetInventory` † | Finds/creates by `{uid,email}` from the body. `resetInventory` zeroes `zoins`/`xp` and clears `icons`; otherwise merges `body.updates` (object) or the whole body onto the user → `{ok:true, success:true, user}`. |
| POST | `/api/user/friends` | First 10 stored users mapped to `{uid, username, email, onlineStatus}` → `{success:true, friends}` (body ignored). |
| GET | `/api/user/search?q=` | Case-insensitive substring match on username/email, cap 8 → `{success:true, results}`. |
| Any | `/api/user/notifications/…` | `{ok:true, success:true, notifications:[]}`. |
| Any | `/api/user/…` (anything else) | `{ok:true, success:true, users:[all puck users], notifications:[]}`. |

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
| Any | `/api/mcp/swarm-board` | `{tasks: state.swarmTasks, messages:[]}`. |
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
| Any | `/api/player/:id` | Stub `{id:<tail>, name:"Challenger", elo:1200, wins:3, votes:14}`. |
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

### Realtime (`realtime.mjs`)

Socket.IO serves `path: "/socket.io"` (the HTTP handler in `server.mjs`
returns early for `/socket.io…` and `/api/socket.io…` so engine.io owns
those requests). Namespaces wired with the shared socket handlers:
`/`, `/puckoff`, `/myainow`, `/raidball`, `/gamewithfam`, `/stickshot`,
`/anxiety`, `/hercules`, `/whatisbest`, plus the generic **`/mp`**
namespace below. Legacy namespaces carry the stickshot/puckoff/raidball/
gamewithfam room protocols, the MyAI Now shared-chat protocol, and chat
relays — see `realtime.mjs` for the event list.

Generic `/mp` contract (client library: `assets/wonder-mp.js`,
`window.WonderMP`):

| Direction | Event | Shape |
|---|---|---|
| client → server | `mp:create` `{game, name, maxPlayers?, meta?}` → ack | `{ok:true, code:<4 chars>, game, playerId, token, slot, room, state}`. Game is sanitised (`[^a-z0-9_-]` stripped, ≤32, default `game`); `maxPlayers` clamped 2–8 (default 4); name ≤20 chars (default `Player <slot+1>`). |
| client → server | `mp:join` `{game, code?, name, token?, playerId?}` → ack | With `code`: joins that room (`{ok:false,error:"not_found"}` / `"full"` on failure), or reclaims your seat when `token`+`playerId` match. Without `code`: quick-joins the first open non-full room for the game, else creates a fresh one. |
| server → room | `mp:room` | Public room `{code, game, maxPlayers, status, hostId, meta, createdAt, players:[{id,slot,name,host,ready,connected}]}` — never contains tokens. |
| client → server | `mp:state` `{state}` | Host-authoritative latest-wins snapshot: stored on the room (late joiners get it in their ack) and relayed volatile as `mp:state {state, from}`. |
| client → server | `mp:msg` `{event, data}` | Relayed to the room as `mp:msg {event≤64, data, from, fromName}` (sender excluded). |
| client → server | `mp:ready` `{ready}` | Sets your ready flag, rebroadcasts `mp:room`. |
| client → server | `mp:status` `{status≤16}` | Host-only room status change, rebroadcasts `mp:room`. |
| client → server | `mp:ping` → ack | Server timestamp (number). |
| client → server | `mp:leave` → ack `{ok:true}` | Leaves silently (seat kept 30 s for token rejoin; host passes to the next connected player with an `mp:host-left {code, newHostId}` broadcast). |
| server → room | `mp:host-left`, `mp:closed` | Host migration notice; `{code, game, reason:"empty"}` when the last player goes (room deleted). |

Raw WebSocket endpoint `GET /ws` (upgrade): on connect the server sends
`{"type":"hello","service":"yaeger-api-ws","providers":{groq:15,mistral:14,nvidia:8},"ts":…}`;
a `{"type":"ping"}` message is answered `{"type":"pong","ts":…}`; other
messages are ignored. `maxPayload` is 128 KiB.

`getRoomCount()` (used for `rooms` in `/api/health` and `/api/status`)
counts only the legacy stickshot/puck/raid/fam room maps — **not** `/mp`
rooms (use `/api/mp/rooms` for those).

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
- Load: `{...defaults, ...parsedFile}` (top-level keys only). Defaults
  seed, among others: one swarm task, three game scores, four MyNow tallies,
  the welcome note/files, three sphere items, two anxiety challenges, six
  manifest projects, three WhatIsBest comparisons, director roles/keys,
  the Glacier Blitz puckoff room, and initial funnel/KV maps.
- Save: `mkdirSync("/data", {recursive:true})`, write
  `/data/state.json.tmp.<pid>`, rename over `state.json` (atomic-ish).
  Called after almost every mutation. **Tests never rely on persistence**:
  each spawned server starts from defaults and is killed afterwards.

## Run locally

```bash
cp .env.example .env   # fill what you have; dev works keyless for non-LLM routes
npm ci                 # socket.io + ws
node --env-file=.env server.mjs   # PORT from .env (default 3099)
curl localhost:3099/api/health
```

Without a reachable LiteLLM, LLM routes either return their documented
fallbacks or fail fast with a JSON 500 — everything else works.

## Tests

```bash
cd server/yaeger-api
npm ci               # only socket.io + ws; tests are zero-dependency (node:test)
node --test           # discovers tests/**/*.test.mjs (node_modules excluded)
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
| `scores-rooms.test.mjs` | Scores GET/POST (shape, 24/40-char truncation, numeric coercion, defaults, desc sort, game filter, 30-cap), `/api/mp/rooms` empty + filter, barcode stub. |
| `notes-storage.test.mjs` | Notes CRUD + workspace filter, bucket CRUD, storage envelope, files, KV incl. its value-unwrapping quirks, cal objects. |
| `swarm-mynow.test.mjs` | Swarm board CRUD + decompose validation, MyNow tally increments/notes, `/api/stats` bucket math, `/api/report`, manifest metrics/posts. |
| `auth-admin.test.mjs` | `/api/auth/me` + login/register/signup, gateway API keys, `/api/models`, `/api/v1/models|status`, `/api/providers`, keys/roles/router, entitlement/usage stubs, puckoff admin/inventory/packs. |
| `misc-apps.test.mjs` | Monk, sphere, challenges/`/api/complete`, vision mock, nutrition fallback, guinea light/stream/TTS/clips, clipper fallback, `/api/generate` variants 1–3, Alexa launch/metrics. |
| `misc-routes.test.mjs` | Progress/dashboard/learner/adaptive, director project stubs, sugar entries/leaderboard/`/api/me`/weeks/feedback/estimate, WhatIsBest, funnel/subscribe, Aria RPC, OurAI state/probe, assorted stubs (track, sms, OAuth, virality, i18n, runtime, computers, v1 memory). |
| `errors.test.mjs` | Invalid-JSON 400s, oversized-body behaviour, missing-input 400s, LLM routes failing fast with JSON 500 against the dead upstream, thumb host guard, `/api/stream` SSE init event. |
| `realtime.test.mjs` | Unit: `getOrCreatePuckUser`, `ensureMyAIState`. In-process `setupRealtime`: return shape, Socket.IO polling handshake, `/ws` hello/pong (via the `ws` dependency). A `/mp` create/ping round-trip runs **only if** `socket.io-client` is resolvable; it is not a dependency of this package, so locally/CI that test does `t.skip` — the full `/mp` wire contract already lives in `../../tests/mp/rooms.test.mjs` and is deliberately not duplicated here. |

Notes on running:

- Run with bare `node --test` (or `node --test "tests/*.test.mjs"`) from
  `server/yaeger-api`. Do not pass the bare directory (`node --test tests/`):
  Node 22 treats a directory argument as a module entry point.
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

Notes: bridge auth is demo-grade (`/api/auth/me` returns a smoke admin user; Aria RPC session token via `ARIA_SESSION_TOKEN`). Treat everything this API serves as public **except** `/api/admin/*`: those routes require `YAEGER_ADMIN_TOKEN` (`x-admin-token` header or `Authorization: Bearer`) and deny everyone when the token is unset (fail-closed). `/api/admin/rooms` stays public (no PII).

## Shared multiplayer (`/mp`)

`mp.mjs` implements the one-click lobby contract used by `assets/wonder-mp.js`
(`${VPS}/socket.io` namespace `/mp`). Browser clients are untrusted:

| Control | Behaviour |
|---|---|
| Rate limit | Token bucket per socket (48 burst, 24/s refill); create/join cost 6–8, relays cost 1–3. Over-budget events get `mp:error {code:"rate_limited"}` and a failed ack. |
| Payload caps | state snapshot ≤ 32 KB, game message ≤ 8 KB, room metadata ≤ 2 KB, name ≤ 20 chars (control chars + `<>` stripped), codes 4–8 letters/digits (generated codes avoid ambiguous characters). |
| Authority | `mp:state` and `mp:status` only accept events from the room host. Everyone else is rejected (`not_host`) — game code must still treat peer data as hostile. |
| Capacity | 200 rooms total, 60 per game key, 2–8 players per room, 8 reconnect ghosts per room. |
| Lifecycle | Disconnects keep the slot for 30 s (token reconnect); the next live player becomes host immediately (`mp:host-left`), and a newcomer may claim an unused ghost seat. A sweep every 5 s prunes expired ghosts and expires empty/abandoned rooms, emitting `mp:closed`. |
| Origin policy | socket.io handshakes accept the GitHub Pages site, localhost/127.0.0.1, `147-224-158-118.sslip.io`, `*.e2b.app` previews, `Origin: null`, and non-browser clients. Add extras with `MP_ALLOWED_ORIGINS=https://a,https://b`; `MP_ALLOW_ANY_ORIGIN=1` restores the old permissive mode. |

Response shape: `mp:create`/`mp:join` ack
`{ok, code, game, playerId, token, slot, room, state}`; failures are
`{ok:false, error, message}` with `error` one of `bad_code`, `not_found`,
`full`, `closed`, `busy`, `meta_too_large`, `rate_limited`.

Tests (real socket.io server + client, no network):

```bash
cd server/yaeger-api
npm ci
npm test        # 90 tests: /mp, legacy, puck authority, REST, sessions, Redis, ops, admin auth
```

## Legacy game namespaces

The per-game namespaces (`/`, `/puckoff`, `/stickshot`, `/gamewithfam`, …) share
a safety layer in `legacy-guard.mjs` plus a `safeOn` wrapper in `realtime.mjs`:

| Control | Behaviour |
|---|---|
| Crash-proofing | Every legacy handler is wrapped: null/odd payloads are normalised and handler errors are logged instead of escaping socket.io (an unhandled `TypeError` there used to kill the process). |
| Per-socket budgets | relays 240 burst / 120 per s; chat 8 / 1 per s; LLM routes 3 burst (~6/min sustained); room ops 20 / 2 per s; economy + presence 10 / 1 per s. Over-budget events get `rate_limited` (and a failed ack when the event has one). |
| Relay authority | Position/input/damage/stomp/knockout relays require a live membership in the room, force `playerId` from the socket (clients cannot spoof another id), clamp damage/vectors, and cap payloads (position 2 KB, raid snapshot 16 KB). |
| Room validation | Codes must be 4–8 chars from the room alphabet; rooms are capped (200 puck, 200 fam, 100 raid, 500 stickshot) and puck rooms max 4 players. Join-as-spectator no longer creates a room. |
| Lifecycle | Disconnect removes the player and deletes empty puck/fam/raid rooms (public-room list + `playerUpdate`/`player_left` broadcasts). Chat is capped at 150 chars and 50 messages. |
| Economy/bookkeeping | Anonymous user minting is bounded (5,000 profiles, one per socket), API-key bookkeeping is capped at 500 entries, and the pro reward now enforces its intended 20-hour cooldown. |
| LLM routes | `chat:send`, `generate_ai_game`, `hercules:*` and `llm_test` are throttled and size-capped; failures return an error event instead of an unhandled rejection. |

## Server-authoritative PuckOff

`puck-authority.mjs` keeps the authoritative copy of health, damage, eliminations
and positions for each PuckOff room. Legacy event names are unchanged, so old
clients keep rendering their own copy while newer ones can adopt the server's:

| Event | Server behaviour |
|---|---|
| `playerPosition` | First update clamped to the arena; later updates speed-limited (40 u/s). Out-of-bounds or teleporting updates are dropped and answered with `positionCorrection {position}`. |
| `playerDamage` | Requires a room member `targetId`. Hits are capped at 25, rate limited to one per 250 ms per attacker, and applied to server HP. Broadcasts `damageUpdate {playerId, targetId, damage, hp, knockedOut}` + `playerHealth {playerId, hp}`. A hit that reaches 0 HP scores the attacker and broadcasts `knockout` with server scores; the victim respawns after 3 s. |
| `reportStomp` | Same health pipeline as `playerDamage` (the old 10 000 damage clamp is now 25). |
| `playerKnockout` | Treated as a ring-out: only for room players, one per victim per 2 s, scored server-side. |
| `reportGameEnd` | `winnerId` and `scores` prefer server eliminations; the client claim is only a fallback. `honors.server` carries server damage/eliminations. |
| `requestRematch` | Resets HP, damage and eliminations before `gameStart`. |

Clients that only send `{damage}` without a `targetId` still get the old relay
(no server HP) so the protocol stays backward compatible.

## REST write guards

`rest-guard.mjs` validates and throttles the HTTP writes that mutate shared state:

- `POST /api/games/scores`: number 0…1e9, game slug (`[a-z0-9_-]`, 32), player
  text ≤24, meta ≤40; per-IP bucket 60 burst + 1/s; invalid → `400`, flood → `429`.
- `PUT /api/progress/nodes/:id`: id `[A-Za-z0-9_-]` ≤64, body ≤8 KB, 2 000 node cap.
- `POST /api/progress/sessions`: body ≤32 KB, newest 1 000 kept.
- `/api/kv/:ns/:key`: namespace `[a-z0-9_-]` ≤32, key `[A-Za-z0-9._:-]` ≤64,
  value ≤64 KB, 2 000 keys/namespace, 200 namespaces, per-IP bucket 120 + 2/s.
- Dashboard stats/analytics/achievements: JSON size caps.

## Operations

- `GET /api/system/metrics` (alias `/metrics`) returns Prometheus text: request
  counts, socket handshakes/rejections, legacy + `/mp` rate limits, puck
  rejections/knockouts/respawns, REST rejections, plus gauges for rooms,
  players, ghost seats, live sockets, state size, uptime and memory. Set
  `METRICS_TOKEN` to require `Authorization: Bearer <token>` (or `?token=`).
- `MP_MAX_CONNECTIONS_PER_IP` (default 24) caps Engine.IO connections per source
  IP, checked in `allowRequest` before any namespace is attached.
- `LOG_LEVEL=debug|info|warn|error` controls structured JSON logs
  (`log.mjs`): one object per line with `t`, `level`, `event` and small fields.
- `YAEGER_STATE_FILE` overrides `/data/state.json` (used by integration tests).

### Scaling limit

The room registry is still in-process. Running more than one API instance
requires sticky sessions (or a shared pub/sub adapter) so a room's members land
on the same process; a Redis-backed hub is not implemented yet.

## Sessions for REST writes

`POST /api/session {userId?, username?}` returns an HMAC-SHA256 token
(`token`, `sub`, `expiresAtMs`). Send it as `Authorization: Bearer <token>` on
scores / progress / KV writes. No database lookup, no cookies.

- `REST_AUTH_MODE=off|warn|enforce` (default **warn**): warn accepts the write but
  replies `X-REST-Auth: missing|invalid`, counts it, and gives clients a safe
  rollout window; enforce returns `401 {code:"auth_required"}`.
- `REST_SESSION_SECRET` (>=16 chars) must match across instances. Unset =
  random per boot (dev only); the server logs a warning.
- Tokens expire after 12 h; the gateway rejects tampered, expired, or
  over-long-lived claims. `assets/wonder-auth.js` caches/refreshes the token;
  Star Rider uses it for score posts.
- Per-identity budgets: when a token is present the REST buckets are keyed by
  `sub` instead of IP.

## Shared limits with Redis (optional)

Set `REDIS_URL=redis://host:6379` (or `rediss://`) to move REST rate limits to
fixed one-minute windows via atomic `INCR`/`PEXPIRE`
(`redis-rate-limit.mjs`, `redis-client.mjs` — a dependency-free RESP client).
If Redis is unavailable every request falls back to the local token bucket, the
failure is logged once per 30 s, and `/readyz` reports `redis: down`.

Room state remains in-process: multi-instance `/mp` still needs sticky sessions.
The Redis client is also the building block for a future room/pub-sub adapter.

## Health, readiness and the deploy gate

- `GET /healthz` — liveness only.
- `GET /readyz` — `{checks:{state:"ok|read-only", redis:"off|connecting|up|down"}}`,
  `503` when Redis was configured but is down.
- `GET /api/system/metrics` — Prometheus text (`METRICS_TOKEN` optional).
- `X-Request-Id` is echoed (sanitized) or generated and included in error logs.
- `SIGTERM`/`SIGINT` close socket.io, flush `state.json`, then exit 0.
- `make check-api API_URL=http://127.0.0.1:3099` runs `ops/scripts/check-api.mjs`:
  ping, healthz, readyz, metrics, MP lobby, session, score validation/write and
  request-id echo. Exit code 1 on any FAIL.

### Score plausibility ceilings

Known games have per-run ceilings (`star-rider` 5M, `stickshot` 1M, `puckoff`
100K, duels/hexgrid 250K). Values above the ceiling are rejected before they
reach the leaderboard; unknown games still use the global 1e9 cap.

See `PROTOCOL.md` for the full event/endpoint contract.

## Testing & CI

`.github/workflows/yaeger-api-ci.yml` runs on every PR/push touching `server/yaeger-api/**`:

1. `npm ci` (lockfile-pinned), syntax checks on all server modules.
2. `node --test test/*.test.mjs`:
   - `test/mp.test.mjs`, `test/legacy.test.mjs`, `test/client.test.mjs` — /mp protocol, legacy namespace guards, browser client contract.
   - `test/server.test.mjs` — HTTP integration: boots the real `server.mjs` against a stub LiteLLM upstream and verifies health/status truthfulness, security headers, HMAC-signed bridge tokens (tamper rejection), KV round-trips, 400/404/413 handling, per-IP AI rate limits (429 + `Retry-After`), 5xx sanitization, WS ping/pong, socket.io chat relay, per-socket LLM throttling, and graceful SIGTERM shutdown (exit 0).

Failed runs surface the failing assertions plus the last 30 log lines as check annotations.

### New environment variables

See `.env.example`: `AUTH_SECRET` (HMAC secret for bridge tokens), `RATE_GLOBAL_MAX`, `RATE_LLM_MAX` (per-IP per-minute budgets), `DATA_FILE` (state path).
