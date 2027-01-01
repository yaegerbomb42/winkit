# Winkit

A multiplayer first-person shooter that runs in the browser. Thirty-four weapons, four rare powers that fall from the sky, kill streaks, voice chat, no accounts.

- Battle Royale, up to 50 players, one life each, last one standing. Warheads fall in different places every match and their fallout slowly closes in on one last circle
- Teams, beside the match everybody plays alone: up to four on a side, twelve teams, the last one standing wins. Friends gather on the start menu with a link or a five-letter code and go in together; other people and bots fill the empty places, unless you switch that off. Teammates see each other's name, health and place, talk over any distance, share a UAV and cannot hurt each other. Whoever is out watches their own team, and the whole team shares its place
- Buying a team back: eliminations ($300) and power crates ($200) fill a purse the team shares. J spends it on a respawn kit ($600, then $300 more each time) that comes down under a parachute everybody sees. Open it, and all of the team who are out drop in from above with a pistol. No kits once only the last pocket is left
- Every match opens on an island: fifty people board five planes, ten in each, which cross the map on random courses. You walk about inside in first person and leave by the ramp whenever you like, or slide out at the edge. A ring on the ground shows where you will land. There are no parachutes: you hit the ground, unhurt, and leave a crater
- A canyon splits the map in two halves, with a river, trails down its walls and one great suspension bridge across. Its cables and towers can be climbed
- One large map, Meridian, with furnished houses and ten landmarks to fight through: a museum, a bath house, a pagoda, a cinema, an observatory, a bus terminal, a lodge over the creek, a lighthouse, a windmill and a fire station. Around them: a diner, a glasshouse, a graveyard, a hedge maze and a walkway through the treetops
- Another sky every match: clear, golden evening, overcast, mist, high noon or blue hour
- Red fuel drums that blow up and set each other off, a church bell that rings across the map when shot, crows that give away a gunfight
- Whoever won the last match wears a crown in the next, and every match ends with awards
- Kill streaks: drones, dogs, vehicles, lightning and heavy armour for staying alive
- Farwake, a second map for everybody alone: a frozen dam with its turbine hall, a hamlet, a sawmill and a quarry in a snowy valley. 24 play, bots among them until four people are in; from then on there are no bots.
- Four public matches at a time, up to 50 players each, with a place always kept for every kind that is not running: solo, teams and Farwake. They start for one person too: bots fill every place nobody took. Bots are marked everywhere, with a tag above the head that Settings can switch off, and give up their place when a person joins. Whoever arrives after the start gets the other match, or watches and plays the next one when both are running. A match starts a minute after the first person joins, and the start menu counts down to it. The start menu shows how many people and bots are in each match
- Public matchmaking, and private matches without bots with a six-character code or link, solo or with sides to pick
- Seasons: matches earn stars, and stars unlock uniforms, trails, craters and victory poses that change nothing about a fight. No account: a random secret in the browser stands for the player, and the server keeps only a fingerprint of it
- Voice chat straight between browsers, off until you switch it on: everyone in the lobby, people within 25 m in a match
- Text chat in every match, in the lobby and during play (Enter; in teams, Tab switches between your team and everybody), and a sticky camera to throw, look through and blow up
- Practice room: any weapon, vehicle or reward at a click, and targets to shoot at
- Killcam of your own death: ten seconds through the killer's eyes, then slow motion with the bullet from the barrel into you, and of the winning kill, rematch vote, spectating in private matches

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

Set `DATA_DIR` to a folder that survives restarts, or season progress is kept in memory only; `docker-compose.yml` does this. `npm run counts` prints how many people played on each of the last days.

### On CrazyGames

`npm run portal` makes the zip to upload, and [portal/SUBMIT.md](portal/SUBMIT.md) has the texts, the answers to their form and what to do after each release. `npm run portal:test` plays that version inside a page that imitates theirs.

## Controls

| | Keyboard and mouse | Controller |
|---|---|---|
| Move, look | W A S D, mouse | sticks |
| Fire, aim | left, right mouse | RT, LT |
| Sprint, tactical sprint | Shift, Shift twice | L3, L3 twice |
| Crouch, or slide while sprinting; press again to get up from a slide at once | C or Ctrl | B |
| Jump, vault, climb | Space | A |
| Pick up, get in or out | E | D-pad down |
| Call in a kill streak | B | Start |
| Swap knife and gun | T or mouse wheel | D-pad up |
| Reload | R | X |
| Boost Jump, Adrenaline, Heavy Rounds, Shield | F, X, Z, G (or 1 to 4) | RB, LB, Y, R3 |
| Talk, when set to push to talk | hold V | |
| Build, and stop building | Q | D-pad left |
| While building: choose a piece, place, turn | 1 to 7 or mouse wheel, left click, R or right click | RB / LB, RT, X |
| Large map | M | |
| Ping what you look at for your team; twice for an enemy | middle mouse or Y | |
| Scoreboard | Tab | Back |

