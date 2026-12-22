# Monetization MVP — what's built, what's owed, kill criteria

Spec: `docs/research/2026-12-monetization-spec.md` §A; design: `docs/entitlements.md`; checkout stub: `server/winkit/daemon/billing/checkout.mjs` (CEO 1). This slice is the UI + entitlement-check layer on top, plan ids aligned (`free`/`always-on`/`pro`/`team`).
This slice ships the plan/entitlement surface only. **No payment integration,
no spend, no account creation.** Checkout URLs are `null` in
`server/winkit/src/lib/plans.ts` until James creates the Paddle product;
the UI says "not yet available" rather than faking a buy button.

## Built

- `src/lib/plans.ts` — plan definitions (Free $0 / Always-On $19 / Pro $49 /
  Team $149, seats/runs/workspace per spec §A.2), entitlement checks
  (`canStartRun`/`canAddSeat`/`withinWorkspace`; self-host never gated),
  hosted provider guardrails (§A.5: NVIDIA blocked, Gemini EEA/UK/CH paid-key
  warning, Together storage warning), contribution estimator (§A.7 arithmetic,
  estimate-labeled).
- `src/components/PricingPanel.tsx` — pricing UI in Settings. Since
  2026-12-22 it renders the single public offer (Free local + Pro
  $12/mo test, waitlist only, per docs/growth-pro12-readiness.md), not
  the §A.2 tier table above; `plans.ts` remains the internal
  entitlement/pilot model. Prebuilt `apps/winkit` bundle rebuild owed
  before the served export matches.
- `tests/plans.test.mjs` — pricing table, no-fake-checkout, entitlement
  limits, guardrails, §A.7 numbers ($13.90 / $35.10 / $104.55).

## Owed before charging anyone (needs James)

1. Paddle account + legal entity; product described as a hosting service,
   not "AI access" (spec §A.8). Then set `checkoutUrl` per plan.
2. Provisioning: one container per seat, egress allowlist, per-seat key
   encryption, kill switch (spec §A.4/A.10) — not built; do not sell seats
   on the reclaimable Oracle Always Free box (§A.3 finding 1).
3. AUP/ToS + pricing section on the public site, core-free visible.
4. Ten invite-only pilot seats; instrument runs ≥6h completed unattended.

## Kill criteria (spec §A.11 — stop and return the money if any hold at day 90)

- Fewer than 3 of 10 invited users convert to paid.
- Any security incident exposing one tenant's keys to another (one strike).
- Support exceeds 1 hour per seat per week sustained for three weeks.
- Contribution margin below 40% after real support data, no path to 60%.
