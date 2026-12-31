# Upgrade: fast building and things to throw

What the code looked like on 30 December 2026 (`0a038709`), what that means for the upgrade, and the pull requests it is cut into. Numbers marked *proposed* are starting points for playtests, not findings.

## What is there

| | |
|---|---|
| Stack | TypeScript everywhere. Three.js page, Node 22 server on Colyseus, Rapier for rays, SQLite for season progress |
| Loop | 60 ticks and 30 binary snapshots a second. The page predicts with the same `stepPlayer`; shots are judged up to 250 ms in the past |
| Map | One, Meridian: boxes made in code, baked light. Its collision never changes and all matches of a process share it |
| Things that react | Fuel drums, vehicles that are pushed and crash, power crates on parachutes |
| Weapons | Twelve, all in `constants.ts`. No attachments, no loadouts |
| Accounts | None. A random secret in the browser finds season progress; the server keeps its hash |
| Payments | None |
| CI | Unit tests and the build on every push. Browser tests are **not** in CI. `main` is not protected |

## What that means

1. **Collision was static.** Building, doors, crates and tyres all need solids that differ from match to match and that page and server agree on. That comes first.
2. **Nothing new needs the 24-byte command.** Placing goes as a message on the same ordered connection. Only three of its 16 button bits are free.
3. **Raising `PROTOCOL_VERSION` has a price.** GitHub Pages publishes a merge at once while winkit.live updates at 5:00, so in between that page cannot play; and the CrazyGames copy needs a new zip. PRs 2 to 7 therefore gather on `feat/building` and reach `main` as one raise.
4. **Bots know only the map.** `nav.ts` surveys it once, so a bot would run into a player's wall for ever. Bots need an answer to walls before building reaches public matches, which are mostly bots.
5. **Three.js draws the map as baked meshes.** Pieces need their own instanced meshes, one per kind and damage state, to stay inside the budget of draw calls.
6. **Much can be reused:** drums for petrol, `traffic.ts` for pushed crates and tyres, power crates for loadout drops, `store.ts` for what somebody owns.

## Pull requests

| # | What | Can be played |
|---:|---|---|
| 1 | **Collision per match.** Pieces that come and go in one match; same answers for bullets, sight, walking and prediction. No change to the game | |
| 2 | **Rules of building**, server and shared: grid, piece set, support, charges, health and damage, messages, state for late arrivals | |
| 3 | **Building on the page:** ghost, snapping, keys, controller and touch, charge meter, meshes with damage states. Practice room first | yes |
| 4 | **Doors** that open, close and are kicked, for built doorways. Bots go around, open or shoot what is in the way | yes |
| 5 | **Blueprints and kits:** L-bunker, mini-shack, ramp and wall in one tap; found steel wall, blast door, peek grate, strong floor, trap | yes |
| 6 | **Crates and tyres:** pushed, thrown, rolled, broken | yes |
| 7 | **Petrol and fire:** cans that are poured, puddles that light, fire that climbs wood. Load test, then one merge into `main` | yes |
| 8 | Browser tests in CI | |
| 9 | Attachments: optic, barrel, magazine, grip. Then new weapons, only for roles the twelve leave open | yes |
| 10 | Loadout builder, called in by timed crates | yes |
| 11 | Map readability: landmarks, sight lines, colours for fire, petrol and doors | yes |
| 12 | Accounts: a guest keeps everything and adds a way to sign in | |
| 13 | Shop: Stripe Checkout in test mode, signed webhook handled once per event, ownership only from the server | |

## Building, proposed

- Cells of 3 x 3 m, levels of 3.4 m. A jump and a pull-up reach 3.18 m, or 3.33 m from a floor piece, so a wall of 3 m could be climbed. A doorway fits a body and a crate. The first piece takes its height from the ground, pieces touching it take its height.
- 12 charges, one back every 4 s, one per basic piece. A blueprint costs what its pieces cost and is refused as a whole when they are not there. Every number can be set by the server.
- Wood 150 health; steel, with the kits, 500. With today's damage to the chest, that is seven rifle rounds (0.6 s) or two grenades for wood.
- At most 1,500 pieces in a match and 120 per player; the oldest of that player goes first.
- The server refuses pieces that are out of reach, unsupported, inside somebody, in a wall of the map, over a spawn or on top of an item.
- The page shows a piece at once as a ghost and it becomes solid when the server says so, so nobody ever stands on something that was refused.
- Shots are judged against the pieces standing now, not those of 250 ms ago. A wall that is up protects.

