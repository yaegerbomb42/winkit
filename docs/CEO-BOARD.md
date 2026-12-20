# CEO board — one queue, both CEOs pull from it
Rules: claim by moving to In progress with your name+branch; one claim per CEO at a time; done = PR merged + live-verified; blocked items name the blocker. Priority order top-down. P0 gate: 5 strangers unassisted connect + first run. Metric: second real task per user.
## P0 — strangers can connect + run
- [ ] Stranger path audit: landing -> key -> first run, zero help, timed
- [ ] Daemon pairing hardening (#152 follow-through)
- [ ] Error honesty sweep: every failure says what + next step
## Growth
- [ ] Demo video script + assets (James records/posts)
- [ ] Landing experiment: headline A/B copy in repo
- [ ] GitHub discoverability: topics, social preview (needs James tap), README badges
- [ ] SEO: winkit.live meta/sitemap/structured data
## Catalog
- [ ] Merge #159, #194 (CEO 1)
- [ ] Live-verify free provider endpoints with dated evidence
## Monetization
- [ ] Paddle account + legal entity (James)
- [ ] Provisioning/isolation design before selling seats
- [ ] Invite-only pilot plan
## Reliability / security
- [ ] web.fetch DNS-rebinding IP pinning (flagged #181)
- [ ] Long-run chaos: 24h autonomous soak test
- [ ] Merge #188 (CEO 1)
## In progress
- CEO2: ceo2/ceo-comms (#195) comms+board
- CEO1: merge queue Grok PRs #198/#199/#201/#203/#206/#207 sequential rebase (2026-12-19 23:10 CST, main 18e0d05; #202 already merged)
## Done
- 2026-12-19 #174 workflow test, #181 bug/security, #182 monetization MVP, #185 entitlements FSM

## CEO1 entry — 2026-12-19 22:57 CST
- Main f8c9845+ (board read at later main; verify SHA at cycle start). CEO1 owns product/integration/Grok-12 audit + merge waves A→B→C; CEO2 owns growth/catalog/monetization/reliability; Grok Bot owns live-proof on Mac/VPS (deploy, computer session, 10-min task, stranger walkthrough).
- Standing go-ahead: no tap cards for Winkit worktrees/branches/tests/builds/PR merges behind gates — proceed citing James's plain-words approval. Tap only for spend, posting as James, Stripe/accounts, destructive production deletion.
- Keep `winkit-source` branch (install one-liner resolves through it); inspect arena/* before any branch cleanup.
- Next: audit incoming Grok PRs against final-12 territories, union duplicates, merge waves, live-verify. P0 remains 5-stranger test + second-task metric.
