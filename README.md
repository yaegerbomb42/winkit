# Winkit

A multiplayer first-person shooter that runs in the browser. Five weapons, four powers that everyone has, two maps, voice chat, no accounts.

- Team Deathmatch, 10 v 10, first to 50
- Free For All, up to 20, first to 25
- Battle Royale, up to 20, one life each, on a map twenty times the size. Warheads fall in different places every match and their fallout slowly closes in on one last circle
- Public matchmaking, and private matches with a six-character code or link
- Voice chat straight between browsers, off until you switch it on: everyone in the lobby, people within 25 m in a match
- Killcam of the winning kill, rematch vote, spectating in private matches

## Run it

You need Node 22 or newer.

```sh
npm install
npm run dev
```

Open http://localhost:5173. The match server runs on port 2567 and both reload when you edit.

**Two players on one machine:** open the address in two separate browser windows, side by side. Create a private match in one, copy the invite link into the other, and press Start. Keep both windows visible, because browsers pause hidden tabs.

**Production build, one command each:**

```sh
npm run build
STATIC_DIR=client/dist npm start      # the whole game on http://localhost:2567
```

or `docker compose up -d --build` for the same thing in a container.

## Put it online

See [docs/DEPLOY.md](docs/DEPLOY.md). In short: run `./deploy/vps.sh` on the server, then point GitHub Pages at it.

## Controls

| | Keyboard and mouse | Controller |
|---|---|---|
| Move, look | W A S D, mouse | sticks |
| Fire, aim | left, right mouse | RT, LT |
| Sprint, tactical sprint | Shift, Shift twice | L3, L3 twice |
| Crouch, or slide while sprinting | C or Ctrl | B |
| Jump, vault, climb | Space | A |
| Lean | Q, E | D-pad left, right |
| Pick up | E | D-pad down |
| Swap knife and gun | T or mouse wheel | D-pad up |
| Reload | R | X |
| Pounce, Flash Run, Mega Rounds, Giant | F, X, Z, G (or 1 to 4) | RB, LB, Y, R3 |
| Talk, when set to push to talk | hold V | |
| Large map | M | |
| Scoreboard | Tab | Back |

Phones and tablets get on-screen controls.

## Weapons and powers

Pick a weapon in the menu or the lobby: Assault Rifle, Bolt-Action Sniper, Hunting Bow, Tomahawks (five to throw, press E near them to take them back) or Pocket Minigun. Battle Royale skips that choice: everyone starts with a pistol and a knife, and finds the rest on the ground and inside buildings.

| Power | What it does | Again after |
|---|---|---|
| Pounce | A leap over a building | 7 s |
| Flash Run | A second and a quarter at 24 m/s | 9 s |
| Mega Rounds | Seven and a half seconds of huge bullets that bounce off walls twice | 20 s |
| Giant | Six and a half seconds at five times your size with 200 extra health. Step on people | 32 s |

Field kits heal, armour plates protect, and power cores make every power ready again. Press E when you are close; they come back after about three minutes.

## Tests

```sh
npm test                 # simulation, match rules, matchmaking, isolation, netcode
npm run build && npm run test:e2e      # plays the game in real browsers (needs Playwright with Chromium)
npm run build && npm run loadtest      # measures one server under simulated players
```

## Where things are

| | |
|---|---|
| `shared/` | The simulation, run identically by server and browser: movement, recoil, hitboxes, damage, the maps, the wire format. All tuning is in `shared/src/constants.ts` |
| `server/` | `game/match.ts` is one match as plain code with no networking. `room.ts` connects it to Colyseus |
| `client/` | Rendering, input, prediction, sound, interface |
| `docs/` | [Deployment](docs/DEPLOY.md), [architecture](docs/ARCHITECTURE.md), [performance](docs/PERFORMANCE.md), [voice](docs/VOICE.md) |
| `assets/` | A note on where the art and sound come from |

After changing a map, run `npm run bake` to recompute its lighting. The build does this for you.
