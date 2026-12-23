# First-user readiness — product and trust pass

**Status:** proposal for the first five unassisted users. This is a product decision memo, not a claim that the changes below have shipped. It does not authorize public posting, paid acquisition, checkout, or a hosted-compute launch.

**Audit basis:** live `winkit.live`, its public README and legal pages, and the current CEO board / launch documents, reviewed 2026-12-22. Re-check the live site before implementing because the product is moving quickly.

## Executive decision

Do not broaden the feature set before the first five strangers. The product already has a strong technical surface: long-running trajectories, provider choice, checkpoints, replay, model routing, an honest `UNCERTAIN` state, and local execution. The first-user problem is not a missing dashboard. It is whether a new person can answer three questions without help:

1. **Where will this run, and what must stay on?**
2. **What exactly will the agent do, and what can it change?**
3. **How do I know the result is real, complete, and safe to use?**

Make those answers visible before Start, then prove the flow with five strangers completing two distinct tasks each.

## What the live product currently communicates

### Strengths worth preserving

- The headline is memorable: “Start the work. Walk away.”
- The product is differentiated from a chat wrapper: a bounded task, a long trajectory, optional observation, and a delivered result.
- The public page explains that local execution is free, the user's own provider key or Ollama is used, and Pro is only a waitlist.
- The legal pages explain where keys and task content go, consent-gated analytics, provider responsibility, and the limits of unverified output.
- The UI exposes a trajectory, files, output, replay, past runs, a dashboard, and an optional paired-computer surface.
- The README is unusually candid about what is proven, measured once, synthetic, or not yet available. Keep this standard.

### First-user friction and trust gaps

| Finding | Why it matters | Priority |
|---|---|---|
| The hero says “walk away,” but the browser FAQ later says closing the tab stops a browser run and closing the laptop pauses local compute. A paired daemon is a separate mode. | This is the most consequential expectation mismatch. A user can reasonably infer cloud continuity from the headline. | P0 |
| The page contains both the simple task bar and advanced provider, vault, daemon, dashboard, and computer controls. | Powerful, but a new user may not know which path is the normal path. | P0 |
| The page says “first output in about 2 minutes, once you have a model,” but connecting a provider can be the hardest step. | The time promise needs a clear starting point and a visible recovery path when setup takes longer. | P0 |
| The user supplies a provider key. “Free” can mean no Winkit charge while provider limits, trial rules, or paid usage still apply. | Avoid surprise provider bills and preserve trust in the no-silent-paid-fallback promise. | P0 |
| “Verified,” “unverified,” and “UNCERTAIN” are important product concepts, but a first-time user needs to know what evidence makes a result verified. | Trust should be explained at the delivery, not only in the FAQ or README. | P0 |
| The website exposes a status page whose initial content is “Checking…”, with no historical uptime claims. | A user needs a clear current state and a useful explanation when a probe is unavailable. | P1 |
| The paired-computer capability is compelling but secondary to the no-VM, deadline-run wedge. | Keep it discoverable without making the core product look like a complicated remote-desktop setup. | P1 |

## Build these before inviting strangers

### 1. Execution-mode truth, directly beside Start

Add a compact **Where this run executes** control to the task setup. It should be a choice with plain-language consequences, not a technical settings panel.

**Mode A — This browser**
- Runs in this tab on this computer.
- Keep the tab and computer awake until the run finishes.
- Closing the tab stops the run; laptop sleep pauses local compute.
- Best for trying Winkit now.

**Mode B — Paired daemon**
- The daemon machine does the work.
- You may close this tab; the daemon machine must remain online.
- Show the paired machine's last health check and connection state.
- Best for longer work when the daemon is configured.

**Mode C — Local computer control** (only when available)
- The agent can operate the paired computer through the installed local runtime.
- Show the machine name and the permission boundary before enabling it.
- Do not imply that this is a hosted VM or available on every browser session.

Default to the simplest working mode. Never silently switch modes. If the selected mode cannot satisfy the requested duration, say why before Start and offer the supported alternative.

**Acceptance criteria**
- A new user can correctly explain whether their laptop/tab must remain on after reading the setup once.
- The chosen mode is visible in the running task and in the final run receipt.
- Disconnect, tab-close, machine-sleep, and daemon-offline states each have distinct copy and a next action.
- Tests assert that no UI copy describes a browser-only run as cloud/24-hour continuity.

### 2. A tiny run contract, not a giant configuration form

Before Start, show a readable summary generated from the task fields:

- **Goal:** what should be accomplished.
- **Deliverable:** what should exist at the end (report, files, code change, comparison, etc.).
- **Done when:** objective checks or evidence.
- **Boundaries:** actions the agent may take without asking.
- **Approval required:** external sends, spending, destructive changes, publishing, and other consequential actions.
- **Time / effort / model:** the actual selected budget and execution route.

