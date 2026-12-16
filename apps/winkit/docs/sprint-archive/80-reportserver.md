# 80 — Report server: loopback-only live store inventory

**Deliverables:** `sprint/80-reportserver.mjs` (pure Node builtins),
`sprint/80-report.html` + `sprint/80-report.js` (copy-adapted from sprint/70 —
70 files untouched), `sprint/80-reportserver.test.mjs` (**6 tests, 6 pass**).
Built security-core-first (Host/Origin policy + static allowlist proven by
curl before the snapshot pipeline existed), then page wiring.

```bash
node sprint/80-reportserver.mjs [--port 7811] [--host 127.0.0.1] [--home ~/.winkit] [--dest <root> …] [--extra-root <dir> …] [--cache-sec 60]
# → http://127.0.0.1:7811/
```

## Threat model (honest)

This is a **loopback dev tool with no authentication, by design**:

- It binds `127.0.0.1` only. `--host` accepts loopback values
  (`127.0.0.1`, `localhost`, `::1`) and **refuses anything else** (exit 2).
- The Host/Origin checks below stop *browser-driven* cross-origin reads and
  DNS-rebinding-style Host spoofing. They do **not** stop other local
  processes: any process on this machine can `curl` the API. That is the
  accepted trust boundary for a single-user dev machine — if that boundary
  is wrong for you, don't run the server.
- Payloads contain **paths, sizes, counts, flags, and hashes — never file
  contents or secret values.** Inventory (60) reads manifest metadata and
  `lstat` walks only. Test-proven: a fixture home containing a file whose
  *content* is a planted secret string produces API responses that never
  contain that string.

## Security policy (daemon-spirit, stricter loopback variant)

Reuses the concepts of the daemon's `createSecurityPolicy`/
`validateRequest` in `public/winkit.mjs`, minus forwarded-header trust
(this server binds loopback directly, so `X-Forwarded-*` is ignored):

- **Host**: must parse as loopback (`127.0.0.1` / `localhost` / `[::1]`)
  **with the listening port** ⇒ else `421 misdirected host`.
- **Origin**: absent (curl/non-browser) OK; present must be exactly
  `http://127.0.0.1:<port>`, `http://localhost:<port>`, or
  `http://[::1]:<port>` (`null` origin rejected) ⇒ else `403`.
- Methods: GET/HEAD only (`405` otherwise). Statics: exact-match allowlist
  (`/`, `/80-report.html`, `/80-report.js`, `/70-report.mjs`,
  `/03-design.css`), read from disk per request (local dev — always fresh,
  no cache-invalidation code), resolved path re-checked inside `sprint/`.
  Everything else `404`; undecodable/NUL paths `400`. Traversal batteries
  (`/../`, `%2e%2e%2f`, `%5c`, `%00`) are asserted in tests to leak nothing.

## Routes & cache semantics

| Route | Behaviour |
|---|---|
| `GET /` (+ `/80-report.html`) | the live page (`80-report.html`) |
| `GET /80-report.js`, `/70-report.mjs`, `/03-design.css` | allowlisted statics, `no-store` |
| `GET /api/snapshot` | `{snapshot, inventory, meta:{cachedAt,cacheAgeSec,fresh}}` — raw 68-shaped snapshot + full 60 inventory (documented merged shape; the *page* does view-model work via 70-report) |
| `GET /api/health` | `{ok,uptimeMs,lastSnapshotAt,cacheAgeSec,storesScanned}` |

**Pipeline**: subprocess `60-stores.mjs --json` (60 and 68 both self-execute
on import — CLI-on-import, documented in 68; importing them would run their
CLIs) + 68's `toSnapshot` transform replicated in-process (~20 lines,
cited). **Cache**: default 60s (`--cache-sec`, 0 disables); hits return the
identical payload with `meta.fresh:false` and growing `cacheAgeSec`;
`?fresh=1` forces a rebuild; **concurrent requests coalesce** onto one
in-flight inventory; failures are not cached (next call retries) and surface
as `502`. The page's 60s auto-refresh therefore usually reads cache (cheap,
`cached 0s…59s` shown in the status line), and “Refresh now” sends `?fresh=1`.

