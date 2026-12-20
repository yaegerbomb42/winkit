# Winkit data architecture — where state lives (curated map)

Companion to `ops/scripts/audit-storage.mjs` (the live scanner) and `ops/inventory.md`
(dated VPS snapshot). This document is the curated answer to: **what information exists,
where is it persisted, and what is lost when a browser is cleared, a service restarts,
a redeploy happens, or a device changes?**

Last reviewed: 2026-12-19 (repo state; live truth is `make doctor` + `audit-storage.mjs`).

## 1. Server-side state (VPS, Oracle ARM)

### winkit runner — `winkit-data` docker volume → `/data` (`WINKIT_HOME=/data/.winkit`)

- Source: `server/winkit/deploy/runner/docker-compose.yml` (named volume
  `winkit-data`, least-privilege container, healthcheck on `/health`).
- Daemon runner state (agent activity, admin workspace, vault) lives here and
  survives restarts/redeploys.
- The Drizzle/PostgreSQL config in the winkit tree applies to local/selfhost
  runs, not the VPS runner (no Postgres container on the VPS).

### Nothing else persists server-side

- The former yaeger-api backend and its volume were removed 2026-12-19; nothing else runs server-side.

## 2. Browser-side state (GitHub Pages)

- The Winkit Pages export keeps its own client state; daemon state lives server-side (above).

### What is genuinely lost today (known gaps, deliberate at current scale)

| Trigger | What is lost |
|---|---|
| Browser cleared / device change | browser-local runs, settings, keys, and analytics on that browser |
| VPS host loss | everything since the last Sunday 04:17 weekly backup |

## 3. Backups

- Weekly: Sun 04:17 `~/services/backup.sh` → `~/backups/weekly` (pre-existing
  cron; list with `make backup` / `node ops/scripts/vps.mjs backup`).
- Gaps (documented, not fixed here): no restore drill, no backup freshness
  alerting, no intra-day snapshots. Recommended next
  steps live in `ops/README.md` §Known fragile points and the repo roadmap.

## 4. Rules for future changes

1. New persistent state on the VPS goes on a **named docker volume**, written
   **atomically** (tmp + rename), and is documented here + in the service's own
   README. Never persist into the container filesystem.
2. New repo-side runtime files (`.json` state, uploads) must be gitignored and
   listed in `server/README.md` — the tree stays deployable truth, not data.
3. Run `node ops/scripts/audit-storage.mjs` after touching persistence; it lists
   every fs call, volume mount, and browser-storage reference in server/ + assets/.
