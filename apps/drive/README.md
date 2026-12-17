# DRIVE

Procedural mountain-skyway racer rendered with three.js. The active build is served as a pod at
`/apps/drive/` on the hub; the source lives here in `apps/drive/`.

## Quick start

```bash
npm ci
npm run dev        # vite, opens index.src.html
```

## Controls

| Input | Action |
|---|---|
| `W` / `↑` | Throttle |
| `S` / `↓` | Brake / reverse |
| `A` `D` / `←` `→` | Steer |
| `Shift` | Boost |
| `Space` | Handbrake |
| `C` | Cycle camera |
| `R` | Respawn |
| `T` | Cycle time of day |
| `M` | Mute audio |
| `N` | New world |
| `Esc` | Pause / title |

Touch controls are supported on mobile (`touchState` in `src/main.ts`).

## Architecture

| Module | Responsibility |
|---|---|
| `src/main.ts` | Bootstrap, input, main loop, HUD wiring |
| `src/road.ts` | Procedural skyway/road generation |
| `src/terrain.ts` | Mountain terrain meshes |
| `src/sky.ts` | Sky, time-of-day cycling |
| `src/noise.ts` | Deterministic noise/seed helpers |
| `src/car.ts` / `src/vehicle.ts` | Car model + driving physics |
| `src/cameras.ts` | Camera rigs (chase, etc.) |
| `src/audio.ts` | Engine/ambience audio |

Track generation is seeded; the same seed reproduces the same world.

## Build & publish

```bash
npm run build      # tsc --noEmit && vite build && node scripts/publish.mjs
```

`scripts/publish.mjs` copies `dist/` into this directory as the staged pod (`assets/` + `index.html`)
so GitHub Pages serves `/apps/drive/` with relative asset paths. The publish step refuses to stage a
build whose HTML does not reference `./assets/`.

## Tests

```bash
npm run test          # generator/logic checks (80 checks)
npm run test:runtime  # headless driving simulation (85 checks)
npm run test:app      # main-loop smoke test
npm run test:visual   # renders reference screenshots
npm run verify        # all of the above + tsc --noEmit
```

CI runs `npm run verify` on every push/PR touching `apps/drive/` (`.github/workflows/drive-ci.yml`).

## Multiplayer

Not yet implemented. The planned path is the shared `/mp` lobby contract
(`assets/wonder-mp.js`, `?room=CODE`) for ghost/head-to-head races, with single-player remaining fully
offline-capable.
