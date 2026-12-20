# Invite-only pilot plan — 10 seats, then a day-90 decision

Status: **NO-GO until the gates below are green.** This is the operational
plan for the ten invite-only pilot seats named in `docs/monetization-mvp.md`
(owed item 4) and `docs/research/2026-12-monetization-spec.md` §A. It turns
those fragments into one sequence with owners, thresholds, and an exit.
Nothing here invites, charges, or posts anything: invites go out only when
James sends them, and nobody is charged during the pilot.

Guard: `tests/pilot-plan.test.mjs` keeps this doc consistent with the
shipped plan table (`server/winkit/src/lib/plans.ts`), the kill criteria in
`docs/monetization-mvp.md`, and the board launch gate. If a number changes
in one place, the guard fails until it changes everywhere.

## Gates — all must be green before the first invite

1. **P0 stranger gate**: 5 strangers connect and complete a first run
   unassisted, live-verified (board Marketing-Readiness Launch Gate).
2. **Paddle account + legal entity** exist (James), product described as a
   hosting service, not "AI access". Until then `checkoutUrl` stays `null`
   and the UI says "not yet available".
3. **Provisioning/isolation built**: one container per seat, egress
   allowlist, per-seat key encryption, kill switch (spec §A.4/A.10).
   Pilot seats never run on the reclaimable Oracle Always Free box.
4. **AUP/ToS + pricing section** live on the public site, core-free visible.
5. **Instrumentation below exists**, even if the first version is a manual
   weekly count from the daemon ledger — a metric nobody counts is not a
   gate, it is a hope.

## Cohort

- **10 seats**, Always-On tier shape (1 seat, 2 concurrent runs, 20 GB
  workspace per `plans.ts`), free during the pilot in exchange for a
  20-minute onboarding call and a 20-minute exit call. Conversion offer at
  pilot end: Always-On at **$19**/month, the shipped plan price.
- **Who**: people already running long agent tasks who hit the laptop-closed
  wall — existing waitlist signups and self-host users first, in signup
  order. No paid acquisition, no public post recruiting pilots (James's tap
  if that ever changes).
- **Waves** (estimate, adjust to support load): wave 1 = 3 seats, wave 2 =
  3 seats after one clean week, wave 3 = 4 seats after the top failure
  modes from waves 1–2 are fixed. A wave does not start while the previous
  wave has an open severity-1 issue.
- **Eligibility check before invite**: has a provider key of their own
  (BYOK, one key per provider — pilot seats never pool or rotate keys),
  a real recurring long task to run, and agrees to the AUP.

## Onboarding (per seat)

1. James sends the invite (template below); nobody else sends as James.
2. 20-minute call: pair/connect, add their key, start their first real
   task together, confirm they can check it from their phone.
3. Day-2 check-in message: did the run finish, did they start another?
4. One named support channel, response target next business day
   (estimate — set the real target before wave 1 and write it here).

## Instrumentation — metric, source, threshold

| Metric | Source | Threshold / use |
| --- | --- | --- |
| Second real task per user | Daemon run ledger, counted weekly | Company metric; pilot reads it per seat, not as an average that hides zeros |
| Runs ≥6h completed unattended | Run journal duration + completion state | Spec target: ≥50% of invited runs complete unattended by day 30 (estimate until wave 1 data) |
| Conversion to paid | Paddle subscriptions after pilot offer | Kill line: fewer than 3 of 10 convert by day 90 |
| Support load | Support log, minutes per seat per week | Kill line: over 1 hour per seat per week sustained three weeks |
| Contribution margin | Paddle revenue minus hosting/support cost (estimate method in spec §A.7) | Kill line: below 40% with no path to 60% |
| Cross-tenant key exposure | Incident log | One strike: any incident exposing one tenant's keys to another ends the pilot |

Weekly: one scoreboard line per metric, appended to the board. No metric
is reported from memory; each line names its source count.

## Cadence

- **Day 0**: gates green, wave 1 invited.
- **Weekly**: scoreboard, top-3 failure modes, fix before next wave.
- **Day 30**: read unattended-completion rate; decide wave 3 / hold.
- **Day 60**: conversion offer drafted (James approves wording + price);
  exit calls scheduled.
- **Day 90**: decision memo against the kill criteria below. Continue,
  change price/shape, or stop and return any money taken.

## Kill criteria (single-sourced from `docs/monetization-mvp.md`)

Stop and return the money if any hold at day 90:

- Fewer than 3 of 10 invited users convert to paid.
- Any security incident exposing one tenant's keys to another (one strike).
- Support exceeds 1 hour per seat per week sustained for three weeks.
- Contribution margin below 40% after real support data, no path to 60%.

## Exit / offboarding (any seat, any time)

- Export their workspace bundle (existing secret-free transfer bundle),
  then delete the seat container, workspace, and stored keys; confirm
  deletion to the user in writing.
- Keys were always theirs (BYOK); remind them to rotate any key they
  pasted anywhere they no longer trust.
- Self-host stays free forever — leaving the pilot never loses the product.

## Invite template (draft — James sends, edits freely)

> Subject: Winkit pilot seat
>
> You signed up for Winkit updates. We're opening 10 hosted pilot seats:
> your agent keeps running on our box after your laptop closes, with your
> own provider key. Free during the pilot; if it earns its keep, it's $19
> a month after. In exchange: a 20-minute setup call and honest feedback.
> Want in?

## James-only taps

- Paddle account + legal entity; AUP/ToS approval.
- Sending every invite and the conversion offer.
- Day-90 continue/stop call.
