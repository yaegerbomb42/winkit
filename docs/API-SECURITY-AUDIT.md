# yaeger-api Security Audit

- **Target:** `server/yaeger-api/` in `yaegerbomb42.github.io`
- **Worktree/branch:** `/tmp/bot-apisec` @ `bot/api-audit` (base commit `0bfedc96`)
- **Deployment probed:** `https://147-224-158-118.sslip.io` (Oracle VPS behind Nginx Proxy Manager)
- **Files reviewed:** `server.mjs` (2,357 lines), `realtime.mjs` (1,275), `wonderid.mjs` (828), `mp.mjs` (653), `legacy-guard.mjs` (141)
- **Method:** full source read + GET/OPTIONS-only live probes. No writes, no exploit requests, no user data pulled.
- **Date:** 2026-12-16

## Executive summary

The HTTP API is, with one exception, **completely unauthenticated**. Any client on the internet can call almost every route:
the only route family that verifies a token is the WonderID module under `/api/wonder/*` (`wonderid.mjs`).
Everything else trusts the caller. That yields four Critical classes of exposure:

1. **Open paid-inference gateway** — ~20 LLM proxy routes plus several socket events let anyone spend the owner's 37-key
   Groq/Mistral/NVIDIA pool with no account, key or quota.
2. **Mass PII disclosure** — `/api/user/*` returns emails and full user records. The known `/api/admin/users` leak has
   several *sibling* routes that the admin fix will not close.
3. **User-record takeover** — `saveInventory` / `resetInventory` / `claim-packs` / `simulate-purchase` and the socket
   `registerPresence` → `purchaseShopItem` chain let anyone overwrite or spend another player's economy.
4. **Open universal KV store** — `/api/kv/*` is read/write/delete for everyone, including a `__proto__` namespace that
   pollutes `Object.prototype` in the server process.

Beyond those, personal content stores (notes, monk journal, bucket, calendar objects, swarm board) are globally
readable/writable/deletable, the Aria RPC leaks `ARIA_SESSION_TOKEN` if set, and the sugar-tracker "auth" is a
forgeable string. WonderID itself is the one well-built piece (PBKDF2, HMAC tokens, timing-safe compare), though its
rate limiter is keyed on the proxy IP and therefore global.

