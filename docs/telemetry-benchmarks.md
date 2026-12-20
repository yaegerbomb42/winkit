# Telemetry benchmarks — tokens per task success, honestly

Winkit's token-efficiency pillar needs a number that survives audit:
**tokens per verified success** = all measured token spend (failures
included) ÷ verified successes. Anything softer — tokens per attempt,
success-only spend, unknown-as-zero — flatters the product and is not
reported as a claim here.

## Run it

```bash
node evals/telemetry/run.mjs            # famous-job corpus scorecard
make benchmark                          # same, via Makefile
node evals/telemetry/run.mjs --input runs.json \
  --target-success 0.8 --target-tokens-per-success 50000
```

Exit codes: `0` PASS, `1` FAIL (a supplied target was missed),
`2` UNCERTAIN. UNCERTAIN is the expected state until the blockers it
names are cleared; it is never rounded up.

## Current state (2026-12-20, measured by the command above)

- Famous-job corpus: **10/10 kinds attempted** as local fixtures
  (tests-evals lane, 2026-12-20), all passing their deterministic
  recipe checks; **0 pending**. These are fixture repos, not yet
  real GitHub repos on a paired machine.
- **Token coverage 0%**: no usage was recorded for the fixtures, so
  tokens/verified success is `—`, not a number. There is today **no
  measured token-efficiency claim** for Winkit. The success-rate 95%
  CI on n=10 is 0.72–1.0, which is the honest width of that evidence.
- `evals/telemetry/sample-runs.json` is a labelled synthetic fixture
  for exercising the CLI. Never quote it as a result.

## What counts

- **Verified success only.** A run marked `unverified` is an attempt,
  not a completion; its tokens count as wasted share.
- **Unknown ≠ 0.** A run whose provider reported no usage has
  `tokens=null`. Any unknown-token run, pending corpus kind, fewer
  than `--min-attempts` (default 5) attempts, or missing targets keeps
  the verdict UNCERTAIN. The measured-subset figure is printed only
  with a "not a claim" label.
- **Cache semantics differ by provider** and are the classic
  double-count/under-count bug: Anthropic `cache_read/creation` sit
  outside `input_tokens` (added, matching daemon journal accounting in
  `server/winkit/daemon/runs/journal.mjs`); OpenAI/Gemini cached
  tokens are a subset of the prompt count (not added). A reported
  total above in+out (reasoning/thought tokens) is never undercounted;
  negative/absurd (>100M) counts never enter accounting.

## Feeding it real runs

Input is a JSON array (or `{runs:[...]}`) of recorded runs, each with
`success`/`status`, `verified`/`verification`, and any of `usages`
(raw provider usage objects), `usage`, `tokens:{prompt,completion,
total,calls}` (browser run export), `accounting:{tokensUsed}` (daemon
journal meta), or `totalTokens`. Sources that exist today: browser
runs saved in local storage / replay payloads (tokens now actually
recorded — see below), daemon journal meta, famous-job
`evals/repositories/results.json` once paired-machine runs record
usage. Collect ≥5 attempts per task kind before quoting a rate;
report the Wilson CI the tool prints alongside any rate.

## HUD accuracy

The trajectory HUD (`index.html`) previously never recorded usage:
`recordUsage` existed but had no callers, so tokens/burn/calls always
showed "provider has not reported usage yet" even when the provider
had. Fixed in this lane: usage is charged exactly once per model call
(success and empty-answer paths; empty answers still spend tokens),
with the same cache/absurd-count semantics as the benchmark, and no
burn rate is displayed before 30s elapsed (the average is then noise
from the first call landing). `hudAccuracy()` in
`evals/telemetry/benchmark.mjs` checks a displayed HUD total against
ground-truth usage/journal accounting and flags dropped usage,
under/over-count, and premature/mismatched burn.
`tests/e2e/telemetry-benchmark.test.mjs` extracts the HUD functions
from `index.html` and asserts they agree with the benchmark accounting,
so the two cannot silently drift apart.

## To turn UNCERTAIN into a claim

1. Paired-machine famous-job runs against real GitHub repos, with usage
   recorded per run (daemon journal accounting or provider usage).
2. ≥5 attempts per kind; targets set before looking at results
   (suggested starting gate: verified success ≥0.6 — the famous-job
   kill criterion in `docs/famous-job-demo.md` — and a
   tokens/verified-success ceiling chosen per task kind).
3. Re-run the CLI; PASS requires full token coverage, no pending
   kinds, and both targets met.
