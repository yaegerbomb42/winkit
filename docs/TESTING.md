# Testing

Node 22 (CI pin). `node_modules` is not committed; "needs install" suites run
`npm ci --ignore-scripts` first.

| Suite | Command | Covers |
|---|---|---|
| Winkit app | `cd apps/winkit && npm ci --ignore-scripts && npm test` | Web/daemon modules (live-Postgres tests skip without `TEST_DATABASE_URL`) |
| Winkit smoke (no deps) | `node apps/winkit/smoke/smoke.mjs` · `node apps/winkit/smoke/check-drift.mjs` | Export assets resolve; export vs `server/winkit` drift |
| yaeger-api | `cd server/yaeger-api && npm ci && npm test` | API routes, realtime/mp protocol, guards |
| MP contract | `npm ci --prefix server/yaeger-api && npm ci --prefix tests/mp && npm test --prefix tests/mp` | `/mp` room lifecycle |
| E2E smoke | `node --test tests/e2e/` | App index sanity, broken refs, secrets tripwire, registry |
| Shared | `node --test "tests/shared/*.test.mjs"` | Apps registry validity |
| QA audit | `node tests/qa/app-audit.mjs` | Static audit of site + Winkit HTML entries |

## Repo-level checks

```bash
make check                                # app audit + env/secrets + API-route drift + storage scan
node ops/scripts/check-bridge.mjs          # Winkit-only app audit (sslip/localhost)
node ops/scripts/perf-budget.mjs           # per-app payload budget (gzip)
node ops/scripts/linkcheck.mjs             # local reference checker (docs/LINKCHECK.md)
node ops/scripts/vps.mjs doctor --public   # network only; no SSH key needed
make doctor                               # full doctor (SSH, containers, disk, TLS)
```

## CI workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `deploy-vps.yml` | manual | Deploys a chosen service via `vps.mjs`, then `doctor`. Needs secrets `VPS_SSH_KEY` + `VPS_HOST` |
| `winkit-ci.yml` | push to `main` + PRs | Verify (syntax, typecheck, lint, catch gate, pins, tests), export-check, ui-smoke |
| `yaeger-api-ci.yml` | push/PR touching `server/yaeger-api/**` | Syntax checks + `npm test` + deploy smoke gate |
| `mp.yml` | PR touching `server/yaeger-api/**` or `tests/mp/**` | MP room contract |
| `e2e-smoke.yml` | PR + push to `main` | `node --test tests/e2e/` |
| `quality-ci.yml` | push + PRs | Perf budget, app audit, Winkit smoke |
| `repo-checks.yml` | push/PR to `main` | App audit, env/secret audit, API-route drift, storage scan |
