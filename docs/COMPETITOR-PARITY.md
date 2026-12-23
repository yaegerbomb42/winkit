# Competitor clean-room parity spec

2026-12-22. Personal-admin-first (James pivot 22:58 CST): Winkit is for James
first — one admin, his providers, his compute, 24/7 long runs through the
website. This spec answers: can we copy Manus, Devin, AutoGPT, Skydive, Dot,
Muse, and Grok Bot, and what should we build?

Short answer: copy the **working system shape**, never the expression. Every
product below converges on the same architecture: persistent computer + browser
+ files + memory + routines + approvals + deliverables. That shape is an idea,
and ideas/functionality are generally not copyrightable. Their code, copy,
prompts, assets, names, and look-and-feel are protected. We rebuild behavior
from public documentation in our own code and words (clean room), and we adopt
permissively licensed open-source components with attribution where that is
faster than writing our own.

This is an engineering summary, not legal advice. Counsel review before any
commercial launch that leans on this analysis.

## Legal boundaries

### What is generally allowed

- Reimplementing publicly documented **behavior and features**: task intake,
  planning loops, sandbox computers, browser operation, checkpoints, approval
  gates, routines, memory files, delivery receipts. Functional ideas and
  methods are not protected by copyright.
- Using **permissively licensed code** (MIT, BSD, ISC, Apache-2.0) with
  attribution, license text, and NOTICE files preserved, pinned to a version.
- Interoperating through public APIs, MCP, and documented protocols.
- Describing competitors factually for comparison (nominative use), without
  implying endorsement.

### What is not allowed

- Copying proprietary **code, prompts, UI copy, icons, screenshots, or trade
  dress** (the distinctive look that identifies a product) from Manus, Devin,
  Skydive, Dot/Dots, Muse, or Grok Bot. All are proprietary hosted services;
  there is no license to their implementations.
- Using their **names or logos** as our product identity, or marketing that
  implies affiliation.
- **Source-available is not open source.** AutoGPT's platform code
  (`autogpt_platform/`) is PolyForm Shield 1.0.0: personal/internal use is
  permitted, providing a competing product is not. Winkit competes, so that
  code is inspiration-only. AutoGPT Classic and code outside the platform
  folder are MIT and copyable with attribution.
- GPL/AGPL/SSPL components (for example AgenticSeek GPL-3.0, FalkorDB SSPL)
  are inspiration-only unless we accept copyleft obligations deliberately.
- Scraping or reverse engineering in violation of a service's terms, bypassing
  access controls, or extracting non-public behavior. Public docs, public
  marketing, and our own legitimate use as a customer are the clean-room
  inputs. Anything learned under NDA or from leaked material is excluded.
- Patent risk is separate from copyright: a clean-room reimplementation can
  still infringe a patent. No specific patent is identified here; this is a
  reason for counsel review before scale, not a blocker for personal use.

### Clean-room procedure for Winkit lanes

1. Spec writer reads public docs/marketing only, writes behavior in our words
   (this document). No competitor code, prompts, or assets enter the repo.
2. Implementer builds from the spec and Winkit's own architecture.
3. Permissive components adopted deliberately: record project, license,
   version pin, and attribution in THIRD_PARTY_NOTICES in the same PR.
4. Names in UI/marketing are ours. Competitor names appear only in internal
   docs like this one and factual comparisons.

### License table

| System | Code status | What we may take |
| --- | --- | --- |
| Manus | Proprietary hosted | Behavior only. OpenManus (separate project, MIT) is copyable with attribution; it is not Manus code. |
| Devin (Cognition) | Proprietary hosted | Behavior only. OpenHands (MIT) covers similar coding-agent ground. |
| AutoGPT | Classic MIT; platform PolyForm Shield | Classic/Forge/benchmark MIT copyable; platform inspiration-only (competing use barred). |
| Skydive | Proprietary hosted; winding down (agents stop 2027-01-04 per public notice) | Behavior only. Its shutdown is a market signal, see below. |
| Dot (New Computer) | Proprietary app | Behavior only (memory companion). |
| Dots (OpenAI) | Proprietary hosted | Behavior only. Ambiguity note: James said "dot"; both products are covered. |
| Muse (Meta) | Proprietary hosted | Behavior only. We are a user, not a licensee of its implementation. |
| Grok Bot (xAI/SpaceXSI) | Proprietary hosted | Behavior only. |

