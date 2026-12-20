# Monetization Spec — three revenue paths

**Status:** spec only. No code in this document.
**Date:** 2026-12-20. Every external price carries its source; every internal number is labelled
**estimate** with the arithmetic shown.

## 0. Constraints this spec must respect

Four rules from the product's own charter narrow the design space before any pricing is chosen:

1. **The core stays free and open.** Self-hosted Winkit, all providers, all routing — free forever.
2. **We never sell provider quota we don't own.** No pooled keys, no rotation, no "unlimited Gemini."
   Any paid tier sells something *we* provide: compute, uptime, isolation, persistence, support.
3. **No ads** unless the owner re-approves.
4. **Measured claims only.** Nothing in marketing can assert a number we haven't measured on our own box.

Rule 2 is the load-bearing one. It means the paid product is **not** "AI access" — it is **"your agent keeps
running when your laptop closes."** That is a real, ownable thing to sell, and it is the only part of Winkit
that cannot be self-hosted for free by definition.

---

# A. Hosted always-on daemon tier

*We run the daemon on our VPS. The user brings their own provider keys. We sell uptime and isolation.*

## A.1 Who pays, and why

**The buyer:** a developer who already uses Winkit, has wired up a free provider or their own key, and has hit
the wall that the product was built to fix — a 24h task needs a machine that stays awake for 24h.

**Why they pay, in their words (hypotheses to test, not claims):**
- "I started a 12h run and closed my laptop. It died."
- "I don't want my agent running as root on my work machine with my SSH keys."
- "I want the run to survive my ISP dropping at 2am."
- "I want to check the run from my phone at lunch."

**Who does *not* pay:** someone who only wants a chat box. Someone with a spare Raspberry Pi and the patience
to configure systemd. Someone whose tasks all finish in 10 minutes. Roughly, the paying segment is **the subset
with long-horizon tasks and no always-on Linux box** — estimate **10–25%** of active users, and the single
biggest unknown in this document.

## A.2 Pricing tiers

| Tier | Price/mo | Seats | Concurrent runs | Workspace | What it buys |
|---|---|---|---|---|---|
| **Free (self-host)** | $0 | — | your CPU | your disk | Everything, forever. Unchanged. |
| **Always-On** | **$19** | 1 | 2 | 20 GB | 24/7 daemon, isolated container, survives your laptop, phone-visible |
| **Always-On Pro** | **$49** | 3 | 6 | 100 GB | + priority queue, longer max run, 30-day run history |
| **Team** | **$149** | 10 | 12 | 300 GB | + shared run library, one invoice |

**Why $19.** Comparables for "one small always-on Linux service," all verified 2026-12-20:

| Comparable | Price/mo | Note | Source |
|---|---|---|---|
| Render Starter (0.5 CPU / 512 MB) | **$7** | Fixed per service, sleeps on Hobby | render.com/pricing |
| Render Standard (1 CPU / 2 GB) | **$25** | The closer match for a Node daemon | render.com/pricing |
| Railway, 1 vCPU + 1 GB always-on | **$30** | $20/vCPU-mo + $10/GB-RAM-mo | railway.com/pricing |
| Railway Hobby | **$5** | Floor only — it's credit toward usage | railway.com/pricing |
| Hetzner CX23 (2 vCPU / 4 GB / 40 GB) | **$6.49** + $0.60 IPv4 | Raw VPS, you do all the work | Hetzner price list |
| Fly.io shared-cpu-1x 512 MB | **$3.69** | Raw machine | fly.io/pricing |
| *Agent-product anchors (estimate, not re-verified this session)* | $10–$20/mo individual, $100–$500/mo prosumer | Copilot/Claude-class consumer pricing; Devin-class agent pricing | *estimate* |

$19 sits **below** Render Standard and Railway for a comparable box, and well **above** a raw Hetzner VPS.
That gap is the product: a Hetzner box at $6.49 requires the buyer to do container isolation, key custody,
egress control, backups, monitoring and abuse defence themselves. $19 is priced as *convenience plus operations*,
not as compute — which is also why it is defensible against someone who "could just get a VPS."

