# Coordination — Winkit

Single board for parallel lanes on this repo. Claim a partition before
starting; never duplicate another lane's territory; post supersessions so a
displaced worker stands down. Workers do not deploy — coordinators verify,
merge, and live-check. Deploy only via `ops/scripts/vps.mjs` after reading
`ops/AGENTS.md`.

## Partitions

| Lane | Territory |
|---|---|
| Site shell | `index.html`, root `assets/` bundles, `sw.js`, `manifest.webmanifest` |
| Winkit app | `apps/winkit/` (Pages export; own AGENTS.md rules apply) |
| Winkit daemon | `server/winkit/` + branch `winkit-source` |
| API backend | `server/yaeger-api/` |
| Ops | `ops/`, `Makefile`, `.github/workflows/` |

## Rules

- One board only: this file.
- No secrets in tracked files, ever. Provider keys live only on the VPS.
- Never recreate the sslip.io host in the Nginx Proxy Manager UI (`55.conf`
  is hand-written; see `ops/inventory.md`).
- Gates before merge: relevant node tests + `make check`, exit codes captured
  directly (no piped tail).
