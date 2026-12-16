# Journal analytics report page — design & data contract (BUILDER-82)

A standalone visual front-end for `sprint/74-journalstats.mjs` output, in the winkit
dark-mint design tokens (`sprint/03-design.css`, linked read-only — not edited):
KPI tiles, a hand-rolled tool-leaderboard bar chart, api_retry breakdown chips,
checkpoint totals, and a semantic per-run table. No build step, no dependencies,
works from `file://`.

## Files

| File | Role |
|---|---|
| `sprint/82-statsview.mjs` | Pure view-model: `statsToViewModel(statsJson)` (+ `fmtDurationMs`/`fmtCostUsd`/`fmtRate`), Node-tested |
| `sprint/82-journalreport.js` | Classic-script mirror of the view-model (file:// cannot load ESM) + DOM rendering; parity-tested against the .mjs |
| `sprint/82-journalreport.html` | Page shell: token-linked styles, KPI/chip/table scaffolding, embedded real-fleet demo JSON |
| `sprint/82-statsview.test.mjs` | View-model tests (7) incl. mirror parity |

Following the `sprint/70-report.mjs` patterns: normalize first, honest nulls
(never coerced to 0 — absent cost stays `null` end-to-end and displays `—`, while a
genuine `$0.00` stays `$0.00`), deterministic sorting (duration desc, nulls last,
then frames desc, then runId; leaderboard calls desc then name), throw on wrong
shape instead of rendering garbage.

## Data contract (74 `--json` shape consumed)

```jsonc
{ generatedAt, runsDir, exists,
  fleet: { runs, frames, malformed, warnings, missingSeqFrames,
           totalDurationMs, fleetWallSpanMs, durationMeanMs, durationMedianMs,
           toolCalls, toolCallsPerRunMean/Median, toolResults, toolErrors,
           errorRate, apiRetryTotal, busiestTool, toolLeaderboard:[{name,count}],
           apiRetryByKind:[{kind,status,count}], checkpoints,
           ckptFilesChanged/Insertions/Deletions, totalCostUsd, runsWithCost },
  perWorkspace: { <ws>: {runs, frames, toolCalls, …} },
  runs: [ { runId, workspaceId, frames, durationMs, toolCalls, toolCallsByName,
            toolResults, toolErrors, errorRate, apiRetryTotal, checkpoints,
            ckptFilesChanged/Insertions/Deletions, models[], costUsd|null, … } ] }
```

`statsToViewModel` maps this to `{totals, perRun:[{runId, shortId, workspaceId,
durationMs, frames, toolCalls, errors, errorRate, apiRetries, costUsd|null, models}],
toolLeaderboard:[{tool,calls}], retryBreakdown:[{kind,status,count,share}],
checkpointTotals, costTotalUsd|null, discrepancies}`.
**Cross-checks:** per-run sums are reconciled against fleet totals (frames, duration,
tools, results, errors, retries, checkpoints + file/line sums, cost within 0.001,
leaderboard/retry sums, run count). Any mismatch lands in `discrepancies[]` and renders
as a visible banner — never silently dropped or "fixed up".

## Page behaviour

- Auto-loads the **embedded real-fleet demo** (full 74 `--json` of `~/.winkit/runs`
  captured at build time, inlined as an `application/json` block so it works over
  `file://`). Regenerate: `node sprint/74-journalstats.mjs --json` and replace the block.
- Drag-and-drop or file-picker a fresh 74 `--json` to re-render; invalid JSON/shape
  shows an error banner and keeps the previous view.
- KPI tiles: runs, frames, total cost (`—` when absent), error rate, duration sum/wall span.
- Leaderboard bars are plain divs (width % of max, mint fill); retry chips are
  color-coded (4xx danger, 5xx warn). Per-run `<table>` with caption + scoped headers,
  sorted by duration desc. Reduced-motion safe (width transitions disabled under
  `prefers-reduced-motion`); everything keyboard-focusable with visible focus rings.
- **XSS-safe by construction:** all rendering is `textContent`/`createElement`.
  Verified headlessly (below) with tool names like `<img src=x onerror=alert(1)>`:
  they render as inert text, zero injected elements.

## Real fleet headlines (embedded demo, generated 2026-12-16T03:14Z)

24 runs · 325 frames · **$2.39** total cost (21/24 runs carry `total_cost_usd`) ·
error rate **20.0%** (7/35) · duration sum 12m 21s, wall span 30h 18m ·
leaderboard **Bash ×14, Edit ×5, Write ×4** (tie with computer_observe ×4) ·
api_retry **authentication_failed (401) ×20 · 66.7%** vs **server_error (502) ×10 · 33.3%** ·
checkpoints **24 · 3 files · +767/−0**. Zero discrepancies on the real snapshot
(every fleet total reconciles with per-run sums).

## Verification (actually run)

- `82-statsview.test.mjs` **7/7** — mapping, null-cost honesty (`—` vs `$0.00`),
  deterministic sorting incl. tie-breaks, injected-discrepancy detection
  (frames/cost/runs), empty-runs, invalid-input throws, and vm parity of the page mirror.
- `node --check` clean on `82-statsview.mjs`, `82-journalreport.js`, and (untouched)
  `22-journal.mjs` / `22-player.js` / `47-journal-tail.mjs`.
- Serve-check: `82-journalreport.html`, `82-journalreport.js`, `03-design.css` all HTTP 200.
- Headless Chrome (`file://`): demo auto-render asserted from dumped DOM —
  KPIs `24 / 325 / $2.39 / 20.0% / 12m 21s`, 24 table rows, 10 leaderboard bars,
  2 retry chips, checkpoint line exact; screenshot eyeballed (dark-mint tokens,
  honest `—` vs `$0.00` cost cells visible).
- CDP XSS smoke: rendered a hostile fixture (`<img onerror>`, `<script>`, `<svg onload>`
  in tool/kind/workspace/model strings) — **0 injected elements**, strings present as
  inert text, null-cost KPI/cell show `—`, zero JS exceptions.
- Downstream suites re-run green: 22-journal 17/17, 59-humanline 9/9,
  36-journalaudit 10/10, 47-journal-tail 8/8, 69-journalgrep 10/10, 74-journalstats 5/5.

## Limits

- The embedded demo is a point-in-time snapshot (regenerate per the footer command);
  the page itself is read-only over whatever JSON it is handed.
- Cross-checks only cover fields present on both sides; a fleet total with no per-run
  counterpart surfaces as a discrepancy rather than being invented.
- Leaderboard shows top 10; the per-run table shows all runs (fine at current fleet
  sizes — a 10k-run fleet would want pagination/virtualization).
- No edits landed outside `sprint/82-*`; `74`/`70`/`03` were read/linked only,
  and the real runs dir was only read (to generate the embedded JSON).