$49 and $149 are 2.5× and 7.8× the base tier for 3× and 10× seats, i.e. they get *cheaper per seat*
($16.33 and $14.90). That is deliberate: the marginal cost of a seat is near zero, and multi-seat plans
are the ones that don't churn.

## A.3 Infrastructure cost per user

**Footprint assumptions (estimate — must be measured in week 1):** a Node daemon at ~**300 MB RSS** and
~**0.15 vCPU** average per *active* run, bursting to ~1 vCPU during tool execution. **20% of seats active
concurrently** (a 24h task is mostly waiting on provider I/O; not every seat runs every day). 25% headroom.

**Oracle list prices (verified):** $0.01 per OCPU-hour, $0.0015 per GB-hour above the Always Free allowance.
730 hours/month ⇒ **$7.30 per OCPU-month, $1.10 per GB-month.**

| Seats | Concurrent runs | RAM | vCPU | Oracle (list, paid) | Hetzner equivalent | Oracle $/seat | Hetzner $/seat |
|---|---|---|---|---|---|---|---|
| 10 | 2 | 0.75 GB | 0.4 | **$0** (fits Always Free 2 OCPU/12 GB) | CX23 $7.09 | $0.00 | $0.71 |
| 100 | 20 | 7.5 GB | 3.8 | **~$28** (2 OCPU/12 GB paid-equivalent) | CX23 $7.09 – CX43 $18.49 | $0.28 | $0.07–0.18 |
| 1,000 | 200 | 75 GB | 30 | **~$321** (32 OCPU / 80 GB: $233.60 + $87.60) | 5 × CX43 = $92.45 | $0.32 | $0.09 |

Storage, added separately (estimate): ~3 GB of runs/journal/checkpoints per heavy seat. At 1,000 seats with
40% heavy users that is ~1.2 TB ⇒ roughly **$60–$110/mo** at typical block-volume rates
($0.025–$0.044/GB-mo). Small, but it grows linearly with success, unlike CPU.

### Two findings that change the plan

**Finding 1 — Oracle's free tier was halved, and is not safe for paying customers.**
Since **2026-06-15** the Always Free Ampere A1 allowance is **1,500 OCPU-hours and 9,000 GB-hours per month
(2 OCPU / 12 GB)**, down from 4 / 24. The docs say *"Idle Always Free compute instances may be reclaimed by
Oracle"* when a 7-day window shows 95th-percentile CPU **and** network **and** memory all under 20%.

A 10-seat box running short agent turns is *exactly* the workload that trips that rule: mostly idle, low CPU,
low network. **Do not put a paying customer on a reclaimable Always Free instance.** At 10 seats, buy the
$7 Hetzner CX23 or upgrade to PAYG capacity — the $7 is the cost of not having your product's flagship
promise (persistence) silently deleted by the infrastructure provider.

**Finding 2 — infra is not the constraint.** At every scale modelled, compute is **under $0.35 per seat per
month**. Even at 1,000 seats the bill is ~$321/mo against ~$19,000 in revenue. **Shipping this is a support and
security problem, not a hosting-cost problem**, and the pricing should be set by willingness-to-pay, not by cost.

## A.4 Isolation and security design

The threat model is unusual and worth stating plainly: **we would be running arbitrary agent-generated code,
driven by an LLM, on infrastructure that also holds other customers' API keys.** The repo already has a
threat model (`server/winkit/docs/THREAT-MODEL.md`) and a hard rule set (`ops/AGENTS.md`); this tier must
satisfy both and add tenancy.

**Per seat:**
- **One container per seat**, rootless, non-root UID, read-only root filesystem, `no-new-privileges`,
  seccomp default profile, `--cap-drop=ALL`. gVisor (or equivalent) for the run sandbox if the budget allows.
