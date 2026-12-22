# Testing

Node 22 (CI pin). `node_modules` is not committed; "needs install" suites run
`npm ci --ignore-scripts` first.

| Suite | Command | Covers |
|---|---|---|
| Winkit app | `cd apps/winkit && npm ci --ignore-scripts && npm test` | Web/daemon modules (live-Postgres tests skip without `TEST_DATABASE_URL`) |
| Winkit smoke (no deps) | `node apps/winkit/smoke/smoke.mjs` · `node apps/winkit/smoke/check-drift.mjs` | Export assets resolve; export vs `server/winkit` drift |
| E2E smoke | `node --test tests/e2e/` | App index sanity, broken refs, secrets tripwire, registry |
| Shared | `node --test "tests/shared/*.test.mjs"` | Apps registry validity |
| QA audit | `node tests/qa/app-audit.mjs` | Static audit of site + Winkit HTML entries |

## Repo-level checks

```bash
make check                                # app audit + env/secrets + storage scan
node ops/scripts/check-bridge.mjs          # Winkit-only app audit (sslip/localhost)
node ops/scripts/perf-budget.mjs           # step 91 surface budgets (app/landing/catalog; runtime UNCERTAIN)
node ops/scripts/linkcheck.mjs             # local reference checker (docs/LINKCHECK.md)
node ops/scripts/vps.mjs doctor --public   # network only; no SSH key needed
make doctor                               # full doctor (SSH, containers, disk, TLS)
```

## Live proof and scorecards

`make proof`, `make stranger` and `make scorecard` exercise a real daemon and
generate honest PASS/FAIL/UNCERTAIN reports (a missing signal is never a pass).
See [LIVE-PROOF.md](LIVE-PROOF.md) for targets, verdict semantics, crash
recovery and quota reconciliation.

## CI workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `deploy-vps.yml` | push to `main` + manual | Releases site+daemon via `vps.mjs release --auto-rollback`, then verify/doctor/audit. Needs `production` env secrets `VPS_SSH_KEY` + `VPS_HOST` + `VPS_HOST_KEY` (`ops/DEPLOY-AUTOMATION.md`); without them push warns+skips |
| `winkit-ci.yml` | push to `main` + PRs | Verify (syntax, typecheck, lint, catch gate, pins, tests), export-check, ui-smoke |
| `e2e-smoke.yml` | PR + push to `main` | `node --test tests/e2e/` |
| `quality-ci.yml` | push + PRs | Perf budget, app audit, Winkit smoke |
| `repo-checks.yml` | push/PR to `main` | App audit, env/secret audit, storage scan |
