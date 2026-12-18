# Wonderments data architecture — where state lives (curated map)

Companion to `ops/scripts/audit-storage.mjs` (the live scanner) and `ops/inventory.md`
(dated VPS snapshot). This document is the curated answer to: **what information exists,
where is it persisted, and what is lost when a browser is cleared, a service restarts,
a redeploy happens, or a device changes?**

Last reviewed: 2026-12-17 (repo state; live truth is `make doctor` + `audit-storage.mjs`).

## 1. Server-side state (VPS, Oracle ARM)

### yaeger-api — `yaeger_data` docker volume → `/data/state.json`

- Source: `server/yaeger-api/server.mjs` (`DATA_FILE`, `loadState`, `saveState`).
- All API state that is not a provider call (notes, swarm boards, kv, progress,
  sessions, scores, ...) is held in one in-memory `state` object persisted as a
  single JSON blob.
- Write path is **atomic**: `writeFileSync(tmp)` into `/data/state.json.tmp.<pid>`
  followed by `renameSync(tmp, DATA_FILE)`. A crash mid-write cannot corrupt the
  previous state file.
- Named volume (`yaeger_data` in `docker-compose.yml`) → survives container
  restarts, `compose up --build` redeploys, and VPS reboots. Lost only if the
  volume itself is deleted (`docker volume rm yaeger_data`, or losing the host).
- Risk: **single JSON blob, whole-state rewrite on every `saveState()`**. Fine at
  showcase scale; if concurrent writes from multiple requests ever interleave,
  the last save wins (in-memory mutations are synchronous, so corruption is
  unlikely, but two containers would fight — never scale yaeger-api beyond one
  replica without splitting this up).
- Rollback note: deploys keep `server.mjs.bak.*` on the VPS (newest 3), but those
  back up **code**, not data. Data rollback = restore `yaeger_data` from the
  weekly backup (below).

### yaeger-api — thumbnail cache: `/tmp/thumb-cache`

- Ephemeral by design (container-local `/tmp`, not on the volume). Lost on every
  container restart; rebuilt on demand. Do not move it to `/data` without a
  size policy — the cache self-evicts to the newest ~500 files.

### winkit runner — `winkit-data` docker volume → `/data` (`WINKIT_HOME=/data/.winkit`)

- Source: `server/winkit/deploy/runner/docker-compose.yml` (named volume
  `winkit-data`, least-privilege container, healthcheck on `/health`).
- Daemon runner state (agent activity, admin workspace, vault) lives here and
  survives restarts/redeploys.
- The Drizzle/PostgreSQL config in the winkit tree applies to local/selfhost
  runs, not the VPS runner (no Postgres container on the VPS).

### gamewithfam-server — host-dir JSON: `db.json`, `analytics.json`

- Runtime state lives in `~/infra/apps/gamewithfam/server/` on the VPS and is
  deliberately **excluded from the repo** (see `server/README.md`).
- Flat JSON files mutated by the game server; not atomic-writes by contract —
  treat as restart-tolerant but not crash-proof.
- Covered by the weekly VPS backup; not covered by any intra-day snapshot.

### dweebs-server — generated images on the VPS

- `images/` / `dweeb_images/` stayed on the VPS (repo is a code-only mirror).
  Regeneratable content, but if the host dir is lost they must be rebuilt.

### Nothing else persists server-side

- stickshot-mp is a stateless relay; litellm is defined but not running.

## 2. Browser-side state (GitHub Pages apps)

- `YAEGER_API_BRIDGE` (injected in each staged app HTML) falls back to
  `localStorage` when the VPS API is unreachable. Those keys are **device- and
  browser-scoped**: cleared on browser reset, never synced across devices.
  Server-backed endpoints are the source of truth whenever the VPS is reachable.
- `assets/wonder-mp.js` keeps no persistent state (rooms live in yaeger-api
  memory, relayed via the `/mp` namespace; rooms vanish on API restart by design
  of the latest-wins relay).

### What is genuinely lost today (known gaps, deliberate at showcase scale)

| Trigger | What is lost |
|---|---|
| Browser cleared / device change | localStorage fallback buffers not yet flushed to the API |
| yaeger-api container recreated with volume intact | nothing (state is on `yaeger_data`) |
| VPS host loss | everything since the last Sunday 04:17 weekly backup |
| gamewithfam crash mid-write | possibly the trailing write of `db.json` (no atomic rename) |

## 3. Backups

- Weekly: Sun 04:17 `~/services/backup.sh` → `~/backups/weekly` (pre-existing
  cron; list with `make backup` / `node ops/scripts/vps.mjs backup`). This is
  the only copy of `~/yaeger-api/.env` (37 provider keys) — losing it means
  re-issuing every provider key.
- Gaps (documented, not fixed here): no restore drill, no backup freshness
  alerting, no intra-day snapshot for gamewithfam `db.json`. Recommended next
  steps live in `ops/README.md` §Known fragile points and the repo roadmap.

## 4. Rules for future changes

1. New persistent state on the VPS goes on a **named docker volume**, written
   **atomically** (tmp + rename), and is documented here + in the service's own
   README. Never persist into the container filesystem.
2. New repo-side runtime files (`.json` state, uploads) must be gitignored and
   listed in `server/README.md` — the tree stays deployable truth, not data.
3. Run `node ops/scripts/audit-storage.mjs` after touching persistence; it lists
   every fs call, volume mount, and browser-storage reference in server/ + assets/.
