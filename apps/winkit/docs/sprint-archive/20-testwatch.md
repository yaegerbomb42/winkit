# TESTWATCH — Builder-20 Report

- **Deliverable:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/20-testwatch.mjs` (pure Node builtins, no deps; `node --check` ✅)
- **This report:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/20-testwatch.md`
- **Scope honoured:** nothing outside `sprint/20-*` was edited by Builder-20. (Working tree also shows
  another builder's `scripts/supervisor.mjs` + `package.json` `supervise` scripts — not mine, untouched.)
  Temp fixtures were created under `/tmp/`, used for verification, and **deleted** (verified below).

## How it was built (incremental, as instructed)

1. **v0 minimal (run + read back first):** single-run, one child per file, TAP-summary counts,
   slowest-first table. Verified live:
   ```
   $ node sprint/20-testwatch.mjs --files tests/tool-risk.test.mjs
   file                                    tests pass fail skip     ms  verdict
   tests/tool-risk.test.mjs                    12   12    0    0    104  PASS
   TOTAL files=1 tests=12 pass=12 fail=0 skip=0
   EXIT:0
   ```
   Read back, then expanded to v1.0.0 (below), fixing v0's crude glob/`URL.pathname` root handling
   (now `fileURLToPath`, segment-wise `*`/`**` glob walk in pure builtins).

## Design (v1.0.0, 367 lines)

- **Wraps the real suite:** loader is discovered from `package.json` `scripts.test`
  (`node --import ./tests/register-ts-loader.mjs --test tests/*.test.mjs`, `package.json:12`),
  not hard-coded; default `--files` is that same `tests/*.test.mjs` glob.
- **One child per file:** `node [--import <loader>] --test --test-reporter=tap <file>`, cwd = app root,
  so a crashing file (e.g. the QA-07 `ERR_MODULE_NOT_FOUND` incident) cannot hide other files' results.
- **TAP parsing:** authoritative `# tests/pass/fail/skipped` summary + top-level `ok/not ok` names
  (for per-test flake detection; indented subtests don't affect counts).
- **Classification** (per run, unioned per file in JSON):
  `ASSERT` (AssertionError/`actual:`/`expected:`) · `MODULE_NOT_FOUND` (`ERR_MODULE_NOT_FOUND` /
  "Cannot find module" / listed file missing) · `ENV_BLOCKED` (skips whose reason/output match
  `TEST_DATABASE_URL`/`DATABASE_URL`/`set <VAR> to run…` — the known skip at
  `tests/persistence-live.test.mjs:20,23` from QA-07) · `TIMEOUT` (SIGKILL at `--timeout-ms`) ·
  `CRASH` (non-zero exit, no TAP summary) · `UNKNOWN` (fail>0 without assert markers).
- **Verdicts:** `PASS` · `FAIL` (hard) · `FLAKY` · `ENV_BLOCKED` (skip-only file). **Exit code:
  1 iff any hard FAIL; FLAKY/SLOW/ENV_BLOCKED = 0 (warn)** — documented in `--help` and the file header.
  Rationale: flake is a signal for humans/dashboards; failing builds on flaky files trains people to
  ignore red. Use `--runs 1` for a strict gate.
- **Flakes:** with `--runs N>1`, per-file verdict FLAKY if any run hard-fails and any run passes;
  per-test names that flip pass↔fail are listed as `FLAKY-TEST` and in JSON `flakyTests`.
  Table counts are from the **last** run; every run's data is in JSON `results[].runs[]`.
- **Safety:** default `--jobs 2` concurrent files (flagless cap 4; only an explicit `--jobs` may exceed);
  child stdout/stderr are stream-drained into a ring capped at **200 stored lines/stream/run**;
  `--timeout-ms` default 120000 (0 = none); `--slow-ms` default 5000 flags `SLOW` (warn only).

```text
$ node sprint/20-testwatch.mjs --help   (abridged)
TESTWATCH 1.0.0 — per-file test watchtower (pure Node builtins)
Usage: node sprint/20-testwatch.mjs [options]
  --files <spec>        Comma list and/or globs (*, **) … relative or absolute. Default: tests/*.test.mjs
  --runs <N>            Repeat each file N times for flake detection. Default: 1.
  --timeout-ms <N>      Per-file-per-run timeout; child is SIGKILLed. Default: 120000.
  --slow-ms <N>         Flag files slower than N ms as SLOW. Default: 5000.
  --jobs <N>            Max files concurrently. Default: 2 (flagless cap: 4).
  --json-out <path>     Write structured JSON results.
Exit: 0 no hard FAIL · 1 hard FAIL present · 2 usage error
```

## Verification (1) — 3-file subset, `--runs 1` (real output)

Picked fast pure-logic files: `tests/tool-risk.test.mjs`, `tests/time-travel.test.mjs`, `tests/workspace-readout.test.mjs`.

```text
$ node --check sprint/20-testwatch.mjs && echo CHECK_OK
CHECK_OK
$ node sprint/20-testwatch.mjs --files tests/tool-risk.test.mjs,tests/time-travel.test.mjs,tests/workspace-readout.test.mjs --runs 1 --json-out /private/tmp/qa20-subset.json
TESTWATCH 1.0.0 — 3 file(s), runs=1, jobs=2, timeout=120000ms, slow>5000ms, loader=./tests/register-ts-loader.mjs
file                             tests  pass fail skip       ms  verdict (class/flags)
tests/time-travel.test.mjs           8     8    0    0      160  PASS
tests/workspace-readout.test.mjs     8     8    0    0      153  PASS
tests/tool-risk.test.mjs            12    12    0    0      113  PASS
TOTAL files=3 tests=28 pass=28 fail=0 skip=0 flakyFiles=0 envBlockedFiles=0 hardFailFiles=0 wall=267ms
testwatch: wrote /private/tmp/qa20-subset.json
EXIT:0
```

JSON totals confirmed by re-reading the file: `files=3 tests=28 pass=28 fail=0 skipped=0`, first
result `tests/time-travel.test.mjs` (slowest-first ✔), `runs[0].tail` = 64 lines (TAP retained). ✔

## Verification (2) — /tmp fixture: pass + assert-fail + env-skip (real output, fixture deleted after)

Fixture created at `/tmp/testwatch-fixture.test.mjs` (outside `tests/`): one passing test, one
deliberate `assert.equal(2+2, 5)` failure, one `{ skip: "set TEST_DATABASE_URL to run the database parity suite" }`
test named `live Postgres persistence` (mirroring the real known skip). Run via absolute `--files`:

```text
$ node sprint/20-testwatch.mjs --files /tmp/testwatch-fixture.test.mjs --runs 1 --json-out /private/tmp/qa20-fixture.json
TESTWATCH 1.0.0 — 1 file(s), runs=1, jobs=2, timeout=120000ms, slow>5000ms, loader=./tests/register-ts-loader.mjs
file                            tests  pass fail skip       ms  verdict (class/flags)
/tmp/testwatch-fixture.test.mjs     3     1    1    1      102  FAIL [ENV_BLOCKED,ASSERT]
TOTAL files=1 tests=3 pass=1 fail=1 skip=1 flakyFiles=0 envBlockedFiles=0 hardFailFiles=1 wall=102ms
EXIT:1
```

Classification proven in JSON: `verdict=FAIL, classifications=[ENV_BLOCKED, ASSERT], envBlocked=true,
tests=3 pass=1 fail=1 skipped=1` — counts exact, assert detected as ASSERT, the skip detected as
ENV_BLOCKED, hard exit 1 because of the assert (env-skip alone would exit 0). ✔

## Bonus proofs (beyond the required two)

```text
--- deterministic flake (--runs 2, counter-file fixture: passes only on odd executions) ---
/tmp/testwatch-flaky.test.mjs     1     0    1    0      196  FLAKY [ASSERT]
                              FLAKY-TEST fixture: passes on odd executions only (deterministic flake)
TOTAL files=1 … flakyFiles=1 hardFailFiles=0 wall=197ms
testwatch: 1 FLAKY file(s) — warning only, exit code unaffected (see --help)
EXIT:0

--- timeout (5s-sleep fixture, --timeout-ms 300) ---
/tmp/testwatch-slow.test.mjs     0     0    0    0      309  FAIL [TIMEOUT]
EXIT:1

--- missing file ---
tests/does-not-exist.test.mjs     0     0    0    0        0  FAIL [MODULE_NOT_FOUND]
EXIT:1

--- slow flag (tool-risk, --slow-ms 1) ---
tests/tool-risk.test.mjs    12    12    0    0      101  PASS SLOW
EXIT:0
```

Cleanup verified: `rm /tmp/testwatch-*.test.mjs /tmp/testwatch-flaky-count.txt` → `ls /tmp/testwatch-*` → No such file.

## How CI would use it

```yaml
# Fast PR gate — subset, strict (any hard fail = red):
- run: node sprint/20-testwatch.mjs --files tests/tool-risk.test.mjs,tests/time-travel.test.mjs --runs 1

# Full gate — whole suite, isolated per file, machine-readable evidence kept as artifact:
- run: node sprint/20-testwatch.mjs --runs 1 --timeout-ms 180000 --json-out testwatch.json
- if: always()
  uses: actions/upload-artifact@v4
  with: { name: testwatch, path: testwatch.json }

# Nightly flake hunt — repeat twice; FLAKY files are flagged in the log + JSON
# (flakyTests[]) without reddening the job:
- run: node sprint/20-testwatch.mjs --runs 2 --jobs 4 --slow-ms 10000 --json-out testwatch-nightly.json
```

Exit-code contract for CI: `0` green (incl. flaky/env-blocked warnings), `1` hard failure,
`2` misconfiguration (no files matched / bad flags) — so a typo'd `--files` pattern fails loudly
instead of vacuously passing.

## Limitations (honest)

- Not run against the **full** suite in this session (subset + fixtures only, per assignment).
  Full-suite runs spawn daemon-binding test files as separate children (2 concurrent by default);
  those tests use temp `WINKIT_HOME`/random ports (`tests/helpers.mjs`), but a cautious first full
  run should use `--jobs 1` and compare against `npm test` (754 pass / 1 skip baseline from QA-07).
- Classification is heuristic regex over TAP+stderr: a test-code `TypeError` (non-assert) with TAP
  counts classifies as `UNKNOWN`, by design; `CRASH` is reserved for no-TAP/non-zero-exit.
- Glob supports `*`/`?` per path segment and `**` segments (pure builtins); brace expansion
  (`{a,b}.test.mjs`) is not supported — use comma lists.
- Table counts with `--runs >1` are last-run counts (totals line likewise); use JSON for per-run truth.
- `RESULTS` JSON `envBlockedFiles` counts files whose *overall* verdict is ENV_BLOCKED; a FAIL file
  that also contains an env-skip (fixture above) shows `envBlocked: true` per-file instead.