- **No Docker socket, ever.** The existing local-VM path assumes the daemon can start VMs; on the hosted
  tier that must be replaced by a pre-provisioned, per-seat sandbox, or the feature disabled and said so.
- **cgroup caps** on CPU, memory, PIDs and disk; wall-clock cap per run; a hard `SIGKILL` path that respects
  the cap.
- **Egress allowlist**, not a firewall afterthought: only the provider hosts the seat is configured for,
  plus GitHub/npm/PyPI as needed. Block `169.254.169.254` and RFC1918 (the probe path already does this —
  reuse it). **Block port 25** so the box cannot become a spam relay.
- **Keys**: encrypted at rest with a per-seat key derived from a master key that never sits on the same
  volume; decrypted into `tmpfs` for the duration of a run; never in a shell history, never in a log, never
  in an env var visible to a sibling process. The repo's existing redaction helpers
  (`providers/byokey.ts` `redactSecret`, `errorInfo.ts` key-shape scrubbing) are the right primitives.
- **Per-seat volume**, no shared `/workspace`, no path that reaches another tenant.
- **Audit log** per seat: every tool call, every egress destination, every key decrypt.

**Blast radius honesty:** a container escape on a shared box loses every tenant's keys. The defensible
mitigations are (a) one box per ~20 seats at most, (b) keys encrypted with a master key held in the host's
secret store rather than the container's filesystem, (c) a documented rotation procedure that a single
operator can execute in under an hour. If (c) can't be written, the tier isn't ready.

## A.5 Abuse controls

| Risk | Control |
|---|---|
| Free-tier abuse (crypto mining, spam, scanning) | **No free tier on the hosted product.** Payment is the Sybil filter. |
| Outbound scanning / DDoS participation | Egress allowlist + connection-rate caps + port 25 block |
| Runaway loops burning CPU | Wall-clock + token-per-run ceiling, enforced by the scheduler not the model |
| Provider-ToS violations by a tenant | AUP that names the providers' terms; suspension without refund; the operator keeps the audit log |
| Key theft between tenants | Per-seat encryption + tmpfs-held plaintext + no shared volume |
| Chargeback fraud | Paddle/Stripe handle disputes; seats suspend on dispute, data retained 30 days |

**The provider-ToS guardrail that must ship with the tier** — this is the one most likely to be missed:

- **Google**: for users in **EEA / UK / Switzerland**, making an API client available to users in those
  regions requires **Paid Services only**. A hosted tier *is* an API client made available to users. The
  hosted product should therefore **require a paid-tier Gemini key from EEA/UK/CH users**, or refuse Gemini
  free-tier keys for those accounts.
- **NVIDIA NIM**: Trial Terms limit use to *"internal testing and evaluation, not in production."* Running a
  paying customer's workload on a free NVIDIA endpoint is plausibly production. **Disable NVIDIA on the hosted
  tier**, or mark it experimental-and-unsupported.
- **Z.AI Coding Plan**: forbids account sharing and *"using it to power model capabilities for others."* A
  hosted tier serving the key's owner is fine; pooling plan keys across tenants is not — and pooling is
  already banned by hard rule 2.
- **Together**: prompt storage has been on by default and may feed product improvement. Warn on the hosted
  tier; it is the user's data, not ours to silently expose.

## A.6 Support burden

Estimate, to be replaced by measurement: **0.3–1.0 tickets per seat per month** for a developer tool in its
first months, falling toward 0.2 after the top five issues are self-serve. At an operator-loaded cost of
~$30/hr and ~20 min per ticket, that is **$3–$10 per seat per month** — which is 16–53% of the $19 price and
therefore the largest single line item in the business.

The mitigation is not "hire support"; it is **cap seats until documentation covers the top five failure
modes.** Concretely: don't sell seat 11 until the five most common tickets each have a one-page answer.

## A.7 Unit economics

Per **$19 seat per month** (all figures estimates beyond the payment fee):

