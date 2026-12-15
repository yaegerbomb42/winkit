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

Swink is the ultimate test of years of coding and vibe-coding experience. The largest project ever taken on. Engineered so precisely there will be no bugs on day-0 launch. Built on the backs of giants. And it will outperform frontier in all categories, in whatever it becomes.

## Etymology

Swink is an archaic English word, dating back to Old English (*swincan*). As a verb it means "to toil or work hard"; as a noun, "labor / drudgery." It still survives in Scottish dialect and British school slang.

## The name is taken

Swink is taken. The process is documented. So Swink becomes... **Winkit**.

### Visual identity

- A **winking icon**, minimalist.
- The **loading screen is a wink** — a simple ASCII character change, an ASCII-art shader-style animation.

## Runner-first compute

Winkit is the free, open-source, bring-your-own-keys/compute agent system
that runs entirely through the web app. Compute is **runner-first**: a
daemon runner keeps agent activity going 24/7 headless (autonomous cycles,
scheduled jobs, swarm lanes) with shell/file tools and browser-via-proxy
connectors. The live VM — computer-use with the trajectory in the action
log — is an optional tool a runner attaches locally, not the unit of
hosting. Hosted/VPS deployments run runners only and power no VMs.

```bash
# Runner-only deployment (e.g. a VPS): no VM containers, no Docker socket
cd deploy/runner && cp .env.example .env && docker compose up -d --build
curl http://127.0.0.1:7777/health
```

Or run the daemon directly with `WINKIT_RUNNER=1 node public/winkit.mjs`.
Jobs queue durably with priorities, caps, pause/resume/cancel, a pause-all
kill switch, and resume-after-crash; see `deploy/runner/README.md` and
`docs/notes/09-agent-system-plan.md`.
