# CI simulator — parse, simulate, and structurally audit winkit-ci.yml (BUILDER-145)

`sprint/145-cisim.mjs` (pure Node builtins) answers three questions about the
**landed** workflow without pushing anything:

```sh
node sprint/145-cisim.mjs parse --file .github/workflows/winkit-ci.yml   # jobs/steps JSON
node sprint/145-cisim.mjs simulate [--job ui-smoke] [--no-chrome] [--keep-temp] [--json]
node sprint/145-cisim.mjs verify-job                                     # structural audits
```

## Parser (`parse`)

Indentation-aware, line-based extractor (same family as sprint/101/106 — no YAML
library). From the current landed workflow it extracts exactly:

| Job | Timeout | Node | Steps |
|---|---|---|---|
| `verify` | 15m | 22 | 9 (2 `uses:` + Install, Syntax-check, Typecheck, Lint, Catch gate, Action pins, Test suite) |
| `export-check` | 10m | 22 | 5 (2 `uses:` + Install, Build static export, Export asset integrity) |
| `ui-smoke` | 10m | 22 | 4 (2 `uses:` + Browser probe, UI smoke) |

Parser limits (documented in code): 2-space job indentation under top-level
`jobs:`; `run: |`/`>` block scalars dedented by first-line indent with the block
ending at the parent key's indent (a fixed bug found by test — env blocks after a
run were initially swallowed into the scalar); inline `run:` verbatim (trailing
comments not stripped, none exist in the landed file); tab-indented lines recorded
in `errors[]` and skipped (best-effort continue); anchors/flow mappings not evaluated.

## Simulation (`simulate`)

Builds a **fresh temp tree mimicking a CI checkout** from the working tree,
excluding `node_modules`, `out`, `.next`, `_next`, `apps/winkit/sprint` (uncommitted
lab — absent in CI by definition) and `.git`; `node_modules` is **hardlink-copied**
per file (same inode proven in tests; whole-dir symlink only as fallback — web
builds reject symlinked modules per the 57/100 lessons, the smoke job builds
nothing web so either would pass, hardlink chosen for fidelity). It then executes
the selected job's `run:` steps in order with runner-like env (`CI=true`),
`uses:` steps reported skipped (checkout *is* the copy; setup-node is the host
node), fail-fast on first failing step. Core is injectable (`simulateJob(steps,
{execFn})`) so tests run hermetically with a stub executor.

**Chrome probe step runs exactly as written in the workflow** — including in
`--no-chrome` mode. That mode exists because absolute-path probes
(`/Applications/...`, `/usr/bin/...`) cannot be PATH/env-shadowed: it sets
`CHROME_PATH`/`GOOGLE_CHROME_BIN=/nonexistent` for the probe (which still finds
the local Chrome — a documented simulation artifact) and appends the harness's
own `--chrome ''` seam to the single-line smoke step only (multi-line block
scalars are never transformed — a bug the first no-chrome run exposed and the
fix prevents).

### Real runs (this session)

| Row | Result |
|---|---|
| `simulate --job ui-smoke` (CDP level) | **PASS exit 0** — probe found `/Applications/Google Chrome.app/…` (159.0.8154.107); smoke step: **25/25 assertions PASS at CDP level** from landed `scripts/ui/` servers inside the sprint-less temp tree (hardlinked `node_modules`), `SIMULATE PASS` |
| `simulate --job ui-smoke --no-chrome` | **PASS exit 0** — probe verbatim still finds local Chrome (artifact above); smoke step forced fetch-level via `--chrome ''`: **12/12 fetch-level assertions PASS**, `browser level: fetch-level`, exit 0 |
| `verify-job` | **PASS** — permissions `contents: read` only · concurrency cancel ✓ · timeouts verify=15m/export-check=10m/ui-smoke=10m · node 22 consistent · all `uses:` SHA-pinned with version comments (local format check) · landed `scripts/check-pins.mjs` subprocess **PASS** (all lines `[pass]`) |

## Structural audits (`verify-job`)

Local checks (permissions exactly `contents: read`, concurrency cancel-in-progress,
per-job timeouts, single node-version, `uses:` format) plus the authoritative pin
check delegated to the landed `scripts/check-pins.mjs` as a subprocess on a temp
copy of the workflow (exit/output quoted in the run above; pins currently
v7.0.1/v7.2.0 aligned by the orchestrator after 135). Exit 1 iff any audit fails.

## Tests

`sprint/145-cisim.test.mjs` — **9/9 pass**: parser fixture exactness (jobs/steps/
block-scalar/env/timeout/node-version/working-directory), tab-fixture error
recording, drift detection naming a mutated step, audit reactions to violations,
stub-executor simulation core (uses skipped, order, `CI=true`, fail-stop),
no-chrome transform scoping, tree exclusions + hardlink inode equality,
CLI arg parsing. Two real bugs were caught by these tests during bring-up and
fixed in the simulator (block-scalar overrun into `env:`; repo-root resolution
not walking up far enough) plus the no-chrome transform scope fix above.

## Simulation fidelity & limits

- **What CI does differently that this cannot reproduce:** a truly fresh runner
  (no pre-existing `node_modules` — here hardlinked from the dev tree instead of
  `npm ci`; acceptable because the ui-smoke job's harness needs **zero**
  dependencies and its servers are pure-builtins — no step in this job installs
  or builds anything), preinstalled Chrome versions, Linux vs macOS Chrome
  paths (discovery probes cover both; `--no-sandbox` already passed by 125).
- **First real CI run is the only true proof.** Push-day checklist: (1) Browser
  probe step logs a Chrome version (or `SKIP-BROWSER` — either way green);
  (2) UI smoke step tail shows `browser level: cdp` with 25/25 (or fetch-level
  12/12 — both PASS by design); (3) job duration ≪ 10m timeout (locally ~15s
  wall including tree copy); (4) job runs in parallel with verify, not gated by it.
- Parser is intentionally not a YAML engine: anchors, flow mappings, multi-line
  plain scalars, and `uses:` inside block scalars are out of scope (the landed
  workflow uses none of them — same documented limits as 101/106).
- Simulation never writes to the real tree: temp trees are removed unless
  `--keep-temp`. Real workflow is md5-identical throughout (`1e137c3045a86b4531bdca78c1e7ed29`
  at round start and end). The real generator's md5 changed mid-round
  (`6239fc83…` → `44f60344…`, mtime 21:51) — that is the orchestrator's concurrent
  v4→v7 pin alignment landing in both files, not this builder: this round made
  zero writes to `sprint/101-ci.mjs` (generator edits were temp-tree-only in 135).

## Verification transcript summary

- `node --check` clean: `145-cisim.mjs`, its test, plus untouched 99/92/103/47/22 files spot-checked.
- `node --test sprint/145-cisim.test.mjs` — **9/9 pass**.
- Downstream suites re-run green this round at last touch: 135 temp verification
  (101: 6/6 with patched generator; 106 parser cross-check ok against the patched
  workflow — its hardcoded `6` expectation was already stale pre-patch at 7 steps,
  unchanged by the separate job), 99-portal 13/13, 103-journaltail 10/10,
  125-uismoke 8/8 (units), 92-journalserver 9/9, 82-statsview 7/7,
  74-journalstats 5/5, 22-journal 17/17, 59-humanline 9/9, 36-journalaudit 10/10,
  47-journal-tail 8/8, 69-journalgrep 10/10.
