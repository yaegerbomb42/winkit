# Deploy runbook (coordinator / owner only)

Everything here follows `ops/AGENTS.md`. `make doctor` is the live truth; run
it before and after. **Never commit secrets; never recreate the sslip.io host
in the NPM UI** (`55.conf` is hand-written — see `ops/inventory.md` §Proxy).

## 1. yaeger-api

```bash
make deploy-api        # rsync server/yaeger-api -> VPS -> compose up -> health
```

Verify: `curl -s https://147-224-158-118.sslip.io/api/health` (200).
Socket namespaces reach the same service via `/socket.io/` (already proxied).
Rollback: previous `server.mjs` is kept on the VPS as `server.mjs.bak.*`
(see `ops/AGENTS.md`).

## 2. Winkit

- VPS runner (always-on half): `make deploy-winkit` (branch flow; `--mode repo`
  rsyncs `server/winkit/` instead).
- Local: `make winkit-local` (host daemon + web; VM starts on demand).
  `make winkit-local-vm` requires Docker up first.

## 3. Pages

Push `main` (GitHub Pages serves the repo tree). `make check` must pass
before pushing.