## Page wiring (`80-report.html` / `80-report.js`)

Copy-adapted from sprint/70 (70 files read-only as instructed; 80-* are new):
same textContent-only rendering, KPI tiles, size bar, age bars, stores
table, risk section — but data comes from `fetch('/api/snapshot')` on load,
rendered through the imported `snapshotToViewModel` from `./70-report.mjs`
(served as an allowlisted static). Auto-refresh countdown (60s, pauses while
`document.hidden`, resumes/races correctly on visibility return). On fetch
failure the page shows a **FAIL “SERVER DATA UNAVAILABLE” banner over the
clearly-labelled demo snapshot** — live data is never faked. The demo/file/
drag-drop inputs from 70 are retained.

## Tests (real results: 6 pass, 0 fail)

Ephemeral port, temp HOME fixture with a planted ws42 store and a
secret-content file: unit + wire Host spoofs → 421; foreign/`null` Origin →
403, same-origin/absent → 200; `/api/snapshot` shape contains both snapshot
and inventory with the planted store discovered; cache: second call same
`cachedAt`+`fresh:false`, `?fresh=1` rebuilds newer; traversal battery →
400/404 with no secret/source leakage; page route 200 with the view-model
script wiring; POST → 405; CLI `--host 0.0.0.0` refused (exit 2).

## Real proof (this machine, real `~/.winkit`, read-only)

```
$ node sprint/80-reportserver.mjs        # default :7811, real home
winkit report server: http://127.0.0.1:7811/ (loopback only, cache 60s)

GET /api/health            → 200 {"ok":true,"uptimeMs":1482,"lastSnapshotAt":null,…}
-H "Host: evil.example:7811"  → 421 {"error":"misdirected host"}
-H "Origin: https://evil.example" → 403 {"error":"origin not allowed"}
GET /api/snapshot          → meta {cachedAt:…53.538Z, cacheAgeSec:0, fresh:true}
                             snapshot stores: [('state-home', 115526292)]
                             riskList: [] · totalBackupBytes: 0
                             absentKinds: home16, arch25, ws42, core46, wkenc, plain-backup
SIGTERM → clean exit confirmed (no orphan process)
```

Headless Chrome screenshot of the live page (http://127.0.0.1:7811):
“Loaded server /api/snapshot (cached 0s)… (auto-refresh in 56s)”,
`WARN — NO-BACKUPS-EXIST` banner, real state-home row (110 MB, real path) —
i.e. the sprint/70 static page, now fed live. Server stopped cleanly;
nothing was written to the real home or any store.

## Runbook

```bash
# start (reads ~/.winkit + any --dest stores, writes nothing)
node sprint/80-reportserver.mjs
# inventory additional dest roots:
node sprint/80-reportserver.mjs --dest /backups/ws --dest /backups/core --cache-sec 30
# stop: Ctrl-C or SIGTERM (handler closes the server, exit 0)
# page: open http://127.0.0.1:7811/ — Refresh now busts cache; 60s auto-refresh otherwise
```

## Limits

- Loopback trust with no auth (see threat model) — do not expose via port
  forwarding, tunnels, or `--host` tricks; the refusal of non-loopback
  binds is a seatbelt, not a boundary against local processes.
- Inventory cost is 60's walk per cache miss; on huge CAS dests the first
  byte is slow (coalescing prevents stampedes). `GET /api/health` is the
  cheap liveness probe (does not trigger inventory).
- The snapshot transform duplication (68's `toSnapshot` replicated) can
  drift if 68's snapshot format changes — version field (`tool`/`version`)
  is carried through so the page/test break loudly rather than silently.
- Single-process, single-user: no TLS (loopback http), no sessions/cookies
  (stateless GETs), no write endpoints at all — the server *cannot* mutate
  a store even if asked (`405` for POST).