| Line | Amount | Note |
|---|---|---|
| Gross | $19.00 | |
| Payment fee (Paddle 5% + $0.50) | −$1.45 | verified rate |
| Infra (compute + storage) | −$0.65 | $0.32 compute + ~$0.33 storage estimate |
| Support (0.3 tickets × 20 min × $30/hr) | −$3.00 | estimate |
| **Contribution** | **$13.90** | **73% gross margin** |

At **$49 Pro** (3 seats): payment −$2.95, infra −$1.95, support −$9.00 → **$35.10, 72% margin.**
At **$149 Team** (10 seats): payment −$7.95, infra −$6.50, support −$30 → **$104.55, 70% margin.**

**Margins are roughly flat across tiers**, which is the healthy shape: it means the tiers are priced on value,
not on cost, and that growth doesn't secretly punish the operator.

If support lands at 1.0 ticket/seat/mo instead, contribution falls to **$6.90 (36%)** — still viable, but the
business is then "a support desk with a server attached," and the seat cap becomes mandatory.

## A.8 Payment provider

| Provider | Fee | Who handles VAT/sales tax | Verdict for us |
|---|---|---|---|
| **Paddle** (MoR) | **5% + $0.50** (+ up to 1.5% FX margin if payouts in another currency) | Paddle — collected, filed, remitted in 100+ jurisdictions | **Recommended** |
| Stripe (direct) | 2.9% + $0.30, +1.5% non-US card, +1% conversion, +0.7% Billing | **You** — Stripe Tax only calculates where you're already registered; Tax Complete from **$90/mo** | Cheaper on paper, worse in practice solo |
| Stripe Managed Payments (MoR) | 3.5% on top of processing | Stripe, 80+ countries | Good fallback if already on Stripe |
| Lemon Squeezy (MoR) | 5% + $0.50, +1.5% intl, +0.5% subscriptions | Lemon Squeezy | **Do not build on it** |

**Why Paddle, and why not Lemon Squeezy.** On a $19 sale Paddle takes $1.45 and Stripe takes $0.85 — but
Stripe leaves you the VAT registration and filing work across every jurisdiction you sell into, and
Stripe Tax Complete (which does registrations) starts at $90/mo and only becomes rational well above this
scale. Paddle's extra 60¢ buys the entire compliance surface.

Lemon Squeezy is the obvious "indie" answer and the wrong one right now: it **stops processing on 2027-03-31**,
including renewals, with no extensions, and is being folded into Stripe Managed Payments. Building a
subscription business on a processor with a public end-of-life date nine weeks out from the likely launch
window is a self-inflicted migration.

**Requirements to check before launch:** Paddle onboarding requires a legal entity and a product description
that matches what is actually delivered (a hosting service, *not* "AI access"). Selling "AI API credits" without
owning them is a common rejection reason and is banned by hard rule 2 anyway.

## A.9 ToS / legal risks

| Risk | Exposure | Mitigation |
|---|---|---|
| Classified as reselling inference | Paddle rejection; provider ToS breach | ToS states plainly: **we host compute; inference is billed to the user's own provider account.** No pooled keys. |
| We hold customers' API keys | Data-breach liability; a processor role | Encryption at rest + tmpfs + audit log + documented rotation + a breach runbook. Treat as the primary legal risk. |
| A tenant breaks a provider's ToS from our IP | Provider blocks our egress IP → **all tenants degraded** | AUP + per-tenant egress allowlist + suspension + a documented appeal |
| EEA/UK/CH Gemini free-tier rule | Terms breach on our side | Require paid-tier keys for those regions (A.5) |
| Customer data in run artifacts | GDPR-style obligations if EU customers | Per-seat deletion API, 30-day retention default, DPA template |
| Uptime claim | "24/7" is a promise; a day of downtime is a refund event | Publish a status page and a real SLO (99.5%, not 99.99%), and say what happens when it's missed |

## A.10 Smallest MVP (≤2 weeks)

**Goal:** one stranger pays $19 and completes a 6-hour run with their laptop closed.

