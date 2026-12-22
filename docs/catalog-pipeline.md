# Catalog pipeline (models.dev)

One agent, every model the user owns: the provider picker serves the
models.dev catalog (MIT, attributed in the picker and snapshot). That payload
is **untrusted input** — a drifted or hostile refresh could swap a provider's
API host, and the picker's probe would send the user's key to the new host.
So every catalog, live or bundled, goes through one pipeline:

- `assets/catalog-pipeline.js` — pure, dependency-free, browser + Node.
  - **Schema validation** (`validateModelsDev` / `validateSnapshot`):
    bounded provider/model counts, id/name shapes, duplicate and
    prototype-id rejection, finite non-negative prices/context, env-name
    shape, and URL rules (https only; http only for localhost; no userinfo;
    `javascript:`/`data:` doc links rejected; `${...}` template API URLs
    dropped with a warning — they are not fetchable).
  - **Diff** (`diffCatalogs`): providers/models added/removed, price
    changes, and API-host changes named individually.
  - **Canary** (`canary`): auto-accept is refused when providers or models
    shrink >20% vs last-good, or >5 API hosts change at once (mass host
    swap = key-redirection signal; needs human diff review). Step 53
    widened it to the other mass-poison shapes (measured on the bundled
    330-provider/10,714-model snapshot, all previously auto-accepted):
    >5 doc-host swaps (get-key phishing links), price changes on >10% of
    models (all-free poison = 10,192 changes; paid->free/free->paid flips
    counted), >10% provider growth or >25% model growth (flood), and
    >10% of context windows collapsing >50%. Floors keep small catalogs
    usable; rejection routes to human diff review, never silent accept.
  - **Freshness** (`catalogFreshness`): fresh ≤10d (weekly cadence),
    stale ≤30d, expired >30d, future/unknown for poisoned provenance.
    A garbage or future-dated snapshot `fetched` rejects in
    `validateSnapshot`; an old-but-real date validates (operator
    rollback) and is age-labeled. The picker labels fallback age/EXPIRED,
    an expired cache no longer outranks a fresher bundled snapshot, and
    an expired cache is not the canary baseline (bundled preferred).
    The operator refresh report prints bundled freshness with an ALERT
    line when stale/expired (missed scheduled cycles).
  - **Rollback** (`chooseCatalog`): invalid or canary-rejected live data
    serves the bundled last-good snapshot, with the reason shown in the
    picker. An invalid catalog is never served.
- Picker (`assets/provider-picker.js`): bounded fetch (15s timeout, size
  caps), schema-validates live and bundled payloads, canaries live against
  the accepted baseline (cached last-accepted, else bundled) and rolls back
  to that baseline with the reason labeled in the dialog. Material changes
  touching connected providers additionally hold for explicit user review
  (diff hold), and a saved key never rides to a changed host silently.
- Operator refresh (`ops/scripts/catalog-refresh.mjs`): same validation +
  canary, diff report, atomic snapshot write only on accept.
  `node ops/scripts/catalog-refresh.mjs` is a dry-run diff;
  `--write` updates `assets/providers-catalog.json`;
  `--from <file> --write` restores a prior snapshot (validated identically).
  Exit 1 = fetch/schema failure, exit 2 = canary rejection (nothing written).
- Schedule (`.github/workflows/catalog-refresh.yml`): Mondays 06:17 UTC +
  manual dispatch. Refreshes, and if the snapshot changed opens a
  diff-review PR with the report. Canary rejection fails the job loudly.
  Honest limit: PRs opened with `GITHUB_TOKEN` do not trigger CI, so the
  reviewer runs `node --test tests/catalog-pipeline.test.mjs
  tests/winkit-v2-ui.test.mjs` before merging (stated in the PR body).
  Rollback of a merged refresh is a plain revert — the bundled snapshot is
  the last-good catalog.

Next slices: sign the snapshot (hash pinned in repo, verified in picker),
per-provider host-change review queue instead of whole-payload canary
rejection, and served-snapshot age telemetry (opt-in).
