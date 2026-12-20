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
  Corrupt store fails closed (503, never silently overwritten).
- Dashboard: Settings → Business metrics (`BusinessPanel`), honest
  off/offline/empty states, no placeholder numbers.
- Client helper: `src/lib/metricsClient.ts` (`emitMetric`, first-touch UTM
  capture). Landing/connect/run call-sites emit through it as they are wired;
  until then the funnel only counts what is actually emitted — by design.
- Known limit: ingestion requires daemon auth, so pre-connect `visit` events
  from anonymous landing traffic are not captured until winkit.live hosts a
  public, rate-limited ingestion route. Do not read visit counts as traffic.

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
