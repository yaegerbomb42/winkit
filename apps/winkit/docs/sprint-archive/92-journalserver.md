# Journal server — loopback live analytics (BUILDER-92)

A loopback-only HTTP server that puts the 74 journal analytics, the player-grade
view-model (82), and a lightweight run listing behind a browser page — sibling to
`sprint/80-reportserver.mjs`, whose policy/cache/coalescing patterns it mirrors
(documented parity, fresh code for the journal domain).

```sh
node sprint/92-journalserver.mjs [--port 7812] [--host 127.0.0.1]
                                 [--runs-dir ~/.winkit/runs] [--cache-sec 60]
# then open http://127.0.0.1:7812/
```

## Routes

| Route | Behaviour |
|---|---|
| `GET /`, `/92-journalreport.html` | The analytics page (copy-adapted from 82; see below) |
| `GET /92-journalreport.js`, `/82-statsview.mjs`, `/03-design.css` | Allowlisted statics, read fresh per request, `no-store` |
| `GET /api/stats` | Runs `node sprint/74-journalstats.mjs --json --runs-dir <dir>` as a subprocess; returns `{stats, meta:{cachedAt, cacheAgeSec, fresh}}` |
| `GET /api/runs` | Lightweight listing from filenames + meta `status`/`workspaceId` only (fs only, **no journal parsing**): `{runsDir, count, runs:[{runId, shortId, workspaceId, status, hasMeta, metaMalformed, hasJournal, journalBytes, mtime}]}` (orphan metas included with `hasJournal:false`) |
| `GET /api/health` | `{ok, uptimeMs, lastStatsAt, cacheAgeSec, runsDir}` |

## Policy (parity with 80, stricter loopback variant)

Binds `127.0.0.1` only — `--host` accepts loopback names (`127.0.0.1`, `localhost`,
`::1`) and **refuses anything else at startup, exit 2**. Per request: `Host` must be
a loopback name *with the listening port* (else **421**); `Origin` absent or
same-origin `http://<loopback>:<port>` (else **403**); `GET`/`HEAD` only (**405**
otherwise, `Allow: GET, HEAD`). No `X-Forwarded-*` trust (the server only ever binds
loopback directly). Statics are an exact-match allowlist after
`decodeURIComponent` + NUL rejection (400), with a sprint-dir containment guard —
everything else is 404 JSON. No authentication, by design (see threat model).

## Cache & coalescing semantics (mirror 80)

- Successful stats builds are cached for `--cache-sec` (default 60s). Within TTL,
  `/api/stats` serves the identical entry (`meta.fresh:false`, `cacheAgeSec` grows).
- `?fresh=1` busts the read; if a build is already in flight it is *joined* rather
  than duplicated (response still reports `fresh:true`).
- Concurrent requests coalesce onto the single in-flight subprocess run
  (verified: 5 concurrent `?fresh=1` → one shared `cachedAt`).
- **Failures are never cached**: a failed build surfaces as `502 {error}` and a stale
  entry is *not* served in its place (same as 80) — the next request retries the build.

## Page (`92-journalreport.html/.js`)

Copy-adapted from the 82 page (82 files untouched): same dark-mint tokens, KPI tiles,
leaderboard bars, retry chips, checkpoint line, per-run table, drag-drop/file/demo —
all `textContent`-only rendering preserved. Differences: the view-model is **imported
from the served `./82-statsview.mjs`** (ES module — requires an http(s) origin, see
Limits), data is fetched live from `/api/stats` on load, auto-refreshes every 60s
(countdown paused while the tab is hidden), the Refresh button busts the server cache,
and any fetch failure raises an honest banner over the demo/loaded data:
`SERVER DATA UNAVAILABLE — showing embedded demo / loaded file data (not live)…`.
Live data is never faked: the source note reads `LIVE from /api/stats` only after a
successful fetch.

## Threat model

