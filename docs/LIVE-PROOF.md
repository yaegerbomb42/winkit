# Live proof and scorecards

One harness for the question "did Winkit actually do the thing, and can I
prove it later?" It submits a real task to a real daemon, follows it under a
hard deadline, verifies the replay, optionally drives a computer session, and
reconciles crash debris and provider quota headers. Two scorecards cover the
stranger path and the weekly strategy review.

The rule everywhere: **a missing signal is never a pass**.

| Verdict | Meaning | Exit code |
|---|---|---|
| `PASS` | Positive evidence for every required check | `0` |
| `FAIL` | The system was exercised and behaved incorrectly | `1` |
| `UNCERTAIN` | Evidence is missing, contradictory or inconclusive | `2` |
| `SKIP` | The check does not apply (never counted as a pass) | — |

`UNCERTAIN` exits nonzero on purpose: "could not tell" must not look green in
CI. A plan (`--dry-run`) is always `UNCERTAIN` because it proves nothing.

Running it with a real provider key for the first time? Follow the
owner checklist in [REAL-KEY-PROOF.md](REAL-KEY-PROOF.md) — picker-only
key entry, one key per provider, `--tiny-proof` + `--resume-check` in one
command, evidence recorded with the numbers.

## Quick start

Local daemon (`make winkit-local` starts it on `:7777` if needed):

```bash
make proof
# same as: node ops/scripts/proof.mjs run --target local
```

VPS (operator token lives on the VPS; never commit it):

```bash
export WINKIT_TOKEN=...   # or --token-file ~/.winkit-vps-token
make proof ARGS="--target vps --out /tmp/winkit-proof"
```

With a computer session and a local usage ledger:

```bash
make proof ARGS="--computer --ledger /tmp/winkit-ledger.json"
```

The local target reads `~/.winkit/token` (or `$WINKIT_HOME/token`) by default;
`--url http://host:port` overrides the address. `--target vps` derives the URL
from `ops/services.json`.

## Commands

| Command | Purpose |
|---|---|
| `proof run` | Real task -> terminal state under the deadline -> replay verified -> optional computer session -> quota reconciliation |
| `proof recover` | Reconcile interrupted queue/run debris against journals (`--input FILE` or a live daemon) |
| `proof quota` | Reconcile provider rate-limit headers against a local ledger (`--headers FILE --ledger FILE`) |
| `stranger` | Headless stranger test + scorecard (`wiring` vs `live` verdicts) |
| `scorecard` | Weekly strategist scorecard from a metrics JSON file |

Every command takes `--json`; the harness commands take `--out DIR` (artifact
directory) and the scorecards take `--out FILE`.

## The 10-minute run

`proof run` uses a hard 10-minute deadline (`--deadline-min` to change it,
`--poll-ms` for the poll interval). Checks, in order:

1. **health** - `GET /health` returns `{ok:true}`; unreachable is `UNCERTAIN`
   (start the daemon or point at the VPS), never a silent pass.
2. **auth** - a token is present and accepted. No token is `UNCERTAIN`; a
   rejected token is `FAIL`.
3. **real-task** - `POST /runs` with a prompt containing a random proof token
   (`PROOF <token> 111`, the answer to 37*3), then poll `/runs/:id/status`
   until terminal. `completed`/`done` passes; `error`/`failed` fails;
   `stopped`/`uncertain`/`unknown-outcome` is `UNCERTAIN`. On deadline the
   run is stopped (unless `--keep-running`) and the check is `FAIL`.
4. **replay** - `GET /runs/:id/replay`: integrity must be explicitly ok
   (absent integrity is `UNCERTAIN`, never assumed), steps must exist, and
   the proof token plus the answer must appear in an assistant/result step
   — the prompt echo contains both, so matching anywhere would pass a run
   that never replied. A missing replay endpoint is `UNCERTAIN`, a bad hash
   chain is `UNCERTAIN`, and evidence that does not match this run is `FAIL`.
   A custom `--task` drops the fixed answer unless `--expect TEXT` pins one.
