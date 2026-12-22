# Metrics & retention (CEO lane, 2026-12-19)

Business plan: north star `second_task`; funnel
visit → connect → first_run → second_task → retained_7d → waitlist → paid,
per-channel UTM, cohort D1/D7/D30, run success/UNCERTAIN rate,
time-to-first-output. Kill criteria live in the business plan, not here.

## Metrics (daemon, flag-gated, default OFF)

- Enable: `WINKIT_METRICS=1` on the daemon. Off = ingestion 404s, summary
  reports `enabled:false` with honest zeros. Nothing is collected by default.
- `POST /metrics/events` (authenticated): `{events:[...]}`, max 100/batch.
  Allowlisted fields only (`shared/metrics.mjs`): `type`, `anonId`
  (client-generated random id), `ts`, UTM slugs, and for `run_finished` an
  outcome class + clamped durations. Task text, prompts, keys, emails, IPs,
  and user agents are stripped/rejected — poisoned-input tested in
  `tests/metrics.test.mjs`.
- `GET /metrics/summary`: funnel (unique anon ids/stage + conversion),
  first-touch UTM channel breakdown, cohort retention D1/D7/D30 (unelapsed
  windows are `null`, never 0), run outcomes, median time-to-first-output.
- `GET /metrics/export`: same summary as a JSON download.
- Storage: `~/.winkit/metrics.json`, atomic replace, capped at 50k events.
- Retention/deletion (Step 89): events are kept at most 400 days
  (`METRICS_RETENTION_DAYS`, the ingestion acceptance window). Appends
  physically prune expired events; every store touch (append — even
  all-rejected traffic — summary even with collection off, erasure)
  re-sanitizes stored rows through the ingestion allowlist and rewrites
  the store without expired/poisoned/reserved-shared-bucket/duplicate
  rows, reporting `droppedEvents`/`duplicatesDropped` — never silent,
  never merely hidden. Erasure: `DELETE /metrics/events` (authenticated)
  or `DELETE /metrics/public/events` (rate-limited, NOT gated on the
  collection flags, so disabling collection cannot block erasure or
  resurrect rows) with `{anonId}` deletes every event for that exact id
  (including legacy PII-shaped ids); the random id is the credential,
  unknown ids `{deleted:0}`, the reserved shared `anon-ephemeral` bucket
  400s publicly and is purged by cleaning. An explicit opt-out signal
  (per-event or batch-level `consent`/`optOut`/`doNotTrack`, boolean,
  numeric, or string forms; clients also honor DNT) is rejected at
  ingestion, never stored. Public ingestion accepts only near-realtime
  events (<=7d old, so backdated ST7/cohort fabrication is rejected),
  caps per-anon volume, and never evicts existing history at the 50k
  store cap — flooding can stop new collection, not erase history.
  Corrupt store fails closed (503, never silently overwritten).
- Dashboard: Settings → Business metrics (`BusinessPanel`), honest
  off/offline/empty states, no placeholder numbers.
- Client helper: `src/lib/metricsClient.ts` (`emitMetric` authenticated,
  `emitPublicMetric` anonymous, first-touch UTM capture). Call-sites wired:
  onboarding visit/landing_vote (public), Workspace connect (once per mount),
  first_run/second_task on dispatched send, run_finished on run end.
  Root winkit.live site emits visit/connect/first_run/second_task/waitlist
  publicly (same-origin `/winkit/metrics/public/events`, winkit.live only).
  Every client emit path is consent-gated: `winkit.metrics.consent.v1`
  must be "1" (Dashboard → Analytics opt-in, default off) or nothing is
  sent at all — operator flags below are defense in depth, not consent.
  ST7 denominator is therefore opt-in first_run ids; public n=0 until
  strangers opt in and run.
- Public ingestion: `POST /metrics/public/events`, separate opt-in
  `WINKIT_METRICS=1` + `WINKIT_METRICS_PUBLIC=1` (default off, 404).
  Funnel types only (visit/connect/first_run/second_task/landing_vote/
  waitlist) — run outcomes/feedback/paid stay authenticated so anonymous
  traffic cannot spoof success or revenue. Per-address rate limit
  60/min (address is a limiter key only, never stored), 16KB body cap,
  batch cap 10, same allowlist sanitizer. Host/Origin policy still applies,
  so the daemon needs winkit.live in `WINKIT_ALLOWED_HOSTS` behind the proxy.

## Retention: what already existed vs. this lane

- Scheduled recurring tasks: already shipped (`/schedules` CRUD + run-now,
  interval/daily/cron, due-run enqueue, pause via `enabled:false`, delete;
  `SchedulerPanel`, `tests/scheduler.test.mjs`). Not rebuilt.
- Shareable replay links: already shipped server-side (`ShareStore` in
  `daemon/runs/library.mjs`: hashed expiring tokens, revoke, allowlisted +
  redacted payload, uniform 404, rate-limited `/shared/:token`). Not rebuilt.
- Done-notifications: in-app `RunNotifications` already shipped. External
  web-push/email is design-as-code in `shared/notify-hooks.mjs` behind
  `WINKIT_NOTIFY_PUSH` / `WINKIT_NOTIFY_EMAIL` (default off): payload
  planning + target validation, no task text in payloads, UNCERTAIN says
  "ended". `GET /notify/status`, `POST /notify/plan` expose it. **Nothing
  sends** until a sender is separately built and reviewed.

## Experiments + feedback (product sprint)

- Registry: `shared/experiments.mjs` — each experiment declares flag,
  variants, primary metric, kill criteria. `landing-abc`: deadline vs
  free-local vs brain, sticky deterministic assignment from anon id
  (cached locally), vote row on the landing ("which sounds most useful?"),
  conversion measured on assigned variant. Kill: <10% second-task after
  100 first runs/variant; winner needs ≥5pt margin; below sample the
  verdict is `insufficient-data`, never a winner.
- `GET /experiments`: registry + per-variant visit/votes/first-run/
  second-task/verdicts from the same allowlisted events. Rendered in
  Settings → Business metrics.
- Opt-in live review: Settings → Help improve Winkit. Consent toggle
  (default off) gates session insights + feedback. Rating/category are
  metrics events; free text goes only to consent-gated `POST /feedback`
  (capped, key-shaped strings redacted, atomic, corrupt fail-closed),
  `GET /feedback/summary` counts. Interview prompt appears after a
  locally-recorded second task (`recordTaskCompleted`).
