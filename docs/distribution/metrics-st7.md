# ST7 metrics — north star + dashboard query

## Definition
ST7 = users completing a second distinct, successful, user-intended task
within 7 days of first successful task ÷ first-task users with full 7d
observation. Exclude retries, subtasks, synthetic/test accounts,
auto-suggested executions, failed/duplicate tasks.
Companion: per-visitor second-task rate (primary funnel), per-activated
rate (diagnostic), separate-session return, time-to-first-output,
install→runtime-ready, first-task success, cost per successful task.

## Data source (existing code)
Allowlisted anonymous events only (`server/winkit/shared/metrics.mjs`):
visit/connect/first_run/second_task/first_task_qualified/second_task_qualified/
run_finished/waitlist/paid/client_error + UTM
source/medium/campaign. No task text, prompts, keys, emails, IPs.
Aggregation is pure/deterministic; empty input = honest zeros (`empty:true`).
Implemented 2026-12-20: `aggregateMetrics` returns `st7`
{eligibleFirstTaskUsers, secondTask7dUsers, immatureFirstTaskUsers, rate}
(rate null until someone is eligible); `make funnel` prints it.
2026-12-23: the client-computed `second_task_qualified` event (2nd qualified
task within 7d) is forwarded through the same default-off consent gate and
aggregated as `qualifiedSecondTask7dUsers` / `qualifiedRate` — that is the
quotable ST7, since `second_task` alone does not prove success/distinctness.
Both rates stay null until a first-task user is eligible; counts remain zero
until James enables metrics flags and users opt in.
2026-12-23 (18:31 growth lane): qualified ST7 anchors on
`first_task_qualified` (first qualified completion — the definition's first
successful task), emitted by the root client through the same consent gate.
Previously it anchored on `first_run` (first run start, which may fail), so a
qualified pair whose first success landed late fell outside the server window
and users with no forwarded `first_run` never entered the denominator.
`st7.qualifiedEligibleFirstTaskUsers` / `qualifiedImmatureFirstTaskUsers`
carry the qualified denominator; legacy events without the anchor fall back
to `first_run`. Plain rate unchanged (first_run-anchored).
2026-12-23: consent-gated `client_error` events (category only:
script_error/unhandled_rejection/resource_error) are aggregated as
`clientErrors` {total, users, categories, rateFromVisit} in the summary,
BusinessPanel, and `make funnel` readout — previously stored but invisible,
so landing breakage could not be measured against visits.
2026-12-23: anon id unified on `winkit.metrics.anon.v1` across root +
app mirrors (legacy `winkit-metrics-anon-id` adopted when canonical
absent, both kept in sync) — before this, one browser was two funnel
users and visit->second_task could not join across surfaces.

## Dashboard query (SQL over exported events table)
Assume export table `metric_events(anon_id, type, ts_ms, utm_source, outcome)`.
```sql
WITH firsts AS (
  -- Anchor = first qualified completion; legacy rows without it fall back
  -- to first_run (matches aggregateMetrics qualifiedAnchor).
  SELECT anon_id,
         COALESCE(MIN(CASE WHEN type = 'first_task_qualified' THEN ts_ms END),
                  MIN(CASE WHEN type = 'first_run' THEN ts_ms END)) AS first_ts
  FROM metric_events
  WHERE type IN ('first_task_qualified', 'first_run') GROUP BY anon_id
), eligible AS (
  SELECT * FROM firsts
  WHERE first_ts <= (strftime('%s','now')*1000 - 7*24*3600*1000)
), seconds AS (
  SELECT DISTINCT e.anon_id
  FROM metric_events e JOIN eligible f ON f.anon_id = e.anon_id
  WHERE e.type = 'second_task_qualified'  -- quotable ST7; plain
    -- 'second_task' does not prove success/distinctness (see above)
    AND e.ts_ms > f.first_ts
    AND e.ts_ms <= f.first_ts + 7*24*3600*1000
)
SELECT
  (SELECT COUNT(*) FROM eligible) AS eligible_first_task_users,
  (SELECT COUNT(*) FROM seconds)  AS qualified_second_task_7d_users,
  CASE WHEN (SELECT COUNT(*) FROM eligible) = 0 THEN NULL
       ELSE 1.0 * (SELECT COUNT(*) FROM seconds)
                  / (SELECT COUNT(*) FROM eligible) END AS st7_qualified;
```
Channel cut: group eligible/seconds by first-touch `utm_source`
(hn / reddit-localllama / reddit-ollama / producthunt / direct).
Funnel companion: distinct anon_id per stage visit→connect→first_run→
second_task_qualified→retained_7d, conversion from visit and from first_run.

## Founder dashboard (daily, generated — no fancy UI first)
Visitors · install starts · runtime ready · first tasks started/completed ·
first-task success % · median time-to-result · ST7 · separate-session
return · failures by category (model/runtime/browser/setup) · human
interventions · local vs paid-inference tasks · cloud variable cost ·
cost per successful task · paid-feature requests · MRR.
Targets/kill: ST7 ≥30% target, <15% mature cohort = reconsider wedge;
separate-session return ≥20%, <10% trigger.
2026-12-23: BusinessPanel renders ST7 (qualified quotable + plain, eligible/immature, null = n/a never 0%) — previously only `make funnel` printed it. Workspace records completed tasks (local counter, same success proxy as run_finished) so FeedbackPanel's post-second-task interview prompt can trigger; the counter was previously never incremented. Apps surface still emits no `second_task_qualified`: its success proxy is too weak to feed the quotable rate, which stays root-emitted only.