**Totals: 27 findings — 4 Critical, 6 High, 10 Medium, 7 Low.** One High (`LEGACY-AUTH`) is already being fixed on
another branch; see [Already being fixed elsewhere](#already-being-fixed-elsewhere).

## Severity scale

| Severity | Meaning |
|---|---|
| Critical | Unauthenticated internet access to money/quota, mass PII, or a write primitive over all app data |
| High | Unauthenticated sensitive data read/write, secret exposure, or account-level takeover with a precondition |
| Medium | Limited-impact abuse, DoS, enumeration, or defense-in-depth failure |
| Low | Integrity noise, recon, or hardening detail |

## Evidence tags

- `[CODE]` — established from source only (not probed live).
- `[LIVE]` — observed from the deployment with a safe GET/OPTIONS.
- `[CODE+LIVE]` — both.

> **Deployment note:** during the audit a rollout was in progress. Early handshakes hit the previous instance
> (`maxPayload` 524288, `/api/wonder/health` 404, evil-origin handshake accepted); later probes hit the new build
> (`maxPayload` 262144, WonderID present, evil-origin handshake 403). The final state matches the audited source for
> those controls, so deployment drift is **not** reported as a finding. Live results below are from the settled build
> unless noted.

---

## 1. Authentication model

`server.mjs:624-2351` is one request handler. The only auth hook is `handleWonderId()` at line 637, and it returns
`false` unless the path starts with `/api/wonder` (`wonderid.mjs:460`). There is no middleware that checks a token for
`/api/*`, no API-key check against the minted `sk-swarm-*` keys, and no admin check anywhere. `Authorization` is read
in exactly one non-WonderID place: the sugar route `/api/me` (`server.mjs:1885-1901`), which trusts the literal prefix
`sugar-vps-`.

The "admin" and "role" fields (`adaptiveUsers[email].role = "admin"` at `server.mjs:1272`, `is_admin` on puck users at
`realtime.mjs:121`) are **dead fields** — no server code checks them. They only influence client UI if a frontend trusts
them.

### 1.1 Route/auth table (HTTP)

Unless marked otherwise, **caller auth = none** and the route is reachable from the internet. `any` means every method.

| Area | Route(s) | Line | Exposes / effect |
|---|---|---|---|
| Infra | `GET /ping`, `/api/health`, `/health`, `/healthz`, `/api/status`, `/api/healthcheck` | 639-670, 1088 | Status, provider counts, room count |
| Infra | `GET /api/v1/status`, `/api/v1/models`, `/api/models`, `/api/apps` | 1664-1680, 1380-1389, 2311-2319 | Key-pool counts, model list, KV namespace names, gateway URL |
| Inference | `POST /api/llm/chat`, `/api/chat/completions`, `/api/chat` | 672-684, 1540-1546 | LLM completion / SSE stream on the owner's keys |
| Inference | `POST /api/generate`, `/generate`, `/api/topics`, `/api/studio/chat`, `/api/generate-narration` | 687-811, 832-860 | LLM completion; `/api/generate` also mutates prompts/comparisons |
| Inference | `POST /api/v1/chat/completions`, `/api/v1/intelligent`, `/api/v1/responses`, `/api/v1/messages`, `/api/v1/gemini*` | 1681-1726 | OpenAI/Anthropic/Gemini-shaped adapters to the same pool |
| Inference | `POST /api/ai`, `/api/board-agent/chat`, `/api/swarm/decompose`, `/api/3d/generate`, `/api/games/mission`, `/api/mynow/insight`, `/api/monk/reflect`, `/api/roadmap-analysis`, `/api/clipper/process`, `/api/alexa/simulate`, `/api/nutrition/parse`, `/api/nutrition/estimate`, `/api/estimate` | 1141-1176, 1599-1634, 910-946, 976-997, 1038-1055, 963-973, 1241-1252, 1157-1176, 1196-1218, 1614-1634, 1839-1856, 2152-2169 | LLM spend; some also write state |
| Inference | `POST /api/probe` (and LLM judge call) | 1992-2048 | LLM spend + mutates shared riddle state/ledger |
| Inference | `POST /api/rpc` with `fn=curateTasksWith*` | 2105-2124 | LLM spend |
| Identity | `POST /api/auth/register`, `/api/auth/login`, `/api/auth/signup` | 1268-1283 | Mints a token for **any email without a password check**; new accounts get `role:"admin"` |
| Identity | `GET /api/auth/me` | 1284-1290 | First account record + masked API-key inventory |
| Identity | `PATCH /api/auth/profile` | 1291-1294 | Echoes caller-supplied body as a "user" (no persistence) |
| Identity | `GET /api/auth/session`, `/api/auth/gate`, `POST /api/auth/_log` | 1926-1931, 1757-1759, 812-814 | Hardcoded admin session (expiry 2099), always-ok gate |
| Identity | `GET/POST /api/auth/api-keys`, `DELETE /api/auth/api-keys/:id` | 1737-1756 | Lists stored (masked) gateway keys; mints a new `sk-swarm-*` key; deletes any |
| Identity | `POST /api/login`, `GET /api/me`, `POST /api/logout`, `/api/presence/heartbeat` | 2128-2134, 1884-1903 | Sugar "login" mints `sugar-vps-<name>` for any name; `/api/me` trusts it |
| Identity | `POST /api/checkout`, `/api/pack/generate`, `/api/dev-unlock`; `any /api/entitlement`, `/api/packs`, `/api/pack/*`; `GET /api/limit-status` | 824-829, 815-817 | Always returns a paid/pro entitlement without payment |
| PII | `GET /api/user/profile/:uid` | 1806-1810 | Full puck user record (email, balances, flags) for any uid; creates it if absent |
| PII | `GET /api/inventory/:email` | 1794-1798 | Icons/packs/zoins for any email; creates the account if absent |
| PII | `POST /api/user/friends`, `GET /api/user/search?q=` | 1824-1832 | Top-10 users with **email**; search matches username *or email* and returns full records |
| PII | `any /api/user/*` fallback (e.g. `GET /api/user/notifications/x` is caught earlier, but `/api/user/anything` hits this) | 1833-1836 | **All** puck users as full objects |
| Economy | `POST /api/user/saveInventory`, `/api/user/pucks/update`, `/api/user/resetInventory` | 1811-1823 | `Object.assign` onto any user chosen by `uid`/`email`; reset wipes zoins/xp/icons |
| Economy | `POST /api/claim-packs` | 1799-1805 | Decrements (or, with a negative `count`, **increments**) any user's `free_packs` |
| Economy | `POST /api/admin/simulate-purchase` | 1786-1793 | Grants +500 zoins and +1 pack to any email/uid, no auth |
| Admin | `GET /api/admin/users` | 1780-1782 | All users with email/username *(known, fixed elsewhere)* |
| Admin | `GET /api/admin/rooms`, `/api/admin/revenue`; `POST /api/admin/posts`; `DELETE /api/admin/posts/:id` | 1777-1785, 1525-1537 | Room list, stub revenue, post create/delete |
| Keys | `GET/POST /api/keys`, `GET /api/providers` | 1368-1379, 1904-1917 | Masked provider keys (first 4 + last 4) and env slot names |
| State | `GET/POST /api/state` | 1971-1991 | GET returns the riddle **answer** and ledger; POST merges arbitrary caller JSON into it |
| State | `GET /api/stream` (SSE) | 1944-1967 | Broadcasts init payload incl. ledger (user identifiers, submitted prompts) to every client; unbounded client set |
| Content | `GET/POST/PATCH/DELETE /api/notes*` | 1091-1122 | All notes, all workspaces; edit/delete any |
| Content | `GET/POST/DELETE /api/monk/notes*`, `POST /api/monk/reflect` | 1221-1252 | All journal entries; delete any |
| Content | `GET/POST/PATCH/DELETE /api/bucket*`, `/api/objects` | 1063-1085, 1932-1942 | All bucket items and calendar objects |
| Content | `GET/POST/PATCH/DELETE /api/swarm/board*`, `POST /api/swarm/decompose` | 875-946 | All swarm tasks |
| Content | `GET/POST /api/sphere/content`, `GET/POST /api/v1/memory` | 1255-1265, 1727-1736 | Shared content/memory read-write |
| Content | `POST/GET /api/feedback` | 2181-2189 | All feedback items readable |
| Health | `GET/POST/DELETE /api/entries*`, `GET /api/weeks/*`, `/api/leaderboard*` | 2135-2180 | All sugar/nutrition entries (food, sugar, caffeine, calories) |
| Adaptive | `GET/PUT /api/progress/nodes*`, `POST /api/progress/nodes/reset`, `/api/progress/sessions`, `/api/dashboard/*` | 1295-1325, 1306-1313 | Read/overwrite/reset progress, stats, achievements |
| Ops data | `GET /api/alexa/metrics`, `GET /api/funnel` | 1611-1613, 2295-2297 | Recent voice queries; recent visit source/app/campaign |
| Telemetry | `POST /api/track`, `/api/track-visit`, `/api/subscribe`, `/api/report`, `/api/complete`, `/api/vote`, `/api/request`, `POST /api/games/scores`, `POST /api/send-sms` | 1494-1509, 2282-2308, 1022-1037, 1184-1193, 2207-2220, 2240-2249, 1582-1588 | Arbitrary data/log writes; score and vote injection |
| Device | `POST /api/light`, `GET/POST /api/stream/audio-command`, `/api/stream/latest-audio`, `/api/stream/send-audio` | 1860-1866, 2269-2279 | Changes the guinea-pig light; queues/reads audio payloads |
| Fetch proxy | `GET /api/thumb?u=` | 1410-1443 | Server-side fetch of allow-listed CDN hosts, cached in `/tmp/thumb-cache` |
| Fetch proxy | `GET/POST /api/explore`, `/api/scrape` | 1444-1490 | Server-side scraping of YouTube / Pornhub / XNXX, no rate limit |
| Store | `any /api/kv/:ns[/:key]` | 2320-2343 | Universal read/write/delete store |
| Storage | `GET /api/storage`, `GET/POST /api/files` | 1123-1138 | Store size, file metadata list/create |
| WonderID | `/api/wonder/*` | 637 + `wonderid.mjs` | **The only authenticated family** (Bearer token from register/login) |

### 1.2 Realtime (socket.io) authority

Namespaces: `/` plus `/puckoff`, `/myainow`, `/raidball`, `/gamewithfam`, `/stickshot`, `/anxiety`, `/hercules`,
`/whatisbest` (`realtime.mjs:1237-1240`), and the `/mp` hub (`mp.mjs`). There is **no socket authentication**: identity
is whatever the client sends.

| Event | Line | What it does | Weakness |
|---|---|---|---|
| `registerPresence` | 793-802 | Creates/loads a user by caller `email`/`uid`, marks online | Caller chooses identity; persists to state |
| `getQuests`, `trackGameplayStat` | 804-837 | Reads/progresses quests for caller-chosen email | Identity spoof; quest rewards credit that account |
| `purchaseShopItem`, `craft_item`, `claim_pro_reward` | 874-918 | Spends/credits zoins for `socket.data.puckUid` | After `registerPresence(uid)` this is **another user's wallet** |
| `getLeaderboard` | 839-852 | Returns usernames **and uids** | Supplies the uids the previous chain needs |
| `sendChatMessage` | 854-870 | Global chat with caller-supplied `username`/`uid` | Impersonation |
| `chat:send` | 928-971 | Global shared-AI chat; calls the LLM | Anonymous LLM spend (per-socket budget only) |
| `contribute`, `checkpoint:revert` | 973-1046 | Mutates/reverts the shared MyAI model | Anyone can grief the shared model |
| `generate_ai_game`, `hercules:start`, `hercules:chat`, `llm_test` | 1131-1212 | LLM calls | Anonymous LLM spend |
| `save_api_key`, `get_api_keys` | 1150-1170 | Per-owner key bookkeeping in memory | Owner id is client-chosen; keys capped at 500 |
| `createRoom`, `joinRoom`, `quickJoin`, `joinAsSpectator`, `reconnectPlayer` | 539-620 | Room lifecycle | 4-char codes are guessable; `reconnectPlayer` returns the player list with no token |
| `playerPosition`, `playerInput`, `playerDamage`, `playerKnockout`, `reportStomp`, `powerup*`, `reportGameEnd` | 694-783 | Gameplay relays | Client-authoritative scores/winner; id spoofing is partially blocked (server forces `socket.id`) |
| `join_room` | 1176-1179 | Joins the shared anxiety room channel | No auth; any client can join either context |
| `/mp` events | `mp.mjs:448-621` | Hub rooms | Well hardened (see §5) |

---

## 2. Findings

### Critical

#### C1. Open paid-inference gateway (`OPEN-LLM`)

- **Routes:** `/api/llm/chat` (`server.mjs:672`), `/api/chat/completions` (679), `/api/chat` (1540), `/api/v1/chat/completions|intelligent|responses` (1681), `/api/v1/messages` (1688), `/api/v1/gemini*` (1708), `/api/generate|/generate|/api/topics` (687), `/api/studio/chat` (832), `/api/generate-narration` (847), `/api/ai` (1141), `/api/roadmap-analysis` (1157), `/api/clipper/process` (1196), `/api/board-agent/chat` (1599), `/api/alexa/simulate` (1614), `/api/swarm/decompose` (910), `/api/3d/generate` (976), `/api/games/mission` (1038), `/api/mynow/insight` (963), `/api/monk/reflect` (1241), `/api/nutrition/parse|estimate` (1839), `/api/estimate` (2152), `/api/probe` (1992), `/api/rpc` `curateTasksWith*` (2105); socket `chat:send` (`realtime.mjs:928`), `generate_ai_game` (1131), `hercules:*` (1181-1200), `llm_test` (1203).
- **Evidence `[CODE]`:** none of these handlers inspect `Authorization` or any key. `callLiteLLM` (`server.mjs:219-259`) attaches the server-held `LITELLM_MASTER_KEY` and forwards. The only throttle anywhere is the per-socket legacy bucket `llm: {burst:3, refill:0.1}` (`legacy-guard.mjs:15`), which resets on reconnect and does not apply to HTTP. `[LIVE]` `GET /api/v1/status` → `200 {"totalKeys":37,...}` confirms the gateway is live; no POST was made.
- **Impact:** anyone can burn the owner's provider quota and money, and can use the API as free infrastructure, with no account or key.
- **Fix:** require a verified identity on every inference route before calling `callLiteLLM`, and meter it:

  ```js
  // server.mjs, before the LLM routes
  function requireUser(req, res) {
    const t = bearerToken(req);                 // reuse wonderid verifyToken
    const u = t && verifyWonderToken(t);        // or a dedicated API-key check
    if (!u) { json(res, 401, { error: "Sign in required" }); return null; }
    if (!rateLimit("llm:" + u.uid, 20, 60000)) { json(res, 429, { error: "Quota" }); return null; }
    return u;
  }
  // e.g. if (path === "/api/llm/chat" && req.method === "POST") {
  //   const user = requireUser(req, res); if (!user) return;
  //   ...
  ```
  Apply the same identity check to the socket LLM events, and make the provider pool unreachable from any route that does not pass it.

#### C2. Mass user/PII disclosure through `/api/user/*` (`USER-PII`)

- **Routes:** `GET /api/user/*` fallback (`server.mjs:1836`), `GET /api/user/search` (1828), `POST /api/user/friends` (1824), `GET /api/user/profile/:uid` (1806), `GET /api/inventory/:email` (1794).
- **Evidence `[CODE]`:** line 1836 returns `users: Object.values(state.puckoffUsers || {})` for any unmatched `/api/user/...`. Search returns full records filtered on username **or email** (1830). Friends returns `{uid, username, email, onlineStatus}` for ten users (1825). Profile returns the whole record (1809). Inventory returns balances for a caller-supplied email and *creates* an account when it does not exist (1796). `[LIVE]` `GET /api/user/notifications/audit` → `200 {"ok":true,"success":true,"notifications":[]}` shows the prefix is live and unauthenticated; user-data endpoints were deliberately not fetched.
- **Impact:** anyone can harvest all player emails and profiles (phishing, account mapping), and can test whether an email is registered.
- **Fix:** delete the catch-all response at 1836, require auth on the remaining `/api/user/*` routes, scope reads to the caller (`getOrCreatePuckUser(state, { uid: me.id })`), and return a whitelist:

  ```js
  const publicUser = (u) => ({ uid: u.uid, username: u.username, icons: u.icons || [] });
  // never return u.email, u.zoins, u.is_admin to another caller
  ```
  The `/api/admin/users` fix is necessary but not sufficient: these five routes need the same gate.

#### C3. Unauthenticated user-record takeover and economy writes (`USER-TAKEOVER`)

- **Routes:** `POST /api/user/saveInventory`, `/api/user/pucks/update`, `/api/user/resetInventory` (`server.mjs:1811-1823`); `POST /api/claim-packs` (1799); `POST /api/admin/simulate-purchase` (1786); socket `registerPresence` → `purchaseShopItem|craft_item|claim_pro_reward` (`realtime.mjs:793-802`, `306-315`, `874-918`).
- **Evidence `[CODE]`:** `getOrCreatePuckUser(state, { uid: body.uid, email: body.email })` selects *any* existing user, then `Object.assign(u, body.updates)` writes attacker fields (email, zoins, `is_admin`, …) onto it. `resetInventory` zeroes them. `claim-packs` computes `Math.max(0, free_packs - Number(count))`; a negative `count` adds packs. On the socket, `puckUserFor()` falls back to `socket.data.puckUid`, which `registerPresence({uid})` just set from caller input; `getLeaderboard` hands out the uids (`realtime.mjs:845`).
- **Impact:** anyone can take over any player's profile, mint or destroy currency, and spend another player's zoins. Chain: `getLeaderboard` → `registerPresence(uid)` → `purchaseShopItem`.
- **Fix:** derive the user from the authenticated session only (`const me = requireUser(...)`), never from `uid`/`email` in the body; reject negative counts; move `simulate-purchase` behind an admin token; on sockets, bind `puckUid` at connection time from a verified token, not from `registerPresence`.

#### C4. Universal KV store is open, and `__proto__` pollutes the process (`KV-OPEN`)

- **Route:** `any /api/kv/:ns[/:key]` (`server.mjs:2320-2343`).
- **Evidence `[CODE]`:** no auth on GET/POST/PUT/PATCH/DELETE. `state.kv[ns]` is indexed with caller segments; for `ns = "__proto__"`, `state.kv[ns]` resolves to `Object.prototype` (truthy, so it is not replaced), and `state.kv[ns][key] = body` writes onto `Object.prototype`. `[LIVE]` `GET /api/kv/` → `400 {"error":"Namespace required"}` confirms the route is live; no namespace data was read.
- **Impact:** every app that will use this "permanent universal store" can have its data read, overwritten or deleted by anyone; the `__proto__` case corrupts object semantics in the long-running server process (DoS, and exploitable if any later code merges attacker objects into sensitive option objects).
- **Fix:** require auth and per-namespace ownership; reject reserved segments; use a null-prototype store:

  ```js
  if (!state.kv) state.kv = Object.create(null);
  if (["__proto__", "constructor", "prototype"].includes(ns)) return json(res, 400, { error: "Bad namespace" });
  if (!Object.hasOwn(state.kv, ns)) state.kv[ns] = Object.create(null);
  ```

### High

#### H1. Every shared content store is globally readable, writable and deletable (`CONTENT-STORES`)

- **Routes:** notes `server.mjs:1091-1122`; monk journal `1221-1240`; bucket `1063-1085`; calendar objects `1932-1942`; swarm board `875-909`; sphere content `1255-1265`; SwarmConnect memory `1727-1736`; feedback `2181-2189`; admin posts `1525-1537`.
- **Evidence `[CODE]`:** e.g. `GET /api/notes` returns every note for a workspace (1093), `DELETE /api/notes/:id` deletes any (1111); `DELETE /api/monk/notes/:id` deletes any journal entry (1235); `PATCH /api/swarm/board/:id` merges the caller body into any task (900).
- **Impact:** privacy loss and data destruction for the owner and every app user; one request can wipe shared state.
- **Fix:** authenticate, scope entries by owner id (`{ ownerId: me.id }`), authorize before update/delete, and return only the caller's records. For genuinely shared boards, require an admin/role check on mutations.

#### H2. Aria RPC leaks `ARIA_SESSION_TOKEN` and the stored passphrase (`ARIA-SECRET`)

- **Route:** `POST /api/rpc` (`server.mjs:2050-2126`).
- **Evidence `[CODE]`:** `fn=loginUser` (no password check) returns `token: process.env.ARIA_SESSION_TOKEN || ("aria-" + randomUUID())` (2065). `fn=getCurrentUser` returns `state.ariaUser` including `passphrase` (2060, default at 2058). `.env.example` documents `ARIA_SESSION_TOKEN` as a real deployment variable.
- **Impact:** if the env var is set on the VPS, any caller receives a session token; the demo passphrase is also exposed and resettable by anyone.
- **Fix:** never return env secrets to clients; issue a signed, per-session token. Require a real credential for `loginUser`, and store only a hash of the passphrase.

#### H3. Sugar-tracker auth bypass exposes health data (`SUGAR-AUTH`)

- **Routes:** `POST /api/login` (`server.mjs:2128-2132`), `GET /api/me` (1884-1903), `GET/POST/DELETE /api/entries*` (2135-2151), `GET /api/weeks/*` (2179-2180).
- **Evidence `[CODE]`:** `/api/login` returns `token: "sugar-vps-" + name` for any name; `/api/me` treats any `Authorization` containing `sugar-vps-` as that user (`auth.split("sugar-vps-")[1]`). Entries (food, sugar grams, caffeine, calories) are readable and deletable with no token at all.
- **Impact:** anyone can read or erase the owner's dietary/health log and impersonate any named sugar user.
- **Fix:** replace the prefix check with a signed token (or the WonderID session), bind entries to `me.id`, and require auth for reads/deletes.

#### H4. Provider key inventory leaks secret fragments (`KEY-INVENTORY`)

- **Routes:** `GET /api/keys` (`server.mjs:1368-1372`), `GET /api/providers` (1904-1917), `GET /api/auth/me` (1287-1289), `GET /api/auth/api-keys` (1737-1756), `GET /api/v1/status` (1664-1669).
- **Evidence `[CODE]`:** `buildKeyPoolInventory()` (`server.mjs:156-178`) returns `slot` = the env var name and `maskedKey` = `first 4 + "••••" + last 4` characters of the real key (166). `/api/auth/api-keys` stores `first 12 + last 4` (1742). No route validates these keys, so minting (1741) grants nothing real, but the fragments and slot names are still disclosed.
- **Impact:** confirms which providers/keys exist and leaks 8 characters of each secret (more for gateway keys), which narrows brute force and aids targeted abuse.
- **Fix:** return only `{provider, active}` for public callers; move the masked inventory behind an admin token; never return env variable names.

#### H5. Legacy auth is bypassable and grants admin by default (`LEGACY-AUTH`) — *being fixed elsewhere*

- **Routes:** `POST /api/auth/register|login|signup` (`server.mjs:1268-1283`), `GET /api/auth/me` (1284-1290), `GET /api/auth/session` (1926-1928), `PATCH /api/auth/profile` (1291-1294).
- **Evidence `[CODE]`:** the handler never reads a password; if the email exists it returns that user, otherwise it creates one with `role: "admin"` (1272) and mints `"vps-jwt-" + base64(uid:email)` (1276) — unsigned. `/api/auth/me` returns the first account. `[LIVE]` `GET /api/auth/session` → `200 {"user":{"name":"...","email":"..."},"expires":"2099-01-01..."}` (identity redacted here).
- **Impact:** anyone can log in as any known email and is an "admin" to any client that trusts the role field.
- **Fix:** track in the other branch; additionally, stop defaulting `role` to admin and make the role field client-untrusted.

#### H6. Shared riddle state can be overwritten and its answer read (`RIDDLE-STATE`)

- **Routes:** `GET/POST /api/state` (`server.mjs:1971-1991`), `POST /api/probe` (1992-2048), `GET /api/stream` SSE (1944-1967).
- **Evidence `[CODE]`:** GET returns `state.ourai` including `answer` (1990) and the ledger with `user_identifier`/`prompt_submitted`; POST does `state.ourai = { ...state.ourai, ...body }` (1987), so the caller can set the answer or riddle; `/api/probe` writes `prompt_submitted: body.prompt` unsanitized (2007) and the SSE init broadcasts the ledger to every client (1958-1963). The SSE client set is unbounded (1964).
- **Impact:** trivial spoiling, griefing of the shared game, raw caller content stored and rebroadcast (stored-injection surface for any dashboard that renders it), and an unbounded-connection DoS.
- **Fix:** whitelist the fields a probe may change, never expose `answer`, sanitize/cap the ledger text, cap SSE clients, and require auth for `/api/state` writes.

### Medium

#### M1. Unbounded state growth plus synchronous whole-state saves (`STATE-DOS`)

- **Evidence `[CODE]`:** every mutating route calls `saveState()` (`server.mjs:145-154`), which synchronously `JSON.stringify`s the entire state and rewrites `/data/state.json`; collections with no cap include `kv` (2334), notes up to 300 × 2 MB (1099-1105), `calObjects` (1937), `adaptiveSessions` (1310), `directorSessions` (1401), `swarmconnectMemory` (1731), `whatisbestComparisons` (2244), `subscribers` (2304), and `puckoffUsers` via HTTP (1794-1823; the 5,000 cap only exists on the socket path, `realtime.mjs:309`).
- **Impact:** an anonymous attacker can grow memory/disk without bound and force O(state) CPU per request (write amplification), eventually taking the service down.
- **Fix:** cap every collection (and per-item bytes), reject oversized fields, and make saves debounced/async. Apply the same user cap on HTTP paths.

#### M2. WonderID rate limits collapse to one global bucket behind the proxy (`WONDER-RATELIMIT`)

- **Evidence `[CODE]`:** `clientIp()` uses `req.socket.remoteAddress` (`wonderid.mjs:218-220`); behind Nginx Proxy Manager every request has the proxy address. Buckets are per IP per window (`204-216`), so all users share the 10/min auth and 60/min write limits.
- **Impact:** one client can lock out login/registration for everyone (DoS), while per-attacker limits are meaningless.
- **Fix:** configure Express-style `trust proxy` semantics: use the first `X-Forwarded-For` hop only when the peer is the known proxy, or key on `XFF + route`. Also separate read/write buckets properly (the write bucket is currently consumed by GETs too).

#### M3. Shared MyAI state is mutable by anonymous clients (`MYAI-GRIEF`)

- **Evidence `[CODE]`:** `contribute` (`realtime.mjs:973-1031`) and `checkpoint:revert` (1033-1046) let any socket change the shared model, memories and checkpoints; `chat:send` (928-971) spends LLM tokens anonymously.
- **Impact:** griefing/loss of the shared model and quota burn.
- **Fix:** require an authenticated profile for mutations; keep anonymous users to chat with a stricter global quota.

#### M4. Thumbnail proxy can fill `/tmp` (`THUMB-CACHE`)

- **Evidence `[CODE]`:** `GET /api/thumb?u=` (`server.mjs:1410-1443`) fetches allow-listed CDN hosts and caches up to 2 MB per file with cleanup only above 4,000 files (~8 GB). Host allow-list is correct (no arbitrary SSRF), but there is no auth or rate limit.
- **Impact:** disk exhaustion and outbound request abuse.
- **Fix:** authenticate, lower the cache cap, and rate-limit per IP.

#### M5. Unauthenticated scraping endpoints (`SCRAPE-ABUSE`)

- **Evidence `[CODE]`:** `/api/explore` and `/api/scrape` (`server.mjs:1444-1490`) fetch external pages on demand (5-minute in-memory cache) with no auth or throttle.
- **Impact:** the server becomes a free scraping proxy and can be hammered to waste bandwidth/CPU; adult content is fetched server-side.
- **Fix:** authenticate and throttle, and consider whether the server should fetch these at all.

#### M6. Chat impersonation (`CHAT-SPOOF`)

- **Evidence `[CODE]`:** `sendChatMessage` (`realtime.mjs:854-870`) accepts `username` and `uid` from the payload and broadcasts them.
- **Impact:** anyone can post as another player or the owner.
- **Fix:** derive the display name from the socket's verified profile.

#### M7. WonderID friend lookup doubles as an email oracle (`WONDER-ENUM`)

- **Evidence `[CODE]`:** `POST /api/wonder/friends` resolves `findByHandle(...) || findByEmail(body.handle)` (`wonderid.mjs:684`); `404` vs `201` distinguishes registered emails, and the response returns the target's public profile.
- **Impact:** enumeration of registered users by email.
- **Fix:** only accept handles for discovery; do not report whether an email exists.

#### M8. Caller-controlled strings are stored and rebroadcast (`STORED-INJECTION`)

- **Evidence `[CODE]`:** `/api/probe` stores raw `body.prompt` in the ledger (`server.mjs:2007`) which `/api/stream` broadcasts; `/api/curriculum/lessons/:nodeId` interpolates the decoded path segment into lesson content (1332); `PATCH /api/auth/profile` echoes arbitrary objects (1293).
- **Impact:** if any frontend renders these as HTML, this is stored XSS; regardless it is content spoofing in shared views.
- **Fix:** sanitize/escape at render time, cap lengths, and avoid echoing caller objects.

#### M9. Voice queries and visit attribution are exposed (`VOICE-DATA`)

- **Evidence `[CODE]`:** `GET /api/alexa/metrics` returns `state.alexaMetrics` including `recent` queries (`server.mjs:1611-1613`, populated at 1630); `GET /api/funnel` returns recent visit `{source, app, campaign}` (2295-2297).
- **Impact:** private spoken queries and marketing attribution are public.
- **Fix:** require auth for metrics/funnel detail; keep aggregates only.

#### M10. WonderID sessions are not revocable (`WONDER-TOKEN-REVOKE`)

- **Evidence `[CODE]`:** stateless 30-day HMAC tokens (`wonderid.mjs:40`, `170-192`); changing the password (`569-580`) does not invalidate existing tokens. Account deletion does (the user lookup fails), but password rotation does not.
- **Impact:** a stolen token remains valid for up to 30 days after a password change.
- **Fix:** add a per-user token version/`passwordChangedAt` claim and reject tokens issued before it.

### Low

#### L1. CORS details (`CORS-DETAILS`)

- **Evidence:** `[CODE]` the allow-list is correct (Set membership, echo only allowed origins, fixed fallback; `server.mjs:14-21`, `349-360`) and no credentials header is set in source. `[LIVE]` responses include `access-control-allow-credentials: true` and a different allow-headers list (`X-CSRF-Token`, `Next-Action`, `x-director-auth`), which does not match this source (proxy- or build-added). The localhost regex accepts any port (`351`), and the allow-headers list advertises `x-user-email`, `x-is-admin`.
- **Impact:** inert today (no cookies are used anywhere); becomes CSRF/read risk if cookie auth is introduced. `x-is-admin` is a trust-surface trap if code ever reads it.
- **Fix:** drop `Allow-Credentials` unless cookies exist, restrict localhost origins in production, and remove unused privileged header names.

#### L2. Reconnaissance disclosure (`RECON`)

- **Evidence `[CODE+LIVE]`:** `GET /api/health` (live) returns provider key counts; `GET /api/v1/status` returns `totalKeys:37`; `/api/computers` names the hosts; `/api/storage` returns state size; `/api/apps` lists KV namespaces; `/api/health` and `wonderid.mjs:470` return user/room counts.
- **Impact:** helps an attacker target key pools and infrastructure.
- **Fix:** reduce public status detail; keep counts behind auth.

#### L3. Game integrity is client-authoritative (`GAME-INTEGRITY`)

- **Evidence `[CODE]`:** `POST /api/games/scores` accepts any player/score (`server.mjs:1022-1037`); `/api/vote` has no voter identity (`2207-2220`); `/api/request` creates comparisons (`2240`); socket `reportGameEnd` accepts client scores (`realtime.mjs:765-783`).
- **Impact:** leaderboards and votes are trivially poisoned.
- **Fix:** sign scores with a server-side match result, rate-limit votes per identity.

#### L4. Entitlements are fake (`FAKE-ENTITLEMENTS`)

- **Evidence `[CODE]`:** `/api/checkout`, `/api/dev-unlock`, `/api/pack/generate` return success without payment (`server.mjs:824-829`); `/api/limit-status` always says premium (`815-817`).
- **Impact:** any client-side paywall is meaningless; could mislead users about purchases.
- **Fix:** make entitlements server-derived from a real payment record, or clearly label them as demo.

#### L5. Arbitrary write sinks (`WRITE-SINKS`)

- **Evidence `[CODE]`:** `POST /api/send-sms` stores any body in `smsLogs` (`server.mjs:1503-1509`); `/api/stream/send-audio` queues any payload (`2273-2279`); `/api/stream/audio-command` returns it (`2269`); `POST /api/light` changes device state (`1861`); `/api/subscribe` stores any email (`2298`); `/api/track` stores any object (`1494`).
- **Impact:** data pollution, storage of arbitrary PII, device-state tampering (low, physical device).
- **Fix:** validate schemas and authenticate; cap sizes.

#### L6. Upstream error text is returned to clients (`ERROR-LEAK`)

- **Evidence `[CODE]`:** the catch-all returns `err.message` (`server.mjs:2346-2350`), and LLM errors embed the upstream body (`234`, `320`).
- **Impact:** may reveal internal provider/model details.
- **Fix:** log details server-side; return a generic message with a request id.

#### L7. Hardcoded session identity (`PROFILE-ECHO`)

- **Evidence `[CODE+LIVE]`:** `GET /api/auth/session` returns a fixed admin identity with `expires: 2099` (`server.mjs:1926-1928`, live 200); `PATCH /api/auth/profile` echoes whatever user object is sent (`1291-1294`).
- **Impact:** clients may treat anyone as a long-lived admin; confusion, not a server-side privilege.
- **Fix:** remove hardcoded sessions; derive identity from a verified token.

---

## 3. Already being fixed elsewhere

These are known and owned by other branches; listed so the owner does not double-work.

| Issue | Where | Note for the fixer |
|---|---|---|
| `/api/admin/users` returns all user emails unauthenticated (`server.mjs:1780-1782`) | Admin PII branch (`bot/yaeger-api-admin` / `sec-hardening-*`, gated with `YAEGER_ADMIN_TOKEN`) | **Sibling routes still leak the same data** unless C2 is also fixed: `/api/user/*` fallback (1836), search (1828), friends (1824), profile (1806), inventory (1794). Please gate or delete them in the same change. |
| Demo auth: `/api/auth/me` smoke user, unsigned `vps-jwt-<base64>` tokens (`server.mjs:1268-1290`) | Signed-token branch | Also remove the default `role:"admin"` (1272) and the hardcoded `/api/auth/session` (1926). The sugar `sugar-vps-` token (H3) is a separate scheme and is not covered by a JWT fix. |
| Missing rate limits on auth/API | Rate-limit branch | Ensure the limiter keys on the real client IP behind NPM (see M2) and covers the LLM proxy routes (C1), which is the costly surface. |

## 4. What is fine

Balanced list of controls that are correctly implemented:

- **WonderID (`wonderid.mjs`) is a real auth module.** PBKDF2-SHA256 with 210k iterations, 16-byte random salt, `timingSafeEqual` for both password and token checks (`187`, `240`), HMAC-SHA256 signed tokens with expiry (`170-192`), generic login errors (`518`), per-route rate limits, and object references scoped to the authenticated uid. Password change and account deletion require the current password (`572`, `598`). Settings/achievements/export are per-user.
- **Secret handling in WonderID:** tokens are never stored server-side, secrets come from env, and a missing secret falls back with a warning rather than a hardcoded default (`153-168`).
- **`/mp` hub (`mp.mjs`) is well hardened:** room caps per game and globally (`22-35`, `454`, `529`), host-authoritative `mp:state`/`mp:status` (`568`, `576-593`), payload byte caps (`583`, `601`), token-bucket rate limiting (`400-412`), reconnect tokens with grace (`288-321`), sanitized names/codes, ghost pruning and a sweep timer (`208-225`, `371-398`).
- **Legacy sockets (`legacy-guard.mjs`, `realtime.mjs`):** every handler is wrapped so malformed payloads cannot crash the process, per-socket budgets exist, relays force `playerId` from `socket.id` and clamp numbers/vectors, room counts and chat history are capped, and `maxHttpBufferSize` is 256 KB (`realtime.mjs:165`).
- **Socket origin policy (`mp.mjs:115-132`, `realtime.mjs:157-162`, `1259-1263`):** an allow-list, not a wildcard; `[LIVE]` a handshake with `Origin: https://evil.example` now returns 403, and `/ws` upgrades are checked too.
- **CORS in source (`server.mjs:349-360`):** only reflects an origin from the allow-list, otherwise emits a fixed origin; `Vary: Origin` is set. No wildcard.
- **Request body handling (`server.mjs:368-403`):** 2 MB cap with a proper 413 and `req.destroy()`.
- **Provider secrets stay server-side:** full API keys are never returned; only masked fragments (see H4), and the LiteLLM master key is never serialized into a response.
- **Thumbnail proxy host allow-list (`server.mjs:1414`)** prevents arbitrary SSRF.
- **No dangerous sinks:** no `eval`, `new Function`, `child_process` or dynamic `require` in the server code (grep verified); state is JSON-file based, so there is no SQL/NoSQL injection surface.
- **No cookies** are used anywhere, so classic CSRF does not apply today (this is why the live `Allow-Credentials` header is inert).

## 5. What I could not verify

- Whether the deployed build matches this branch exactly. During the audit a rollout was in progress; the settled build enforces the origin policy and has WonderID, but a proxy-added `Allow-Credentials` header still differs from source.
- Whether the VPS sets `ARIA_SESSION_TOKEN` or `WONDERID_SECRET` (I did not read the VPS `.env`; H2 is conditional on the former).
- Actual cost abuse (C1): no LLM POST was made, by design.
- Contents of the KV store or any user records (C2/C3/C4): deliberately not fetched.
- Socket namespace behaviour beyond the handshake: no socket events were emitted.
- Whether frontends render stored strings (`/api/probe` ledger, curriculum lessons) as HTML, which determines the real impact of M8.
- Nginx Proxy Manager configuration (trusted headers, TLS settings): the "behind NPM" assumption comes from the task context and `ops/` docs, not from this checkout.
- Dependency CVEs: I did not run `npm audit` (would touch the lockfile/network); `package.json` pins `socket.io ^4.8.1` and `ws ^8.18.0`.
- Any server-side enforcement of the `role`/`is_admin` fields: none exists in code, but a client could still trust them.

## 6. Probe log (live, GET/OPTIONS only)

| Request | Result |
|---|---|
| `GET /api/health` (no Origin, evil Origin, Pages Origin) | 200; ACAO is always the Pages origin or the allowed origin; no reflection of evil origin |
| `OPTIONS /api/health` (evil Origin) | 204; same ACAO behaviour |
| socket.io polling handshake, `Origin: https://evil.example` | 403 on the settled build (200 on the pre-rollout instance) |
| socket.io polling handshake, no Origin | 200 (non-browser clients are allowed by design) |
| `GET /api/limit-status` | 200 `{limit:100, remaining:99, isPremium:true}` |
| `GET /api/v1/status` | 200, `totalKeys:37`, gateway URL |
| `GET /api/auth/gate` | 200 `{ok:true}` |
| `GET /api/auth/session` | 200, hardcoded admin identity, expiry 2099 (redacted) |
| `GET /api/user/notifications/audit` | 200, empty notifications (prefix reachable without auth) |
| `GET /api/mp/rooms` | 200 `{rooms:[],count:0}` |
| `GET /api/kv/` | 400 `{error:"Namespace required"}` |
| `GET /api/wonder/health` | 404 pre-rollout; 200 `{users:0}` on the settled build |
| `GET /api/healthz` | 404 pre-rollout |

No write/exploit requests were made, and no endpoint that returns user data was fetched.
