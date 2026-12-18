# WonderID test suite

Zero-dependency [`node:test`](https://nodejs.org/api/test.html) suite covering the
WonderID platform files exactly as they are on `main`:

| File under test | What it is |
| --- | --- |
| `assets/apps-registry.json` | Hub app registry (slug/name/cat/colors/links) |
| `assets/wonder-id.js` | `window.WonderID` browser client |
| `assets/wonder-hub.js` | `window.WonderHub` hub layer (search palette, favorites, recents, deep links) |
| `server/yaeger-api/wonderid.mjs` | `yaeger-api` server module (`handleWonderId`, `WONDER_APPS`) |
| `docs/INTEGRATION.md` | Integration guide, cross-checked against the real API |

## How to run

From the repo root (Node.js 22+, no `npm install`, no network):

```bash
node --test tests/wonderid/*.test.mjs
```

Total runtime is about a second. The suite is also run by CI
(`.github/workflows/wonderid-ci.yml`) on pull requests and pushes to `main`.

## What each file checks

### `registry.test.mjs` — `assets/apps-registry.json` + server sync

- Valid JSON; numeric `version`; non-empty `apps` array.
- Per-app schema: `slug` matching `/^[a-z0-9-]+$/`, non-empty `name`/`cat`/`tagline`/`emoji`,
  `colors` = exactly 2 six-digit hex colors, `href` = `/?app=<slug>`,
  `direct` = `/apps/<slug>/index.html`.
- Slugs and names are unique.
- Every `direct` target file exists in the repo.
- Registry slug set equals the `apps/` directories containing `index.html`.
- `server/yaeger-api/wonderid.mjs` imports only Node built-ins (so it is importable
  with zero dependencies), and its `WONDER_APPS` — extracted both by static source
  parsing and by importing the module — match the registry on slug set, name, cat,
  and tagline.

### `client.test.mjs` — `assets/wonder-id.js` (browser client)

The client is loaded in a `node:vm` sandbox with fake
`window`/`localStorage`/`fetch`/`BroadcastChannel`/`location`:

- `node --check` passes; `window.WonderID` exposes the full documented API.
- `ORIGIN` selection: `localhost`/`127.0.0.1` pages use `location.origin`; all other
  hostnames (GitHub Pages, the sslip.io VPS host, anything else) use
  `https://147-224-158-118.sslip.io`; a preset `WONDER_ID_ORIGIN` wins.
- `init({appId})` lowercases/strips/caps the appId, resolves `null` without calling
  `fetch` when no token is stored, and keeps the cached user when the refresh fails
  offline.
- Offline behavior: `achievement()` resolves `{offline:true}` signed out (repeat calls
  `{local:true}`), `saveSettings()` writes the localStorage mirror and resolves,
  `settings()` reads the mirror — all with a rejecting `fetch` and with no fetch at all
  when signed out. Signed-out guards (`friends`, `achievements`, `findUsers`,
  `heartbeat`, `postActivity`) resolve empty without fetching.
- Auth flows: login stores token+user, notifies `onAuth`, sends the Bearer token on
  later requests, and broadcasts a `wonderid:auth` event with the email stripped;
  401s reject with the server message and store nothing; a 401 during init/settings
  clears the stored token/user. `updateProfile`, `exportData`, and `deleteAccount`
  (wrong-password vs. success) follow the implemented flows.
- Bus semantics as implemented: with `BroadcastChannel`, the sender context does not
  receive its own event but other contexts do; without it, events fall back to
  `wonderid:bus:` localStorage writes delivered via `storage` events.
- Built-in UI with a minimal fake DOM: `mountProfilePill()` renders sign-in state and
  the HTML-escaped user name after login; `openAuthModal()` builds the modal, toggles
  login/register modes, logs in on submit, and never stacks duplicates.

### `hub.test.mjs` — `assets/wonder-hub.js` (hub layer)

Loaded in a vm sandbox with a minimal fake DOM and virtual timers (no sleeping):

- `node --check` passes; without a `document` the hub is a no-op.
- Boot fetches `assets/apps-registry.json`; on failure it falls back to
  `WonderID.platformApps()` (synthesizing `direct` links) or an empty registry.
- Favorites: seeded reads, toggle add/remove (newest first), 20-entry cap, JSON
  persistence, sync to the signed-in account's `_global` settings, and pull-on-boot
  only when local favorites are empty.
- Recents: an observed pod iframe is pushed to the front (deduped, capped at 8).
- Deep links: `?app=<unknown>` toasts "App unavailable", malformed params are ignored,
  known in-hub pods activate silently; `activatePod` resolves
  `"unavailable"`/`"in-hub"`/`"cancelled"` as implemented.
- Search palette through the public `WonderHub` API: recents → favorites → registry
  ordering with dedup, multi-word AND matching over name/slug/cat/tagline, category
  and favorites filters, Ctrl/Cmd+K open and Escape close, and the debounced (200 ms)
  server-search merge for signed-in users (users, achievements, and not-yet-shown
  apps appended; duplicates skipped).
- Profile pill renders the signed-in user (HTML-escaped) and reacts to auth changes;
  `readyState: "loading"` defers boot until `DOMContentLoaded`.

### `server.test.mjs` — `server/yaeger-api/wonderid.mjs` (server module)

Imported directly (it only depends on `node:crypto`) and driven with mock req/res —
no listening server, no network:

- `node --check` passes; exports are exactly `handleWonderId`, `WONDER_APPS`,
  `WONDER_VERSION`; route-table strings exist in the source; non-wonder paths return
  `false` untouched.
- Public endpoints: `/health` (shape + 60/min/IP rate limit) and `/apps`.
- Auth: registration validation (email, 8–128 char passwords), stored PBKDF2-SHA256
  credentials (210k iterations, never plaintext), duplicate-email 409, generic
  login failures, `wid1.<payload>.<sig>` tokens with 30-day TTL, and rejection of
  tampered-signature / forged-payload tokens. Garbage tokens don't break public routes.
- Profile: `GET/PATCH /me` (handle rules, taken-handle 409, avatar fallback),
  password change (old password dies), export, and account deletion (password-gated,
  kills the session).
- Settings: PUT/GET roundtrip, per-user isolation, object-only bodies, 8 KB cap (413),
  POST/PATCH aliases, and DELETE of an app namespace.
- Achievements: idempotent grant (201 `first:true`, then 200 `first:false`), validation.
- Friends: request → pending → accept → accepted → remove, self/unknown rejection,
  decline clearing both edges, mutual requests auto-accepting, 405 on wrong method,
  public shapes never leak email.
- Presence heartbeat visibility, cross-app search (apps with hub `href` + `direct`,
  users, own achievements), activity scopes (`me`, `public`, and `friends` privacy),
  auth rate limiting (10/min/IP), malformed JSON bodies (400), and 404/401 contracts.

### `docs.test.mjs` — `docs/INTEGRATION.md` vs. reality

- Every `WonderID.<method>` used in the doc's examples is checked against the real
  client. Mismatches found on current main are reported via `t.diagnostic` (not
  failures) and the real methods are pinned:
  - doc: `WonderID.showAuth()` → real: `WonderID.openAuthModal()`
  - doc: `WonderID.setPresence(...)` → real: `WonderID.heartbeat()` / `presence()`
  - doc: `achievement(id, {label})` object-style title → real: `achievement(id, title, opts)`
- Every client request path (`/auth/register`, `/me`, `/settings/...`, ...) must have
  a matching server route in `wonderid.mjs`.
- The doc's API table is compared with the server routes: core routes must agree;
  known drift (`/register`, `/login`, `/password`, `/delete`, `/friends/request`,
  `/friends/respond` in the table vs. the real `/auth/...`, `/me/...`, `/friends`
  routes) is reported as diagnostics.

## Shared harness (`lib/harness.mjs`)

- `loadWonderID()` / `loadWonderHub()`: vm loaders with fake
  window/localStorage/fetch/BroadcastChannel/DOM and (for the hub) virtual timers.
- `makeBroadcastChannelHub()`: spec-modeling BroadcastChannel (sender never receives
  its own message).
- `invokeWonder()`: calls the server handler with mock req/res, feeding the request
  body only once the handler is listening.
- `checkSyntax()`: runs `node --check` via a child process.
- Static source helpers for slug/import extraction.

Everything is in-memory: no network, no sleeping, no third-party packages.
