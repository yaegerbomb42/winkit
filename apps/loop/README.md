# Looper — Infinite Video Discovery

Pod at https://yaegerbomb42.github.io/apps/loop/ — infinite-scroll video
discovery across YouTube (Discover mode) and the adult tube engines
(Void / Controls modes, behind an 18+ age gate). Streams are embedded from
their hosts; nothing is hosted here.

## Structure

Hand-written single-file app — no build step, no bundler, no framework.

| File | What it is |
|---|---|
| `index.html` | The whole app: markup, CSS, and JS in one file |
| `watch/index.html` | Byte-identical copy of `index.html` so `/apps/loop/watch/` deep links boot the same app (it reads `#/watch/<id>` / `?id=` on load). **Keep the two in sync** — edit `index.html`, then copy it over |
| `watch/__next.*.txt`, `watch/index.txt` | Leftover Next.js export artifacts; inert, kept only because they were already staged |
| `manifest.webmanifest` | PWA manifest, scoped to `/apps/loop/` |
| `sw.js` | Service worker (offline shell), scoped to `/apps/loop/` |
| `favicon.ico`, `icon-256.png` | Icons (`icon-256.png` is the 256px PNG extracted from the `.ico`) |
| `tests/loop.test.mjs` | Pod checks: `node --test apps/loop/tests/loop.test.mjs` |

## API bridge

Like every other pod, `index.html` starts with the injected
`YAEGER_API_BRIDGE` script (identical bytes across pods — do not fork it).
It sets `window.YAEGER_API`, rewrites `/api/*`, legacy origins and
`localhost` to `https://147-224-158-118.sslip.io/api`, wraps
`fetch` / `XMLHttpRequest` / `WebSocket`, and serves `localStorage`
fallbacks when the API is unreachable.

Loop's own code calls the API origin directly:

- `GET /api/explore` — Discover feed
- `POST /api/scrape` — Void / Controls feed
- `GET /api/thumb?u=…` — thumbnail proxy for CDN hosts that block hotlinking

## Age gate

Void and Controls require confirming 18+; confirmation persists in
`localStorage` (`loop_age_ok`). Adult deep links (`#/watch/ph_…`,
`xnxx_…`, `yp_…`) hit the same gate before anything renders — no adult
titles or thumbnails load pre-confirmation, and the service worker never
caches cross-origin thumbnails or embeds.

## Updating

1. Edit `apps/loop/index.html` (leave the bridge block untouched).
2. `cp apps/loop/index.html apps/loop/watch/index.html`
3. Bump `CACHE_VERSION` in `sw.js` if the shell changed.
4. `node --test apps/loop/tests/loop.test.mjs`
5. Commit and push `main` — GitHub Pages serves it. No deploy step.

Known gap: no 192px/512px PNG icons yet (only the extracted 256px), so
install prompts may be limited on some platforms.
