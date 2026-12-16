# 70 — Store report page (68/60 snapshots → visual verdict)

**Deliverables:**
- `sprint/70-report.mjs` (206 lines) — pure, DOM-free view logic (Node-testable)
- `sprint/70-report.test.mjs` — **7 tests** + `sprint/70-storereport.test.mjs` — **2 tests** (stub-DOM incl. XSS fixture); combined **9 pass, 0 fail**
- `sprint/70-storereport.html` + `sprint/70-storereport.js` — standalone visual page (dark mint system, links `./03-design.css`, not edited)
- `sprint/70-real-snapshot.json` — real 68 snapshot of today's `~/.winkit`, embedded in the page

Built data-layer-first (view model + tests), read back, then UI. The page
was verified three ways: node tests, stub-DOM smoke, and **headless Chrome
screenshots over both http:// and file://** (below).

## Data contracts (both normalized by `normalizeSnapshot`)

**A) sprint/68 snapshot** (`68-storehealth.mjs snapshot`):
```json
{ "tool":"68-storehealth","version":1,"takenAt":"…","home":"…",
  "stores":[{"kind","path","bytes","manifests","blobs","credentialBearing",
             "encrypted":bool,"encryption":"plaintext-store|encrypted-bundle|unknown",
             "newestManifestAt"}],
  "rollup":{"totalBackupBytes":N,"riskList":["kind:path",…]} }
```

**B) sprint/60 inventory** (`60-stores.mjs --json`):
```json
{ "generatedAt":"…","home":"…",
  "stores":[{"kind","path","bytes","manifestCount","blobs","credentialBearing",
             "encryption","newestManifestAt",…}],
  "rollup":{"totalBackupBytes":N,"unencryptedCredentialBearing":[{"kind","path","evidence":[…]}]} }
```

Optional third input: a sprint/68 `check --json` result
(`{verdict,findings,health}`) enriches the model (verdict precedence + a
health-findings section) without changing store normalization.

`snapshotToViewModel(input, health?)` →
`{generatedAt, source, totals:{backupBytes,stateHomeBytes,stores,backupStores,
manifests,blobs,credentialBearingStores,kindCounts}, riskList:[{kind,path,evidence}],
stores:[{kind,path,bytes,manifests,blobs,credentialBearing,encrypted,
encryptionLabel,newestManifestAt,ageDays}], ageBuckets:{fresh7d,week30d,stale,unknown},
sizeShares:[{kind,bytes,pct}], verdict, health}`.

**Honesty rules:** unknown kinds kept verbatim; missing/invalid `bytes` →
`null` (never 0); counts `null` when absent (sums skip nulls); stores sorted
bytes-desc (nulls last), then kind/path. **Age buckets are inclusive at the
boundary:** fresh `age ≤ 7d`, week `7d < age ≤ 30d`, stale `age > 30d`,
`unknown` when no timestamp — computed against the snapshot's own
timestamp, so replaying an old snapshot shows ages *as of that snapshot*.
Size shares group backup-kind bytes by kind (state-home excluded, matching
`totalBackupBytes` semantics) with the largest slice absorbing rounding so
shares sum to 100.0 ±0.05.

**Verdict precedence:** `FAIL` (health FAIL or non-empty risk list) >
`WARN` (no backup stores exist — 68's `NO-BACKUPS-EXIST` semantics — or
health PASS-WITH-WARNINGS) > `PASS` (all-clear).

## The page

- **Verdict banner** (FAIL red / WARN amber / PASS green, token colors),
  **KPI tiles** (backup bytes, backup stores, manifests, credential-bearing
  count, state-home size), **stacked size-share bar** (hand-rolled divs,
  % widths from the view model), **age-bucket bars**, semantic **stores
  table** (kind/path/bytes/manifests/blobs/age/encrypted/credential; rows
  with credentials flagged), **risk-list section** (red box, paths as code),
  and a health-findings section when a `check` JSON is loaded.
