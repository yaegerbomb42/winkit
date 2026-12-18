# Tower Pulse

A crisp neon tower-defense game on a 16×10 grid. Enemies enter from the left
portal and march to the pink core on the right. Build towers, bend their
route around your defenses, and survive 30 waves — then endless scaling takes
over.

Single-player, zero dependencies, works fully offline. Live in the hub at
`/apps/tower-pulse/`.

## How to play

1. Pick a tower from the shop (or press `1`–`4`), then click / tap a tile to build.
2. Press **Start Wave** (or `Enter`) when you're ready. Calling the next wave
   early pays bonus gold; clearing a wave pays a bonus plus interest on the
   gold you banked.
3. Enemies that reach the core cost lives. At 0 lives the run ends.
4. Click a placed tower to upgrade it (twice), change targeting, or sell it
   back for 70% of what you invested and reroute the swarm again.

Placement can never fully block the enemy route: the game re-runs BFS
pathfinding for every placement and rejects anything that would seal the
corridor — instead the swarm reroutes around your towers in real time.

Enemies: **Grunts**, fast **Runners**, tight **Swarmling** bursts, **Aegis**
(shielded), armored **Bulwarks** (flat damage reduction) and a **Pulse Tyrant**
boss every 10 waves. HP, counts and mix all scale with the wave number.

## Towers

| Tower | Role | Levels |
|---|---|---|
| **Pulse** (50g) | Fast single-target bolts | DMG 14→26→44, rate climbs |
| **Arc** (95g) | Chain lightning, 3→5 jumps, 0.7× falloff per jump | DMG 20→34→54 |
| **Frost** (75g) | Damages its target and slows everything within 1.4–1.9 tiles | Slow to 55%→45%→35% speed |
| **Nova** (155g) | Slow shells, heavy splash damage | DMG 38→66→112, splash grows |

Targeting modes per tower (`T` to cycle): **First** (furthest along the
route), **Last**, **Strongest** (HP + shield), **Closest**.

## Controls

| Input | Action |
|---|---|
| `1`–`4` | Select tower to place |
| `U` / `S` / `T` | Upgrade / sell / cycle targeting on the selected tower |
| `Space` | Pause / resume |
| `F` | Toggle 1× / 2× speed |
| `M` | Mute toggle (persisted) |
| `Enter` | Call next wave / confirm placement tile (board focused) |
| Arrow keys | Move the board cursor when the canvas is focused |
| `Esc` / right-click | Cancel placement / deselect |
| Tap / click | Place, select, or inspect a tower |

## Modes & maps

- **Classic** — seeded procedural map (or pick a handmade one), 30 waves to
  victory, endless after.
- **Daily** — the map and every wave derive from today's UTC date seed, so
  the whole world plays the same run today.
- **Endless** — same game, tracked as its own best-score category.

Maps: procedural seeded maps (entry/exit edges + rock scatter, regenerated
deterministically until the route is interestingly long) plus three hand-made
maps — Serpent Run, Crossfire and Fortress Gates. Type any seed text to
replay a specific map and wave director.

Scores post to the shared leaderboard (`game: "tower-pulse"`, top 10 shown)
with a localStorage fallback, so runs save even offline. Best wave/score per
mode is kept locally. WonderID (`tower-pulse`) provides the sign-in pill,
synced mute/speed settings, and achievements: Wave 10, Wave 30, Untouchable
(10 waves, no leaks), Max Upgrade, Daily Defender, Boss Slayer.

## Architecture

Pure logic lives in ES modules with no DOM access; `src/main.js` is the only
wiring layer (plus `render.js` drawing and `audio.js` WebAudio SFX).

| Module | Responsibility |
|---|---|
| `src/rng.js` | mulberry32 seeded RNG, FNV hashing, daily-seed derivation |
| `src/grid.js` | Board model, hand maps, procedural map generation |
| `src/path.js` | BFS shortest path, placement legality, path projection helpers |
| `src/towers.js` | Tower stats/levels, targeting modes, shot resolution (chain/slow/splash) |
| `src/enemies.js` | Enemy types, HP growth curve, armor/shield damage, slows |
| `src/waves.js` | Seeded wave director: counts, unlock mix, boss waves |
| `src/economy.js` | Gold/lives/score, bounties, wave bonuses, interest, early-call bonus |
| `src/sim.js` | Fixed-timestep (1/60) deterministic simulation step |
| `src/audio.js` | WebAudio SFX per tower/event, mutable + persisted |
| `src/render.js` | Canvas neon renderer (DPR-aware via main), glow, trails, FX |
| `src/main.js` | Input, HUD, game loop, leaderboard API + fallback, WonderID |

`src/sim.js` is deterministic: same seed + same actions ⇒ same gold, score
and kills, which the test suite verifies end to end.

## Run & test

Serve the repo root statically and open `/apps/tower-pulse/`:

```bash
python3 -m http.server 8000   # from the repo root
# → http://localhost:8000/apps/tower-pulse/
```

Tests (Node 22, no dependencies):

```bash
cd apps/tower-pulse
node --test tests/*.test.js   # or: npm test
node --check src/*.js src/main.js
```

Coverage highlights: BFS shortest routes and blocked-placement rejection,
path rerouting around towers, wave scaling monotonicity + daily-seed
determinism, targeting modes, chain/splash/slow combat rules, economy
(bounty, sell refunds, upgrade costs, overspend refusal) and a short
deterministic full-sim wave run.

Everything runs client-side with browser APIs only — no build step, no
external fonts or CDNs.
