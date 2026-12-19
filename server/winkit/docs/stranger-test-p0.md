# P0 stranger test — landing → first task, 5 real people

The P0 gate: a stranger with no terminal knowledge gets from landing to an
agent visibly working in **under 2 minutes** (excluding a first-time model
download, which is timed and reported separately — see below). This is the
script for proving it with 5 real people before building anything on top.

## Who to recruit

Five people who have never seen Winkit, ideally a hardware spread:

1. Apple-silicon Mac, 16 GB (the expected sweet spot)
2. Mac or Windows laptop, 8 GB (the floor)
3. Windows with WSL2 available (the handoff path)
4. Linux desktop, ideally with a discrete GPU
5. Someone with a provider API key but a weak machine (BYO-key lane)

Friends/cousins count. What disqualifies: anyone who has watched you use
Winkit, or who you'd normally ask for tech help.

## Setup (observer, before each session)

- Their machine, their browser, screen-shared or sitting beside them.
  Never touch their keyboard. If you have to, that's a fail — log where.
- Note starting state: OS, RAM, Node installed?, Ollama installed?,
  Docker installed?, bandwidth rough guess.
- Start a stopwatch at the moment you send them the link. They get exactly
  one sentence: "This is Winkit — see if you can get an agent working on a
  task." No hints after that.
- Have `npm run p0:gate` ready to run on their machine afterwards
  (from a checkout) — it probes Ollama + daemon health and reports the
  rest as unverified rather than faking a pass.

## Timed steps (record each timestamp)

| # | Step | What "done" looks like |
| --- | --- | --- |
| T0 | Link sent | — |
| T1 | Landing understood | They can say, unprompted, what Winkit does and which lane is theirs (own machine vs own key) |
| T2 | Helper command run (or key pasted) | Terminal open, command pasted, running — or BYO key validated |
| T3 | Hardware/model recommendation seen | They see a model + VM size matched to their machine and don't balk |
| T4 | Model ready | Ollama running with the recommended model pulled (download time = T4−T3, reported separately) |
| T5 | App open and paired | Web app open, no manual code copying |
| T6 | First task submitted | A real task typed (theirs or an example chip) and sent |
| T7 | Agent visibly working | Trajectory/tool calls streaming, VM or runner activity visible |

## Pass / fail criteria

**Pass (per person):** T7 reached with zero observer interventions, and
(T7 − T0) − (T4 − T3 download time) < 2 minutes. The download exclusion
is honest only if the UI/helper showed progress and an honest size up
front — if they were surprised by a 19 GB pull, that's a fail regardless
of the clock.

**P0 gate passes** when at least 4 of 5 pass, including at least one
8 GB-floor machine and the BYO-key person. The Windows/WSL2 handoff may
be the one allowed failure, but its failure point must be named.

**Automatic fails (any one, any person):**

- Observer had to touch the keyboard or explain a step.
- A command in the README/landing didn't exist, errored, or needed a
  checkout they didn't have.
- They were asked for an API key on the local lane, or a manual pairing
  code anywhere.
- The recommended model/VM visibly didn't fit (swap-thrashing, OOM,
  disk-full mid-pull).
- They quit, or said they'd not try again alone.

## What to observe (write it down verbatim)

- First 10 seconds: what do they read, what do they ignore, what do they
  think the product is?
- Every hesitation >5 s: where, and what were they looking for?
- The curl-pipe moment: do they trust it? Do they read it first? Did
  `--dry-run` occur to them or to nobody?
- Model table comprehension: can they say why *that* model for *their*
  machine?
- First task quality: did the example chips help or did they type
  something the local model can't do? What did the agent's first minute
  look like — progress or flailing?
- The leave-and-return question, asked after T7: "If you closed this tab
  now, what do you expect to happen?" (Expectation vs daemon reality is a
  P1 input.)
- End-of-session, one question only: "Would you open this again tomorrow
  without me here? Why / why not?"

## After each session

1. Run `npm run p0:gate` (or record why you couldn't) and paste its output
   into the session notes — it separates live-verified steps from
   unverified ones.
2. Log: hardware, starting state, T0–T7, interventions, verbatim quotes,
   pass/fail, the single worst moment.
3. File every blocker as an issue/PR the same day, ranked by "how many of
   the 5 would this have stopped?" Fix in that order — nothing else gets
   built until the gate passes.

## Known live-unverified steps going in

As of 2026-12-18 these have unit/dry-run coverage but no clean-machine
proof, which is precisely what this test exists to create: real Ollama
install + model pull via the helper, VM boot on a stranger's Docker
setup, Windows→WSL2 handoff, and the landing onboarding rendering from
the public Pages export. If one of these breaks, that's the test working.
