# Competitor parity — product/behavior teardown (clean-room)

Audit date: 2026-12-23. Base: `main` @ 81c4cd7 (+ this branch). Lane: competitor research (claimed on `docs/CEO-BOARD.md`).
Scope: one admin, many models, 24/7 long runs on James's compute via winkit.live. Parity core loop first; UNCERTAIN, token economy and multi-model routing are the differentiators on top.

## 0. Legal boundary (applies to this file and its siblings)

- Allowed: behavior, feature shape, UX patterns, observed pricing/limits and observed colour values, studied from public docs, help pages, changelogs, demos and live product behavior, then restated here in our own words.
- Not allowed and not done: copying proprietary source, marketing text, logos, icons, illustrations or other assets. Quoted strings are limited to product/feature names needed to identify a thing.
- Permissive OSS (MIT/Apache-2.0/BSD/ISC) may be adopted with attribution + license notice (see `docs/OSS-ADOPTION.md`, `THIRD_PARTY_NOTICES.md`).
- GPL/AGPL/source-available (incl. Polyform Shield, FSL) = inspiration only, no code.
- No competitor was logged into or probed with credentials. Where only a third-party write-up was available the line says **(secondary)** and must be re-checked against the vendor page before any pricing decision.

## 1. Who "Muse / Grok Bot / Dot / Skydive" are

The brief's names are ambiguous, and `docs/computer-control.md` (line 2) says "No Freedive/Skyfall/Freefall product found". Resolved by search on 2026-12-23:

| Name | Resolved to | Source |
|---|---|---|
| Manus | Manus autonomous cloud agent | https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus |
| Devin | Cognition's software-engineering agent | https://docs.devin.ai/work-with-devin/advanced-capabilities |
| Muse | Meta's personal agent (Sept 2026, Muse Spark model) | https://en.wikipedia.org/wiki/Muse_(AI_agent) (secondary), https://www.deeplearning.ai/the-batch/how-to-secure-agents-for-the-masses (secondary) |
| Grok Bot | xAI's Bot with routines on a persistent cloud computer | https://www.grokbottemplates.dev/routines-and-tasks (secondary, third-party site; no xAI primary page was fetched) |
| Dot | OpenAI "dots": personal always-on agents with their own cloud computer | https://help.openai.com/en/articles/20001530-getting-started-with-your-dot |
| Skydive | OpenAI Skydive: live computer use on the user's own desktop (not the unrelated skydive.com agent platform, https://www.skydive.com/start) | https://castle.io/blog/openai-skydive-when-humans-and-ai-agents-share-the-same-browser (secondary), https://skydivy.com/skydive-vs-dots/ (secondary, unofficial) |
| AutoGPT | Significant Gravitas AutoGPT Platform (+ MIT classic) | https://agpt.co/docs/platform/using-the-platform/getting-started-cloud |

Naming collision to avoid: `docs/CEO-BOARD.md` uses "Muse" and "Grok Bot" for internal agent lanes. In this file those words mean the products above.

## 2. Per-competitor teardown (observed, restated)

One claim per bullet, one source per claim.

