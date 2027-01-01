# Farwake

A survival and building game that lives beside Winkit Battle Royale and shares nothing with it at run time: its own page, server, port, save file and dependencies.

```
cd games/farwake
npm ci
npm run play        # builds, then http://localhost:2568/farwake/ with the world kept in data/
```

| | |
|---|---|
| `npm run play` | the whole game on one port, saved between runs |
| `npm run dev` | page with instant reload on 5174, server restarting on 2568 |
| `npm run benchmark` | a fixed flight of a minute and a half with frame times at 1920 by 1080, to copy |
| `npm test` | rules, physics and server tests |
| `npm run build` | types, page (`dist/site/farwake`) and server (`dist/server.mjs`) |
| `npm run test:browser` | two real browsers play the loop. Needs Chrome installed; `CHROME=/path` picks another |
| `npm run site` | Winkit with its Farwake tab and Farwake beside it, in `client/dist` |

Open a second browser window, or a private one, to be a second person. Read [ARCHITECTURE](docs/ARCHITECTURE.md), [MILESTONES](docs/MILESTONES.md) [ASSETS](docs/ASSETS.md) and [HANDOFF](docs/HANDOFF.md).
