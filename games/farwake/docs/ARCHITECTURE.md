# How Farwake is put together

**Beside Winkit, not in it.** `games/farwake` is a package of its own with its own lock file. It is not a workspace of the root, so the root's install, tests and build do not know about it. The page is served under `/farwake/`, and its socket is `/farwake/ws` on its own process (port 2568). Outside this folder there is one small button in the menu, in builds made with `VITE_FARWAKE=1`; `server/src/neighbour.ts`, which hands `/farwake/` to this server when `FARWAKE_URL` is set; and its container in `docker-compose.yml` and `deploy/vps.sh`. How it goes live is in the root's `docs/DEPLOY.md`.

| Folder | What it holds | May use |
|---|---|---|
| `shared/` | The rules: terrain, plants, solids, movement, the gun, the stitch, goods, messages. No page, no server, no three.js | nothing |
| `server/` | One region: people, bullets, structures, the turbine event, SQLite | `shared` |
| `client/src/render` | Drawing. Knows nothing of sockets, rules or menus | `shared`, three.js |
| `client/src/ui` | Screens and the display in play | `shared` |
| `client/src/game.ts` | Ties the server's word, the player's hands and the picture together | all of the above |
| `tools/` | Makes assets, draws pictures without a browser, runs the game | |

**Who decides.** The server. A page sends only buttons and wishes; it moves at once by running the same `step()` the server runs, and settles when the server answers. Steps are 1/60 s, the server ticks 30 times a second, and bullets are judged against where people were on the shooter's screen, at most 8 ticks back.

**The world is numbers.** Ground, rivers, trees and boulders come from a seed and integer hashes, so nothing but changes is stored. The ground everybody stands on is heights once a metre, and it is drawn from the same numbers. Raise `GEN_VERSION` when any of it changes.

**Places.** `Terrain.find(i, j)` puts at most one place in each 384 m square and levels the ground for it. `finds.ts` builds it from the same kit as the station when somebody comes near. A new kind is one function there, one entry in `ROOM` and `CALLED`, and a line in `FIND_TEXT`.

**The stitch.** Two points become a plan of prefabricated parts. Each part hangs from what it touches; load runs to the ground like current through resistors, and what is past its limit cannot be built. When a part goes, whatever no longer reaches the ground falls.

**Saving.** SQLite with numbered migrations. Changes are written together every few seconds and at shutdown, in one transaction. A pack taken by two people at once goes to one of them.

**Drawing.** WebGL 2 through three.js. WebGPU was considered: it would help with grass and culling, but it can't be tested without a graphics card here and Safari and Firefox still differ, so the proven one was chosen. Two shadow cascades, sky light held back by a 1 m grid of how much sky each place sees (updated when somebody builds), ambient occlusion, bloom, film tones. Resolution gives way before the frame rate.

**Limits.** 32 people to a region, 260 parts to a 64 m square, 700 to a person. More people means more regions, each a process with its own file; there is no hand-over between regions yet.