### Manus
- Intake/plan: generates a task plan; Plan Mode lets the user edit it before it runs; Branch starts a parallel session from any message (secondary: https://www.taskade.com/blog/manus-ai-review).
- Sandbox/computer: temporary cloud VM per task; optional always-on Cloud Computer add-on; a desktop app where each command needs approval; a Browser Operator extension that works in the user's own signed-in Chrome/Edge per task (secondary: https://agenticindex.io/vendors/manus, https://www.jahanzaib.ai/blog/manus-ai-agent-what-it-does-pricing-alternatives).
- Browser: cloud browser keeps a session after one sign-in and asks the user to take over for CAPTCHAs (taskade, secondary).
- Parallelism: Wide Research fans a list out to many sub-agents, each with its own context (agenticindex, secondary).
- Scheduling: Automations run on a schedule or on events (mail, GitHub PR, Shopify refund, webhooks); a test run exists; supported actions such as sending wait for confirmation; a REST API exposes events and pending confirmations (agenticindex, secondary).
- Memory: workspaces keep shared instructions and files for new tasks (agenticindex, secondary).
- Pricing/limits: Free = 300 credits/day, 1 concurrent task, 2 scheduled automations; Pro from $20/mo for 4,000 credits, 20 concurrent + 20 scheduled (primary: https://help.manus.im/en/articles/11711111-what-is-the-current-membership-pricing-for-manus). Credits burn on tokens, VM time and third-party calls; balance can go below zero and blocks new tasks (jahanzaib, secondary).
- Failure: tasks that fail on their side get credits refunded (jahanzaib, secondary). No uncertain-outcome state found.

### Devin
- Intake/plan: can launch managed child sessions with their own prompts, skills, tags and ACU limits, and is woken when a child finishes or needs input (primary: https://docs.devin.ai/work-with-devin/advanced-capabilities).
- Sandbox: each session is its own Linux VM booted from a snapshot; idle sessions sleep and wake on a message (secondary: https://sharkly.ai/blog/how-devin-works/). Customer-hosted "Outposts" exist (same source, secondary).
- Memory/context: Knowledge (trigger-matched notes) and Playbooks are being replaced by Skills (a `SKILL.md` procedure); accounts created since 2026-10-24 start with Skills (sharkly; https://www.honeyhive.ai/learn/devin-ai, both secondary).
- Scheduling: recurring (cron) and one-time scheduled sessions, also creatable via the Devin MCP server (advanced-capabilities, primary).
- Pricing: Free / Pro $20 / Max $200 / Teams $80 flat; self-serve = quota then prepaid credits; Enterprise billed in ACUs; waiting time is not billed (sharkly, honeyhive, https://rationalgo.ai/resources/app-builder/pricing-guides/devin-acu-agent-compute-units-explained, all secondary).
- Failure: Session Insights shows what a task consumed (rationalgo, secondary). No uncertain-outcome state found.

### Muse (Meta) — all secondary
- Per-user isolated persistent Linux VM with a browser the user can watch; a separate monitor ("Sentinel") governs read vs write access per service (Wikipedia, The Batch).
- Background operation after the app closes; scheduled and event-triggered; editable/forgettable memory; activity log; outputs include documents, PDFs, pages, dashboards (The Batch).
- Approvals: sending email and purchases always need user verification; approval scope can be one action, session, task, time span or all future; purchases on unfamiliar sites use single-use cards (The Batch).
- Pricing: Free / $20 / $100 tiers metered in tokens per week (The Batch). US-only at launch; EU from 2026-12-07 (Wikipedia).
- Failure: no uncertain-outcome state found. Amazon blocked it for undeclared agent access (Wikipedia) — agent identity is a product risk.

### Grok Bot (xAI) — all secondary
- Routines: schedule (>= 5 min) or event triggers (email, Slack, GitHub, Linear, Sentry, PagerDuty, webhook) on the Bot's persistent cloud computer; 50 routines per Bot; hourly run caps; test-run button; every run draws from the weekly usage pool (https://www.grokbottemplates.dev/routines-and-tasks, https://aimoneylabjuliangoldie.com/blog/grok-bot-routines/).
- Approvals: Auto Review + Custom Rules; background approval cards expire after 30 minutes (grokbottemplates).
- Plans: not on Free/Plus; Premium $30, Super $100, Ultra $200 (grokbottemplates).

### Dot (OpenAI dots) — primary
- Intake: a standing responsibility rather than a one-shot task; keeps working between conversations (https://help.openai.com/en/articles/20001530-getting-started-with-your-dot).
- Sandbox: own cloud computer + browser; split-pane view with Take over / Return control; optional local-computer access that starts off and needs explicit Allow; that computer must be online with the app open (same page).
- Scheduling: reminders and recurring checks; the dot can pause and wake itself; Activity view and Scheduled list (same page).
- Approvals (https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs): four rule levels (act freely / act when told / ask first / hand to user); password changes and money transfers are always handed to the user; advance approval must be specific (one channel, one kind, one time); a separate review step checks consequential actions.

### Skydive (OpenAI) — secondary
- Live computer use on the user's own Mac/Windows desktop with the screen streamed in real time; the user watches and can redirect (https://skydivy.com/skydive-vs-dots/, castle.io). Needs screen-recording and accessibility permissions (castle.io).
- Positioning: interactive, not overnight. Relevant to us only as a takeover/observation UX reference.

### AutoGPT Platform
- Surfaces: AutoPilot (chat to agent), Agents (runs, cost, approvals), Marketplace, Build (block canvas); credit wallet for metered blocks (primary: https://agpt.co/docs/platform/using-the-platform/getting-started-cloud).
- Marketplace: curated community agents; add to library; duplicate to edit (primary: https://agpt.co/docs/platform/using-the-platform/marketplace).
- Run on demand, schedule or trigger; AutoPilot action gating Ask First / Auto / Unsupervised in beta v0.8.2 (secondary: https://tomrochette.com/agents/orchestration/autogpt/).
- License split: `autogpt_platform/` is Polyform Shield, everything else MIT (root LICENSE of Significant-Gravitas/AutoGPT, read 2026-12-23). Platform = **inspiration only**.

## 3. Feature matrix

Cell = what the competitor is observed to do (see §2 for sources). Last column = Winkit status **HAS / PARTIAL / MISSING** with file:line evidence (paths from repo root; `d/` = `server/winkit/daemon/`; `sw/` = `server/winkit/`).

| Capability | Manus | Devin | Muse | Grok Bot | Dot | Skydive | AutoGPT | Winkit |
|---|---|---|---|---|---|---|---|---|
| Task intake | chat goal | web/API/CLI | chat/WhatsApp | chat | standing responsibility | live chat | chat or canvas | **HAS** one task bar + deadline picker `assets/studio.js:76`, `index.html:392`; admin `POST /admin/runs` (`docs/personal-admin.md`) |
| Planning display | plan + editable Plan Mode | step timeline | activity log | run records | Activity view | live screen | per-block run view | **PARTIAL** Progress card `assets/studio.js:78`, types `sw/src/lib/trajectory.ts:19`; no pre-run plan edit |
| Sandbox / computer | cloud VM, Cloud Computer add-on, local app | VM per session from snapshot | per-user VM | persistent cloud computer | own cloud computer + optional local | user's desktop | server blocks | **PARTIAL** optional local VM/container `d/computer/lifecycle.mjs:29`; shell jail via `unshare` `d/tools/terminal.mjs:7-11`; hosted VM off (`README.md` proof table: vmAttach:false) |
| Browser use | cloud browser + own-browser extension | in-VM browser | VM browser, watchable | cloud browser | cloud browser, take over | user's Chrome | browser blocks | **PARTIAL** `d/tools/browser.mjs:236`; grounding AX>DOM>CDP>vision `d/computer/adapters.mjs:215`; no signed-in-user-browser extension |
| Tool set | broad | broad | broad + connectors | apps + MCP | plugins | any desktop app | blocks | **HAS** 20+ implemented tools: `code.patch` `d/tools/coding.mjs:202`, `docs.generate` `d/tools/docs.mjs:426`, `terminal.sandbox` `d/tools/terminal.mjs:829`, `computer.loop` `d/tools/computer-loop.mjs:236`, data/media/comms/calendar/monitor |
| File / workspace | task files, workspaces | VM disk + repos | VM storage | cloud computer | cloud files | local files | none | **HAS** path jail `d/tools/coding.mjs:14`, atomic multi-file patch `applyPatchesAtomic`, git checkpoint/rollback `d/tools/code-loop.mjs:138,154` |
| Checkpoints / resume | credit refund on failure | snapshots + sleep/wake | persistent VM | persistent computer | pause/wake | n/a | rerun | **HAS** durable checkpoints, terminal state absorbing `d/runs/checkpoints.mjs:76,210`; journal `d/runs/journal.mjs:225`; persistent chains `d/runs/persistent.mjs:44`; `tests/checkpoint-resume.test.mjs` |
| Approvals / HITL | per-command, confirm-before-send | child input requests | always for email/purchase, scoped | Auto Review cards (30 min expiry) | 4-level rules + review step | user present | Ask First/Auto/Unsupervised | **HAS** exactly-once queue `d/platform/approvals.mjs:95`; risk classes `d/tools/computer-loop.mjs:9-12`; takeover state machine `d/computer/adapters.mjs:330-344`; Telegram approval keyboard `d/channels/telegram.mjs:9`. **PARTIAL**: Claude-engine stream flagged post-hoc, not gated (`docs/walkaway.md` honest limits) |
| Deliverable format | docs, sheets, slides, sites | PRs, code | docs/PDF/pages/dashboards | messages, run record | files, messages | in-app effects | agent outputs | **PARTIAL** receipt `sw/src/lib/runReceipt.ts:18`, `docs.generate`, `tests/delivery-receipt.test.mjs`; no slide/site deploy |
| Memory / context | workspaces | Knowledge → Skills | editable memory | saved skills | remembers context | none | per agent | **PARTIAL** ContextOS `d/runs/context-os.mjs:533`, multi-context `d/runs/multi-context.mjs:82`; imported context not reliably in run prompts and repo-map unwired in main path (`docs/PRODUCT-GAPS.md` #5, #7) |
| Scheduling / always-on | schedule + events (20 on Pro) | cron + one-time | scheduled + event | schedule + events | self-scheduling + recurring | none | schedule/trigger | **PARTIAL** recurring `d/runs/recurring.mjs:23`; deadline queue `d/runs/scheduler.mjs:32,38`; 24h persistent `d/runs/persistent.mjs:44`; check-ins `d/runs/walkaway.mjs:28`. **MISSING** inbound event triggers (email/GitHub/webhook → run); only `monitor.watch` price/news/site `d/tools/monitor.mjs:13` |
| Integrations | connectors + API | MCP server, GitHub | 50+ apps, opt-in each | Gmail/Slack/GitHub/MCP | plugins | any app | 50+ | **PARTIAL** MCP bridge `sw/src/lib/connectors/mcpBridge.ts`, Slack, Ollama, Telegram `d/channels/telegram.mjs`, email/message tools `d/tools/comms.mjs:225,249` |
| Multi-agent / fan-out | Wide Research | managed children | subagent swarms | background agents | background agents | no | no | **PARTIAL** role society `d/runs/society.mjs`; **MISSING** parallel fan-out with isolated contexts |
| Model choice | vendor-picked | vendor | vendor | vendor | vendor | vendor | per-block | **HAS (differentiator)** 330 providers `docs/adapter-conformance.md`; measured routing `sw/src/lib/modelRouter.ts:36`; ledger `d/core/resource-ledger.mjs` |
| Pricing / limits | credits | quota → credits | weekly token tiers | weekly pool | plan limits | plan-gated | credits | **PARTIAL** token ledger `d/runs/pillar2.mjs:383`; `sw/src/lib/plans.ts:36-72` still legacy $19/$49/$149 vs README Pro $12 waitlist (`docs/PRODUCT-GAPS.md` #9) |
| Failure / uncertainty | refund | consumption insight | none found | run caps | review step | n/a | none found | **HAS (differentiator)** UNCERTAIN FSM `d/runs/pillar1.mjs:68-93`; never auto-resent `d/platform/approvals.mjs:9-11`; stall detector `d/runs/pillar1.mjs:556`; verified/unverified/UNCERTAIN delivery (`docs/walkaway.md`) |
| Replay / audit | task records | session timeline | activity log | 20 run records | Activity | n/a | task view | **HAS** replay log `d/tools/computer-loop.mjs:29`; journal replay (`README.md` proof table) |
| Reach (mobile/chat) | apps | Slack/web | WhatsApp/apps | Slack etc. | desktop/web/mobile/Slack | desktop | web | **PARTIAL** PWA + Telegram `/status /stop /brief` `d/channels/adapter.mjs:16`; no Slack/WhatsApp inbound |

## 4. Missing/partial ranked for a single power user running overnight tasks

Value = how often the gap blocks or wastes an overnight run x how many competitors treat it as table stakes.

| Rank | Gap | Why it matters overnight | Effort | Evidence |
|---|---|---|---|---|
| 1 | One real-key task finishing end to end with provider-reported tokens, plus engine preflight | Nothing else counts until a run completes | 2-3 d | `docs/PRODUCT-GAPS.md` #1-#2 |
| 2 | Edit tolerance for model-drifted patches | An overnight run can die on one "anchor not found" | 0.5 d — **shipped in this PR** | `d/tools/seek-sequence.mjs`, `docs/OSS-ADOPTION.md` |
| 3 | Inbound event triggers → run (webhook, email, GitHub) | Manus, Grok Bot, Muse, AutoGPT all have them; turns "start" into "always on" | 3-4 d | none found in `d/runs` beyond time schedules (`recurring.mjs:23`) |
| 4 | Approval delivery to phone with expiry/escalation policy | A run blocked on an unseen approval wastes the night | 1-2 d | Telegram keyboard exists `d/channels/telegram.mjs:9`; no escalation policy found |
| 5 | 24h soak proof on the VPS runner | The promise is 24/7 and unproven | 3 d + wall clock | `docs/CEO-BOARD.md` Reliability "Long-run chaos" unchecked |
| 6 | Pre-run plan preview/edit + cost estimate | Prevents expensive wrong overnight runs | 3 d | `sw/src/lib/runReceipt.ts:18` is post-run only |
| 7 | `SKILL.md` import/export | Devin and Grok converge on skills | 2 d | `sw/src/lib/skills.ts` exists; no `SKILL.md` format found |
| 8 | Parallel fan-out with isolated contexts | Research speed; risky on free-tier quotas | 5 d | `society.mjs` = roles, not parallel workers |
| 9 | Signed-in own-browser operator | Logged-in sites; high security cost | 8-10 d | none |
| 10 | Hosted computer screen | Stranger wow moment; personal-first deprioritizes | 5+ d | vmAttach:false |

## 5. Build order, effort, acceptance tests

1. **Real-key end-to-end proof (2-3 d).** Preflight engine binary before reserve; run one task on a verified key. *Accept:* `ops/scripts/proof.mjs --tiny-proof` PASS with provider-reported tokens > 0 and a verified receipt; missing binary returns an install next step before any run is created.
2. **Fuzzy patch fallback (done, 0.5 d).** *Accept:* `node --test server/winkit/tests/seek-sequence.test.mjs` (15 cases incl. ambiguity refusal and atomic no-write); tool result carries `match: exact | fuzzy:<level>`.
3. **Inbound triggers (3-4 d).** New `d/runs/triggers.mjs`: HMAC-signed webhook → enqueue run keyed by `idempotencyKey` (`pillar1.mjs:64`). *Accept:* same delivery id twice = one run; bad signature = 401; payload size-capped and treated as data, never instructions; a test button creates a run labelled test.
4. **Approval escalation (1-2 d).** Pending approval re-notifies at N min, pauses the run at 2N; never auto-approves or auto-denies. *Accept:* fake-clock test; approving later resumes exactly once.
5. **24h soak (3 d + wall clock).** *Accept:* 24h with a forced kill every 2h; zero duplicated external actions; each kill ends in resumed or UNCERTAIN in the journal.
6. **Plan preview + cost estimate (3 d).** *Accept:* before Start on a run over 1h, UI shows steps and a token/cost range from `TokenLedger`; editing a step changes the run config stored in the journal.
7. **Skills import (2 d).** *Accept:* a `SKILL.md` fixture loads, is selectable per run, appears in the receipt; bundled scripts never auto-execute.
8. **Fan-out (5 d).** *Accept:* N sub-runs with separate contexts under one budget; total tokens never exceed the parent ledger; one sub-run UNCERTAIN makes the merged result UNCERTAIN.
9. **Own-browser operator (8-10 d)** only after 3-5 and a written security review.

## 6. Where Winkit already leads (do not trade away)

UNCERTAIN handling for external actions (no competitor above documents an equivalent state), per-step multi-model routing across providers, deadline budgeting with reserved finish time, token-economy slicing (`d/runs/pillar2.mjs:86`). Parity work must not weaken these.

## 7. Limits of this audit

- Several competitor facts are secondary (marked). Prices and limits moved within weeks in the sources; re-verify before quoting externally.
- Winkit **HAS** = code exists with in-repo tests, not live-proven. The board's P0 gate (strangers, real-key run) is still open (`docs/CEO-BOARD.md`).
- No competitor product was operated by us; statements come from public documentation and write-ups only.
