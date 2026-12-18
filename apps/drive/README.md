Live: <https://yaegerbomb42.github.io/apps/drive/> (staged export in this
directory; hub at repo root).

An endless procedural mountain world (three.js): surface roads, elevated
skyways on piers, and tunnels bored through ridges, generated deterministically
from a text seed. Modes: **Quick Race** (solo checkpoint time trial with a
ghost of your best run), **Race Friends** (online lobby over the shared
WonderMP `/mp` contract), and **Free Drive**.

## Controls

| Input | Action |
|---|---|
| `W`/`↑`, `S`/`↓` | throttle / brake-reverse |
| `A`/`D` or `←`/`→` | steer |
| `Space` | handbrake / drift |
| `Shift` | boost |
| `C` | camera (chase · cockpit · hood · orbit) |
| `R` | recover to road |
| `Esc` / pause button | menu |
| mouse/touch drag on the 3D view | look around |
| gamepad | triggers + left stick (auto-detected) |
| on-screen buttons (`AUTO` in Settings) | touch steering / throttle / brake / drift |

Steering feel: sharper low-speed lock (max steer 0.70→0.062 rad across the speed range) with a faster yaw response, from grok47/drive-world.

## Run locally

```bash
npm ci            # or: npm ci --ignore-scripts
npm run dev       # Vite dev server at /index.src.html (port 5173)
npm run preview   # preview the production build
```

## Test / verify

```bash
npm run verify          # full gate: integrity + race/mp + headless + app smoke + tsc
npm test                # scripts/verify.ts — road/skyway/tunnel/terrain invariants, 5 seeds
npm run test:race       # scripts/race-test.ts — course, checkpoints, ghost, MP wire format
npm run test:runtime    # scripts/headless.ts — mesh build + 30s simulated drives
npm run test:app        # scripts/smoke/main-smoke.ts — boots real main.ts on a DOM stub
npm run test:visual     # scripts/shots.ts — renders screenshots (needs a browser)
```

CI (`.github/workflows/drive-ci.yml`) runs `npm ci --ignore-scripts` +
`npm run verify` on every push/PR touching `apps/drive/**`. It does not
publish; Pages serves the committed export.

## Build & publish flow

```bash
npm run build   # tsc --noEmit && vite build && node scripts/publish.mjs
```

`vite.config.ts` builds `index.src.html` → `dist/`; `scripts/publish.mjs`
copies `dist/assets/*` → `apps/drive/assets/` and the built page → 
`apps/drive/index.html` (relative `./assets/` paths for GitHub Pages), and
fails if the result is missing or non-relative. Commit the published
`index.html` + `assets/` together with the source change. `dist/` and
`node_modules/` are gitignored — never commit them.

## Architecture (`src/`)

| Module | Role |
|---|---|
| `noise.ts` | seeded World (value-noise heightfield) |
| `road.ts` | road network splines: surface / skyway / tunnel, ground & mesh heights |
| `terrain.ts` | streamed terrain chunks around the car |
| `sky.ts` | sky dome, sun, time-of-day rigs |
| `vehicle.ts` | fixed-timestep car physics (surface/skyway/tunnel aware) |
| `car.ts` | car mesh, wheels, gauges |
| `cameras.ts` | chase / cockpit / hood / orbit camera rigs |
| `audio.ts` | procedural engine/wind audio (Web Audio, no assets) |
| `input.ts` | unified keyboard + gamepad + touch input, pointer look |
| `race.ts` | pure race logic: course gates, checkpoints, splits, best-time store, ghost sampling |
| `mp.ts` | WonderMP session glue + wire format (`race:start`, `car`, `finish`, `lobby:seed`) |
| `remote.ts` | interpolated remote-player cars + name tags |
| `ui.ts` | HUD, menus, lobby, countdown, toasts (defensive stub-DOM safe) |
| `quality.ts` | adaptive quality: pixel ratio / shadows / draw distance from frame time |
| `main.ts` | boot + fixed-timestep loop wiring it all together |

Headless-testable logic (road, race, mp) has no DOM/three.js dependency so
`verify` runs anywhere.


**Ghost free-drive:** from the home screen, **GHOST ROOM** creates a
free-drive room (or **JOIN** with a code / `?room=CODE` link): the host seed
syncs, everyone drives the same world, and translucent ghost cars sync at
~12 Hz. Leave the race lobby first — ghost rooms and race rooms are
mutually exclusive in one session.

## Online play & offline behaviour

Online races use the shared client at `/assets/wonder-mp.js` (repo root,
served by Pages; the Vite config also serves it in dev/preview) talking to
`wss://147-224-158-118.sslip.io/mp`. Host owns the seed/course; clients send
car snapshots at ~15 Hz. If the multiplayer client or VPS is unavailable,
solo Quick Race and Free Drive always work — online is strictly additive.

## Accessibility

Icon buttons carry `aria-label`s, form fields are labelled, `:focus-visible`
outlines are defined, `prefers-reduced-motion` disables CSS animation, and
the 3D canvas is labelled `aria-label="DRIVE 3D view" role="img"`. The
minimap is decorative (`aria-hidden`), and toasts/countdown are
`aria-live` regions so race events are announced.
