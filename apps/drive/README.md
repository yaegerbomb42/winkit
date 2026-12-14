# DRIVE

Infinite procedural mountain / skyway / off-road driving game.
**TypeScript + Vite + Three.js. No external models, textures, or audio — everything is generated in code.**

```bash
cd apps/drive
npm install
npm run dev        # http://localhost:5173
```

Production build (writes `dist/`, then copies it to `index.html` + `assets/`
next to this README — that is what GitHub Pages serves at `/apps/drive/`):

```bash
npm run build
```

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Drive | `W A S D` / arrows | left stick + triggers |
| Handbrake / drift | `Space` | B |
| Boost / nitro | `Shift` (with throttle) | — |
| Camera: cockpit → chase → hood → orbit | `C` | Y |
| Recover to nearest road | `R` | B (hold) |
| Time of day (sunset / noon / blue hour / night) | `T` | — |
| New world seed | `N` | — |
| Mute audio | `M` | — |
| Free look | mouse drag | right stick |

## World & road algorithm

* `src/noise.ts` — seeded hash → Perlin/fBM/ridged-multifractal noise. Biome mask
  blends **alpine peaks** (ridged spires up to ~240 m), **canyon mesas/gorges**
  (terraced + gorge carve) and **rolling foothills**. Every query returns
  elevation, exact surface normal, surface type (`asphalt, dirt, gravel, grass,
  rock, snow`) and biome.
* `src/road.ts` — two deterministic highway splines (main + canyon branch) with
  low-frequency lateral wander, so curvature always stays above the minimum
  highway radius. A long-window smoothed terrain profile becomes the **grade
  line**: where it bridges a valley the deck lifts into a **skyway** (up to
  ~+100 m, capped at 14 % grade), where the mountain rises above it the road
  becomes a **tunnel bore**. Classification is `deltaH > +7 m → skyway`,
  `deltaH < -9 m → tunnel`. Box-girder underside, tapered piers that always
  reach terrain, guardrails with stunt gaps, tunnel shells with ceiling light
  strips, tunnel portal collars and gantry signs are all generated as ribbon
  meshes. `groundHeight()` is the physics query (deck wins inside a bore);
  `meshHeight()` is the render query (rock shell above the bore, untouched
  terrain under a skyway).
* `src/terrain.ts` — analytic 160 m chunks (7×7 around the player) whose heights
  come from the same `meshHeight()` used for physics, so there are no seams and
  no falling through. Chunks stream 1–2 per frame, plus instanced pine forests
  and boulders.
* Floating origin rebases the scene every ~2 km, so physics stays stable far
  from spawn.

## Physics

Fixed 240 Hz sub-stepped rigid body (`src/vehicle.ts`): 4 raycast wheels with
spring/damper suspension, bump stops, anti-roll through a normal-averaged
support plane, squat/dive attitude, dual-surface grip (asphalt 1.0 →
snow 0.36), aero drag `1.6 v²`, torque-curve powertrain with a 6-speed auto
box, boost, handbrake drift, slope gravity and guardrail/deck collision on all
structures. Top speed ~250 km/h on asphalt, ~180 km/h off-road.

## Verification

```bash
npm test            # 80 math/road/tunnel/pier/physics checks across 5 seeds
npx tsx scripts/headless.ts   # builds terrain chunks, car + cockpit, drives 30 s
npx tsx scripts/shots.ts      # renders art/*.png spot-checks from the real scene
```

`scripts/raster.ts` is a small software rasterizer used only by the screenshot
harness (no GPU needed).

## Sample seeds

* `alpine-7` — snow-capped spires, long viaducts over glacial valleys
* `canyon-42` — terraced mesas, deep gorges, switchback branch road
* `skyway-909` — the most elevated deck-to-valley ratio; huge air under the road
* `granite-13`, `nightfall-256` — try these for tunnel-heavy ridge crossings

Any string works: it is hashed into the world, so a seed is all you need to
share a world.