5. **token-budget** - provider-reported input/output/cache split from the
   replay summary (input is cache-inclusive). `--max-input-tokens 1000`
   grades the tiny-proof target: over budget is `FAIL` with the real
   numbers, a missing split (legacy run, provider reported no usage) is
   `UNCERTAIN`, and with no budget/`--require-tokens` it records the
   measured split as `SKIP`. Synthetic estimates never count here.
   `--tiny-proof` is the named <1k gate: it requires the split and caps
   input at 1000 (an explicit tighter budget wins; a looser one cannot
   widen the preset), so a tiny-proof `PASS` actually proves the target.
6. **resume-exactly-once** - only with `--resume-check`: POST resume on the
   completed proof run must refuse (`409`) and the journal must not grow or
   re-execute the answer. A `200` is a resurrection (`FAIL`, and the harness
   stops the spawned run); a missing route or missing replay is
   `UNCERTAIN`. This proves the terminal boundary only, not paused resume.
   Without the flag it is `SKIP` with the reason named, so a default `PASS`
   never silently claims exactly-once.
7. **famous-job** - `--famous-job-evidence FILE` grades recorded evidence of
   the GitHub-link job (`repoUrl`, `servedStatus`, `headingBefore`,
   `headingAfter`, `diffLines`, `generatedAt`): served `200`, changed
   heading, exactly a 1-line diff, evidence at most 7 days old. Missing or
   stale fields are `UNCERTAIN`, wrong values `FAIL`. Without evidence it is
   `SKIP` with the reason named; the harness never fabricates this leg.
8. **computer-session** - only with `--computer`: create a session, wait for
   `running`, take a snapshot, delete it. No VM/capacity is `UNCERTAIN`; a
   mounted-but-broken computer API is `FAIL`.
9. **quota-headers** - reconcile rate-limit headers seen during the run with
   `--ledger`; no headers is `SKIP` (or `UNCERTAIN` with `--require-quota`).
10. **deadline** - total elapsed vs budget; over budget is `FAIL`.

The default prompt is arithmetic on purpose: it has an objectively checkable
answer, so a run that "succeeded" without doing the work fails replay
verification. `--task` supplies a different prompt (the proof token is still
appended), `--model` and `--provider '<json>'` are passed through to the run
body.

## Fault isolation

Each check runs inside its own try/catch: a throwing check fails alone and
every later check still runs. Checks with a failed prerequisite return
`SKIP` with the blocking check named (`blocked by health`, `blocked by auth`)
instead of pretending to test. After the deadline, checks that never ran are
`UNCERTAIN` with `reason: "deadline-exceeded"` - never `PASS`.

## Crash recovery reconciliation

```bash
# from exported daemon state
node ops/scripts/proof.mjs recover --input runs.json --stale-min 30
# read-only against a daemon (fetches /runs + replay integrity)
node ops/scripts/proof.mjs recover --target vps
```

Input is `{ now?, staleMs?, items: [{ id, runId?, queueStatus?, attempts?,
repeatSafe?, keyed?, phase?, journal?: { status?, heartbeatAt?, integrity? } }] }`
(an array is accepted as `items`). Per item:

| Evidence | Action | Verdict |
|---|---|---|
| Journal is terminal | Follow the journal (queue is corrected) | `PASS` |
| Queue is terminal, no journal | Keep it; do not retry | `PASS` |
| Queue terminal but journal active | Review the contradiction | `UNCERTAIN` |
| Run still active with a fresh heartbeat | Leave it alone | `PASS` |
| Run active but heartbeat is stale | Review (possible crash) | `UNCERTAIN` |
| Journal hash chain unverified | Review; never trust it | `UNCERTAIN` |
| Claimed before reservation | Requeue, or fail at the attempt cap | `PASS` |
| Reserved delivery (`keyed`) | Pause for reconciliation | `UNCERTAIN` |
| Repeat-safe interruption | Requeue | `PASS` |
| Effect-may-have-landed interruption | Pause for review | `UNCERTAIN` |

