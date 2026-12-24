# Capability audit — how close is Winkit, honestly?

2026-12-23 19:08 CST lane (James: "can the agent perfectly browse, control
all apps, how close to Manus/Claude Code/Antigravity/Devin/OpenCode, a
harness controlling a VM, BYOC, BYOK, formless, agent as boss/owner").
Base: main `efb70750`, live == main at audit start, admin
`setupAvailable:true`, health `computer:{enabled:true,
mode:"persistent-admin", adminOnly:true, persistent:true,
isolation:"container"}`. Percentages are weighted capability closeness for
**one user (James) doing real work**, not feature-count bingo. Model quality
is BYOK: with a frontier key the ceiling rises; with free-tier keys it
falls. That is the design, stated plainly.

## Short answers

- **Perfect browsing? No.** Nobody has it. Winkit now has the fast shape:
  persistent signed-in Chromium + CDP + compact DOM snapshot with `@eN`
  refs + diff-only updates + batched steps, screenshot as fallback. Canvas/
  WebGL, aggressive bot walls, and some custom widgets still need vision or
  human takeover.
- **Control all apps / whole computer? Partially.** Persistent GUI container
  (desktop, terminal, files, browser, noVNC watch/takeover, kill switch) is
  live for admin. It is a container, not a VM (Oracle Ampere: no nested
  KVM). Native-app control inside it works via GUI automation; it is not
  Skydive-style continuous-video native control of James's own Mac.
- **Formless self-modifying agent? Half real.** Contexts, library/MCP
  activation, model switching mid-run, skills discovery are wired into runs.
  The self-modification *protocol* (propose→approve→apply→rollback) is
  library-only, not route-wired. Roles exist as phases/prompt, journal role
  events are contracted, not fully fed.
- **BYOC/BYOK? Yes — ahead of the pack.** Own VPS/Mac daemon, 13 providers
  one paste, routing, TPM budgeting, cost caps. Competitors mostly lock
  models and rent you their computer.
- **Agent as boss/owner? Directionally yes, proof pending.** Durable
  trajectory, checkpoints, approvals bound to payload, verified-or-UNCERTAIN
  receipt, routines/intake. The missing proof is James using it daily and
  the overnight/kill-daemon acceptance runs.

## Closeness by competitor

| Competitor | Closeness | Where we match / lead | Where they win |
|---|---:|---|---|
| OpenCode (MIT) | ~70% | BYOK, MCP, terminal/files, provider breadth (we lead), trajectory/receipt (lead) | Polish, TUI speed, ecosystem, real-binary adapter proof (ours #670 unwired to UI) |
| Claude Code | ~65% | Harness literally runs Claude Code subprocess with MCPs; BYOK routing beyond Anthropic (lead); approvals/receipt (lead) | Model+harness co-design, native apps, Chrome extension signed-in browsing maturity, speed of iteration |
| Manus | ~55% | Persistent computer, browser, deliverables starting (#899), routines/intake, BYOK (lead) | Deliverable studio depth, browser operator maturity, parallel wide research, product polish |
| Devin | ~50% | PR loop pieces now: repo picker, PR read/checks verdict, issue read/comment, Actions list (this lane); famous-job seed | Ticket→PR autonomy end-to-end, IDE/session UX, self-test computer loop, review-fix loop |
| ChatGPT agent / computer use | ~50% | Structured browser first + screenshot second (same split OpenAI docs describe), approvals, persistence | Model quality on tap, continuous screen understanding, product integration |
| Antigravity | ~45% | Browser subagent pattern available (fast model routing), parallel contexts, artifacts/receipt | Editor-native agent manager, parallel tabs polish, Gemini Flash browser subagent tuning |
| Skydive (OpenAI, Dec 2026) | ~35% on computer-use speed | Approvals, persistence, BYOK/BYOC (lead) | Continuous live screen video + voice, reported 17–26× action response (secondary sources, unverified), native Mac/Windows control |
| Grok Bot / Muse | ~50% | Persistent computer, routines, approvals, memory files direction | Channels (iMessage/WhatsApp/Slack depth), native apps, memory maturity |

## 1. Web browsing quality/speed

**Real today**
- VM mode: Playwright MCP over CDP to visible Chromium
  (`server/winkit/public/winkit.mjs:7392`), browser-local MCP with
  `browser_compact_snapshot` (refs, role/label/value/rect) and
  `batch_browser_steps` (`server/winkit/vm/browser-mcp.cjs:144-145`),
  diff snapshots (`diff:true`).
- Measured locally 2026-12-23 (150-element page): full compact snapshot
  6,071 chars ≈1.5k tokens, format 0.16 ms/op; one-change diff 146 chars,
  0.29 ms/op. Perception payload is not the bottleneck; **model round-trips
  are**. Batching + diff is how turns drop.
- SSRF-gated fetch/download, credential refusal, login handoff, site memory
  (`server/winkit/daemon/tools/browser.mjs:210` driver policy layer).

**Gap found + fixed this lane**
- Runner mode (the live VPS mode) dropped computer/playwright/browser-local
  MCPs (`RUNNER_DROPPED_MCP`, winkit.mjs:4098), and the persistent-admin
  computer exposed no CDP — so James's always-on signed-in browser was
  watchable but **not agent-drivable**. Fix: Chromium in the computer image
  autostarts with persistent profile + `--remote-debugging-port=9222`,
  container spec publishes CDP loopback-only (unauthenticated protocol;
  loopback is the boundary), executor records `cdpHostPort` (incl.
  screen-proxy fallback), admin runner runs mount browser-local MCP with
  `WINKIT_CDP_PORT` (`persistentComputerCdpPort`, winkit.mjs:121).
  Non-admin runs never receive the port.

**Still missing**
- Fast-model browser subagent as a first-class lane (Antigravity pattern):
  route browser steps to a small/fast enabled model, frontier for recovery.
- Deterministic replay scripts for repeated flows (Devin lesson): save a
  successful browser trajectory as a script, replay without model turns.
- Bot-wall/CAPTCHA honesty path is takeover; no bypass, by design.
- Live proof: James signs into a site in the computer pane, agent acts in
  that session next run. Needs his hands once.

**Speed alternatives, legally** (research 2026-12-23): Playwright/CDP+AX
delta (Apache-2.0) is the substrate; Browser Use core MIT (v1.0 reportedly
CDP-REPL rewrite, vendor speed claims unverified); Cua Driver MIT subset for
native desktop (avoid FSL Spaces, AGPL perception); OpenCode MIT / Browse
pattern = drive user's real logged-in browser; Cline Apache-2.0 but
screenshot-per-action = slow pattern to avoid; Goose Apache-2.0 MCP/recipe
patterns; OpenHands MIT PR-loop reference; OpenManus MIT reference only.
Proprietary (Manus/Devin/Antigravity/Skydive/Claude Code): behavior only.

## 2. Computer control

**Real:** persistent-admin GUI container live (health above), durable
workspace + browser profile, noVNC ticket-scoped screen, takeover/hand-back
(`hitlTakeOver` winkit.mjs:7648), kill switch, egress policies, resource
ceilings, approvals. Terminal/files/shell in runner + container.
**Limits:** container not VM (honest label everywhere); one computer, one
user; GUI automation grounding AX>DOM>CDP>vision; no control of James's Mac
apps (paired companion is the path, unbuilt signed installer); computer
image rebuild needed for CDP autostart to reach VPS (deploy does this —
verify after merge).
**Missing:** agent-driven desktop (non-browser apps) from runner runs —
computer MCP still VM-attach only; snapshot/restore of whole computer;
multi-tab parallel browser workers.

## 3. Formless self-modification

**Wired into runs:** contexts MCP (pin/prune/read, winkit.mjs:4942),
library MCP task-scoped activation of skills/MCPs, models MCP mid-trajectory
switching (agent-managed routing), JIT MCP mounting, multi-context plugs,
memory in prompts (#687/#689), formless morph lanes (#678).
**Library-only:** self-mod protocol
(`server/winkit/daemon/platform/self-mod.mjs:13` — propose/diff/risk/
approve-by-other/apply/rollback, audit chain) has no route/UI/agent tool.
That is the next self-mod slice: agent proposes config/tool/skill change,
James approves in dashboard, apply+rollback journaled.
**Partial:** role lanes journal events contracted (#893), not fed live;
skill save/rerun contracted, lane C building; connector self-add via
onboarding lane #896.

## 4. BYOC / BYOK

**Real:** VPS runner + paired local daemon, admin one-paste 13 providers
(#890), agent-assisted key setup (#896 in flight), provider catalog/routing/
TPM/cost caps, LiteLLM pool. **Missing:** one-click local companion
installer (signed), Ollama first-run proof in front of James, provider
health dashboard in new root UI (CEO2 S4).

## 5. GitHub integration

**Before this lane:** repo.search/read, issue.list/create, pr.list/create/
merge via vault token, approval-gated mutations, device-flow OAuth route
inert without client id (`server/winkit/src/app/api/oauth/github/start/route.ts`,
honest 501), famous-job seed.
**This lane adds (both daemons, MCP tools, hook classification):**
`repo.list` (picker: own repos, updated-first, private/language/open
issues), `pr.read`, `pr.checks` (check-runs + statuses → passing/failing/
pending/none verdict with counts — agent must not claim green without it),
`issue.read`, `issue.comment` (approval-gated), `actions.list` (deploy/CI
runs). Token stays host-side vault; never in agent env/URL/logs (tested).
**Still missing professional grade:** GitHub App installation flow (per-repo
scoped tokens, webhooks for PR/issue events → intake), PR review comments/
diff read, branch protection awareness, repo picker UI in dashboard (CEO2),
webhook signature-verified event intake into runs (intake #892 is generic). PR-native loop landed #906 during this lane (clone→branch→change→approval→PR→CI) — Devin closeness rises once James live-proves it.
GitHub App registration is a James tap (like OAuth client id).

## 6. Professional basics

| Area | State |
|---|---|
| Deploy/update/rollback | GitHub Actions main→VPS, health==SHA verify, auto-rollback, snapshot branch. Strong. |
| Observability | Doctor/audit scripts, health endpoint, journal/receipt, metrics ST7. No external error reporting/alerting (Sentry-style) — add opt-in, no PII. |
| Backups | Weekly VPS backup Sun 04:17 (`ops/AGENTS.md:72`), storage map. Restore drill unproven; admin workspace/computer volume in backup scope unverified. |
| Error honesty | UNCERTAIN discipline, diagnostics export. Client error reporting partial (#802). |
| Docs | Extensive repo docs; user-facing docs for one-user admin flow thin (personal-admin.md is the seed). |
| Support diagnostics | Diagnostics bundle exists; one-click "copy diagnostics" in dashboard owed (CEO2). |
| Security | Vault, secret proxy, payload-bound approvals, SSRF/egress gates, admin session revocation. CDP loopback-only added this lane. |
| Tests/CI | 16-check CI, failing-first lanes. Local env gaps (node_modules) make some suites CI-only. |

## Build order from here (one-user proof first)

1. James live-tests: admin login → keys paste → run → computer pane sign-in
   → agent browser task in that session. Fix what he hits before new scope.
2. Self-mod route+tool wiring (agent proposes, James approves).
3. Fast-model browser subagent lane + deterministic replay scripts.
4. GitHub App + webhooks→intake + PR diff/review read.
5. Desktop (non-browser) agent control from runner; computer snapshot/restore.
6. Error reporting opt-in, backup restore drill, diagnostics button.

Contracts for CEO2 dashboard: GitHub shapes above (`repo.list` picker,
`pr.checks` verdict/counts, `actions.list` runs); computer capability
honesty: browser drivable when admin+CDP, desktop watch/takeover, container
label. No UI edits in this lane.
