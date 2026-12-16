# Winkit as a free, open-source agent system (Muse / Grok Bot alternative)

Positioning: Winkit is the free, open-source, bring-your-own-keys/compute agent
that runs entirely through the web app. Two differentiators no closed agent
shows: (1) **multiple explicit contexts** the user can see, pin, and edit —
every context bubble maps 1:1 to what enters the prompt; (2) **the live VM
being controlled while work happens, with a perfect trajectory in the agent
action log** — every tool call, file change, checkpoint, model choice, and
cost, replayable. Third pillar: **super-intelligent routing** — pro models only
when the task earns them, grunt models for grunt work, with a visible savings
ledger.

## Compute model change: runners, not hosted VMs
- The Oracle VPS stops powering VMs entirely (including admin). It runs
  **daemon runners**: lightweight headless agent processes that keep activity
  going 24/7 (autonomous cycles, scheduled jobs, swarm lanes, watchers).
- Users bring compute: their own machine (local daemon + VM for computer-use),
  their own VPS runner, or browser-only with their API keys.
- The VM becomes an optional *tool* a runner can attach (local Docker desktop
  for computer-use + live view), not the unit of hosting. Hosted mode =
  runner pool with per-user isolation, caps, and BYO keys in vault.

## Gap map vs Muse / Grok Bot
Already have: multi-provider BYO keys + catalog, VM computer-use + live view,
trajectory/activity log, checkpoints/rollback, memory (supersede/pin),
taste ledger, focus watchdog, gradient 24/7 (scoreboard/auction/bets),
swarm parallel lanes, connectors via secret proxy, onboarding, taste/memory
panels, context bubbles, chronos fork-restore, campaigns, skill packs.
Missing / weak:
1. Runner-first daemon (headless, queue, persistence, multi-tenant isolation)
2. Smart routing as a first-class, measured system (classify → tier → escalate
   on failure → cost ledger proving savings)
3. Proactive layer: scheduled jobs, watchers/hooks, morning/evening briefs,
   follow-through after conversations go quiet
4. Goals + tracking (durable outcomes, commitments, reminders)
5. Connectors breadth: email, calendar, messaging channels (WhatsApp/Telegram/
   Slack as agent channels), files/drive
6. Feed/ideas surfaces, spaces/artifacts the agent builds for the user
7. Voice in/out, device pairing (phone as sensor + channel)
8. Identity/persona + user model files the user can edit
9. Distribution: one-command self-host, static web app on GitHub Pages talking
   to the user's runner over wss, docs, examples

## Phases
- **P1 (now)**: runner mode in daemon (no-VM headless runs, job queue,
  persistence/resume, runner status API + UI) — **landed**: `WINKIT_RUNNER=1`
  headless runs via loopback secret proxy, durable job queue with priorities/
  caps/pause-all/crash-resume, `/runner` + `/jobs` API, Runner inspector tab,
  `deploy/runner/` compose (no VM containers, no Docker socket; VM attach
  behind `WINKIT_RUNNER_VM_ATTACH=1`). Smart router v2 (task
  classification, pro/grunt tiers, failure escalation, savings ledger),
  contexts/trajectory perfection (bubble↔prompt 1:1 audit, trajectory
  replay/export, live VM ↔ action log sync).
- **P2**: proactive engine — **landed**: cron/one-off/interval/daily schedules
  (name/tier/caps/history), watchers firing only on change, deterministic
  morning/evening briefs (silent when nothing new), opt-in follow-through; all
  runner-queue jobs, grunt default, capped, kill-switchable. Connectors —
  **landed**: Gmail/Calendar/Drive OAuth vault + proxy, IMAP/SMTP + CalDAV
  host-side, approval-gated sends, redacted audit. Goals/tracking/reminders.
- **P3**: messaging channels (Telegram/WhatsApp/Slack bots as agent channels),
  feed + ideas, spaces/artifacts builder, voice notes.
- **P4**: self-host packaging (Docker compose runner, Pages static deploy,
  one-command install), multi-tenant runner pool hardening, docs/landing.

## Invariants
BYO keys only (vault + secret proxy, zero raw keys in agent env); no paid
model assumption; every automated action visible in trajectory; user can
pause/stop/export/delete everything; simple is everything.
