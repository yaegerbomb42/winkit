# Route by expected cost within tier constraints; enforce gateway quotas and dedupe savings

Base: `winkit-source` at `fe7d0cf602356e84761b478dcd9876321491c1b8`. Head: `astra/wk-routing-engine`. No main, mirror, deployment, key or schema changes.

## Audit verdict

The original resolver labeled 52/60 prompts as intended but sent 60/60 to the active Sonnet profile. Regex collisions included memory leaks, ordinary implementation requests and high-risk changes. The automatic choice did not price expected token mix or retry risk. Measured candidates were missing cost and context-window data; capability buckets were guessed from image presence, and changing the learned primary did not update the daemon's priority. Headers are not quality evidence. There was no ordinary user verification input.

The gateway could send another request on an exhausted lane, ignored HTTP-date Retry-After and 402 failover, and echoed raw upstream errors. The savings UI claimed a fixed frontier baseline while the live path used the active profile. Duplicate IDs within a batch bypassed the seen set; the session added savings even on rejection. Eviction lost IDs. Cached input was included twice in snapshots, and an unknown served price could be counted as a full saving.

## Policy and scope of optimality

- Extract scope, intent, risk, context, ambiguity and failure signals. Keep explicit overrides, pools, applicable tier pins, presets and configured strategies. Automatic selection prioritizes readiness, window fit and tier capability floors (90/75/45/30 for pro/standard/grunt/compactor). Among adequate peers, minimize estimated USD per success; a known free lane wins there. When none meets the floor, prefer capability and report it.
- Cost per attempt is `(input × inputRate + output × outputRate)/1e6`. For independent identical tries with success probability p, geometric expected spend is `cost/p`. Sorting enumerates the eligible set and picks its minimum under this objective. This is not a global optimum for heterogeneous retries, latency or quality. Cold p is a stated capability/confidence prior, not measured reliability. Unknown cost ranks last among otherwise equivalent candidates.
- Provider settings allow a user to rate the latest completed attributed response once. Learned policy is shadow-only by default. Opt-in uses mature comparable buckets (10+), conservative Beta mean minus one standard deviation, reliability floor, cost per success and latency tie-break. Preserve deterministic choice if no reliable candidate exists. Gateway completion and latency are request-local, not inferred from HTTP 200 alone.
- A failed test command contributes one strike, or two at low confidence. Two strikes or watchdog drift lift the next related run's floor with a visible reason. Reversals require stronger evidence; maximum two lifts per task. Unrelated/expired tasks reset. No automatic replay of side effects. Transport outages are not evidence of poor task quality.
- Live savings compare identical tokens on the served lane and the active model at run start, not a claim about avoided invoices. Freeze the price estimates, preserve negative savings, exclude unknown comparisons and count local/free API fees as zero (not hardware). Legacy unsnapped projections use Opus 4.1. One recorder reserves ID on acceptance, commits the visible 500 rows and retained ID set together, and gates session increments. Web Locks serialize cooperating tabs when supported.

## Offline replay

`node --import ./tests/register-ts-loader.mjs --test tests/routing-engine.test.mjs` runs without keys. `tests/routing-workload.mjs` has 15 labeled tasks per tier. `tests/routing-baseline.json` is the output of `replay(resolveBrainRoute)` using the unmodified base router, same settings and fixture order. Repeat on the base with just the workload file copied over.

| Policy | Estimated USD, 60 tasks | Exact tier | Capacity proxy met | Mean simulated latency |
| --- | ---: | ---: | ---: | ---: |
| All Opus 4.1 | 8.49285 | 15/60 | 60/60 | 21,263 ms |
| Base router | 1.69857 | 52/60 | 45/60 | 13,031 ms |
| New automatic | 4.25898 | 60/60 | 60/60 | 20,121 ms |

