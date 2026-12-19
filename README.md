# Winkit

Live site: **https://yaegerbomb42.github.io** — Winkit, agents with their own
computer. The Pages export lives at `apps/winkit/`; it is the site's only app.

## Structure

```
index.html          site shell
assets/             site JS/CSS bundles + apps-registry.json (Winkit only)
apps/winkit/        Winkit Pages static export (self-contained, relative paths)
server/winkit/      Winkit daemon source mirror (branch winkit-source)
server/yaeger-api/  VPS API backend source
ops/                VPS ops: AGENTS.md runbook, services.json registry, scripts/vps.mjs CLI
.github/workflows/  CI workflows (VPS deploy, Winkit CI, repo checks)
AGENTS.md           agent front door — read first
Makefile            make doctor / deploy-* shortcuts
.nojekyll           required so GitHub Pages serves Next.js /_next/ and static files verbatim
```

## VPS backend

Backends run on the Oracle VPS over HTTPS without any custom domain via
`https://147-224-158-118.sslip.io` (`/api` for yaeger-api, `/winkit/` for the
Winkit runner). Deploy only through `ops/scripts/vps.mjs` (or `make deploy-*`);
start at `AGENTS.md` → `ops/AGENTS.md`.

## Update & deploy

- **Pages (this repo):** push `main`.
- **VPS backends:** `make doctor` / `make deploy-api` / `make deploy-winkit`.

## Notes

- Zero secrets live in this repo. Provider keys stay on the VPS in
  `/home/ubuntu/yaeger-api/.env` (mode `600`).