Week 1:
1. `Dockerfile` wrapping the existing daemon; one container per seat.
2. `scripts/provision.mjs` — takes a seat id, creates container + volume + egress policy, renders a daemon URL.
3. Paddle hosted checkout with a single $19 product; webhook → `provision.mjs`.
4. Reuse existing `/api/auth` for login; a seat maps to a user.

Week 2:
5. AUP + ToS + a pricing section on the site (core stays free, visibly).
6. Kill switch (`stop.seat <id>`), resource caps, and a run-history export.
7. Ten invite-only seats to existing users at $19 (or free for the first 10 in exchange for a 20-min call).
8. Instrument: uptime, runs started/finished, **runs ≥6h completed unattended**, tickets.

**Explicitly not in the MVP:** a dashboard, a billing portal, team features, multi-region, SSO, a status page
with history. All of that is week 6+ work if the metric moves.

## A.11 Kill criteria

Stop and return the money if **any** of these hold at day 90:
- Fewer than **3 of 10** invited users convert to paid.
- **Any** security incident that exposes one tenant's keys to another — one strike, and the shared-box model
  gets rebuilt on per-seat VMs or abandoned.
- Support exceeds **1 hour per seat per week** sustained for three weeks.
- Contribution margin below **40%** after real support data, with no path to 60% via seat caps.

---

# B. Sponsorship / support

## B.1 Who pays, and why

Individuals who use Winkit weekly and want it to keep existing; occasionally a company whose engineers rely
on it. The motivation is **reciprocity and continuity**, not access — which is why every perk must be
non-gating.

## B.2 Realistic conversion

| Metric | Value | Source |
|---|---|---|
| Sponsorship conversion (share of users who sponsor) | **0.1–1%** | earnifyhub, 2026-01-26 (estimate-grade) |
| Typical sponsor's monthly amount | **$5–$25** | TT Lab Blog, 2026-05-14 |
| CLI tool at 1,000–5,000 stars, Sponsors + OC combined | **$80–$800/mo** | Jake's Insights, 2026-04-08 |
| CLI tool at 3,000–8,000 stars | **$300–$800/mo** | same |
| CLI tool at 8,000+ stars | **$800–$2,500+/mo** | same |
| Repos with a sponsor button earning >$1,000/mo | **<0.05%** (67 of ~140,000) | same |
| Time to first dollar | **3–6 months** after star growth starts | same |

**So:** at a realistic 500–2,000 users and no stars yet, expect **$0–$150/mo**. Sponsorship is not a business
at this stage; it is a signal that the work matters, plus beer money for the VPS.

## B.3 Tiers that don't gate core

| Tier | Price | Perk |
|---|---|---|
| Supporter | $5/mo | Name in `SPONSORS.md`; the monthly "what shipped" note |
| Backer | $15/mo | Above + your name in the app's About panel |
| Sponsor | $50/mo | Above + priority triage on issues you open (not faster features) |
| Company | $250/mo | Logo in README + a named contact for security disclosures |

**Nothing here withholds a feature.** No early builds, no private repos, no "pro" core. The moment a sponsor
tier gates core, hard rule 1 breaks and the project's premise with it.

## B.4 Fees and tax (high level, not advice)

- **GitHub Sponsors**: **0% platform fee** for personal accounts, **≤6%** for organizations; payment
  processing still applies; payouts via Stripe Connect. Cheapest and lowest friction.
- **Open Collective**: host fee around **5%** (one source reports $0/$60/$320 plan tiers alongside), plus
  processing. Worth it only if there's more than one maintainer or a public ledger is itself the point.
- **Tax shape**: with GitHub Sponsors the maintainer receives income directly — it is taxable income, and
  there is no charitable-deduction receipt. Open Source Collective is a **501(c)(6)**, a business league,
  not a 501(c)(3); contributions are generally **not** deductible as charitable gifts. A sponsor's finance
  team will care about this more than the sponsor does.

## B.5 MVP (1 day, not 2 weeks)