The new policy routed 30 local / 15 Sonnet / 15 Opus. It costs 49.85% less than all-pro but **2.51× the old estimate**, trading cost and latency for coverage of high-risk tasks. This is an in-sample policy regression, not an unbiased quality evaluation. Labels and selections are measured; no model responses, real bills or provider latencies were measured. One attempt per task, synthetic token counts, existing list-price estimates. Capacity proxy assumes Opus meets all requirements, Sonnet up through standard, local Qwen through grunt. Latency = header + output tokens / throughput, using 900/500/100 ms and 40/65/30 tokens/s respectively. Do not infer actual task success or savings on other workloads.

## Gateway simulation and catalog

- Real gateway with mocked fetch: 100 sequential requests during a 429 storm → 1 rejected dispatch, 100 healthy responses; 10 requests during 402 → 1 rejected dispatch, 10 healthy responses. Without a fallback, 10 requests → 1 upstream dispatch, 10 safe errors. No injected provider-body marker in responses or attempt records. Redirects are not followed. Two dead IDs → two rejections total over five requests, five healthy responses. Clock tests cover rolling minute, UTC day, failed-call counting, HTTP-date and a single half-open probe.
- [OpenRouter free router](https://openrouter.ai/collections/free-models) added as an option; [published limits](https://openrouter.ai/docs/api_reference/limits) 20 RPM, 50 RPD for lower-credit accounts, 1,000 RPD at the higher tier. Conservatively share the lower limit across free variants. `WINKIT_PROVIDER_LIMITS` accepts a JSON object keyed by host (including port if present), values with positive integer `rpm` and `rpd`; `openrouter.ai:free` overrides the free bucket. Other plans are not assumed free. [Groq limits](https://console.groq.com/docs/rate-limits) depend on organization/model; configure actual plan caps rather than claiming a universal allowance.
- [Cerebras deprecations](https://inference-docs.cerebras.ai/support/deprecation): replace `llama-3.3-70b` and `qwen-3-32b` suggestions with `gpt-oss-120b`. No silent migration of saved pins. Validate catalog IDs, model uniqueness, defaults and HTTPS. Explicit rejection diagnostics quarantine the affected model for 24 hours. This does not prove every model is live or detect silent provider-side aliases.
- Ledger: 100 identical batch records → one row; 100 concurrent same-ID commits → one accepted; replay after 500 unrelated rows rejected. Tests also cover unknown price, cache semantics, escalation, pins, learned priority and threshold.

## Gates and residual risks

`npm test`: 1,364 total, 1,363 passed, zero failed, one Docker Compose test skipped (Docker absent). Initial base run: 1,357 total, 1,352 passed, three missing-Pillow failures and two skips. Installed Pillow in the sandbox user site only. Next typegen, TypeScript, production build and lint exit 0. Two existing ActivityLog dependency warnings and 30 Turbopack warnings. Minimal install-banner hydration fix to clear pre-existing lint errors. Forbidden-domain scan: 0.

No paid keys, live provider probes or deployment. Quotas are process-memory estimates, not shared across daemons; unbudgeted circuits are workspace/profile scoped. UTC reset and actual plan clocks may differ. Concurrent requests already admitted can still fail. No TPM/TPD enforcement. Costs use approximate family rates. Budget downgrade is not an invoice cap. Ratings are local and sparse. Browser ID tombstones grow until clear; storage failure falls back to memory, unsupported Web Locks weaken cross-tab guarantees, and clearing data resets the guarantee. Identified turns only; no distributed exactly-once billing claim. Native Anthropic successful streams remain pass-through. No changes to workspace, rollback, HITL, compute limits, journal replay, run reservation, secret proxy or pairing protocols.

## Integration notes (coordinator, 2026-12-18)
3-way unioned onto daemon+context merges (gateway loop: provider reserve/
quota + context dispatch verification + owner attribution). Auditor fixes:
Retry-After capped 8h/floored at backoff; savings reload no longer wipes
in-memory ledger rows on transient corrupt read. Banner hunk dropped.
Headline honesty: new policy costs ~2.51x the old broken router on the
in-sample fixture, 49.85% under all-Opus; not a production savings proof.
