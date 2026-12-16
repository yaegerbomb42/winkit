# WINKIT journal analytics — snapshot

- Tool: `sprint/74-journalstats.mjs` (imports `parseJournal`/`summarize` from `sprint/22-journal.mjs`; journals streamed in bounded batches)
- Runs dir at generation time: `/Users/yaeger/.winkit/runs`
- Generated: 2026-12-16T03:12:30.981Z
- Contents: names and counts only — no message text, tool inputs, or meta prompts are included.

## Fleet summary

| Metric | Value |
|---|---|
| Runs | 24 |
| Frames | 325 |
| Malformed lines | 0 |
| Parser warnings | 0 |
| Duration (sum of runs) | 12m 21s |
| Duration mean / median | 31s / 2s |
| Fleet wall-clock span | 30h 18m |
| Tool calls (total) | 36 |
| Tool calls per run (mean / median) | 1.5 / 0 |
| Busiest tool | Bash ×14 |
| Tool results / errors | 35 / 7 |
| Error rate (weighted) | 20.0% |
| Error rate median per run | 0.0% |
| api_retry total | 30 |
| Most-retried error | authentication_failed (401) ×20 |
| Checkpoints | 24 |
| Checkpoint files / +ins / −del | 3 / +767 / −0 |
| Total cost (`total_cost_usd`) | $2.39 (over 21 of 24 runs) |

## Per-workspace rollup

| Workspace | Runs | Frames | Tool calls | Tool errors | Checkpoints | Duration (sum) | Cost |
|---|---|---|---|---|---|---|---|
| default | 24 | 325 | 36 | 7 | 24 | 12m 21s | $2.39 |

## Per-run analytics (by duration desc)

| Run | Ws | Duration | Frames | Tools | Results | Errors | Err% | Retry | Ckpts | Files+/− | Cost | Idle | Models |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `bb230df1-387…` | default | 3m 04s | 18 | 0 | 0 | 0 | — | 10 | 1 | 0/+0/−0 | $0.00 | 2m 55s | deepseek-ai/DeepSeek-V3 |
| `e3c928f6-11a…` | default | 3m 00s | 18 | 0 | 0 | 0 | — | 10 | 1 | 0/+0/−0 | $0.00 | 2m 52s | deepseek-ai/DeepSeek-V3 |
| `c09cfa62-eb0…` | default | 2m 59s | 17 | 0 | 0 | 0 | — | 10 | 1 | 0/+0/−0 | $0.00 | 2m 50s | claude-sonnet-4-5 |
| `efd85443-b99…` | default | 1m 16s | 70 | 18 | 17 | 6 | 35.3% | 0 | 1 | 1/+331/−0 | — | 36s | claude-sonnet-4-5 |
| `036baf73-421…` | default | 49s | 20 | 5 | 5 | 0 | 0.0% | 0 | 1 | 1/+1/−0 | $0.28 | 47s | claude-sonnet-4-5 |
| `acc0f378-a14…` | default | 18s | 30 | 5 | 5 | 0 | 0.0% | 0 | 1 | 1/+435/−0 | $0.86 | 5s | mercury-3 |
| `e465d61b-2ba…` | default | 15s | 15 | 4 | 4 | 1 | 25.0% | 0 | 1 | 0/+0/−0 | $0.30 | 14s | deepseek-ai/DeepSeek-V3 |
| `54f949f0-102…` | default | 14s | 15 | 4 | 4 | 0 | 0.0% | 0 | 1 | 0/+0/−0 | $0.30 | 13s | deepseek-ai/DeepSeek-V3 |
| `0b7dfda9-a0f…` | default | 9s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.14 | 8s | deepseek-ai/DeepSeek-V3 |
| `0189044d-1e0…` | default | 4s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.14 | 0s | deepseek-ai/DeepSeek-V3 |
| `a2a1c76b-936…` | default | 4s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.14 | 0s | deepseek-ai/DeepSeek-V3 |
| `db78c392-aa1…` | default | 2s | 11 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.11 | 0s | mercury-3 |
| `47743127-e1f…` | default | 2s | 11 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.10 | 0s | mercury-3 |
| `30e641fb-1bb…` | default | 2s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `f8b6d4d9-683…` | default | 1s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `f1ddbc62-065…` | default | 1s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `051dba7f-db2…` | default | 1s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `0597472b-48e…` | default | 1s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `e7b2b720-375…` | default | 1s | 7 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | claude-sonnet-4-5 |
| `0ea1fc52-daf…` | default | 0s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | gemini-2.5-pro |
| `e144ddab-8cc…` | default | 0s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | mock-1 |
| `45d5804e-0c8…` | default | 0s | 8 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | $0.00 | 0s | mock-1 |
| `f5cf4981-388…` | default | 0s | 5 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | — | 0s |  |
| `e7fb7b31-734…` | default | 0s | 5 | 0 | 0 | 0 | — | 0 | 1 | 0/+0/−0 | — | 0s |  |

