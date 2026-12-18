# **"spark"**

> If all I've built for the past 2 years has failed, it's not cause I'm not trying. I'm failing cause I'm designing from a broken place. True novel creation like I dream of comes from within. What I've been missing is that spark.
>
> — James, 2026-12-17

Everything below serves this. No phase, no fleet, no one-shot substitutes for it. The work starts from the spark or it doesn't start.

---

# Gameplan — Winkit + One Game

**Decision (2026-12-17):** The wheel resolves down to two things.
1. **Winkit** — the product. Free open-source agent system, BYO compute/keys, web app.
2. **One game** — completely novel design, created by one-shotting, then a huge development process. Built to play with friends and cousins first, architected for potentially hundreds of concurrent players.

Everything else (curaitor, drive, dweebs-orig, gamewithfam, loop, puckoff, stickshot-orig, world) stops receiving development. They stay live as-is on Pages — no deletion, no maintenance, no guilt. The hub becomes a two-door front page: Winkit and the game (archive link to the old apps, small, at the bottom).

**VPS (Oracle, 4 vCPU / 23 GiB) has exactly two jobs:**
- Winkit daemons for James (24/7 runner, already live).
- The game server (authoritative, hundreds of players).
Nothing else gets added to the box. The six current containers shrink to: proxy, winkit-runner, yaeger-api (only if the game uses it), game server. Stickshot/dweebs/gamewithfam servers get retired when the game server needs the headroom — archive-first, like the Dec 15 cleanup.

---

## Phase 0 — Resolve the wheel (1 session)
- [ ] Hub: two doors (Winkit / game placeholder), old apps moved to an archive section.
- [ ] COORDINATION board: close all app lanes; note the two-project focus so no fleet revives a parked app.
- [ ] VPS inventory: mark which containers retire when game server lands.
- [ ] Memory/goals updated: wonderment + multiplayer goals close into this plan.

## Phase 1 — The one-shot (the novel design)
The game does not get designed by committee or by iterating on an existing genre clone. It gets **one-shotted**: a single frontier-model session (Astra-class quota, strategist rules) given hard constraints, producing ONE complete game design + playable prototype spec. Constraints handed to the one-shot:

- **Novel core mechanic** — not a reskin of a known genre. If you can describe it as "X meets Y," it failed.
- **Social by construction** — friends/cousins in the same session is the default, not a mode. Joining is one click / one link (WonderMP room pattern already proven). A session is fun with 2 people and better with 20.
- **Hundreds-capable architecture** — server-authoritative, tick-based, interest management from day one. Design must state how 200 players in one world/room works on 4 vCPU (sharding, spatial partitioning, delta state — whatever fits the mechanic).
- **Browser, zero install** — github.io client, wss to VPS. Cousins click a link and they're in.
- **Simple is everything** — one core loop, understandable in 30 seconds, depth from interaction between players, not from systems. Less is more.
- **Spectacle from emergence** — the clip-worthy moments come from players colliding with the mechanic, not cutscenes. (Distribution is the historically missing piece; the game must generate its own stories.)
- **Buildable by fleets** — spec decomposes into worker lanes with gates, like Winkit W01–W12.

Output of the one-shot: design doc (mechanic, loop, session flow, netcode model, scale math), prototype scope (the smallest playable proof), and a kill criterion — what result in playtest means the mechanic is dead and we one-shot again instead of polishing a dud.

**Gate 1 (James):** Is this mechanic genuinely novel and do you want to play it with your cousins? If no, re-roll the one-shot. No sunk-cost development on a mechanic that doesn't pass.

## Phase 2 — Prototype (proof, not polish)
- Smallest playable build: core mechanic + room join + server authority. Ugly is fine.
- Deployed to VPS behind sslip.io, link shareable.
- **Playtest with actual friends/cousins.** Not bots, not solo. The only metric: do they ask to play again / send the link to someone else?
- **Gate 2 (James + playtesters):** Fun with real people? If no, back to Phase 1 with lessons. If yes, commit to the huge development process.

## Phase 3 — The huge development process
Fleet-built, coordinator-merged, gates green — the Winkit playbook applied to the game:
- **Netcode/scale lane:** load test to hundreds of simulated clients on the actual VPS; tick budget measured, not assumed. Interest management, reconnection, anti-cheat basics (server authority already gives most of it).
- **Game-feel lane:** juice, sound, readability — the difference between a mechanic and a game people return to.
- **Session/social lane:** lobbies, invites, rematch, spectating, names/identity that persists.
- **Content/progression lane:** only what the core loop demands; resist system sprawl.
- **Winkit in parallel:** adapter sandbox/audit, UI provenance, pairing flow, procedures/voice/cross-device — Winkit keeps its own roadmap and does not starve for the game, or vice versa. Rough split of fleet capacity set by James per phase.
- Milestones are playtestable builds, each ending with a real session with friends/cousins. No milestone is "done" on unit tests alone — live-unverified tail named every report, as always.

## Phase 4 — Distribution (the missing piece, planned from the start)
- The shareable link IS the distribution: every session produces invite links; spectating is public by default.
- Clip/story capture built in if the mechanic produces moments worth sharing.
- One public launch moment only after Gate 2 fun is proven and scale is load-tested — not before.
- Success metric is not downloads: it's concurrent players and return sessions. Hundreds of players is the architecture target; dozens of regulars is the first real win.

## Standing rules
- Two projects. A third idea goes on a list, not into a repo, until one of the two ships or dies by its kill criterion.
- Parked apps stay parked; fleets don't revive them.
- VPS serves Winkit daemons + game server only.
- Frontier quota = design/bug-hunt/review. Free fleets type, audited before merge.
- Silence = hold. Pause/stop obeyed literally.
- A break is legitimate. This plan has no deadline pressure built in; gates are quality gates, not dates.

## Immediate next step
James picks: (a) run Phase 0 wheel-resolution now, (b) go straight to the Phase 1 one-shot brief, or (c) both in one session. The one-shot needs James's constraints confirmed — especially: session length, competitive vs cooperative vs both, and whether cousins play on phones, desktops, or both.