Phones and tablets get on-screen controls.

## Weapons and powers

Everyone starts with a pistol and a knife. The rest lies on the ground and inside buildings: Assault Rifle, Submachine Gun, Pump Shotgun, Marksman Rifle, Bolt-Action Sniper (its scope glints at whoever it points at), Hand Cannon, Grenade Launcher, Hunting Bow, Tomahawks, Pocket Minigun, Light Machine Gun, Burst Rifle, Double Barrel, Crossbow, Silenced Carbine, Lever-Action, Machine Pistol, Charge Rifle, and ten one-off snipers built from other guns: Observatory Glass (absurd zoom), Six-Foot Rifle, Desert Scope (a desert-eagle pistol with a barrel and a scope), Slug Lance, Whisper Needle, Saddle Glass, Coil Eye, Stitch Scope, Quarrel Glass and Needle Drum.

Nobody starts with a power. Crates bring them down by parachute at random moments and places; everybody sees them on the radar, and whoever opens one first keeps what is inside.

| Power | What one crate gives |
|---|---|
| Boost Jump | Three jumps high enough for a low roof |
| Adrenaline | Nine seconds at 12 m/s |
| Heavy Rounds | Eighteen seconds of bullets that hit a quarter harder and glance off a wall once |
| Shield | 75 extra health for twenty-one seconds |

Field kits heal and armour plates protect. Press E when you are close; they come back after about three minutes.

## Kill streaks

Kills without dying earn rewards. They wait until you call them in with B, oldest first.

| Kills | Reward | What it does |
|---:|---|---|
| 1 | UAV | Everyone shows on your map for 30 seconds, or until somebody shoots it down |
| 2 | Double Punch | Shoot twice as fast for 25 seconds |
| 3 | ATV | A quad bike, delivered under you |
| 4 | Attack Dog | Hunts the nearest enemy for 45 seconds |
| 5 | Lightning Strike | A real bolt where you are looking. A roof stops it |
| 6 | Scout Car | An open four-by-four: quick, and hard on anyone in front of it |
| 7 | Sentry Gun | Stands where you put it for a minute and fires at anyone it sees |
| 8 | Strike Drone | You fly it, and fire sets it off. Your body stays behind |
| 9 | EMP | Everybody else's machines go dead and their rewards stay silent for 15 seconds |
| 10 | Juggernaut | 200% health for 3 minutes |
| 11 | Dog Pack | Three attack dogs at once |
| 12 | Gunship | One pass over the spot you look at, firing at whoever is in the open |
| 13 | Thunderstorm | Six bolts look for people out in the open |

Whoever a reward is after is told so, and from which side. Everything that stands or flies can be shot down, explosions hurt dogs and machines, and walls you build stop them. A sentry fires at the piece you hid behind, and a car flattens it. In a drone, Space climbs, C sinks, Shift is faster, and E leaves it.

Steer with A and D; the view turns with the vehicle and the mouse looks around. Hold Shift for the turbo. Space pulls the handbrake, and the two light ones hop with it. C is the horn. Vehicles bounce off walls and hard landings, and turn in the air. Five kinds stand around: the ATV and the Dirt Bike are quick and leave you in the open, the Scout Car is the all-rounder, the SUV takes more off a bullet, and the Cargo Truck is slow, heavy and the best cover. They have weight: a truck sends an ATV flying, a hit on the tail spins it, and parked ones are knocked into the next. A hard crash hurts, a harder one throws you out, and a drum of fuel in the way goes up. Jump out at speed and yours rolls on without you. Press E to get out. Fourteen stand on the map at the start of a public match, shown on the map, and anyone can take one that is parked.

## Tests

```sh
npm test                 # simulation, match rules, matchmaking, isolation, netcode
npm run test:quick       # builds the page and plays the most important parts in a real browser, in a minute or two
npm run test:e2e         # the same for everything, about ten minutes (needs Playwright; E2E_CHANNEL=chrome uses your installed Chrome)
npm run simulate         # whole matches between bots: which weapons win, how long matches last, whether anybody falls out of the map
npm run build && npm run loadtest      # measures one server under simulated players
```

## Where things are

| | |
|---|---|
| `shared/` | The simulation, run identically by server and browser: movement, recoil, hitboxes, damage, kill streaks, the map, the wire format. All tuning is in `shared/src/constants.ts` |
| `server/` | `game/match.ts` is one match as plain code with no networking. `room.ts` connects it to Colyseus |
| `client/` | Rendering, input, prediction, sound, interface |
| `docs/` | [Deployment](docs/DEPLOY.md), [architecture](docs/ARCHITECTURE.md), [performance](docs/PERFORMANCE.md), [voice](docs/VOICE.md) |
| `assets/` | A note on where the art and sound come from |

After changing the map, run `npm run bake` to recompute its lighting. The build does this for you.