`FUNDING.yml`, three tiers, a `SPONSORS.md`, and one honest post: what the VPS and domains actually cost per
month. The post is the entire conversion mechanism — people fund a specific, legible bill.

## B.6 Kill criteria

Under **$100/mo combined** at day 90 with 500+ real users ⇒ leave the button up, stop spending time on it,
and put the effort into A or C.

---

# C. Task / template packs + done-for-you setups

## C.1 Who pays, and why

Someone who believes the *outcome* but doesn't want to author the trajectory. They are buying a working
starting point and, at the top end, someone else's time.

## C.2 Catalog

The repo already has the substrate — a skill-pack registry (`src/lib/skillPacks/`), playbooks, procedures and
a gauntlet for verifying a pack against fixtures. That means a pack can ship with **evidence** rather than a
promise, which is the differentiator against a random prompt collection.

| Pack | Outcome | Price |
|---|---|---|
| Nightly dependency upgrade | Opens a green PR with deps bumped and tests run | $29 |
| CI flake hunter | Identifies the flaky test, retries with evidence | $29 |
| Issue triage → repro | Turns an issue into a failing test | $39 |
| Docs freshness bot | Finds stale docs against the code | $19 |
| Competitor/price watcher | Daily diff, emails a change summary | $29 |
| **Bundle (all five)** | | **$99** |
| **Done-for-you setup** | 60–90 min call, their repo wired, one pack proven on their code | **$299** |

## C.3 Delivery, refunds, support

- **Delivery:** a git repo per pack — `skillpack.json`, the trajectory, a fixture set, a 5-minute video, and
  the gauntlet output showing it passed. Push to a private repo, or a zip.
- **Refunds:** 14-day, no-questions on packs (near-zero COGS makes this cheap). Done-for-you: 50%
  non-refundable deposit, balance on delivery.
- **Support:** email, 2-business-day response, included for 30 days.

## C.4 Economics

| Item | $29 pack | $99 bundle | $299 setup |
|---|---|---|---|
| Payment fee (Paddle 5% + 50¢) | −$1.95 | −$5.45 | −$15.45 |
| COGS | ~$0 | ~$0 | ~$50 (90 min + prep, estimate) |
| Expected support (0.2 ticket × 20 min × $30) | −$2.00 | −$3.00 | −$5.00 |
| **Contribution** | **$25.05 (86%)** | **$90.55 (91%)** | **$228.55 (76%)** |

Margin is excellent. The problem is not margin, it is **volume and half-life**: packs get copied, shared, and
outdated, and the catalog must be re-verified whenever a provider rotates a model (see the
`free-provider-catalog-verification` doc — that happens monthly).

## C.5 Legal / ToS risks

- **Scraping packs** are the sharp edge: a "price watcher" that ignores a site's terms puts the *buyer* in
  breach, and us in the position of having sold the tool. Every pack needs a one-paragraph AUP check naming
  the site's terms.
- **Provider-terms coupling**: a pack built on Gemini free tier trains Google's models. Say so on the pack
  page — buyers care when it's their repo.
- **No outcome guarantees.** "Opens a green PR" must be phrased as *"this trajectory opened a green PR on the
  fixture repo"*, not *"will fix your dependencies."* Measured-claims rule applies to marketing copy.

## C.6 MVP (≤2 weeks)

Three packs (dependency upgrade, flake hunter, docs freshness), a pricing section on the site, Paddle or
Gumroad checkout, and the pack repos. Days 1–3 authoring, days 4–6 gauntlet runs, days 7–10 packaging and
landing copy, days 11–14 buffer.

## C.7 Kill criteria

Fewer than **5 sales in 30 days** after ~500 page views ⇒ the audience doesn't buy artifacts, only hosting.
Keep the free packs as documentation and stop selling.

---

# D. Recommendation

## D.1 Build A first

**Recommendation: the hosted always-on daemon tier (A).**

Five reasons, in order of weight:

