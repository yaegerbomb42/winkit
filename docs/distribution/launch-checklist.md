# Launch checklist — gates before any public post

**NO-GO until every P0 gate is checked with live evidence (date + SHA).**
Prep (drafts/invites/metrics) can proceed while NO-GO; posting cannot.

## P0 — product proof
- [ ] Live == main: winkit.live + daemon health commit matches main SHA; llms.txt/OG 200
- [ ] Famous job end-to-end recording: one task + deadline → trajectory/checkpoints → verified output, uninterrupted (label any acceleration/pre-install)
- [ ] 10-minute deadline task proof with trajectory/tokens/verification visible
- [ ] 5 strangers unassisted: connect → first task → second task, timed, hesitations logged
- [ ] Connect path verified cold: free provider / local Ollama connect success + time-to-first-output measured

## P0 — trust/safety claims check
- [ ] Every claim in post copy verified against live behavior (local vs cloud, isolation, pricing)
- [ ] Approval gates demoed: external/destructive/spend actions ask first
- [ ] No unapproved consequential action in test corpus (kill criterion: any = stop)

## P1 — launch assets
- [ ] 60s demo video (see docs/demo-script.md) recorded by James
- [ ] Repo description/homepage/topics/social preview set (James click; PAT 403)
- [ ] og.png live 200; landing headline matches no-VM wedge ("Start the work. Walk away.")
- [ ] Waitlist/feedback inbox published and monitored
- [ ] ST7 dashboard query returning real numbers (metrics-st7.md), empty = honest zeros

## P1 — per-channel readiness
- [ ] HN: James rewrote scaffold in own words; limitations + platform matrix included
- [ ] Reddit: subreddit rules read, authorship disclosure, distinct angle per sub
- [ ] PH: only after onboarding + ST7 evidence; maker comment drafted
- [ ] Response rota: who answers comments first 4 hours, failure-report intake ready

## Kill / pause triggers (from architecture decisions)
Connect success <75%, first-task success <60%, ST7 <15% mature cohort,
any unapproved consequential action → pause distribution, fix/narrow wedge.
