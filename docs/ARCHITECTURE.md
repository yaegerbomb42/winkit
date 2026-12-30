# Architecture

**One simulation, two runners.** `stepPlayer` in `shared/src/sim.ts` advances a player by one 60 Hz tick from one 24-byte command. The server runs it as the truth. The browser runs the same code the instant you press a key, then compares when the server answers. Same code and same inputs give the same result, so corrections are rare: `tests/unit/netplay.test.ts` holds them at zero with 120 ms each way and 30 ms of jitter.

**What the server decides.** Position, ammunition, fire rate, hits, damage, powers, pickups, kill streaks, places. The browser sends only buttons, stick and view angles. A player earns one command per server tick and can bank at most 12, so sending faster gains nothing.

**Shooting.** A shot leaves the camera exactly along the crosshair plus a fixed recoil pattern. The server rewinds everyone else to what the shooter saw, never more than 250 ms, and tests five body regions. Hit markers and damage wait for the server; muzzle flash, tracer and impact do not.

**Snapshots.** 30 a second, binary, 16 bytes per visible person. Only people you could notice are in it, see Hidden players. The scoreboard uses Colyseus state, which sends only changes. Other players are drawn 83 ms in the past so their movement is smooth.

**Hidden players.** `server/src/game/sight.ts` decides who is told where somebody is, so a wallhack has nothing to show. You are told about people you could see now or within about a third of a second, those within 4 m, vehicles you can hear, and whoever the map marks anyway: somebody who just fired or used a power, everybody during your UAV. Somebody who is out is told everything. Of the rest you get only noises (`noises.ts`): a kind and a place rounded to 3 m, without a name unless it is a voice. Looking ahead means that people close to a corner are known slightly early; that is the price of nobody popping up late.

**Collision.** Rapier handles bullets, line of sight and thrown devices. Players move with a small purpose-built solver in `physics.ts`: Rapier's character controller took about 340 µs per step here and this takes about 3, which is what lets one core run hundreds of players. Players do not collide with each other. A body pressed into a floor always comes up, never out of its side, and anyone who still ends up below the map dies.

**Rooms.** One process hosts many matches on one drift-corrected clock and shares one copy of the map. The room id is the invite code. A dropped player's seat is held for 20 seconds, and reloading the page takes it back.

**Arrows and tomahawks.** The server flies them and tests a swept path against people and walls. The thrower's browser shows its own at once and the others from the message. A tomahawk that lands is an object in the world until its owner presses E beside it.

**Battle Royale.** The seed picks a last circle and a list of warheads, each with a place, a time and a growing radius (`shared/src/zone.ts`). The browser gets the list once and draws the same fallout the server measures, so nothing about it is sent during play.

**Kill streaks.** `server/src/game/streaks.ts` hands out rewards and runs dogs, lightning and parked vehicles. Anything that changes how a body moves or shoots (what it rides, Double Punch, Juggernaut) lives in the simulation state, so driving is predicted like walking. `steer` turns a wheel gradually, limits the turn by tyre grip and works off sideways speed; the handbrake loosens that grip. `stunts.ts` adds the turbo, the hop and the bouncing; leaning, wheelies and springs are only drawn (`machines.ts`). `strew` parks the vehicles of a public match. Dogs are few and are sent as short lists of positions; bolts are announced ahead of time, which is also the warning players see.

**Power crates.** `server/src/game/crates.ts` lets one go now and then. Its height follows from the tick it was let go (`shared/src/crates.ts`), so a falling crate costs one message.

**Scenery that reacts.** Fuel drums and the church bell are part of the map; the server only keeps which drums are spent (`server/src/game/scenery.ts`) and tells newcomers. Drums set each other off a moment apart. Crows (`render/birds.ts`) are drawn by each browser for itself.

**Skies.** The server picks one of six per match (`render/skies.ts`). They change colours, fog and light in the shaders that are there anyway, so none costs more to draw than another. The baked lighting is the same for all.