1. **It monetizes the actual differentiator.** B sells gratitude; C sells files; A sells the one thing the
   product promises and nobody else gives away — *it keeps running.* "24/7" is in the first sentence of the
   product description. Charging for anything else while that sentence goes unmonetized is a mismatch.
2. **It has a moat made of competence, not content.** A task pack can be copied in an afternoon; container
   isolation, key custody, egress control, abuse defence and an uptime SLO cannot. The moat is also the
   *reason* the price is fair — the buyer is explicitly paying to not do that work.
3. **Recurring revenue with sublinear cost.** Infra is under $0.35/seat/month at every scale modelled. Every
   additional seat is ~97% contribution before support. C is one-time revenue that requires new content every
   month to sustain; B has a realistic ceiling of a few hundred dollars.
4. **It honours all four hard rules without strain.** Core stays free, we sell compute rather than quota,
   no ads, and the pricing page can state every number as measured.
5. **The kill criteria are crisp and cheap.** Ten invite seats and two weeks of build answers the only
   question that matters — *will someone pay for persistence?* — without touching the free product.

**Why not C first, despite faster first dollar:** it has no recurring revenue, it competes with free community
packs, and its half-life is one provider rotation. It is a good *onramp* to A (pack buyers already want runs
to finish), not a foundation.

**Why not B first, at all:** 3–6 months to first dollar and a ~$800/mo ceiling at realistic star counts. It
should run in the background because it costs a day, not because it is a plan.

## D.2 90-day plan

| Days | Milestone | Exit criteria |
|---|---|---|
| **1–7** | Containerize the daemon; per-seat volume + egress allowlist; provision script | One seat runs a 6h task with the laptop closed |
| **8–14** | Paddle checkout + webhook → provision; AUP/ToS; pricing section (core visibly free) | A stranger can pay $19 and get a URL |
| **15–21** | 10 invite-only seats; instrument uptime, runs ≥6h unattended, tickets | 10 seats live, dashboards exist |
| **22–30** | Fix the top 3 failure modes found in the first 10 seats | ≥50% of invited runs complete unattended |
| **31–45** | Self-serve launch; EEA/UK/CH Gemini guard; NVIDIA disabled on hosted | 5 paying seats |
| **46–60** | Status page + 99.5% SLO; backup/restore drill; key-rotation runbook | A restore drill passes, timed |
| **61–75** | Pro tier **only if** ≥5 seats ask for multi-seat; churn interview on every cancellation | Churn reason documented for 100% of cancels |
| **76–90** | Decide: invest or kill, against D.3 | Written decision with the metric attached |

## D.3 The metric that proves it

> **Paid seats that completed at least one unattended run of ≥6 hours in the last 7 days.**
>
> Target: **≥10 by day 90.**

This single number is chosen because it cannot be gamed and it proves three things at once:
- **Willingness to pay** — they are paying.
- **The promise is real** — the run finished without a human or a laptop.
- **It isn't a chat clone** — a chat box cannot produce a 6-hour unattended run.

Supporting numbers to track but not optimize: p95 seat uptime, share of started runs that finish unattended,
tickets per seat per week, contribution margin per tier.

## D.4 What would prove this wrong

Be explicit now, so the decision at day 90 isn't a negotiation with sunk cost:

- **Persistence is not worth $19 to this audience.** Signal: invitees try it, love it, and cancel because
  "my tasks finish in 10 minutes anyway." Then the 24h premise is a feature, not a product — pivot to C and
  make the hosted tier a $5 convenience add-on.
- **Support is the product.** Signal: >1 ticket/seat/week sustained. Then the margin is a fiction and the
  answer is a much higher price ($79+) with far fewer seats.
- **The free providers are the real churn cause.** Signal: cancellations cite "I ran out of Groq/Gemini quota
  on day 2." That is a *catalog* problem, not a monetization problem — and it's the one already documented
  with fixes in `docs/research/2026-12-free-provider-catalog-verification.md`. Fix that before raising price.
