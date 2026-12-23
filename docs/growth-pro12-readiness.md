# Pro $12 readiness — waitlist only, NO Stripe/checkout yet

Status 2026-12-22: landing sells nothing. Free = unlimited local execution
on user hardware/own key. Pro = **$12/mo test price, waitlist only, not
yet available** (continuity/convenience: encrypted cross-device history,
bounded artifact backup, multiple devices, scheduled local tasks — never
model quota, never pooled keys). This doc is the checklist between
waitlist signal and charging; nothing here authorizes a payment account,
price creation, or spend — those are James taps.

## Signal required before building checkout
- [ ] P0 stranger gate green (5 unassisted first+second task, live-verified)
- [ ] ST7 mature cohort measured (`make funnel`, docs/distribution/metrics-st7.md):
      target ≥30%; <15% mature = reconsider wedge before charging anyone
- [x] Waitlist entries actually reachable: server capture shipped
      2026-12-22 (POST /winkit/waitlist, consent checkbox, deletion
      token, privacy retention = Pro launch decision + 90 days; funnel
      `waitlist_join` stays opt-in/anonymous, never carries email).
      Entry count is owner-only — do not quote it publicly as signups.
- [ ] ≥10 testers asked the $12 question directly; record yes/no + why
      (willingness-to-pay interview, not a checkout)

## Build order when signal exists (each step gated)
1. Entitlement shape for $12 Pro only (one tier; retire $19/$49/$149
   hosted tables in plans.ts/entitlements.md in the same PR — one price
   everywhere, guarded like tests/growth-assets.test.mjs pricing check).
2. Provider decision memo: Paddle (MoR, VAT handled) vs Stripe direct
   (tax/filing on us) — James picks; product described as continuity/
   hosting service, not AI access/credits.
3. Legal: ToS/AUP/refund (14-day) + privacy update naming the processor;
   core-free promise unchanged and visible.
4. Checkout + verified-webhook entitlement FSM (existing seam:
   daemon/billing/*) wired only after 1–3; idempotent provisioning,
   grace/cancel/suspend states tested; kill switch + export/delete path.
5. Invite-only paid pilot (10 seats, docs/pilot-plan.md adapted to $12)
   before any public buy button; support load measured per seat/week.

## Unit-economics honesty (fill with measured numbers, not hopes)
$12/mo must cover: sync/backup storage + bandwidth per user, support
minutes/seat, processor fee + tax handling, refund/chargeback rate.
Unknown today = write UNCERTAIN; do not backfill from the old
$19/$49/$149 contribution model. Kill/pause: support >1h/seat/week
sustained, contribution <40% with no path to 60%, any cross-tenant
data/key exposure (one strike), ST7 <15% mature cohort.

### Bounded $12 arithmetic (2026-12-22, estimates labeled)
Pro sells continuity (sync/backup/scheduling), never compute or model
quota, so marginal cost is bounded by the artifact-backup cap + sync
bandwidth — no per-token exposure. The backup cap value is not set yet
(UNCERTAIN; must be set, enforced, and priced before selling).

| Line | $/seat/mo | Basis |
|---|---|---|
| Gross | 12.00 | test price, waitlist only |
| Processor fee | −1.10 | Paddle 5% + $0.50, verified 2026-12-20 (`plans.ts`) |
| Infra (compute+storage) | −0.65 | ESTIMATE from `estimateContributionUsd` ($0.32+$0.33/seat), unmeasured at 19k scale |
| Support | −3.00 | ESTIMATE 0.3 tickets × 20 min × $30/hr per seat, unmeasured |
| Contribution | **7.25 (60%)** | under those estimates only |

Sensitivity (same fee): support doubling to $6.00 → $4.25 (35%, below
the 40% kill line); infra at 5× estimate ($3.25) → $4.65 (39%).
Refund/chargeback rate, tax handling beyond MoR fee, and sync bandwidth
per user: UNCERTAIN, no data. Conclusion: margin-positive at list price
only if support stays near estimate and the backup cap keeps storage
near $0.33/seat — both must be measured in the invite-only pilot before
any public buy button. Pricing surfaces: landing, README, and legacy-app
Settings panel all carry this one offer (guarded in
`tests/growth-assets.test.mjs`); the prebuilt `apps/winkit` bundle still
needs a rebuild to drop the old tier table from the served export.

## Tester funnel (feeds the signal above)
10 private testers (docs/distribution/tester-invites.md) → log per tester:
invited → installed → connect → first task ✓ (time-to-first-output) →
second distinct task ✓ within 7d (= ST7 numerator) → $12 yes/no.
Friction fixes only until 5 complete unassisted; no public post, demo
posting, or recruiting blast without James's per-post go-ahead and the
launch-checklist P0 gates green. Demo prep: docs/demo-script.md
(record rehearsal anytime; post only after gate + James tap).
