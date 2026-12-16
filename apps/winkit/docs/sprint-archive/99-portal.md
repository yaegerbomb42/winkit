# WINKIT portal — one loopback server for all three observability surfaces (BUILDER-99)

```sh
node sprint/99-portal.mjs [--port 7819] [--host 127.0.0.1]
                          [--home ~/.winkit] [--runs-dir ~/.winkit/runs]
                          [--daemon-url http://127.0.0.1:7777] [--cache-sec 60]
# open http://127.0.0.1:7819/   (tabs: #stores #journals #daemon)
```

One loopback server superseding the side-by-side 80 (7811) and 92 (7812) servers:
same origin, hash-routed tabs, independent per-surface pipelines and failure domains.

## Architecture & route table

| Route | Behaviour |
|---|---|
| `GET /`, `/99-portal.html` | Portal shell (tabs: Stores \| Journals \| Daemon) |
| `GET /99-portal.js`, `/70-report.mjs`, `/82-statsview.mjs`, `/03-design.css` | Allowlisted statics from `sprint/` (traversal-guarded, read fresh per request) |
| `GET /api/stores` | Subprocess `60-stores.mjs --json --home <home>` + replicated 68 snapshot transform (80's pipeline approach) → `{snapshot, inventory, meta}` |
| `GET /api/journals/stats` | Subprocess `74-journalstats.mjs --json --runs-dir <dir>` → `{stats, meta}` |
| `GET /api/journals/runs` | fs-only listing (92 semantics): filenames + meta `status`/`workspaceId` only, malformed metas tolerated, orphan metas included flagged |
| `GET /api/daemon/health` | Proxy to `<daemon-url>/health`, 2s timeout, 5s cache. **Always HTTP 200**: `{ok:true, daemon, upstreamStatus, latencyMs, daemonUrl}` when reachable with a health-shaped payload, else `{ok:false, error, …}` (`daemon unreachable` / `… malformed JSON` / `… unauthorized (HTTP 401)`) |
| `GET /api/health` | Portal's own: `{ok, uptimeMs, caches:{stores:{at,ageSec}, journals:{at,ageSec}}, daemonReachable}` |

Page: hash routing (`#stores` default, `#journals`, `#daemon` restore on load; ARIA
tablist with arrow/Home/End keys), stores rendered via `snapshotToViewModel` (70),
journals via `statsToViewModel` (82) — both **imported from the served modules**, daemon
tab shows status/checks table/reasons with a LIVE/DEGRADED/DOWN badge. Auto-refresh
every 60s for the *active* tab only, paused while the tab is hidden; per-tab Refresh
busts that surface's cache. Each tab has its own error banner: one surface failing
never blanks the others. Drag-drop/file/demo journals loading retained from 82.
All rendering is `textContent`-only.

## Caching & coalescing (parity with 80/92)

Each subprocess pipeline (stores, journals) has an independent 60s cache
(`--cache-sec`) with in-flight coalescing onto one build and `?fresh=1` bust
(a fresh request joins an existing in-flight build rather than duplicating it).
Failures are never cached and surface as `502` for that route only — a stale entry
is not served after a failed rebuild. Daemon probes cache 5s (also coalesced,
`?fresh=1` busts). `/api/health` reports both pipeline caches plus `daemonReachable`
(from the probe cache, probing on demand).

## Policy & threat model

Identical to 80/92: binds `127.0.0.1` only (non-loopback `--host` refused exit 2);
`Host` loopback+port else **421**; `Origin` absent/same-origin else **403**;
GET/HEAD only (**405**); exact-match static allowlist after decode + NUL checks and
sprint-dir containment (**400/404** otherwise). No authentication by design — any
local process can fetch. Payload discipline (asserted in tests with a secret token
seeded in fixture journal text, meta prompts, and home file contents): stores,
journals, runs, and daemon payloads carry **paths/names/counts/statuses only** —
the 60/74 pipelines and this server never emit message text, tool inputs, or meta
prompts. The server writes nothing to the home/runs dirs (subprocesses are read-only);
SIGINT/SIGTERM shut down cleanly with exit 0.

## Real proof (this session)

Row A — portal on defaults (real `~/.winkit`, daemon-url `:7777`): the daemon *is*
listening on 7777 but its `/health` answers **401 `{error:"unauthorized"}`** to
unpaired callers — the portal therefore reports honestly, after an initial
misclassification I caught and fixed during proofing (health-shaped-payload
requirement, now covered by a dedicated test):

```
GET /api/daemon/health -> {"ok":false,"error":"daemon health unauthorized (HTTP 401)","detail":"unauthorized","upstreamStatus":401,…} (HTTP 200)
GET /api/health        -> daemonReachable:false, caches warm after first calls
GET /api/stores        -> 1 store (state-home), rollup {totalBackupBytes:0, riskList:[]}
GET /api/journals/stats-> runs 24 · frames 325 · cost 2.3896 · checkpoints 24 (matches 74 exactly)
Host spoof -> 421 · foreign Origin -> 403
Headless #daemon tab: badge DOWN, status line names the 401; #stores tab verdict WARN (backup stores absent, per 70 rules)
```

Row B — temp daemon (throwaway Node server with a ready-shaped `/health` on :17877)
behind `--daemon-url http://127.0.0.1:17877`:

```
GET /api/daemon/health -> {"ok":true,"daemon":{"status":"ready",…,"checks":{daemon,docker,vmPool,runs,disk},…},…}
GET /api/health        -> daemonReachable:true
Headless #daemon tab (screenshot): LIVE badge, all five checks rendered
(daemon up:true · docker ok · vmPool 4/4 · runs active 2 · disk ok), reasons "no reasons reported", refresh countdown ticking
```

Both portals SIGTERM-clean (exit 0); temp daemon terminated; `pgrep` confirms no orphans.

## Tests

`sprint/99-portal.test.mjs` — **13/13 pass**: policy matrix (421/403/405); stores
shape + cache identity + `?fresh` via the real 60 subprocess on a temp home
(secret content absent); journals stats shape/totals + cache identity (real 74
subprocess on temp runs fixture); runs listing; daemon proxy **ok** (passthrough +
5s cache), **malformed upstream** (200 + `ok:false`), **unauthorized upstream**
(401 JSON without health shape reads DOWN, never LIVE), **down**
(`{ok:false,error:"daemon unreachable"}`); portal health shape incl.
`daemonReachable:false` while down; **tab independence** — a deliberately failing
stores script (injectable `storesScript` seam) 502s `/api/stores` alone while
`/api/journals/stats` stays 200; traversal battery; page-route wiring assertions;
`parseArgs` loopback refusal + daemon-url validation. `node --check` clean on
99 server/page/test plus untouched 82/70/22/47 files; downstream suites re-run
green: 82-statsview 7, 74-journalstats 5, 22-journal 17, 59-humanline 9,
36-journalaudit 10, 47-journal-tail 8, 69-journalgrep 10 (66 downstream + 13 portal = 79 total).

## Runbook

- **Start:** `node sprint/99-portal.mjs` → http://127.0.0.1:7819/ (stop: Ctrl-C/SIGTERM, exit 0).
  Ports: portal **7819** supersedes legacy **7811** (80 stores) and **7812** (92 journals) —
  run at most one of the three; they serve overlapping data on different origins.
- **Daemon tab DOWN while the daemon runs:** expected when `/health` needs a paired
  session (401). The portal never prompts for pairing codes; use the daemon's own UI/CLI
  for authenticated health, or point `--daemon-url` at a health endpoint you control.
- **Go live on a different home/runs dir:** `--home` / `--runs-dir` flags (both read-only consumers).
- **Limits:** loopback trust = local-user trust (no auth/TLS by design); stats cost one
  subprocess per cache miss per pipeline (coalesced; ~10 ms at current fleet sizes);
  the embedded journals demo in the HTML is a snapshot — live tabs supersede it once fetched;
  deep-linking works via hash only (no server-side routing beyond the allowlist).