## Tool leaderboard

| Tool | Calls |
|---|---|
| Bash | 14 |
| Edit | 5 |
| Write | 4 |
| mcp__computer__computer_observe | 4 |
| mcp__playwright__browser_navigate | 2 |
| mcp__winkit-contexts__list_contexts | 2 |
| mcp__winkit-library__search_library | 2 |
| ToolSearch | 1 |
| mcp__playwright__browser_snapshot | 1 |
| mcp__winkit-plugins__plugin_list_active | 1 |

## Error breakdown

### api_retry by error kind/status

| Error kind | Status | Count |
|---|---|---|
| authentication_failed | 401 | 20 |
| server_error | 502 | 10 |

### Tool errors

- Tool results: 35 · tool errors: 7 · weighted error rate: 20.0%.
- Runs with tool errors: `efd85443-b99…` (6/17), `e465d61b-2ba…` (1/4).

## Method & limits

- Duration = last − first frame timestamp per run; idle estimate = sum of inter-frame gaps > 5000ms (api_retry backoff waits count as idle).
- Tool calls are counted from `tool_use` content blocks (assistant frames) plus standalone `tool_use` frames, grouped by `block.name`. Tool results count standalone `tool_result` frames plus `tool_result` blocks in user/message content; both `is_error` and `isError` are honored.
- Models come from `system:init` frames only. Cost sums `total_cost_usd` on `result` frames; runs without that numeric field report cost as absent (—), never $0.
- No index: linear streaming scan (2,000-line batches). At current fleet sizes this is milliseconds.

---

## Assessment — JOURNAL ANALYTICS BUILDER-74 (hand-written; report above generated by the tool)

Real fleet (`~/.winkit/runs`, 24 runs / 325 frames — the tool-generated tables above are the full excerpt):

- **Duration:** sum of per-run durations **12m 21s** (741,175 ms); fleet wall-clock span **30h 18m** (2026-12-12T18:25Z → 2026-12-14T00:43Z); mean run 31s but **median only 2s** — the fleet is mostly sub-second-to-seconds smoke runs plus a few long retry-bound ones. Slowest 3 are exactly the three 10-retry provider-failure runs (bb230df1 3m04s, e3c928f6 3m00s, c09cfa62 2m59s), each ~95% idle by the >5s-gap estimate (backoff waits).
- **Tool leaderboard top 3:** `Bash ×14`, `Edit ×5`, `Write ×4` (tied at ×4 with `mcp__computer__computer_observe`), then `browser_navigate ×2` — 36 tool calls total, matching Integrity-36's count. Tool results 35 with 7 errors (20.0% weighted; median per-run 0.0% — errors concentrate in efd85443, the 70-frame snake-game run, 6/17).
- **api_retry breakdown:** 30 total — `authentication_failed (401)` ×20 (two runs ×10 attempts) and `server_error (502)` ×10 (one run ×10), most-retried = authentication_failed. This reconciles with the 59-census (30 api_retry frames) and the 36-audit error samples.
- **Checkpoints: 24** (files 3, +767/−0) — exactly one per run, reconciling with Integrity-36. The +767 insertions are dominated by the two snake-game runs (+435, +331); deletions are 0 fleet-wide.
- **Cost: $2.39** (`total_cost_usd`, summed over result frames; present on 21/24 runs). Absent on efd85443 (stopped, no result frame) and f5cf4981/e7fb7b31 (stopped before init — also the only runs with no model recorded). Models seen via `system:init`: DeepSeek-V3, claude-sonnet-4-5, mercury-3, gemini-2.5-pro, mock-1.

### Limits

- Small, young fleet: 24 runs, one workspace (`default`), 2026-12-12→14 test window — medians are dominated by near-instant smoke runs; treat trend claims accordingly.
- Cost fields exist (`total_cost_usd` on every `result` frame) but are absent by construction on runs ending without a result frame (stopped runs) — reported as absent (—), never $0. A run can also carry `total_cost_usd: 0` (failed calls), which is present-but-zero and counted in the 21.
- Idle estimate is a heuristic (inter-frame gaps >5s): provider backoff, human think time, and tool execution time all land in "idle" indiscriminately.
- Models come only from `system:init` frames (per spec); a model appearing only in assistant frames (e.g. mistral in this fleet's assistant frames) is not listed.
- Privacy is structural: the report carries tool/model/error-kind *names* and numbers only — message text, tool inputs and meta prompts never enter any output (test-seeded secret asserted absent from human, JSON, and Markdown surfaces).

### Reproduce

```sh
node sprint/74-journalstats.mjs                                  # human tables
node sprint/74-journalstats.mjs --json                           # full structured report
node sprint/74-journalstats.mjs --out-md sprint/74-journalstats.md
node --test sprint/74-journalstats.test.mjs                      # 5 tests (ground-truth + leak)
```
