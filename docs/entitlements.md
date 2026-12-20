# Entitlements — hosted Always-On tier design

**Status:** design only. The hosted tier is **not yet available**; the site takes a
local-only waitlist (see `index.html` pricing section). No payment provider account
exists yet, checkout is a disabled stub
(`server/winkit/daemon/billing/checkout.mjs`), and nothing here is live.
The FSM below is implemented and tested as the seam the future webhook
endpoint will call (`server/winkit/daemon/billing/entitlements.mjs`:
idempotent `applyBillingEvent`, `verifyWebhookSignature` for Stripe/Paddle
HMAC formats, atomic `EntitlementStore`; payload translation in
`server/winkit/daemon/billing/webhook-events.mjs`:
`normalizeWebhookEvent` maps verified Stripe/Paddle payloads to FSM
events, tier resolved from the subscription's price id via the same
per-tier price env vars, unknown/ambiguous prices ignored with a
reason, never guessed) — deliberately not wired to any
route until a provider account exists.
Source spec: `docs/research/2026-12-monetization-spec.md` (§A). Where this document
and the spec disagree, the spec's pricing/kill criteria win until both are updated
together.

## What is sold (and what is not)

We sell **uptime and isolation**: a 24/7 hosted daemon in an isolated container that
keeps running when the user's laptop closes. We do **not** sell model quota. Every
hosted seat brings its own provider keys (BYO keys); inference is billed to the
user's own provider account. No pooled keys, no key rotation, no "unlimited"
anything, no ads. The self-hosted core stays free forever, unchanged, with no
account.

## Tiers

| Tier id | Price/mo | Seats | Concurrent runs | Workspace | Extras |
|---|---|---|---|---|---|
| `free` (self-host) | $0 forever | — | your CPU | your disk | Everything. No entitlement record exists. |
| `always-on` | $19 | 1 | 2 | 20 GB | 24/7 daemon, isolated container, phone-visible |
| `pro` | $49 | 3 | 6 | 100 GB | + priority queue, longer max run, 30-day run history |
| `team` | $149 | 10 | 12 | 300 GB | + shared run library, one invoice |

`concurrentRuns` and `workspaceGb` are **account-level ceilings**, enforced by the
scheduler/provisioner, not by the model. A run that would exceed the concurrent
ceiling queues (Pro/Team priority first); a workspace over quota blocks new writes
with a plain message, never silent deletion.

## Entitlement record

One record per paying account (not per seat):

```
{
  accountId,            // stable internal id, never the payment provider's id alone
  tier,                 // "always-on" | "pro" | "team"
  seats,                // copied from tier at provisioning; seat = one login identity
  concurrentRuns,       // copied from tier; scheduler ceiling
  workspaceGb,          // copied from tier; volume quota
  status,               // FSM below
  provider,             // "paddle" | "stripe"
  providerCustomerId,   // opaque reference, no card data ever touches us
  providerSubscriptionId,
  currentPeriodEnd,     // from provider webhook, never computed locally
  graceUntil,           // set on past_due, null otherwise
  createdAt, updatedAt
}
```

Tier limits are copied onto the record at provisioning/upgrade so a later price or
tier-table change never silently rewrites a paying customer's entitlement.
Downgrades apply at `currentPeriodEnd`, not immediately.

## Status FSM

```
            checkout.session.completed / subscription.created
   (none) ───────────────────────────────────────────────► active
                                                              │  ▲
                          payment failed                      │  │ payment succeeded
                                                              ▼  │ (within grace)
                                                           past_due
                                                              │
              grace expired / subscription.deleted            │  AUP / abuse / dispute
   active ───────────────► canceled ◄─────────────────────────┤
   past_due ─────────────► canceled                           ▼
                                                           suspended
                                                              │
                                              operator review │  (reinstate → active,
                                                              ▼   or terminate → canceled)
```

- **active** — full entitlement. Runs may start up to the concurrent ceiling.
- **past_due** — payment failed; grace period **7 days** (`graceUntil`). Existing
  runs finish; new runs may start during grace. The user is told plainly, in-app
  and by email, what failed and when access ends. No silent cutoff.
- **canceled** — subscription ended (user cancel, grace expiry, or termination).
  No new runs. Workspace retained **30 days** for export, then deleted; the
  deletion is logged. Reactivation within retention restores the workspace.
- **paused** — provider pause (Paddle `subscription.paused`, Stripe
  `status=paused`). No new runs and no billing/grace clock until the
  subscription resumes (`subscription.resumed` / updated back to active),
  which returns the record to **active** at the reported tier. Workspace
  retained while paused.
- **suspended** — operator action for AUP/abuse/chargeback dispute. New runs
  blocked immediately; a running run is stopped via the kill switch if the abuse
  is live, otherwise allowed to finish. Data retained 30 days pending review.
  Suspension without refund is reserved for AUP violations named in the AUP;
  billing disputes suspend first and refund per provider outcome.

