# gamewithfam-server

TypeScript party-game server: Express + socket.io. Entry: `src/index.ts`
(root `index.ts` is a marked legacy duplicate — not built).

- Default namespace: party rooms (`createRoom`/`joinRoom`/`gameState`, host
  lobby + 17 registered games in `src/games/gameRegistry.ts`, catalog in
  `src/data/gameCatalog.ts` — drift-guarded by `test/catalog.test.js`).
- `/bro-vs-bro`, `/stairway-shootout` namespaces; stickshot matchmaking
  (`stickshot:find_match`) on the default namespace.
- HTTP: `/` (legacy text, Docker healthcheck), `/healthz` (JSON probe),
  `/api/trivia`, `/api/auth`.
- Env: `PORT` (default 3000, VPS compose sets 3003), `HOST` (default
  `0.0.0.0` — on the VPS the container publish is the control point, see
  `ops/services.json`), optional AWS Polly keys for narration TTS.
  Never commit a real `.env`; VPS copy lives beside the deployed source.

```bash
npm ci
npm run build        # tsc → dist/src/index.js (data dir auto-created)
npm test             # build + node:test integration (rooms, namespaces, stickshot, catalog)
npm start            # node dist/src/index.js
```

Deploy: `make deploy-gamewithfam` (rsync → compose in `~/infra`) — read
`ops/AGENTS.md` first. Public route is the fam TLS host
(`https://fam.147.224.158.118.sslip.io`), **not** the container port;
`:3003` must stay bound to `172.17.0.1` only.
