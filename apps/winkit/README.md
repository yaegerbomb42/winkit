# SWINK

This will be the ultimate project.

Grounded. Engineered. Success bound. Market based. Integrated into all avenues. Single focused. Pruned from my 70 apps, condensed into the most novel creative app that actually took off.

Forged December 10, 2026, 10:14 PM. Authorless.

What it will become is unknown. It will not compete. It will breathe its own air, free of competition.

## Why Swink

The name is built on purpose:

- **Win** — the word is in there, in its psychology.
- **Wink** — instantly memorable, easy to recall.
- **Sink** — rhyming, so it's easy to learn as a new term.
- It sounds like **swim + sink combined** — the sink-or-swim test, replacing fight-or-flight.

Swink is the ultimate test of years of coding and vibe-coding experience. The largest project ever taken on. Engineered so precisely there will be no bugs on day-0 launch (aspiration — measured state: WHY.md Verification). Built on the backs of giants. And it will outperform frontier in all categories, in whatever it becomes.

## Etymology

Swink is an archaic English word, dating back to Old English (*swincan*). As a verb it means "to toil or work hard"; as a noun, "labor / drudgery." It still survives in Scottish dialect and British school slang.

## The name is taken

Swink is taken. The process is documented. So Swink becomes... **Winkit**.

### Visual identity

- A **winking icon**, minimalist.
- The **loading screen is a wink** — a simple ASCII character change, an ASCII-art shader-style animation.

## Export → deploy flow (monorepo)

Winkit has three homes; do not confuse them:

| Home | What | Source of truth |
|---|---|---|
| `apps/winkit/` (this dir, `main`) | GitHub Pages static export, live at https://yaegerbomb42.github.io/apps/winkit/ | Built output — never hand-edit, never deploy daemon from it |
| `server/winkit/` (`main`) | Daemon + web source mirror | Mirrors the `winkit-source` branch |
| `winkit-source` branch | Snapshot of the Winkit source repo (`~/workspace/winkit`, main `059ac0e` at last snapshot `d6b7146`) | What the VPS runner builds |

Flow: develop in the Winkit source repo → snapshot-push `winkit-source` →
refresh `server/winkit/` mirror → rebuild Pages export into `apps/winkit/` →
deploy daemon with `node ops/scripts/vps.mjs deploy winkit` (branch flow;
read `ops/AGENTS.md` first, ask owner before production deploy) → verify
https://147-224-158-118.sslip.io/winkit/health (0.2.0, runner, vmAttach false
at 2026-12-16).

Checks (no deps):
- `node apps/winkit/smoke/smoke.mjs` — static-serve export, index + assets 200.
- `node apps/winkit/smoke/check-drift.mjs` — export vs daemon `src/` drift;
  exit 1 = rebuild export. Known drift 2026-12-16: 131 src files differ,
  export `package.json` has no version field (daemon 0.2.0); export predates
  daemon modules (`daemon/`, measured routing, workspace cursor).