Loopback-only bind + Host/Origin policy stop DNS-rebinding and cross-origin browser
attacks; there is deliberately **no authentication** — any local process (including
malware running as the user) can read these endpoints. That is acceptable here
because payloads are derived statistics only: the 74 pipeline emits names/counts/
statuses, never message text, tool inputs, or meta prompts. Verified by test: a
secret token seeded in fixture journal text *and* meta `prompt` is asserted absent
from `/api/stats`, `/api/runs`, and every static body, alongside a traversal battery
(`../`, `%2e%2e`, `%5c`, `%00`, absolute `/etc/passwd`) returning only 400/404.
`/api/runs` reads only `status`/`workspaceId` out of metas for the same reason.
The server writes nothing to the runs dir (the stats subprocess is read-only) and
nothing at all except optionally-served content; SIGTERM/SIGINT shut down cleanly (exit 0).

## Real proof (against `~/.winkit/runs`, read-only)

Server started on the default port 7812; curl matrix:

- `GET /` → 200 (36,845 bytes), `GET /api/health` → `{ok:true, uptimeMs, lastStatsAt:null, …, runsDir:"/Users/yaeger/.winkit/runs"}` (before first stats build)
- `GET /api/stats` → `fleet {runs:24, frames:325, totalCostUsd:2.3896, checkpoints:24, busiestTool Bash×14}`, `meta.fresh:true`; second call identical `cachedAt`, `fresh:false` — **totals match 74's real numbers ($2.39, 24 runs) exactly**
- `Host: evil.example:7812` → **421**; `Origin: http://evil.example:9999` → **403**; `POST /api/stats` → **405**
- `GET /api/runs` → `count:24`, statuses `{completed,error,stopped}`; a real prompt token
  (`Live-test checklist…`) occurs **0 times** in both `/api/runs` and `/api/stats` bodies
- Headless Chrome over http://127.0.0.1:7812/ → KPIs `24 / 325 / $2.39 / 20.0%`,
  source note `LIVE from /api/stats · cached at … · auto-refresh every 60s`, banner hidden, no JS exceptions
- Honesty check: same page served statically *without* the API renders the embedded
  demo (KPIs 24) under the visible `SERVER DATA UNAVAILABLE … GET /api/stats -> HTTP 404` banner
- SIGTERM → exit 0, no orphan process (verified with `pgrep`)

## Tests

`sprint/92-journalserver.test.mjs` — **9/9 pass**: health-before-build shape; Host
spoof/missing-port 421, foreign/same/absent Origin 403/200; `/api/stats` shape + cache
identity + `?fresh=1` rebuild (subprocess runs the real 74 CLI against the fixture);
5-way coalescing identity; `/api/runs` counts/statuses with secret absence; traversal
battery (400/404, no source/secret/passwd leakage) + allowlist statics still 200;
POST 405 + HEAD behaviour; page route serves html/js with `/api/stats` wiring;
`parseArgs` loopback refusal (unit-level, `--host 0.0.0.0` throws exit-2 class) and
loopback acceptance. `node --check` clean on server, page JS, and untouched
`82-statsview.mjs`/`22-journal.mjs`/`22-player.js`/`47-journal-tail.mjs`;
downstream suites re-run green (22: 17, 59: 9, 36: 10, 47: 8, 69: 10, 74: 5, 82: 7).

## Limits

- **The 92 page requires the server (or any http origin).** Opened directly via
  `file://`, its ES-module import of `./82-statsview.mjs` is CORS-blocked and the
  script never runs (KPIs stay `—`) — by design the standalone `file://` artifact
  remains the 82 page; 92 is the live-server variant.
- Loopback trust = local-user trust: no auth, no TLS (plain http on 127.0.0.1).
- `/api/stats` cost is one subprocess run per cache miss (~10 ms at current fleet
  sizes, coalesced); there is no incremental stats cache.
- `/api/runs` is uncached (cheap fs scan per request) and lists orphan metas with
  `hasJournal:false` rather than erroring.
