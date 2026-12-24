# Recurring tasks, daemon pump, notifications

Template recurring tasks (`daemon/runs/recurring.mjs`) now auto-start on
the daemon: the recurring pump (`daemon/runs/recurring-pump.mjs`) ticks
with the scheduler, enqueues due tasks into the durable scheduler queue
(same caps / pause-all), polls them to a terminal state, and notifies.

- Store: `~/.winkit/recurring.json` (atomic, 0600; corrupt = fail closed).
- Pump on unless `WINKIT_RECURRING=off`. No tasks = no-op.
- Routes (auth): `GET/POST /recurring`, `GET/DELETE /recurring/:id`,
  `POST /recurring/:id/pause|resume`.
- Enqueue refusal (queue full/duplicate) does not consume the occurrence.
- Overlap policy skip; missed policy skip / catchup-once (see module).

## DST

Schedules accept `timeZone` (IANA, preferred) or legacy fixed
`tzOffsetMinutes`. With `timeZone`, daily/weekly wall times follow DST:
spring-forward gap times are skipped that day (never fired shifted),
fall-back ambiguous times fire once at the first occurrence. Quiet
hours accept `timeZone` the same way.

## Notification sending (default off)

Nothing sends until configured in daemon env:

| Env | Meaning |
|---|---|
| `WINKIT_NOTIFY_WEBHOOK_URL` | https endpoint, signed POST (`x-winkit-signature` HMAC when secret set) |
| `WINKIT_NOTIFY_WEBHOOK_SECRET` | optional HMAC secret |
| `WINKIT_NOTIFY_EMAIL_TO` | recipient |
| `WINKIT_NOTIFY_EMAIL_ENDPOINT` | https mail-provider endpoint accepting JSON `{to,subject,text}` |
| `WINKIT_NOTIFY_EMAIL_TOKEN` | optional Bearer token for the endpoint |

Delivery: dedupe by idempotency key, quiet-hours deferral reported,
bounded retries (5xx/network only; 4xx stops). Uncertain outcomes
notify as uncertain, never rounded to done/failed. Secrets are read
from env only, never logged or returned by routes.