Permissive building blocks already vetted for Winkit (see OSS analysis
2026-12-22): OpenCode (MIT), Pi (MIT), Codex CLI (Apache-2.0), Aider/Cline/
Goose (Apache-2.0), OpenHands (MIT), Browser Use library (MIT), Cua Driver
(MIT), models.dev (MIT, already in use), OpenManus (MIT), AutoGPT Classic
(MIT). Adapter-only, never copied: Claude Code, Droid.

## The convergent working system

All seven products are the same machine with different emphasis:

1. **Intake everywhere.** Web task box, plus email, Slack, iMessage/SMS,
   calendar/ticket assignment, API/webhook. The agent has an identity and an
   inbox, not just a chat window.
2. **A persistent computer.** One cloud machine per user/agent: browser,
   filesystem, terminal, installed tools, logged-in sessions. Work continues
   with the laptop closed; idle machines hibernate/snapshot and resume.
3. **Plan, then act, visibly.** Decomposition into steps, live trajectory,
   user can watch, redirect, take over the browser/editor, hand control back.
4. **Tools in layers.** Connectors/MCP first, browser operation for everything
   without an API, shell/code for everything else. Credentials injected by
   reference/proxy so the model never sees raw secrets.
5. **Memory that compounds.** Preferences, people, projects, corrections, work
   summaries; file-based and editable in the best implementations (Skydive
   git-backed memory files, Muse editable memory), opaque in the worst
   (Dots notes not individually viewable/deletable).
6. **Routines.** Scheduled and event-triggered recurring work: briefings,
   watches, inbox triage, PR QA. Skills/playbooks are saved procedures;
   Grok Bot and Manus let users teach by demonstration.
7. **Approvals at the boundary.** Consequential actions (send, spend, publish,
   delete) pause for Allow once / Always allow / Deny, increasingly with a
   model-judged auto-review layer and prose boundaries.
8. **Deliverables, not chat.** Reports, decks, sheets, sites, apps, PRs,
   videos — files or live links, with a receipt of what was done.
9. **Parallelism.** Multiple tasks/bots/subagents at once on the shared
   computer, handing work to each other.

Where they differ is emphasis: Devin is a coding employee (PR-native), Manus a
general deliverable factory, AutoGPT a visual workflow builder, Skydive team
coworkers per role, Dot a memory companion, Dots/Muse/Grok Bot a personal
always-on agent with channels and routines.

Market signal worth naming: Skydive is winding down despite shipping much of
this shape well. The shape is necessary, not sufficient. Distribution and one
finished core loop for a real user remain the binding constraint — for
personal-admin Winkit, that user is James and the loop is his daily work.

## Feature matrix

Legend: ● shipped/public, ◐ partial or limited, ○ absent/not documented,
? unverified from public sources. Winkit column is honest current state
2026-12-22, merged-and-live only; in-flight PRs noted.

