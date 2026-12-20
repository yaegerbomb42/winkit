# Templates, scheduling, notifications

Three pure modules under `server/winkit/daemon/runs/`, plus a small site
surface in `index.html`. "Pure" is load-bearing: no Node imports, no I/O, no
timers, no implicit clock — every function takes time as an argument, so the
same code runs in the daemon, in tests, and (copied) in a browser.

Tests: `node --test server/winkit/tests/templates-recurring-notify.test.mjs`

## Templates — `templates.mjs`

Catalog of eight task templates: research report, monitoring watch, overnight
coding, content pipeline, daily brief, competitor watch, inbox/calendar
digest, data cleanup. Each entry carries `id`, `title`, `category`, a
`prompt` with `{{variable}}` placeholders, declared `variables`
(`name`/`label`/`required`/`default`/`placeholder`), `defaultPreset` +
`defaultBudgetMs` (mirroring the site's run-for presets), `providerHints`
(preferred capability tags + a note), `expectedOutput`, and `tags`.

- `renderTemplate(idOrTemplate, vars)` fills placeholders, applies defaults,
  and throws `MissingVariablesError` (`code: "MISSING_VARIABLES"`, `.missing`
  listing every missing required name) instead of rendering blanks.
- `validateTemplate` / `validateCatalog` enforce both directions: every
  placeholder is declared, every declared variable is used, ids are unique
  kebab-case, a required variable may not carry a default.
- `searchTemplates(query)` (all terms must match) and
  `filterTemplates({ category, tag, query, maxBudgetMs })`.

Site surface: a chip row under the task bar. Clicking a chip fills the task
bar with that template's prompt (variables as `[bracketed]` blanks, first one
selected) and sets the matching run-for preset. The chips are a hand-mirrored
copy of the catalog ids/presets — if a template's preset changes in
`templates.mjs`, change the chip too.

## Recurring tasks — `recurring.mjs`

Schedule specs:

```js
{ kind: "daily",    time: "09:00", tzOffsetMinutes: -360 }
{ kind: "weekly",   time: "09:00", daysOfWeek: [1, 5], tzOffsetMinutes: 60 } // 0 = Sunday
{ kind: "interval", intervalMs: 6 * 3600_000, anchorMs }
```

`tzOffsetMinutes` is minutes **east** of UTC (local = UTC + offset; US Central
standard is `-360`). It is a fixed offset — no DST rules are modelled, so a
daily 09:00 at `-360` is 15:00 UTC all year. Callers who need DST update the
offset when clocks change.

- `nextRun(spec, fromMs, { inclusive })` — next occurrence.
- `createRecurringTask({...})` — state: status, `nextRunAt`, `runCount`,
  `maxRuns`, `endAt`, `missedPolicy`, `overlapPolicy`, `runningRunId`.
- `evaluateTask(task, nowMs, { graceMs })` — pure decision, no mutation:
  - not due / paused → `none`
  - due within grace (default 5 min) → `run` (`due`)
  - missed past grace → `skip` under `missedPolicy: "skip"` (advance past
    now), or one `run` for the most recent missed occurrence under
    `"catchup-once"`; older misses are dropped, never replayed as a burst
  - previous run still running → `skip` (`overlap`); overlap policy is
    skip-only, by design
  - `maxRuns` reached or next occurrence past `endAt` → `complete`
- `applyDecision`, `recordRunStart`, `recordRunFinish`, `pauseTask`,
  `resumeTask` (resume recomputes from now — paused time never catches up).
- Store helpers are persistence-agnostic: `createStore`/`addTask`/
  `upsertTask`/`removeTask`/`getTask`/`listTasks`, plus
  `serializeStore`/`deserializeStore` (JSON, re-validated on load). Where the
  JSON lives — daemon file, localStorage, DB row — is the caller's choice.
- `createScheduler({ now })` binds an injectable clock.

Site surface: a Repeat select (once/daily/weekly) stored in localStorage
(`winkit.v2.schedule`) with a next-run display. Honest limit, stated in the
UI copy: this is a saved preference only — repeats do **not** auto-start yet,
because nothing on the static site wakes up to run them. Wiring
`evaluateTask` into the daemon's pump is the follow-up that makes repeats
real; the decision logic and its tests are already here.

## Notifications — `notify.mjs`

Payload builders and policy only. This module never sends anything and never
stores a secret; callers deliver through their own channel.

- `buildNotificationEvent({ runId, status, taskTitle, summary, endedAt, url })`
  maps run statuses to `done` / `failed` / `uncertain`. Uncertain is
  first-class: an unknown outcome notifies as unknown, with copy saying
  nothing was retried. Non-terminal statuses (e.g. `running`) throw rather
  than notify.
- Each event has a deterministic `idempotencyKey` (same run + type → same
  key), used as the browser notification `tag` and the webhook
  `x-winkit-idempotency-key` header.
- Channels: `browserNotificationPayload` (title + options for
  `new Notification(...)`), `webhookPayload` (JSON body + headers),
  `emailDraft` (subject + text; addressing/sending is the caller's mailer).
- Webhook signing: `signWebhookPayload(body, secret, { timestampMs })`
  returns `sha256=<hex>` HMAC-SHA256 over `"<timestampSeconds>.<body>"` via
  WebCrypto; `verifyWebhookSignature` checks it (a replay at a different
  timestamp fails). The secret is passed in per call, never stored.
- `createDedupeStore({ windowMs })` — first presentation passes, repeats
  within the window are duplicates.
- Quiet hours: `isQuietHours` / `nextAllowedTime` with a wrapping window
  (e.g. 22:00–07:00) and the same fixed-offset convention as recurring.
- `retrySchedule({ attempts, baseMs, maxMs, factor, jitterSeed })` —
  exponential backoff, capped, with reproducible seeded jitter (±25%).
- `planDelivery(event, { channels, quietHours, dedupe, nowMs, urgentTypes })`
  combines dedupe + quiet hours + payloads into
  `{ deliver, reason, deliverAt, payloads }`. Deferred plans keep their
  payloads for the later send; `urgentTypes` (e.g. `["failed","uncertain"]`)
  may bypass quiet hours if the caller chooses — default is that nothing does.

Site surface: a "Notify me when a run finishes" button requests Notification
permission; when granted, `finishRun` fires a guarded browser notification on
done/failed/uncertain. Denied/unsupported states are labelled as such.

## What is not wired yet

- The daemon does not yet pump recurring tasks or send webhook/email
  notifications; these modules are the tested core for that wiring.
- Site repeats are a stored preference with a next-run display, not an
  auto-start (copy in the UI says so).
- No DST handling anywhere: fixed UTC offsets only.