Let users edit the summary inline. Do not force them to fill six fields before their first run. For a blank or vague goal, suggest one missing detail rather than blocking the task.

**Example contract**

> **Goal:** Compare three open-source agent runtimes for a small developer tool.
>
> **Deliverable:** A Markdown brief with a comparison table and source links.
>
> **Done when:** Three projects are evaluated against the same criteria; claims have sources; unknowns are labeled.
>
> **Boundaries:** Research and write a local draft only. Do not create accounts, spend money, publish, or contact anyone.
>
> **Verification:** Check that all three projects are covered and every factual comparison has a source.

**Acceptance criteria**
- The user sees the contract before Start and can revise it.
- The run journal records the contract used, not only the raw prompt.
- Consequential actions are never authorized merely because the task text implies them.
- The final receipt compares the result against the stated “Done when” checks.

### 3. Make the first task a guided success

Add a small **Try a first task** shelf with three safe, genuinely useful starters. Keep the main input as the primary interaction.

1. **Research brief** — “Compare three tools for [my use case]. Give me a recommendation, a comparison table, and links to primary sources. Mark anything you cannot verify.”
2. **Understand a repository** — “Inspect this public repository. Explain what it does, how to run it, its main components, and the three most important risks. Do not change files.”
3. **Turn notes into a plan** — “Turn these notes into a prioritized plan with milestones, dependencies, and a definition of done. Preserve unknowns instead of inventing details.”

Each starter should populate a real task, not run a canned simulation. Clearly label any example output as an example. Never present fixture data as a live run.

After the first completion, offer one obvious next step: **Run a second, different task**. The product's activation proof is not a single successful demo; it is a person who understands the workflow well enough to use it again without help.

### 4. Replace “output appeared” with a delivery receipt

The end state should answer “What did Winkit actually do?” in one screen.

**Receipt fields**
- Task goal and execution mode.
- Final state: **Verified**, **Unverified**, **UNCERTAIN**, **Stopped**, or **Failed**.
- Deliverables, with direct open/download actions.
- Verification checks, each with its evidence and result.
- Models/providers actually used, including fallback events.
- Elapsed time and measured token/cost data when the provider reports it.
- Checkpoint/replay link and a secret-redacted export.
- What remains incomplete and the next safe action.

Do not use a green success treatment for unverified or uncertain work. “Completed” and “verified” must remain separate concepts.

**Suggested result language**
- **Verified:** “The requested checks passed. Here is the evidence.”
- **Unverified:** “The run finished, but the required verification did not complete. Review before relying on this.”
- **UNCERTAIN:** “Winkit cannot establish whether the action succeeded. Do not repeat it until you check the destination.”
- **Stopped:** “The run was stopped. Here is the last checkpoint and what had not been completed.”
- **Failed:** “The run could not finish. Here is the failure and the safest recovery step.”

### 5. Make provider cost and key handling impossible to misunderstand

Before saving a provider:
- State whether the selected model/provider is free, trial-limited, or potentially billable based on current verified catalog data.
- Say plainly: “Winkit does not charge for inference. Your provider may charge your account.”
- Show which provider receives task content.
- State that a browser key is stored in this browser unless the encrypted vault is enabled.
- Explain that local Ollama / a paired local runtime can keep inference local, while any connected external tool or provider may still receive data.
- Never silently fall back from a free model to a paid model.

If current pricing or quota data is unavailable, label it **Unknown**, not free. The provider catalog should carry a timestamp/source and a visible “recheck” action. Do not hardcode claims that age badly.

### 6. Add a safe diagnostics bundle

When a run fails, offer **Copy diagnostic report**. It should include:
- Winkit version/build and execution mode.
- Browser/runtime and daemon health state.
- Provider/model identifiers, with secrets removed.
- Error class, timestamps, checkpoint ID, and relevant request IDs.
- Whether the run was verified, unverified, or uncertain.
- A short reproduction summary.

It must exclude API keys, vault contents, authorization headers, cookies, raw environment variables, and task/file contents by default. Provide an explicit preview before copying or sharing. This turns “it didn't work” into a report that can be fixed without asking users to expose credentials.

## Exact first-session copy

Use this as a proposed first-run layer, not a wholesale rewrite of the existing landing page.

**Setup heading**

> Give the task a destination.

**Setup helper**

> Tell Winkit what to deliver, how long it may work, and what it must not do. You can watch every step, but you do not need to.

**Execution mode label**

> Where should this run?

**Browser mode**

> In this browser · Keep this tab and computer awake. Closing the tab stops this run.

**Daemon mode**

> On your paired machine · You can close this tab while the daemon stays online.

**Provider cost note**

> Winkit is free to run on your hardware. If you connect a hosted provider, that provider's pricing and limits apply to your key. Winkit will not silently switch you to a paid model.