**Several processes.** With `WORKERS` above 1, `front.ts` starts that many game processes and stands in front of them. It serves the page, sends people who want a public match to one that is still open, gives new matches to the process with the fewest, and finds private ones by their code. A connection's address already starts with its process, so the browser is not involved. If a process dies, its matches are lost, the others go on, and it is started again.

**Bots.** `bot.ts` plays through the same commands a person sends, and sees only what a clear line shows. It hears gunfire within the range of the gun and goes to look, watches the place where it lost somebody, and gives ground while it cannot shoot back. `nav.ts` finds ways through doors. It surveys the map once at startup and works on each way in slices, a fixed amount per match and tick, so a bot goes by feel for a moment until its way is known. A `Crew` holds the bots of one public match. Right before each start the room fills it to `PUBLIC_SIZE` (50) while at most `BOTS_UP_TO` (3) people are in it, and sends every bot away above that (`crowd()`); in between it only ever sends a bot away, when a person needs its place. At most `MAX_PLAYERS` (50) people fit. `LOBBIES` (2) public matches run at once: a match that has started is closed to newcomers while another can still be joined, and with all of them running they watch one and play its next match. Bots never host, vote or keep a room open, and private matches have none. `shownName` and the `bot` flag mark them everywhere a name appears.

**The map.** `shared/src/map/` builds Meridian from boxes in code: `rooms.ts` furnishes houses by what they are for, `landmarks.ts` holds the one-off buildings. Pieces carry a detail tier. Structure is always drawn, small decoration a little way off, and furniture, floors and paint only when you are near.

**The drop.** `shared/src/planes.ts` draws five courses from a seed; the server sends them once as `flight` and nobody sends plane positions. Inside, a player moves in the coordinates of the cabin (`cabin.ts`). A seat and the fall are modes of the player simulation (`fall.ts`), so the browser predicts them like walking, and `Predictor` sees to it that a landing is felt exactly once even when the server corrects it. The island before it (`boarding.ts`, `render/island.ts`) exists only in the browser, during the countdown. Planes, craters, dust and sound are drawn by each browser from the `flight` and `crater` messages.

**The canyon.** `shared/src/map/canyon.ts` cuts the ground open and builds terraces, trails and the river bed; `bridge.ts` builds the bridge with its climbable cables and towers. `render/canyon.ts` and `render/water.ts` draw rock, river and waterfall. Bots find the bridge and the trails through the same `nav.ts`.

**The name.** `shared/src/map/brand.ts` puts billboards, banners and ground lettering on the map; `render/brand.ts` and `signs.ts` draw them, and `weapons.ts` engraves the guns.

**Lens.** `lens.ts` moves the exposure the renderer already has when you go in or out of doors, and lays the sun's glare and the dark edges over the picture as two page elements. There is no extra drawing pass. Settings can switch it off.

**Warheads.** `render/warhead.ts` shows the last 10 s of the fall from the time the server has announced anyway. Its whistle, flash, shock ring and the late sound of the blast are each browser's own.

**Killcam.** The server keeps the last three seconds of poses. At each kill that is the best so far, it stores a short clip of poses and shots, and the browser re-stages it. No video is involved. A person who is killed by a shot, a throw or a blade is also sent a shorter clip of their own death (one second, four people, 5 to 10 kB, once). They watch it in full screen with views that change from death to death (`film.ts`), moved where leaves would hide them (`leaves.ts`), and can skip it. The killer gets nothing, because they are still fighting.

**Rendering.** Sky light and lamps are baked into vertices at build time and sun shadows are rendered once, so the frame cost is mostly drawing the triangles near you: `tests/unit/movement.test.ts` holds it to a budget of 330,000 in 450 calls from any spawn before culling. Faces that lie flat against another solid box are left out altogether (`shared/src/map/hidden.ts`). Soldiers have a detailed body near you and a plain one from 34 m (`render/body.ts`). The marble, tile, paper and other painted surfaces are not downloaded: workers draw them while the map is put together (`render/painted.ts`, `painter.ts`). Low drops normal maps and reflections. With "Lower resolution to keep frame rate" on, resolution falls before frame rate does.
