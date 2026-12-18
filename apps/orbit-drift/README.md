# Orbit Drift

A sleek, zero-dependency 2D gravity-slingshot space game. Slingshot around planets,
thread ordered checkpoint gates against the clock, survive drifting gravity wells —
solo, against your own ghost, or live online against friends.

Live hub path: `/apps/orbit-drift/` on https://yaegerbomb42.github.io

## How to play

### Time Trial
Fly through the numbered gates **in order** and finish at the ★ gate as fast as you can.
Each gate refills a little fuel and pulses the next target. Finish to record a personal
best and a **ghost** of that run.

### Survival
Stay alive as long as possible in an arena with a patrolling black hole, drifting
planet-wells and tumbling debris. Grab ◆ fuel cells to refuel and score bonus points.
Crashing into anything ends the run.

### Physics
- Fixed 60 Hz timestep, semi-implicit integration.
- Inverse-square gravity from every planet/star/black hole, with softening (30 px)
  and a 750 px/s² acceleration clamp so close passes stay controllable.
- Rotate + thruster (300 px/s²) + limited boost (560 px/s²). Boost and thrust drain
  the same fuel tank; gravity is free — dive close to a planet and slingshot out
  faster than you came in (the dashed line previews your coasting path).
- Crash on a planet surface, inside a black hole's horizon, or into debris.
  The soft arena edge bounces you back instead of killing you.

## Controls

| Action | Keyboard | Touch |
|---|---|---|
| Rotate | `←`/`→` or `A`/`D` | ◀ ▶ buttons |
| Thrust | `↑` or `W` | THRUST button |
| Boost | `Shift` or `Space` | BOOST button |
| Restart | `R` | ↻ button |
| Pause / resume | `P` or `Esc` | ⏸ button |
| Mute | `M` | 🔊 button |
| Launch from menu | `Enter` | ▶ Launch |

## Courses

Courses are generated procedurally from a seeded RNG (mulberry32 + FNV-1a hashing):

- **Daily** — seed derived from the UTC date (`YYYY-MM-DD`), so everyone races the
  same course all day.
- **Random** — a fresh seed each time you pick it.
- **Custom seed** — any text/number; share seeds with friends to race the same layout.

## Ghosts

- Your best Time Trial run per course seed is recorded at 20 Hz, quantized
  (0.25 px, 0.001 rad), packed 6 bytes/frame and stored in `localStorage`.
- On later runs the ghost replays as a translucent cyan ship.
- **Copy my ghost** exports it as a string (`ODG1.…`); paste it into the import box
  (menu or results screen) to race a friend's best run on that course.

## Online races

1. On the title screen pick **Time Trial** and press **🌐 Race online**.
   (Or open an invite link — `?room=CODE` auto-joins that room.)
2. You're host of a new room (or join the invited one). Share the invite link
   with **Copy invite link**; the host marks **Ready** and presses **🏁 Start race**.
3. The host's course seed (`mp.setState`) determines the course for everyone.
4. During the race each client broadcasts its ship pose ≈15 Hz (`mp.send("pose", …)`)
   and its finish (`mp.send("finish", …)`). Rivals render as coloured ships with
   name labels, with a **live standings** panel (finished first, then gates reached).
5. If the multiplayer server is unreachable, the game falls back to a solo race on
   your selected course — it never blocks play.

WonderMP is only contacted when you click **Race online** (or arrive via `?room=`).

## Leaderboard & scoring

Results POST to the Wonderments scores API (`game: "orbit-drift"`) with a localStorage
fallback, so the board works fully offline. Higher is better:

- **Time Trial:** `score = round(6,000,000 ÷ seconds)` — faster runs score higher.
  `meta = "tt:<course-seed-label>"`.
- **Survival:** `score = 10 × seconds survived + 25 × fuel cells`.
  `meta = "surv:<course-seed-label>"`.

The in-game 🏆 panel shows the top 10 (live when online, local otherwise).

## WonderID

`WonderID.init({ appId: "orbit-drift", appName: "Orbit Drift" })` powers the optional
**Account / sign in** button, sound-setting sync, and achievements:
`first-finish`, `daily-runner`, `slingshot-master` (gravity assist above 520 px/s),
`survivor-60`. Everything degrades gracefully offline; achievements still toast locally.

## Audio

All sound is synthesized with Web Audio (thrust hum, boost, checkpoint chime, fuel
pickup, crash, finish jingle), created lazily after your first interaction.
Mute with `M` or the 🔊 button; the choice persists (and syncs via WonderID settings).

## Architecture

```
index.html          shell + styles + canonical YAEGER_API_BRIDGE + WonderMP/WonderID scripts
src/rng.js          mulberry32, FNV-1a hashing, daily-seed derivation
src/physics.js      fixed-step ship physics: gravity, thrust/boost fuel, collisions, prediction
src/course.js       seeded Time Trial + Survival course generation, moving-well motion
src/ghost.js        20 Hz recorder, quantized base64url serialization, interpolation
src/net.js          pose/finish encode/decode, race standings, player colours
src/audio.js        lazy Web Audio SFX (no assets)
src/render.js       canvas scene: parallax starfield, planets, gates, ships, particles
src/main.js         DOM wiring: loop, input (keyboard + touch), modes, online race, leaderboard
tests/*.test.js     node:test suites over the real logic modules
```

Pure logic modules never touch the DOM, so they are unit-tested directly in Node.

## Run & test

Serve the repo root statically and open `/apps/orbit-drift/`:

```bash
python3 -m http.server 8000   # from the repo root, then visit the URL above
```

Tests (Node 22, zero dependencies):

```bash
cd apps/orbit-drift
npm test                      # node --test tests/*.test.js
node --check src/main.js      # repeat for every src/*.js file
```

Coverage highlights: inverse-square gravity + softening + clamp, orbit stability and
energy sanity, slingshot speed gain, surface/horizon collisions, daily-seed
determinism, course validity (gates never inside planets), ghost round-trip within
quantization tolerance, and pose/finish encode-decode.