| Capability | Manus | Devin | AutoGPT | Skydive | Dot/Dots | Muse | Grok Bot | Winkit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Task box, async background run | ● | ● | ● | ● | ● | ● | ● | ● browser tab or paired daemon; mode honesty shipped |
| Persistent computer per user | ● cloud | ● VM/session | ◐ self-host | ● per agent | ● Dots cloud | ● Secure VM | ● shared per account | ◐ VPS runner + paired daemon; no per-admin persistent desktop yet (admin lane #661 in flight) |
| Browser operation, logged-in sessions | ● | ● | ◐ blocks | ● | ● Dots | ● watch/takeover | ● | ○ no signed-in browser operator yet |
| Shell/code/files in sandbox | ● | ● | ● | ● | ● Dots | ● | ● | ● daemon/runner, hardened containers secondary |
| Visible plan/trajectory, redirect/takeover | ● | ● IDE+shell+browser | ◐ node I/O | ◐ | ◐ | ● | ● per-bot screen | ● trajectory/checkpoints/replay; takeover partial |
| Checkpoints, resume without re-acting | ? | ◐ snapshots | ◐ | ◐ git state | ? | ◐ | ? | ● journal, UNCERTAIN resume, replay hash chain — ahead of pack |
| Approvals for consequential actions | ◐ | ◐ | ● HITL gates | ● send approval | ● rules | ● approval cards | ● allow/deny/auto-review | ● payload-bound grants — ahead of pack |
| Delivery receipt / proof or UNCERTAIN | ○ | ◐ PR+tests | ○ | ○ | ○ | ◐ activity | ◐ audit (enterprise) | ● receipt shipped; verified-or-UNCERTAIN is our wedge |
| Deliverable studio (docs/decks/sheets/sites/video) | ● Studio | ◐ code/PR | ◐ blocks | ◐ files | ◐ | ● artifacts/spaces | ◐ files | ○ output view only; no doc/deck/sheet generators |
| PR-native coding loop | ◐ | ● | ◐ | ◐ | ◐ | ◐ | ◐ via build agents | ◐ famous-job path; not PR-native end to end |
| Memory: preferences/people/projects | ● projects | ● skills/knowledge | ◐ pgvector | ● git files editable | ● Dot core; Dots opaque | ● editable | ● per-bot, not inspectable in beta | ◐ local vault/imports; not reliably in run prompts (gap #5) |
| Routines: schedule | ● | ● bots | ● cron | ● | ● | ● | ● up to 50/bot | ◐ scheduler queue exists; admin routines UI missing |
| Routines: event triggers | ● email/Slack/calendar | ● Slack/Linear/Jira | ● webhooks | ◐ | ● Dots | ◐ | ● many | ○ no event intake |
| Channels: email/Slack/iMessage intake | ● email/Slack | ● Slack | ◐ | ● all | ● Dots Slack/email | ● WhatsApp/app | ● apps | ○ website only |
| Skills/playbooks, teach by demonstration | ● skills | ● SKILL.md | ● agents/blocks | ◐ role description | ○ | ● skills | ● teach-a-task | ◐ skills/MCP partial; no demonstration capture |
| Connectors/MCP catalog | ● + Zapier | ● marketplace + MCP server | ● 200+ blocks | ● | ● Dots 4000+ plugins claimed | ● connectors | ● marketplace | ◐ connectors partial; OAuth inert pending registration |
| Credential proxy, model never sees secrets | ◐ | ◐ | ◐ | ● network injection | ◐ | ● vault/surrogate | ● Vault by reference | ● secret proxy + payload-bound approvals |
| Multi-model / BYO key | ● Flex BYO | ○ own mix | ● many models | ◐ 0% markup claim | ○ | ○ | ○ xAI only | ● 330-provider picker, BYO keys, routing — ahead of pack |
| Parallel agents/subagents | ● Wide Research | ● parallel sessions | ● sub-agent blocks | ● team handoff | ◐ | ● subagents | ● parallel bots | ◐ multi-context library; daemon roles unwired (gap #6) |
| Visual workflow builder | ○ | ○ | ● canvas | ○ | ○ | ○ | ○ | ○ and not planned; task-first is our shape |
| Phone calls / wallet / purchases | ○ | ○ | ○ | ○ | ○ | ● | ◐ buy within limit | ○ not personal-admin priority |
| Self-host / own compute | ○ | ◐ CLI/desktop | ● Docker | ○ | ○ | ◐ Mac control | ◐ local execution option | ● paired daemon, VPS, local models — ahead of pack |
| Cost caps with hard stop | ◐ credits | ◐ metered | ◐ per-block cost | ◐ | ◐ plan | ◐ | ◐ plan | ● pause-and-ask at cap, 2x ceiling |

## What Winkit already has that matters

- **Proof discipline nobody else ships:** verified-or-UNCERTAIN, delivery
  receipt, journal replay, resume that refuses to blindly re-act, approvals
  bound to the exact payload. Competitors optimize for looking finished.
- **Model freedom:** 330 providers, BYO keys, free/local models, routing by
  cost/capability, TPM-aware budgeting in flight. Everyone else locks models.
- **Own compute:** paired daemon and VPS runner; no hosted-computer rent.
- **Real-key loop proven** 2026-12-22: 92 input tokens tiny-proof, replay ok.

## What is missing, in personal-admin value order

1. **Admin home base.** Login, provider vault entry, one persistent workspace
   on James's compute that survives tab close and reboot. (#661 in flight;
   this is the persistent-computer row, our biggest parity hole.)
2. **Signed-in browser operator.** Watchable, takeover-capable browser on the
   admin machine for sites without APIs. Adopt Browser Use (MIT) as library,
   our own session/approval shell. This unlocks most competitor demos.
3. **Memory in the loop.** Editable memory files (preferences, people,
   projects, corrections) actually injected into run prompts with provenance,
   export, delete. Skydive/Muse shape, our implementation. Closes gap #5.
4. **Routines UI + event intake.** Schedule and webhook/email triggers for
   recurring admin work, run history, pause, budget per routine. Scheduler
   core exists; surface and triggers do not.
5. **Deliverable generators.** Report/deck/sheet/site outputs as files with
   receipt, starting with research brief and repo analysis. Manus Studio
   shape, minimal slice.
6. **Channels.** Email-to-task first (own inbox), then Slack/iMessage if
   James actually uses them. Intake identity beats another dashboard.
7. **Skills from successful runs.** Save a finished trajectory as a named
   procedure, rerun with new inputs; demonstration capture later.
8. **PR-native coding loop.** Issue/link in, branch, tests, PR out, receipt
   attached. Devin shape; famous-job is the seed.
9. **Parallel visible workers.** Daemon roles as phases with separate
   contexts (gap #6), Wide-Research-style fan-out for research tasks.
10. **Connector depth.** GitHub/Google OAuth registration (James tap), then
    Gmail/Calendar/Drive/Notion/Slack as admin connectors with scoped grants.

Explicitly not building: visual block canvas (AutoGPT shape, wrong for
task-first), phone calls/wallet, marketplace, multi-tenant team features,
another provider catalog, VM-first surfaces.

## Build order (personal-admin-first)

- **Now:** finish #661 admin account + provider entry; TPM budgeting #662;
  queue integration (conflicting green PRs rebased by owners).
- **Next:** browser operator slice (Browser Use MIT, watch/takeover, approval
  before consequential clicks); memory files in run prompts.
- **Then:** routines UI + email/webhook intake; deliverable generators
  (brief, deck, sheet); skill save/rerun.
- **Later:** PR-native loop, parallel roles, connector depth, channels.
- **Gate for each slice:** James uses it for a real task within a week, or it
  stops. Personal product, personal proof. ST7 becomes: James's second
  distinct task, then tenth.

## Sources (public, checked 2026-12-22)

- Manus product/docs summaries and Manus 2.0 coverage; OpenManus repo
  (FoundationAgents, MIT) license and README.
- Devin docs summaries (docs.devin.ai via secondary coverage), Cognition
  product pages.
- AutoGPT repo README/docs license overview: platform PolyForm Shield,
  Classic MIT.
- Skydive docs FAQ/memory/routines pages; wind-down notice coverage
  2026-12-04.
- Dot (New Computer) memory architecture talks/coverage; OpenAI Dots launch
  coverage and help summaries.
- Muse product/help coverage: Secure VM, memory, schedules, approvals.
- Grok Bot docs summaries (docs.x.ai via secondary coverage): bots, routines,
  teach-a-task, approvals, shared computer.

Secondary coverage was used where primary docs are behind accounts; claims
marked ? or ◐ reflect that uncertainty. Re-verify before external publication.

## Overnight power-user build plan (effort + acceptance)

Priority assumes one personal admin, runs on James's compute, value measured by a real overnight task completing safely. Estimates are engineering days for an initial vertical slice, not promises; validation/James-only operations may add calendar time.

| Order | Gap / deliverable | Effort | Acceptance tests |
|---:|---|---:|---|
| 1 | Persistent admin home base: auth, encrypted provider entry, durable workspace and detached runs | 5–10 days | tab/browser close does not stop run; daemon restart recovers state; workspace and identity isolation; no key appears in logs, API payload echoes, or model context; unknown outcome is visibly `UNCERTAIN`; stranger cannot access admin routes |
| 2 | Browser operator with visible watch/takeover | 5–8 days | signed-in profile isolated to admin; browser actions logged; takeover pauses automation; consequential submit/send/purchase requires payload-bound approval; malicious page cannot grant itself permission; cancel stops action tree; resume revalidates current page |
| 3 | Memory files in run context | 3–5 days | user can inspect/edit/export/delete each item; provenance and last-used shown; prompt injection in imported memory remains data; deletion prevents reinjection; only selected admin workspace is loaded |
| 4 | Schedules and event intake | 5–8 days | timezone/DST and duplicate-trigger tests; per-routine budget/deadline; pause/disable works immediately; webhook auth/replay protection; retry is idempotent; each execution has receipt and alert |
| 5 | Verified deliverable slice (research brief, then repo analysis) | 4–7 days | output file downloadable and reopenable; source links validated; generated artifact separated from external side effects; receipt distinguishes verified from uncertain; failure produces no fabricated deliverable |
| 6 | Email-to-task intake | 4–7 days | sender allowlist and signed/verified intake; attachment scanning/size limits; explicit budget/deadline; no send/reply without approval; dedupe and audit; opt-out/pause |
| 7 | Save successful runs as skills | 3–5 days | user reviews/edits skill before save; secrets and personal data scrubbed; rerun takes typed inputs; version/diff and rollback; skill cannot widen tool permissions |
| 8 | PR-native coding loop | 5–9 days | user-selected repo/branch; no implicit push/merge; tests and diff attached; worktree isolation; credentials scoped; failed run leaves branch recoverable; receipt links exact commit/PR |
| 9 | Parallel visible workers | 6–10 days | shared deadline/budget ceiling enforced; isolated contexts; cancellation propagates; aggregate receipt accounts for all workers; no worker can self-authorize; deterministic partial-failure report |
| 10 | Connector depth (GitHub then Google services) | 5–10 days each | OAuth scopes minimized; revoke takes effect; token never enters prompts/logs; user sees exact action before approval; rate limits/retries safe; connector outage cannot claim completion |

**Build order adjustment:** finish already-in-flight admin/persistence and reliability work before adding new surfaces. Browser operation unlocks the broadest non-API task set, but must not outrank identity/session isolation and approval safety. Memory and routines compound daily value after the persistent base is proven. Build one deliverable type at a time. A gate for each slice: James completes a distinct real task within a week; otherwise pause scope expansion.

## Public-source register and claim confidence

The original matrix above is a qualitative synthesis, not a feature-by-feature citation ledger. Treat any unlinked or account-gated competitor detail as provisional; do not reuse as external marketing fact until checked. Public entry points for follow-up verification:

- Manus: [product](https://manus.im/), [help center](https://help.manus.im/).
- Devin: [product](https://devin.ai/), [documentation](https://docs.devin.ai/).
- AutoGPT: [product](https://agpt.co/), [upstream repository and license](https://github.com/Significant-Gravitas/AutoGPT).
- Skydive: [product](https://www.skydive.com/). Historical wind-down statement and date require preserving the original dated public notice; independently reverify before citing externally.
- Dot (New Computer): [New Computer](https://new.computer/). Distinguish this from OpenAI's separately named Dots; do not combine their claims as if one product.
- Muse: Meta public product entry [Meta AI](https://www.meta.ai/); detailed Muse functionality is rollout/account dependent and should be marked unverified absent a dated first-party page.
- Grok: [xAI](https://x.ai/), [xAI docs](https://docs.x.ai/). Bot feature availability may differ by plan/region/account.

Winkit evidence pointers (relative file and line locations are intentionally more stable than copied claims): `docs/CEO-BOARD.md` personal-admin claim and gate; `docs/computer-control.md` adapter/capability boundary; `docs/architecture/current-state.md`; `docs/adapter-conformance.md`; `docs/templates-scheduling.md`; `docs/personal-admin.md`; `docs/OSS-ADOPTION.md`; and `assets/studio.css` for visual implementation. To satisfy a strict audit trail, record exact file:line plus test name/commit for each Winkit matrix cell during implementation. Do not call the matrix “merged and live” for in-flight or not-live-verified work.

## Evidence quality correction

The capability cells above summarize prior public research but do not attach a URL to each individual cell. Their symbols mean qualitative public signal, not verified parity; `?`, `◐`, and `○` are uncertainty/partial/undocumented, not claims that a feature definitively does not exist. Verify high-impact cells from primary docs or a legitimate product session and record access date, plan, region, and rollout. No source text, screenshots, or proprietary assets are reproduced here.

## Verification pass 2026-12-22 (external draft reconciled)

Method: Winkit cells below were checked against source on main (not PR
descriptions); competitor cells were rechecked against official docs where
publicly reachable. `Y` = source supports it, `P` = partial/limited,
`?` = not checked against an official source (does not mean missing),
`missing` = checked, not present. Name assumptions from the external draft
are retained as assumptions, not facts: "Dot" may mean OpenAI dots;
"Skydive" names two different products (a voice-driven Mac-control product
and a separate cloud-agent platform). Both readings stay in the matrix
above until James confirms which he meant.

### Draft rows, verified

| Capability | Winkit | Source evidence |
| --- | --- | --- |
| Own persistent computer | P | Per-user workspace lifecycle `server/winkit/daemon/computer/lifecycle.mjs:6`, admin seeding `server/winkit/daemon/admin-auth.mjs:122`; admin account merged (#661) but not yet seeded live, so no persistent admin desktop is proven yet |
| Browser / computer use | P | Broker + takeover `server/winkit/daemon/computer/broker.mjs:95`, adapter registry `server/winkit/daemon/computer/adapters.mjs:15`; no signed-in browser operator proven end to end |
| Watch or take over | P | `hitlTakeOver` wiring `server/winkit/public/winkit.mjs:7484`, broker takeover `server/winkit/daemon/computer/broker.mjs:95` |
| Scheduled runs | P | Recurring specs incl. IANA time zones `server/winkit/daemon/runs/recurring.mjs:7`, pump enqueues into durable queue `server/winkit/daemon/runs/recurring-pump.mjs:2`, wired in daemon `server/winkit/public/winkit.mjs:121`; admin routines UI still missing |
| Event triggers | P | Webhook/channel seams exist (`server/winkit/daemon/platform/webhook-service.mjs`, `server/winkit/daemon/channels/adapter.mjs:80` allowlist deny-by-default); no email/Slack task intake proven |
| Action approvals | Y | Secret-proxy gate passes payload `server/winkit/public/winkit.mjs:2062`, grant consumption `server/winkit/public/winkit.mjs:15492`; payload-bound, tamper/replay denied in tests |
| User-set spend cap | Y | `maxBudgetUsd` consumed by daemon `server/winkit/public/winkit.mjs:20258`, quota envelope `server/winkit/daemon/runs/resource-controller.mjs:7`; pause-and-ask UNCERTAIN at cap, 2x absolute ceiling (#640) |
| State survives idle/restart | P | Durable checkpoints `server/winkit/daemon/runs/checkpoints.mjs:5`, persistent engine resume `server/winkit/daemon/runs/persistent.mjs:6`, journal-gap UNCERTAIN `server/winkit/daemon/runs/continuity.mjs:327`; kill-daemon-mid-run proof not yet run |
| Memory across tasks | P | Learning loop from verified outcomes `server/winkit/daemon/runs/learning.mjs:1`, local vault/imports; memory reliably injected into run prompts is not proven (gap #5) |
| App connectors | P | Connector/MCP wiring `server/winkit/public/winkit.mjs:172` and `:1921`; GitHub/Google OAuth inert pending registration |

Competitor cells from the draft that official docs now support: Manus
Automations (schedule + connected-app triggers) and purchasable Cloud
Computer (manus.im/docs/automations, manus.im/features/cloud-computer);
Devin Automations with schedule/event triggers and usage budgets that stop
work (docs.devin.ai/product-guides/automations,
docs.devin.ai/admin/billing/budgets); Grok Bot shared persistent cloud
computer, routines, approvals/auto-review, unattended approvals expiring
after about 30 minutes (docs.grok.com/grok-bot/faq,
docs.grok.com/grok-bot/security/approvals-and-auto-review); AutoGPT
schedules/triggers/routines and per-Expert spend cap (agpt.co/blog/
ai-agents-on-autopilot). Muse, dots, and both Skydive readings remain
secondary-source only in this pass: their cells stay `?`/partial until
official docs are checked. Pricing figures in the draft are not carried
forward; they were third-party and change often.

### Build-order status (draft items 1-7, checked 2026-12-22)

1. **Deploy main + one overnight run: not proven.** Live health matched
   main at check time, but no 8-hour unattended run ending in a receipt
   has been run. This is still the P0 proof.
2. **Resume after daemon restart: code present, proof pending.**
   Checkpoints/persistent/continuity above; acceptance test (kill daemon
   mid-run, no repeated side effect, approvals stay pending) not yet run.
   James's own earlier checkpoint-resume design (prior repo, PR #45) is
   worth rereading before building more here.
3. **Hard deadline + token/dollar cap: done.** #640, evidence above.
   Overshoot is bounded by the in-flight call; provider-side limit remains
   the ultimate guard, stated in UI copy.
4. **Approvals wait + notify: partial.** Grants persist and bind exact
   payload; notification sender exists but is default-off and env-configured
   (`server/winkit/daemon/runs/notify-sender.mjs:2`). One-notification and
   independent-work-continues acceptance not proven.
5. **Egress/action gate separate from worker: partial-to-strong.**
   Allowlist egress `server/winkit/daemon/computer/egress.mjs:39`,
   secret proxy path sanitization `server/winkit/public/winkit.mjs:2006`;
   honest limit recorded in source: allowlist network filtering is assumed
   pre-created (`server/winkit/daemon/computer/container-spec.mjs:51`).
   Injected-page acceptance test not yet run.
6. **Schedules + triggers: schedules core done, triggers partial.**
   Missed/overlap policies exist (`server/winkit/daemon/runs/recurring.mjs:18`);
   fire-with-no-browser and missed-during-sleep-runs-once acceptance not
   yet proven live; event intake is the missing half.
7. **Morning report: partial.** Delivery receipt shipped
   (`assets/delivery-receipt.js:22` states, `:72` checkpoints/evidence);
   one aggregate morning screen (output + evidence + spend + pending
   approvals + UNCERTAIN) does not exist yet.

Net: items 3 done; 2/5/6 mostly built, acceptance proofs owed; 4/7 partial;
1 is the gate. Next proof, in order: seed admin, paste pool key, run the
overnight acceptance, then kill-daemon resume acceptance.
