# Loop

Shared watch queue. `/apps/loop/` is the grid. `/apps/loop/watch/` opens the player (and `?v=` deep-links a clip).

## Logic

`loop-core.mjs` owns queue, play/pause, index, and remote merge. UI is `loop-app.mjs`.

```bash
node --test apps/loop/loop-core.test.mjs
```

No build step. Pages are static.

## Use

Search or pick a chip. If `https://147-224-158-118.sslip.io/api/explore` fails, a small public YouTube catalog still plays.

Share room calls WonderMP with game key `loop` and copies a `?room=` link. Play, pause, and the queue snapshot sync when the socket is up. Solo mode needs no room.

## Deploy

Push `main`. This app does not need a VPS deploy.
