# 18 — Live-check: "is my Winkit actually operational?"

`npm run check:live` (`scripts/live-check.mjs`) is a zero-dependency,
read-only checklist a stranger, a returning user, or an operator can run to
verify Winkit end to end before blaming the app. It complements
`scripts/doctor.mjs`: doctor inspects the **local install** (prefix, ports,
disk, vault, version skew); live-check inspects the **live path a first task
needs** — web app, runner, and a usable model.

## What it checks

| Check | Probe | FAIL / WARN |
|---|---|---|
| web app | `GET` the Pages app URL (default <https://yaegerbomb42.github.io/apps/winkit/>) | FAIL if unreachable/non-200; WARN if the page doesn't mention Winkit |
| export VERSION | `GET <pages>/VERSION`, parse the stamp | WARN if missing/unparseable (older or hand-copied export) |
| runner | `GET <runner>/health` (default the public sslip.io runner), validate `{ok, version, mode, runner?, vmAttach?}` | FAIL if unreachable or the shape is wrong (something else is answering there) |
| local daemon | `GET <daemon>/health`, same shape validation | SKIP unless `--daemon-url` / `WINKIT_DAEMON_URL` is given; FAIL if given but dead/wrong |
| Ollama | `GET <ollama>/api/tags` (default `OLLAMA_HOST` or `http://127.0.0.1:11434`), list installed models | WARN if absent (with install hint) or up with no models — never a crash |
| bring-your-own key | presence of known provider env vars (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) | WARN if none set; reported by **name only, values never printed** |
| model path | derived: Ollama model present and/or BYO key present | WARN if neither — Winkit needs one of the two to run a task (no cloud quota, no paid tier, no ads) |

Every row prints `PASS`/`WARN`/`FAIL`/`SKIP`, a one-line detail, and (when
not passing) a one-line fix hint. Exit code is `0` only when nothing FAILs;
`--strict` also fails on WARN. `--json` emits the same result for scripting
or CI. Every fetch is a timed-out `GET` (default 5s, `--timeout-ms`);
nothing is mutated, and URLs are redacted (userinfo + secret-looking query
params) before display.

## How to run

```bash
cd server/winkit
npm run check:live                                   # public app + runner + your Ollama/keys
npm run check:live -- --daemon-url http://127.0.0.1:7777
npm run check:live -- --json --strict                # CI / scripting
npm run check:live -- --skip ollama,byo-keys         # operator checking only the deployed surface
```

Overrides: `--pages-url`, `--runner-url` (base or full `/health` URL),
`--daemon-url`, `--ollama-host` (scheme-less `127.0.0.1:11434` and
OpenAI-style `…/v1` bases are both normalized), or the matching env vars
`WINKIT_PAGES_URL`, `WINKIT_RUNNER_URL`, `WINKIT_DAEMON_URL`, `OLLAMA_HOST`.

## How it fits the stranger / first-task flow

The focus plan's promise is landing → first task in under two minutes with
either a local Ollama model (recommended for the detected hardware) or the
user's own key. Live-check is the 10-second version of that promise, usable
before pairing, after installing the helper, or when something feels broken:

1. **Before first task** — a new user (or support) confirms the app loads,
   the export is current, the runner answers, and they actually have a
   model path. Each gap comes with its fix inline instead of a dead end.
2. **After deploy** — an operator runs it (optionally `--skip
   ollama,byo-keys,model-path --strict`) to prove the Pages export and the
   runner survived the deploy, with the VERSION stamp tying the live page
   back to a source commit.
3. **When a task won't start** — the FAIL/WARN row names the broken layer
   (page vs runner vs daemon vs model) instead of a generic error.

Tests: `tests/live-check.test.mjs` covers the pure logic (URL building,
VERSION parsing, health-shape validation, verdict/exit-code aggregation,
redaction) plus full runs and the CLI against a local stub server — no real
network, no real secrets.
