# Architecture

**One simulation, two runners.** `stepPlayer` in `shared/src/sim.ts` advances a player by one 60 Hz tick from one 24-byte command. The server runs it as the truth. The browser runs the same code the instant you press a key, then compares when the server answers. Same code and same inputs give the same result, so corrections are rare: `tests/unit/netplay.test.ts` holds them at zero with 120 ms each way and 30 ms of jitter.

**What the server decides.** Position, ammunition, fire rate, hits, damage, powers, pickups, score. The browser sends only buttons, stick and view angles. A player earns one command per server tick and can bank at most 12, so sending faster gains nothing.

**Shooting.** A shot leaves the camera exactly along the crosshair plus a fixed recoil pattern. The server rewinds everyone else to what the shooter saw, never more than 250 ms, and tests five body regions. Hit markers and damage wait for the server; muzzle flash, tracer and impact do not.

**Snapshots.** 30 a second, binary, 16 bytes per visible person. People who are far away and out of sight are sent at 10 a second. The scoreboard uses Colyseus state, which sends only changes. Other players are drawn 83 ms in the past so their movement is smooth.

**Collision.** Rapier handles bullets, line of sight and thrown devices. Players move with a small purpose-built solver in `physics.ts`: Rapier's character controller took about 340 µs per step here and this takes about 3, which is what lets one core run hundreds of players. Players do not collide with each other.

**Rooms.** One process hosts many matches on one drift-corrected clock and shares one copy of each map. The room id is the invite code. A dropped player's seat is held for 20 seconds, and reloading the page takes it back.

**Arrows and tomahawks.** The server flies them and tests a swept path against people and walls. The thrower's browser shows its own at once and the others from the message. A tomahawk that lands is an object in the world until its owner presses E beside it.

**Battle Royale.** The seed picks a last circle and a list of warheads, each with a place, a time and a growing radius (`shared/src/zone.ts`). The browser gets the list once and draws the same fallout the server measures, so nothing about it is sent during play.

**Killcam.** The server keeps the last three seconds of poses. At each kill that is the best so far, it stores a short clip of poses and shots, and the browser re-stages it. No video is involved.

**Rendering.** Sky light and lamps are baked into vertices at build time and sun shadows are rendered once, so the frame cost is mostly drawing 100,000 to 400,000 triangles in 70 to 250 calls, the most in the open on the large map at High. Low drops normal maps and reflections. With "Lower resolution to keep frame rate" on, resolution falls before frame rate does.
