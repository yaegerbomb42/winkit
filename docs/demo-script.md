# Winkit demo script — record-ready (James records/posts)

**Gate: NO-GO until the Marketing-Readiness Launch Gate P0 items in
`docs/CEO-BOARD.md` are checked and live-verified.** Recording early for
rehearsal is fine; posting waits for the gate and James's tap. Every label
below is copied from the live `index.html` and guarded by
`tests/growth-assets.test.mjs` — if the UI renames a control, the test fails
before the script lies on camera.

## Setup (before recording, ~5 min)

- Fresh browser profile, 1440×900, dark mode, notifications silenced,
  bookmarks bar hidden. Open https://winkit.live and hard-reload once.
- Have a free provider key ready in a password manager — **never show a key on camera**: connect the provider before recording, or cut
  away during the paste and resume on the validated state.
- Rehearse the task once off-camera so the recorded run is a real run, not
  a staged one. If it fails on camera, keep the failure beat (shot 6) —
  honesty is the product claim.

## The task (type it verbatim)

> Research three launch angles for a deadline-based agent harness and draft
> the strongest one as a 120-word post. Cite sources.

Duration: **10m** (shortest real option; the run may finish sooner — say
so, do not imply the full budget was used if it was not).

## Shots (75s target; timings are edit targets, not claims)

| # | Time | On screen | Say / caption |
|---|------|-----------|---------------|
| 1 | 0:00–0:08 | Landing, one bar. Type the task, pick 10m. | "Most agents make you babysit a chat. Winkit takes a deadline instead: one task, one time budget." |
| 2 | 0:08–0:20 | **Connect a free model** — provider list, validated state (key paste cut away). | "No account. Connect a free model — or local Ollama. Your key stays in this browser." |
| 3 | 0:20–0:28 | Press **Start**. Run view: elapsed/remaining, one-line step. | "Press Start. It paces itself against the budget instead of burning a daily quota in minutes." |
| 4 | 0:28–0:45 | Expand the trajectory; speed-ramp the middle (label the ramp on screen: "sped up"). | "Every step is journaled — which model ran, what it cost, why." |
| 5 | 0:45–1:00 | Output lands. Scroll it once, slowly. | "One output, with sources. Anything it could not verify is flagged, not smoothed over." |
| 6 | 1:00–1:08 | **Dashboard** → Ledger / Routing rows from this run; point at **UNCERTAIN** language if present, else the unverified tag. | "The ledger counts what actually happened. Unknown outcomes say UNCERTAIN — Winkit does not guess." |
| 7 | 1:08–1:15 | Back to the bar, empty. End card: og-card. | "Give it a deadline, not a dial. winkit.live" |

## Second distinct task (stranger proof, separate take)

The north-star beat, filmed after the 75s cut or as its own take: a
stranger who finished one task starts a **second distinct task** — a
different job, not a retry — without reconnecting anything.

> Turn the strongest angle from the last run into three headline options
> and pick one. Say why in two sentences.

- Back at the bar, type the new task, press **Start**. No reconnecting,
  no re-pasting a key, no setup wall: the connected model from task one
  carries over.
- If the routed model errors on this second task — free quota burned by
  task one (429), a retired model (404), a rejected key — Winkit falls
  back to another connected model and journals it ("Falling back to …").
  Keep that journal line in frame; it is the honesty beat, not a blooper.
  The model that answers is saved, so a third task starts on the route
  that worked.
- If every connected model errors, the run stops with an error naming
  each model tried and saying there is no other connected free provider
  to fall back to. Show it as-is and end on "it tells you when it
  doesn't know" — never splice in a successful take as if it were this
  run.
- Success here is the stranger finishing task two unassisted. One task
  is a demo; the second distinct task is the product claim, and it is
  only claimed when it actually happens on camera / in the test.

## Honesty rules for the edit

- Speed ramps and cuts are labeled on screen; elapsed time shown is the
  run's own clock, never the edit's.
- Numbers spoken must come from the recorded run's ledger (tokens, cost,
  duration). No benchmark, token-savings, or routing-superiority claims in
  voiceover — in-repo synthetic results stay labeled synthetic if mentioned
  at all, and the default is not to mention them.
- Free means free: name the provider used; if a trial or card-gated tier
  appears anywhere in frame, say so or reframe the shot.
- The paired-daemon "close the tab, it keeps running" beat is only filmed
  if a daemon is actually paired and the run actually survives the tab
  closing on camera. Otherwise it is cut, not narrated.

## Fallback takes

- Provider validation stalls: cut to the already-connected state from
  rehearsal and caption "connected earlier" — never fake a live validation.
- Run errors: keep shot 6, show the error state and the UNCERTAIN/unverified
  tag, end on "it tells you when it doesn't know." Re-record the happy path
  separately; do not splice two runs into one implied run.
- Output is weak: show it anyway or pick a new task and re-record whole.
  Cherry-picking output across takes breaks the one-run story.

## Post copy (draft — James approves before posting)

Winkit: give an agent a deadline, not a dial. One task, 10m–24h, on a free
provider key or your own compute. No account; your key stays in your
browser; unknown outcomes are labeled UNCERTAIN instead of guessed.
https://winkit.live
