# Pixel Duel

A neon top-down arena dash-duel for 2–4 players, built as a single
self-contained HTML5 Canvas game (no build step, no dependencies, no
image or audio assets — everything is drawn and synthesised in code).

**Objective:** grab glowing gems for 60 seconds, dash-smash rivals, and
survive the shrinking ring. Highest round score wins the round; first to
2 round wins takes the best-of-3 match.

## How to play

- **Move** — WASD / arrow keys, or the on-screen joystick (touch).
- **Dash** — Space or Shift (or the DASH button). Dashing grants brief
  invulnerability, has a 1.8s cooldown, and **knocks back** any rival you
  slam into (stealing 1 of their points and stunning them briefly).
- **Gems** — cyan gems are worth 1, rare golden gems are worth 3. New
  gems trickle in every ~2.5 seconds.
- **Hazards** — roaming spike orbs knock you back and cost 2 points
  (dashing through them is safe). Outside the shrinking magenta ring you
  steadily burn points and get shoved back toward the centre.
- **Rounds** — 3-2-1 countdown, 60s of play, then a round banner. Best of
  3: win 2 rounds to clinch the match early.
- **Pause** — P / Esc (solo play). **Mute** — M key or the speaker button;
  the setting persists between visits.

## Play solo

Hit **Play** and you're in instantly against 1–3 AI bots (pick the count
and Easy / Normal / Hard on the title screen). Bots seek the best safe
gem, dodge spike orbs and the ring, chase rivals they can smash, and
dash opportunistically — harder bots react faster, aim straighter, and
dodge harder. The title screen runs a live bot-vs-bot demo behind the
panel.

## Play online

Hit **Play online** to create a room (or open a `?room=CODE` invite link
to join one). You'll get a 4-character room code and a **Copy invite**
button — sharing the link drops friends straight into your lobby.

- The **host** runs the authoritative 60Hz simulation and broadcasts
  snapshots at 20Hz (`mp.setState`); clients send packed inputs
  (`mp.send("input", …)`) and interpolate between snapshots.
- Empty slots are filled with bots, so a duel is playable with any
  number of humans (including just you, vs bots, in a private room).
- The host presses **Start duel**; guests press **Ready**.
- If the multiplayer VPS is unreachable, the game falls back to a solo
  match against bots with a friendly toast — it never breaks.
- Online matches can't be paused (the host owns the clock); after a
  match anyone can hit **Play again** / request a rematch.

## Leaderboard

After each match your total score posts to the yaeger-api leaderboard
(`game: "pixel-duel"`) and the top 10 shows on the title screen. If the
API is unreachable, scores are kept in a localStorage board instead, so
the game works fully offline. (From a plain localhost static server the
remote board is skipped — its CORS policy only allows the production
origin — and the local board is used.)

## Architecture

```
apps/pixel-duel/
├── index.html          page shell + UI overlays (title/HUD/lobby/pause/results)
├── src/
│   ├── rng.js          seeded mulberry32 RNG (deterministic spawns & bots)
│   ├── engine.js       pure fixed-timestep match simulation: physics,
│   │                   dash, collisions, gems, hazards, ring, rounds,
│   │                   emits juice events (pickup/hit/dash/…)
│   ├── ai.js           bot brains (gem targeting, hazard/ring avoidance,
│   │                   opportunistic dashes) with difficulty profiles
│   ├── net.js          wire format: input packing, snapshot
│   │                   encode/decode (quantised), client interpolation
│   ├── audio.js        lazy Web Audio SFX synth (dash/pickup/hit/win…),
│   │                   persisted mute
│   ├── render.js       canvas renderer: pixel-art sprites, particles,
│   │                   dash trails, camera; pure particle/camera helpers
│   └── main.js         DOM wiring, fixed-step loop, input (keyboard +
│                       touch joystick), solo/host/client orchestration,
│                       leaderboard calls, WonderMP integration
├── tests/              node:test suites for all pure modules
└── package.json
```

Key design points:

- **Deterministic core.** `engine.js`, `ai.js`, `rng.js` and `net.js`
  have no DOM access; the same seed + inputs always replay identically,
  which the tests lean on heavily.
- **Fixed timestep.** Simulation advances at exactly 60Hz inside an
  accumulator; rendering interpolates/extrapolates presentation only
  (particles, shake, trails) and is DPR-aware.
- **Host-authoritative netcode.** The host steps the same engine solo
  play uses. Snapshots are quantised to 0.1px, sent at 20Hz with the
  tick's juice events attached; clients lerp between the last two.
- **Zero-dependency.** Browser APIs + the shared WonderMP client and
  YAEGER_API bridge only; no console errors and no external requests on
  load.

## Run & test

Serve the repo root statically and open the app:

```bash
python3 -m http.server 8765 --bind 127.0.0.1
# then visit http://127.0.0.1:8765/apps/pixel-duel/
```

Tests (Node ≥ 18, built-ins only):

```bash
cd apps/pixel-duel
node --test tests/     # physics, dash cooldown, scoring/rounds/match
                       # winner, AI decisions, snapshot round-trip,
                       # particles/camera, RNG, audio persistence
for f in src/*.js tests/*.js; do node --check "$f"; done
```

From the repo root, `node ops/scripts/check-bridge.mjs` verifies this
page carries the canonical YAEGER_API_BRIDGE block.

## Controls quick reference

| Input | Action |
|---|---|
| WASD / ←↑↓→ | Move |
| Space / Shift | Dash (invulnerable, knocks rivals back) |
| P / Esc | Pause (solo) |
| M | Mute toggle (persisted) |
| Touch stick + DASH | Move / dash on phones |