- **Inputs:** file picker (focusable label button), drag-and-drop anywhere,
  “Load demo snapshot” (`demoSnapshot()` in 70-report.mjs: state-home only,
  resembling today's real home), “Reload embedded snapshot”.
- **XSS discipline:** all file data rendered via `createElement` +
  `textContent` only — no `innerHTML` anywhere (the stub-DOM test traps the
  setter and throws if touched). A snapshot whose path is
  `<img src=x onerror="window.__pwned=true">` renders as inert text: no IMG
  element created, `__pwned` never set, KPIs still render.
- **Accessibility:** skip-link to the stores table, semantic table with
  `thead`, labelled controls, `role=status` live regions, focus-visible
  outlines, and a `prefers-reduced-motion` kill-switch in the page CSS.

### file:// strategy + regeneration

Chrome blocks `fetch`/ES-module loads from `file://`, so the page is
self-contained: the real snapshot JSON is embedded in
`<script type="application/json" id="embedded-snapshot">` and the
70-report.mjs logic is inlined (exports stripped) in a classic script block,
before `70-storereport.js`. Regenerate after re-snapshotting:

```bash
node sprint/68-storehealth.mjs snapshot --out sprint/70-real-snapshot.json
python3 - <<'PY'
import re,pathlib
root=pathlib.Path('sprint')
html=(root/'70-storereport.html').read_text()
snap=(root/'70-real-snapshot.json').read_text().strip()
logic=re.sub(r'^export (function|const) ', r'\1 ', (root/'70-report.mjs').read_text(), flags=re.M)
html=re.sub(r'<!--EMBED-SNAPSHOT-START-->.*?<!--EMBED-SNAPSHOT-END-->', '<!--EMBED-SNAPSHOT-START-->'+snap+'<!--EMBED-SNAPSHOT-END-->', html, flags=re.S)
html=re.sub(r'<!--EMBED-REPORT-START-->.*?<!--EMBED-REPORT-END-->', '<!--EMBED-REPORT-START-->\n'+logic+'\n<!--EMBED-REPORT-END-->', html, flags=re.S)
(root/'70-storereport.html').write_text(html)
PY
```

(Bug caught by screenshot QA during the build: the HTML-comment markers sit
*inside* the JSON script block, so the loader strips them before
`JSON.parse` — the first screenshot exposed the demo-fallback firing
instead of the embedded snapshot; fixed and re-shot.)

## Real snapshot summary (embedded default data)

Generated by `node sprint/68-storehealth.mjs snapshot --out
sprint/70-real-snapshot.json` against the real `~/.winkit` (read-only):

- **1 store**: `state-home` at `/Users/yaeger/.winkit` — 115,526,292 B
  (110 MB), 1 "manifest" (live-home newest-file anchor), credential-bearing
  by filename evidence (60's classification), `plaintext-store`, mode 0700.
- **Backup kinds: all ABSENT** (no snapshots/, archive/, dests, bundles) ⇒
  `totalBackupBytes: 0`, risk list empty, verdict **WARN — NO-BACKUPS-EXIST**.

The page therefore opens alive on the honest current state: amber banner,
KPI tiles (0 B backup bytes, 0 backup stores, 1 credential-bearing = the
live home), empty size bar, zeroed age bars, one-row stores table.

## Verification (what was actually run)

- `node --check` clean: `70-report.mjs`, `70-report.test.mjs`,
  `70-storereport.js`, `70-storereport.test.mjs`.
- `node --test sprint/70-report.test.mjs sprint/70-storereport.test.mjs` →
  **9 pass, 0 fail** (boundaries at exactly 7d/30d, share sums, 60+68 shape
  normalization, empty snapshot, XSS stub-DOM, demo banner).
- HTTP serve (python): `70-storereport.html/.js`, `70-report.mjs`,
  `03-design.css`, `70-real-snapshot.json` all **200**.
- Headless Chrome screenshots (1100×900) over **http:// and file://** — both
  render the embedded real snapshot correctly (post-fix: “Loaded embedded
  snapshot”, real path, `WARN — NO-BACKUPS-EXIST` banner, KPI tiles).

## Limits

- The view model is only as truthful as the snapshot: ages are as-of the
  snapshot timestamp by design (replaying an old file shows old ages — the
  generated-at line says so).
- `riskList` strings from 68 parse at the first `:` (`kind:path`); a path
  containing `:` would mis-split kind — 60-shape inputs (objects) are
  unaffected.
- Inlined-logic drift: the html embeds a generated copy of 70-report.mjs;
  editing the .mjs without re-running the injection step leaves the page
  stale (the `<link>`/script copies in sprint/ are the fallback of record
  for tests). Acceptable for a sprint prototype; a real build step would
  automate it.
- No live refresh/polling: drop a *fresh* snapshot JSON to update (that is
  the intended workflow: 68 snapshot → this page).
