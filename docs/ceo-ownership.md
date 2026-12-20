# Winkit CEO ownership — end to end

Owner: Muse CEO 1. James is live tester + tap authority only:
spend, posting as James, Stripe/accounts, destructive production actions.
Everything else: CEO decides, builds, measures, iterates. No idle lanes;
5 crons (CEO 30m, product/runtime 1h, reliability/growth 2h) + fleets.

## Audit 2026-12-20 17:46 CST
- Main `57e8ac28`; live daemon `eb1ba90` vmAttach:false, site/llms 200,
  og.png 404 live. **Deploy lag is #1 blocker** — merged ≠ live, security
  fixes included. Operator: `make deploy-site` + daemon deploy, verify
  health commit = main, og.png 200, VM toggle screen.
- Open PRs: #360 one-click VM/Ollama (Sonar), #365 Ollama/merc (conflict).
  Parallel merge-all lane owns them; do not stomp.
- Product: mission UI, VM visible, six choices + control options,
  Claude Code + claude-merc, local-first Ollama, token economy
  (96.3% synthetic), famous job 10/10 fixtures, approvals exactly-once.
- Money: $0 revenue, no users yet. Pricing Free local / Pro $12 test
  waitlist in repo, old tiers still live until redeploy. No Stripe until
  worth buying + ST7 signal.
- Proof gaps: paired VM screen, real GitHub repo run, 10-min task,
  5 strangers, second task. P0 marketing NO-GO until redeploy + proof.

## North star / scorecard (weekly)
ST7 = second distinct user-intended successful task ≤7d / first-task users.
Targets: install→runtime ≥90%, first preview P50 <3m warm, supported-repo
success ≥80%, ST7 ≥30% (kill wedge <15% after ~100 mature), free cloud
cost/MAU <$0.10, unapproved consequential action = 0.
Funnel: visit→connect→first_run→second_task→retained_7d→waitlist→paid.
Report ship/break/needs-James only, main SHA + gates + live-unverified.

## 14-day acquisition sequence (after redeploy + famous-job recording)
1. Days 1–2: 10 private testers (below), unassisted, fix friction only.
2. Days 3–5: 30–50 real-hardware installs, failure taxonomy, ST7 watch.
3. Day 6: r/LocalLLaMA + r/ollama distinct posts (James tap, own words).
4. Day 8: Show HN (James writes; scaffold docs/distribution/hn.md).
5. Days 9–12: fix top failures, demo v2, waitlist push to returners.
6. Day 14: Product Hunt only if ST7/install gates pass; else iterate.
Channels after: GitHub README/topics, demo clips per famous job,
comparison pages (local vs hosted agents), template gallery.

## Tester acquisition (no spam, consent only)
Sources: James's network, r/LocalLLaMA commenters with setup pain,
Ollama Discord #showcase (rules-checked), HN Who's Hiring-adjacent
builders, GitHub stargazers of similar tools (no mass DM).
Quota: 10 invites/day max, personalized, opt-out honored, log in
tester-invites table (contacts never in repo).

### DM/email draft (James tap to send)
Subject: 15-min brutal test? Paste a GitHub link, get a running app
Hi [name] — I'm James, building Winkit (winkit.live): paste a GitHub
link, an agent runs it in a workspace on your own computer, you watch
the VM/trajectory and ask it to change things. Free, local models or
your key, no account. Would you try one repo and tell me where it
breaks? Unassisted is the point — setup pain is what I need to hear.
Happy to return the favor on [their project]. — James

### X/social draft (James tap)
Give AI a computer. Paste a GitHub link → Winkit runs it locally,
shows the VM + every step, then you say "change this" and watch.
Free on your hardware. Control your agent, no surprises: winkit.live
[attach 60s demo, label accelerated/preinstalled honestly]

### Sales/Pro draft (only to returners, James tap)
You came back for a second task — that's exactly what Pro is for:
encrypted cross-device history, artifact backup, scheduled local
tasks, $12/mo test. Local execution stays free forever; Pro sells
continuity, not tokens. Join waitlist: winkit.live#pricing
No checkout yet — reply if you'd pay, that signal decides build order.

## Demo shot list (60s, docs/famous-job-demo.md)
0–4 bar, 4–8 paste repo, 8–23 workspace/activity, 23–38 app opens,
38–53 "change something" follow-up, 53–60 local/usage + winkit.live.
Disclose acceleration + preinstalled model. No fake events/stats.

## Landing conversion checklist
Hero = GitHub link → running app; control-your-agent subhead; VM
visible first paint; no-setup start; honest free/local labels;
pricing Free/$12 waitlist; og.png/social preview; repo About/topics
(James click, docs/repo-meta.md paste-ready); waitlist inbox publish
decision (James) — until then local-only copy stays honest.

## Retention loops
Second-task prompt after success ("What would you like to change?"),
saved missions/artifacts, scheduled local tasks (Pro), failure
recovery honesty, weekly demo of one real job, changelog in public.

## Kill / pivot triggers
Install <75%, repo success <60%, ST7 <15% mature, local model task
success <50% → narrow wedge/deterministic recipes/remote option.
Never: unlimited hosted free compute, silent paid fallback, fake proof.
