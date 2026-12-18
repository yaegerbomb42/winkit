# Shared asset tests

Dependency-free `node:test` coverage for assets shared across apps. Everything
runs in-process (`node:vm` sandboxes with fake browser globals); no browser,
network or npm install is needed.

## Run

From the repo root:

```bash
node --test tests/shared/
```

Run a single file:

```bash
node --test tests/shared/wonder-mp.test.mjs
```

## Files

| Test | Covers |
|---|---|
| `wonder-mp.test.mjs` | `assets/wonder-mp.js` loaded in a vm with fake `window`/DOM/storage and a fake socket.io factory: exported API (`VERSION`, `join`, `create`, `mountPill`, `client`, `ORIGIN`), name cleaning and `maxPlayers` clamping, `?room=CODE` parsing (uppercased) and `opts.code` precedence, `mp:join`/`mp:create` payloads, offline/local fallback, `mp:msg`/`mp:state`/`mp:room`/`mp:closed` dispatch, host-only `setState`, credential persistence, and `leave()` cleanup. |
| `apps-registry.test.mjs` | `assets/apps-registry.json`: parses, has a version and unique non-empty apps. Fails only on broken links (`direct` path missing on disk). App directories absent from the registry are printed as informational output, not failures. |
| `bridge.test.mjs` | The canonical `YAEGER_API_BRIDGE` block from `apps/drive/index.html` (falling back to `apps/puckoff/index.html`) executed in a vm with fake `fetch`/XHR/WebSocket/EventSource: `window.YAEGER_API`, AI-provider and `/api/*` rewrites, legacy-host rewrites, `data:` passthrough, WebSocket URL rewriting, and the offline JSON fallback. |

These tests are read-only. If a shared asset changes behaviour, update the
assertions from the actual code (run the test first) rather than the other way
around.
