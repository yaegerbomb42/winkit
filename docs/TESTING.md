# Testing

Snapshot 2026-12-16 on branch `bot/docs-inventory`. Every command below was
checked against the files on disk; "needs install" means `node_modules` is not
committed in this repo. Node used locally: v26.12.0 (the CI workflows pin
Node 22).

## Per-app / per-service tests

| App / service | Command(s) | What they cover | Prerequisites |
|---|---|---|---|
| `apps/loop` | `node --test apps/loop/tests/loop.test.mjs` | Bridge injection, 18+ age gate, manifest scope, service-worker registration (6 tests, currently passing) | Node 22+; no deps |
| `apps/drive` | `cd apps/drive && npm install`, then `npm test`, `npm run test:runtime`, `npm run test:app`, `npm run test:visual` (all: `npm run verify`) | Road/terrain/skyway math + 30 s simulated drive; headless runtime; main smoke; rasterized visual spot checks | Node + npm; no browser needed (DOM/canvas stubs, `pngjs`) |
| `apps/winkit` | `cd apps/winkit && npm ci --ignore-scripts && npm test` | `node:test` suite over the web/daemon modules | Node 22; live-Postgres tests skip unless `TEST_DATABASE_URL` is set |
| `apps/winkit` (no deps) | `node apps/winkit/smoke/smoke.mjs` · `node apps/winkit/smoke/check-drift.mjs` | Export serves `index.html` + referenced assets; export vs `server/winkit` `src/` drift | None (both currently pass; drift check reports IN SYNC) |
| `apps/winkit` CI extras | `npm run typecheck` · `npm run lint` · `node scripts/check-pins.mjs check` · `npm run catchgate` | Types, lint, action SHA pins, silent-catch allowlist | `npm ci`; `catchgate` script is missing (see failures) |
| `apps/world` | `node --check apps/world/world-enhance.js && node --check apps/world/sw.js` | Syntax only | None; no test script or build step |
| `apps/puckoff` | none | No source, `package.json` or tests in the repo; verify in a browser | Browser |
| `apps/curaitor`, `apps/dweebs-orig`, `apps/gamewithfam`, `apps/stickshot-orig` | none in the pod | Manual browser checks | Browser |
| `server/yaeger-api` | `cd server/yaeger-api && npm ci && npm test` | `/mp` protocol, browser client lib, legacy game namespaces | Node 22, npm |
| `tests/mp` | `npm ci --prefix server/yaeger-api && npm ci --prefix tests/mp && npm test --prefix tests/mp` | `/mp` room lifecycle contract | Node 22 (imports `realtime.mjs` and `socket.io-client`) |
| `server/dweebs` | `cd server/dweebs && npm ci && npm test` (also `test:watch`, `test:coverage`) | Dweebs game/net/combat tests (vitest) | Node, npm |
| `server/gamewithfam` | `npm run build` (tsc) · `npm start` | No test script | Node, npm |
| `server/stickshot` | `cd server/stickshot/server && npm ci && npm start` | No test script; runs the relay | Node >= 22.18 |
| `tests/hub` | `node tests/hub/discovery.cjs /path/to/chromium` | Hub palette search, filters, favorites, deep links | `playwright-core` + Chromium binary |
| `test/*.js` harnesses | not runnable with plain `node` | WonderID server, client and hub checks | A sandbox providing `tools.file_system` (they read `/home/user/repo/...`) |

## Repo-level checks

```bash
node ops/scripts/check-bridge.mjs                 # exits 1 today: 3 MP gaps (see below)
node ops/scripts/check-bridge.mjs --bridge-only   # exit 0
node ops/scripts/check-bridge.mjs --mp-warn        # exit 0; MP gaps become warnings
node ops/scripts/check-bridge.mjs --json
node ops/scripts/check-bridge.mjs --report BRIDGE-REPORT.md
node ops/scripts/perf-budget.mjs                  # exits 1 today: dweebs-orig over fail budget
node ops/scripts/vps.mjs doctor --public          # network only; no SSH key needed
make doctor                                      # full doctor (SSH, containers, disk, TLS)
```

