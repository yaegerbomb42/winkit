# Walk away — no human watching required

Winkit's job: **solve no longer needing a human to watch while work gets
done.** Start the work, walk away, get interrupted only when it matters,
come back to a delivery you can trust.

## The contract

1. **Set it once.** Task + how long (10m / 1h / overnight / until done) +
   effort + what you are shipping. Hundreds of little options, presets,
   Random, or Agent decides — control your agent, not be surprised.
2. **Walk away.** Watching the VM, telemetry, thinking, or files is
   optional, never required.
3. **Check-ins on your schedule.** End-only, milestones, hourly, or
   frequent — enforced by the runtime (`daemon/runs/walkaway.mjs`), not
   just requested in a prompt. Check-ins land in the journal, typed
   telemetry, and the notification hub (quiet-hours aware,
   cursor-replayable on reconnect).
4. **Approvals only when consequential.** Destructive, external, send, or
   spend actions ask. Everything else runs unattended. Exactly-once
   approval dispatch and UNCERTAIN-never-auto-resend live in the platform
   approval queue.
5. **Recovery without you.** Stall detection + bounded recovery, checkpoint
   / journal resume, machine-sleep pause and return-resume. Recoveries are
   reported, not silent.
6. **Verified delivery.** A run only reports **verified** with evidence
   (verification phase, successful checks, explicit tests-passed). Finished
   without evidence is **unverified**; unknown outcome is **UNCERTAIN** —
   never rounded up, never auto-retried into a duplicate.
7. **Notifications respect the setting.** Silent is silent; approvals-only
   pings only for approvals; milestones/frequent add check-ins and finish.

## Honest limits

- Browser/local runs need the user's machine awake today. Closing the tab
  does not stop a daemon run; closing the laptop pauses local compute.
  Pro continuity is waitlist-only, not shipped.
- A consequential tool call observed in a Claude Code stream is flagged
  and notified; pre-execution gating is the approval queue / pretool hook,
  not retroactive stream inspection.
- Overnight/until-done are budgets with quotas, stall recovery, and a
  verification reserve — not a promise that any task succeeds unattended.
  The 24h soak and stranger/second-task proof remain open gates.