Every transition is driven by a **verified provider webhook** or an explicit
operator action — never by a client request, a timer guessing at billing state, or
a success-page redirect. If webhook state and provider state disagree, the
provider is re-read and the discrepancy is logged; the entitlement is never
upgraded on unverified data. (Same honesty rule as runs: unknown ⇒ say UNCERTAIN,
don't guess.)

## Provisioning webhook flow

1. Checkout completes at the provider (Paddle recommended — merchant of record,
   VAT/sales tax collected/filed/remitted by Paddle; Stripe direct leaves
   registration + filing to us). Checkout stub:
   `createCheckoutSession({tier, email})`, disabled unless
   `WINKIT_BILLING=stripe|paddle` **and** the provider secret + per-tier price id
   env vars are present. No secrets in the repo, ever.
2. Provider webhook (`subscription.created` / checkout completed) hits a
   signature-verified endpoint. **Verify the signature before parsing trust**;
   reject unsigned/replayed events; dedupe on provider event id (webhooks retry —
   provisioning must be idempotent). Then `normalizeWebhookEvent`
   translates the verified payload (tier from price id, account from
   server-set metadata/custom_data, period end unit-validated, provider
   event timestamp carried so the FSM ignores out-of-order deliveries
   older than the last applied event);
   `{ignored: reason}` results are logged and 200'd, never provisioned.
   A Stripe dispute names neither account nor subscription, so the
   endpoint retrieves/expands the charge to supply the customer id
   the store matches on (unique match only).
3. Create/update the entitlement record (`status: active`), then provision:
   one rootless container per seat (non-root UID, read-only rootfs,
   `no-new-privileges`, `--cap-drop=ALL`, seccomp default, no Docker socket),
   per-seat volume with the tier quota, cgroup CPU/memory/PID caps, wall-clock
   run cap, egress allowlist (configured provider hosts + GitHub/npm/PyPI as
   needed; block `169.254.169.254`, RFC1918, and port 25).
4. Seat login maps to the existing daemon auth; the user gets a daemon URL.
   Provisioning failure after payment ⇒ entitlement stays `active`, provisioning
   retries with backoff, operator is alerted, and the user sees "provisioning"
   state — never a paid-but-silent dead end. If provisioning cannot complete
   within 24h, refund in full automatically.
5. `subscription.updated` (plan change) ⇒ update tier/limits (upgrade immediate,
   downgrade at period end). `payment_failed` ⇒ `past_due` + grace.
   `subscription.deleted` ⇒ `canceled` + retention clock. Dispute opened ⇒
   `suspended`. Paused ⇒ `paused` (no new runs) until resumed.

Seat cap discipline from the spec: do not sell seat 11 until the five most common
support issues each have a one-page self-serve answer. Support, not infra
(<$0.35/seat/mo modelled), is the binding cost.

## Key custody

Hosted seats hold user provider keys, so key custody is the primary legal/security
risk of the tier:

- Keys encrypted at rest with a **per-seat key** derived from a master key held in
  the host secret store, never on the seat volume or in the container image.
- Plaintext only in `tmpfs` for the duration of a run; never in shell history,
  logs, journals, or an env var visible to a sibling process. Existing redaction
  helpers (`redactSecret`, key-shape scrubbing) apply to every log path.
- Per-seat audit log: every tool call, egress destination, and key decrypt.
- Documented rotation procedure executable by one operator in under an hour;
  if that runbook can't be written, the tier isn't ready.
- Provider-ToS guardrails ship with the tier: EEA/UK/CH users must use paid-tier
  Gemini keys (free-tier terms bar making an API client available there);
  NVIDIA NIM trial endpoints disabled on hosted (trial terms exclude production);
  no pooling of any plan keys across tenants, ever.
- Never put a paying customer on a reclaimable free-tier VM: idle-instance
  reclamation would silently delete the product's core promise.

## Kill switch

- Per seat: `stop.seat <id>` — stops the container and any running trajectory
  immediately (hard `SIGKILL` path respecting caps), preserves the workspace and
  journal for review/export. Operator-only, audit-logged with reason.
- Per account: suspend (above) blocks new runs across seats.
- Global: a single flag stops new provisioning and new run starts hosted-wide
  (existing runs finish or are killed per incident severity) — for a security
  incident, provider-IP block, or runaway cost. The free self-hosted core is
  never affected by any hosted kill switch.

## SLO and refunds

- **SLO: 99.5% monthly seat uptime** (daemon reachable and able to start runs),
  published with a status page. Not 99.99% — measured claims only.
- Missed SLO in a month ⇒ **25% credit** for that month on request; below 99% ⇒
  **50%**; a full day of downtime ⇒ that month free. Credits are automatic once
  the status page records the miss; the user should not have to argue.
- **Refunds:** 14-day no-questions refund on first purchase. Provisioning failure
  >24h ⇒ full automatic refund (above). AUP suspension ⇒ no refund for the
  current period. Cancellation ⇒ access until `currentPeriodEnd`, no partial
  refunds beyond the 14-day window and SLO credits.
- What the SLO does not cover, said plainly at signup: the user's provider being
  down or out of quota (their key, their quota), and runs the user killed.

## Kill criteria (from the spec, §A.11)

Stop and return the money if **any** hold at day 90:

- Fewer than **3 of 10** invited users convert to paid.
- **Any** security incident exposing one tenant's keys to another — one strike;
  rebuild on per-seat VMs or abandon the shared-box model.
- Support exceeds **1 hour per seat per week**, sustained three weeks.
- Contribution margin below **40%** after real support data, with no path to 60%
  via seat caps.

Proof metric (§D.3): **paid seats that completed ≥1 unattended run of ≥6 hours in
the last 7 days; target ≥10 by day 90.**

## What is needed before any of this goes live

1. Payment provider account (Paddle recommended): legal entity, payout bank,
   product description as a **hosting service** (not "AI access"/credits),
   tax/VAT setup handled by the MoR.
2. Products + monthly prices created at the provider ($19/$49/$149), yielding the
   price ids the checkout stub reads from env
   (`PADDLE_PRICE_ALWAYS_ON|PRO|TEAM` or `STRIPE_PRICE_*`), plus the API
   secret/key and webhook signing secret — all delivered via env/secret store,
   never committed, never pasted into chat or tracked files.
3. AUP + ToS published (hosting-not-inference, BYO keys, suspension terms).
4. Provisioning + webhook endpoint + per-seat isolation built and tested;
   key-rotation and breach runbooks written; status page up.
5. Ten invite-only seats first; self-serve only after the invite cohort's runs
   complete unattended.