It never requeues a live run, never retries a keyed or non-repeat-safe
interruption, and never treats a corrupt journal as evidence. Malformed input
or duplicate ids is `FAIL`. The overall verdict grades the reconciliation,
not the runs: per-item outcomes stay separate.

## Quota and header reconciliation

```bash
node ops/scripts/proof.mjs quota --headers headers.json --ledger ledger.json
```

Supported header families (case-insensitive):

- Anthropic: `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}`
- OpenAI-style: `x-ratelimit-{limit,remaining,reset}-{requests,tokens,...}`
- Generic: `ratelimit-{limit,remaining,reset}`
- `retry-after` (seconds or HTTP duration)

Reset values may be epoch ms, epoch seconds, an ISO timestamp, or a relative
duration (`30s`, `6m0s`). Ledger shape:

```json
{ "requests": { "limit": 1000, "used": 120, "resetAtMs": 1760000000000 },
  "tokens":   { "limit": 100000, "used": 42000 } }
```

A flat `{ "limit": 100, "used": 10 }` is read as the requests dimension.
Per dimension: header and ledger agreeing within `max(abs 1, 2% of limit)` is
`match`; beyond tolerance is `drift` (`FAIL`); different reset windows is
`window-mismatch` (`UNCERTAIN`, because the numbers are not comparable);
missing numbers is `unknown` (`UNCERTAIN`).

## Stranger scorecard

```bash
make stranger                      # runs the headless stranger test
make stranger ARGS="--from-json result.json --json"
```

The headless test uses a real daemon, pairing, run, library and replay, but
stubs the Ollama server and the agent CLI. The scorecard therefore reports two
verdicts:

- **wiring** - `PASS`/`FAIL`/`UNCERTAIN` for what the test actually exercised.
- **live** - the real-stranger claim; `UNCERTAIN` whenever anything was
  stubbed or listed as unverified (model quality, Docker VM boot, real
  browser landing).

It also evaluates the P0 gate (`server/winkit/shared/p0-gate.mjs`) from the
measured step timings. Landing and VM-size are not measured by this test, so
the gate stays honestly unmet instead of being inferred.

## Weekly strategist scorecard

```bash
node ops/scripts/weekly-scorecard.mjs --template > metrics.json   # shape
node ops/scripts/weekly-scorecard.mjs --input metrics.json --out docs/scorecards/2026-W51.md
```

Input is `{ week?, metrics?, previous?, targets? }` (or a flat metric map).
Metrics are the Astra scorecard set in
`server/winkit/daemon/runs/intelligence/strategy-core.mjs`; `previous` adds
week-over-week deltas, `targets` adds direction-aware target checks.

- `PASS` - every metric measured, none worsening, no target missed
- `FAIL` - a measured metric moved the wrong way or missed its target
- `UNCERTAIN` - any metric is missing (missing is never zero)

The generated card lists the three highest-priority decisions (worsening,
then target-missed, then missing). Run it weekly; commit the markdown only if
it is meant to be the week's record.

## Artifacts

`--out` writes a timestamped JSON + Markdown pair. The JSON keeps: target,
deadline, verdict, proof token, prompt, run id/status, per-check verdicts with
timings/details/evidence, and any quota or recovery report. Tokens are never
written to artifacts or logs - pass them via `--token`, `--token-file` or
`WINKIT_TOKEN`.

## Tests

The harness rules are covered by fixtures (no daemon, no network, fake clock):

```bash
node --test tests/e2e/proof-harness.test.mjs \
            tests/e2e/proof-recovery.test.mjs \
            tests/e2e/proof-scorecard.test.mjs
```

## Limits

- Not a model-quality benchmark: the default task checks execution and
  journaling, not answer quality.
- `--computer` proves session lifecycle and snapshot, not a full GUI workflow.
- The stranger test proves wiring, not the live stranger experience.
- VPS proofs need a token; the repo never stores one.
