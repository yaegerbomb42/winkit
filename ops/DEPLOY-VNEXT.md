# Deploy runbook (coordinator / owner only)

Everything here follows `ops/AGENTS.md`. `make doctor` is the live truth; run
it before and after. **Never commit secrets; never recreate the sslip.io host
in the NPM UI** (`55.conf` is hand-written — see `ops/inventory.md` §Proxy).

## 1. Winkit

- VPS runner (always-on half): `make deploy-winkit` (branch flow; `--mode repo`
  rsyncs `server/winkit/` instead).
- Local: `make winkit-local` (host daemon + web; VM starts on demand).
  `make winkit-local-vm` requires Docker up first.

## 2. Pages

Push `main` (GitHub Pages serves the repo tree). `make check` must pass
before pushing.