**Before-start summary heading**

> Here's what Winkit is about to do.

**Approval note**

> You stay in control of consequential actions. Winkit will ask before actions that send, spend, publish, or make destructive changes.

**Finish heading**

> The work is back.

**Finish helper**

> Review the delivery receipt. Verified means the listed checks passed; unverified means the work finished without enough evidence; UNCERTAIN means the outcome could not be established.

## First five strangers: test protocol

The current repository already defines the right north star: five strangers complete a first run unassisted, then complete a second distinct task. Keep that gate. This section makes the observation sheet concrete.

### Session

1. Start from a fresh browser profile with no saved provider key.
2. Give the tester the URL and this instruction only: “Use Winkit to produce a useful result for a task you care about.”
3. Do not coach, point, or explain. Ask them to think aloud.
4. Record screen and audio only with explicit consent.
5. Observe connect → first task → delivery receipt → second distinct task.
6. Ask them to explain what happens if they close the tab, what the provider may charge, and what “verified” means.

### Record per tester

| Metric | Definition |
|---|---|
| Time to first output | From opening the site to first useful output, excluding only time the tester explicitly spends away |
| Setup completion | Connected a working model without help |
| First-task completion | A real task reached a terminal state and produced an inspectable result |
| Second-task completion | A different task started and completed without reconnecting or repeating setup |
| Intervention count | Every time the observer had to help, clarify, or point |
| Trust comprehension | Correctly explains execution mode, provider billing, and verified vs unverified |
| Failure recovery | If something failed, could the tester identify the next safe action? |

### Decision rule

- **Pass the stranger gate:** 5/5 testers connect and complete a first real task without assistance; record the second-task result separately and make it the activation metric.
- **Do not average away a zero:** report each tester's result and failure reason.
- **Fix friction before adding features:** any repeated hesitation or support intervention becomes a ranked issue.
- **No marketing claims from the test:** report the sample size and exact result; five testers are usability evidence, not broad market validation.

## Release gates to keep visible

These are not newly discovered code defects; they are open gates already visible in the current project board or public proof statements. Re-check each before widening access.

| Gate | Why it matters | Release condition |
|---|---|---|
| Five-stranger unassisted path | No external usability proof yet | Five live, observed sessions meet the first-run criterion |
| Daemon pairing hardening | Required for the tab-closed promise | Pair, disconnect, reconnect, auth expiry, and offline states pass live tests |
| Error honesty sweep | Users need a next step, not a dead-end error | Every surfaced failure explains what happened and the safest next action |
| Long-run soak | Deadline runs are the core promise | A real 24-hour soak completes with replay integrity, quota accounting, and recovery evidence |
| Security response headers | Public static site currently lacks the full intended header set per CEO board | Install and live-verify HSTS, nosniff, referrer policy, and a CSP only after inline-script audit |
| Provider catalog freshness | “Free” changes by provider and model | Live-verify provider/model availability and quota claims with dated evidence |
| Pricing consistency | Public $12 waitlist language and older plan artifacts need one source of truth | Retire stale prices across app, docs, and exported bundle before any checkout work |

## What not to build yet

- Another dashboard, chart, model list, or provider integration.
- A public marketplace or social feed.
- Paid hosted compute, pooled provider keys, or checkout.
- A larger agent swarm / sub-agent feature set.
- A complex onboarding wizard that makes a first run slower.
- Marketing claims based on synthetic benchmarks or one-off proof runs.

The product should earn the right to expand by demonstrating repeat use, reliable recovery, and trust comprehension.

## Suggested implementation order

1. **P0 UX truth:** execution mode and tab/laptop/daemon requirements beside Start.
2. **P0 trust:** provider billing/key destination note and run contract preview.
3. **P0 delivery:** receipt with evidence and distinct terminal states.
4. **P0 validation:** run the five-stranger protocol and fix repeated friction.
5. **P1 support:** redacted diagnostics bundle and useful status page.
6. **Only after evidence:** expand templates, computer-control discovery, and paid continuity.

## Audit references

- Live site: https://winkit.live/
- Public README: https://github.com/yaegerbomb42/winkit#readme
- Live terms: https://winkit.live/legal/terms.html
- Live privacy: https://winkit.live/legal/privacy.html
- Current product queue: https://github.com/yaegerbomb42/winkit/blob/main/docs/CEO-BOARD.md
- Existing live proof protocol: https://github.com/yaegerbomb42/winkit/blob/main/docs/LIVE-PROOF.md
- Existing stranger/pilot plan: https://github.com/yaegerbomb42/winkit/blob/main/docs/pilot-plan.md

---
This document is a recommendation and test plan. It does not state that any proposed UI, test, header, or release gate has been implemented or passed.
