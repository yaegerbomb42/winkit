# Deploy runbook (coordinator / owner only)

Everything here follows `ops/AGENTS.md`. `make doctor` is the live truth; run
it before and after. **Never commit secrets; never recreate the sslip.io host
in the NPM UI** (`55.conf` is hand-written — see `ops/inventory.md` §Proxy).

## 1. Winkit

- VPS runner (always-on half): `make deploy-winkit` (branch flow; `--mode repo`
  rsyncs `server/winkit/` instead).
- Static site: `make deploy-site` (rsyncs the static root into NPM `/data/site`,
  served at https://winkit.live; GitHub Pages remains the mirror). Proxy host
  configs for `winkit.live`/`www`/`api` are versioned in `ops/proxy/` and are
  file-managed like `55.conf` — never recreate them in the NPM UI.
- Local: `make winkit-local` (host daemon + web; VM starts on demand).
  `make winkit-local-vm` requires Docker up first.

## 2. Pages

Push `main` (GitHub Pages serves the repo tree). `make check` must pass
before pushing.