- **check-bridge**: bridge drift over `apps/**/*.html` plus a per-app
  sslip/localhost/WonderMP audit. Current run: 29 HTML files, 20 canonical
  bridges, 9 winkit skips; apps = 5 PASS, 1 WARN (gamewithfam legacy
  `famgame.app` reference), 3 FAIL (MP gaps in drive, dweebs-orig, puckoff).
- **perf-budget**: warn > 750 KB, fail > 2000 KB gzip. Current: dweebs-orig
  2222 KB (over fail), puckoff 1349 KB (over warn), the rest ok.
- **doctor --public**: currently 16 pass, 2 warn, 1 fail, 3 skip
  (gamewithfam `:3003` times out; dweebs root answers 404; public-port exposure
  warning). Matches the addendum in `ops/inventory.md`.
- **drive verify**: `cd apps/drive && npm install && npm run verify`.
- **puckoff source tests**: none exist in this repo. `apps/puckoff/` is a CRA
  build output with no `package.json` or source, so there is nothing to test
  locally beyond loading the pod in a browser.
- **winkit-ci steps** (`.github/workflows/winkit-ci.yml`, run in `apps/winkit`):
  `npm ci --ignore-scripts`; `node --check public/winkit.mjs` and every
  `scripts/*.mjs`; `npm run typecheck`; `npm run lint`; `npm run catchgate`;
  `node scripts/check-pins.mjs check`; `npm test`; then `export-check`
  (`node scripts/build-pages.mjs` + asset-integrity check) and `ui-smoke`
  (`node scripts/ui/uismoke.mjs --no-real-row`, Chrome if found, otherwise
  fetch-level assertions).
- **WonderID harnesses**: `test/wonderid-harness.js`,
  `test/client-harness.js`, `test/hub-harness.js` are sandbox harnesses, not
  plain Node scripts (see `docs/INTEGRATION.md` for what they cover).

## CI workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `.github/workflows/deploy-vps.yml` | manual (`workflow_dispatch`) | Deploys a chosen service (or all) with `node ops/scripts/vps.mjs deploy`, then runs `doctor`. Needs repo secrets `VPS_SSH_KEY` and `VPS_HOST` |
| `.github/workflows/mp.yml` | PR touching `server/yaeger-api/**`, `tests/mp/**` or the workflow; manual | `npm ci` in both dirs, then `npm test --prefix tests/mp` (multiplayer contract) |
| `.github/workflows/winkit-ci.yml` | push to `main` + every PR | Three jobs in `apps/winkit`: `verify` (syntax, typecheck, lint, catch gate, action pins, test suite), `export-check` (build Pages export + asset integrity), `ui-smoke` (browser probe, fetch-level if no Chrome) |
| `.github/workflows/yaeger-api-ci.yml` | push/PR touching `server/yaeger-api/**` or the workflow | `npm ci`; `node --check` on `server.mjs`, `realtime.mjs`, `mp.mjs`, `legacy-guard.mjs`; `npm test` |

## Known pre-existing failures

- **winkit-ci**: the `Catch gate` step fails locally with
  `npm error Missing script: "catchgate"` — `apps/winkit/package.json` has no
  `catchgate` script even though `apps/winkit/scripts/catchgate.mjs` exists
  (verified without installing deps). The later `npm test` step is unverified
  here (`node_modules` absent); `COORDINATION-VNEXT.md` reports 1190/1199
  passing with 9 environment-specific failures that reproduce on pristine HEAD.
- **check-bridge**: exits 1 on this branch because of MP gaps in drive,
  dweebs-orig and puckoff — pre-existing app-side state, unrelated to docs.
- **perf-budget**: exits 1 because `dweebs-orig` exceeds the fail budget.
- **gamewithfam-server**: the public `:3003` probe times out in
  `doctor --public`; container health needs SSH.