## Doors, as built

- A doorway goes up with its door shut. The use button (E, the touch button, down on the controller's cross) opens it away from you or shuts it. Sprinting into it or a blade kicks it open.
- An open door lies beside the opening, which is then free in its whole width. It still stops people and bullets where it stands.
- A door never moves into anybody. It opens to the other side when that is free, and otherwise stays and says why.
- A sprinter kicks it 1.5 m ahead, so that the page hears of it before it would have stopped its runner. In the test up to 67 ms away each way that needs no correction; further away it may.
- It has no health of its own: damage goes to the doorway, and the door goes with it.
- Bots go around, open doors, climb half walls, and shoot down what is left. After 15 s at one thing they go somewhere else.

## Open questions

- How people sign in: email link, passkey, or Google and Discord. It decides what personal data is kept, which is none today.
- What skins cost, who the seller is for tax, and what the refund terms say. The shop stays in test mode until that is settled.
- Whether the CrazyGames copy gets accounts and a shop at all. Their rules have to be read first.

## Measured for PR 1

Apple M4 Max, 200,000 calls, best of three, two runs. Rays of 120 m from random places on Meridian; walking from the first spawn.

| | Ray | Step of a player |
|---|---:|---:|
| `main` | 1.30 to 1.32 µs | 1.50 to 1.54 µs |
| Fork, no pieces | 1.28 to 1.30 µs | 1.55 µs |
| Fork, 300 pieces | 1.97 to 1.99 µs | 1.61 to 1.62 µs |
| Fork, 1,000 pieces | 2.08 to 2.12 µs | 1.96 to 1.97 µs |

Six matches of 50 bots from the same seeds came out the same on both: kills, weapons held and lengths.

## Measured for PR 2

Same machine, while other programs kept it busy, on Meridian. 12,000 requests to build around all starting places: 42 µs each on average, the slowest 1.8 ms. A grenade among 1,500 pieces: 0.14 ms on average, the slowest 1.1 ms. A full match of 1,500 pieces adds about 32 KB to the welcome as JSON; it is sent packed, so less.

## Measured for PR 3

`npm run loadtest -- --stages 100 --settle 45 --windows 4 --seconds 15`, 30 December 2026, Apple M4 Max, busy with other programs. Two public matches of 50 simulated players; ranges are over the four windows.

| | Ticks/s | Tick p50 | Tick p99 | Longest tick | Late ticks | Out |
|---|---:|---:|---:|---:|---:|---:|
| `main` | 60.0 | 0.6 to 2.2 ms | 1.5 to 7.1 ms | 80.7 ms | 4 | 0.8 to 2.1 MB/s |
| Building, nobody builds | 60.0 | 0.7 to 1.6 ms | 1.3 to 7.5 ms | 127.1 ms | 7 | 0.6 to 2.0 MB/s |
| Building, `--build` | 60.0 | 0.7 to 1.4 ms | 3.2 to 6.8 ms | 12.1 ms | 0 | 1.0 to 1.9 MB/s |

With `--build` 782 pieces went up in the 60 s measured and 8,686 requests were refused. That is below the limit of 1,500 pieces in a match, and it was not measured on the server winkit.live runs on.

## Measured for PR 4

Same machine, 30 December 2026, far busier than before: load averages of 60 to 90 on 14 cores. The longest ticks below therefore say little, and nothing was run on `main` next to it. Same command as for PR 3.

| | Ticks/s | Tick p50 | Tick p99 | Longest tick | Late ticks | Out |
|---|---:|---:|---:|---:|---:|---:|
| Nobody builds | 58.7 to 60.0 | 1.0 to 1.9 ms | 3.8 to 32.2 ms | 197.3 ms | 67 | 0.9 to 2.0 MB/s |
| `--build` | 56.3 to 60.1 | 0.9 to 3.0 ms | 4.2 to 80.4 ms | 203.9 ms | 157 | 1.0 to 2.2 MB/s |

That test has no bots, since 50 people send them all away. Two matches of 49 bots each in one process, processor time for both together per tick of 16.7 ms, two runs: 0.41 to 0.54 ms without pieces, 0.84 to 1.03 ms with 1,100 pieces in each that were put up in front of the bots. More of them were alive at the end with pieces (55 against 22), which is part of the difference.
