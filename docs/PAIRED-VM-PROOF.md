# Paired VM / companion proof — one command

The open proof gap: a paired machine (daemon + companion + VM/container
screen) has never been verified end-to-end in front of a human. This is the
one command that does it, with honest blockers instead of a green lie.

```bash
make paired-proof
# with the companion code (from the companion terminal, never chat):
WINKIT_COMPANION_CODE=<code> make paired-proof ARGS="--out /tmp/paired-proof.json"
```

Probe targets are literal, never free-form URLs: loopback daemon/companion/Ollama (numeric `--daemon-port` override only), or `--target api` for `https://api.winkit.live`.

Exit codes: `0` PASS, `1` FAIL, `2` UNCERTAIN. A missing signal is never a
pass. `--no-start` (detect only) and `--dry-run` (plan) are capped at
UNCERTAIN — they prove nothing live.

## What it checks, in order

| Check | Evidence required for PASS |
|---|---|
| `docker` | Docker engine answers `docker info` (CPU/GiB reported; undersized warns, does not fake-fail) |
| `daemon` | `GET /health` `{ok:true}` with version/commit/mode/`vmAttach` reported |
| `pairing-auth` | Daemon token (env/file/`~/.winkit/token`, value never printed) accepted by `/computer/state` (or `/state`) |
| `companion` | `POST 127.0.0.1:47832/health` with exact `Origin` + Bearer code returns `{paired:true}` |
| `ollama` / `claude` (info) | Ollama `/api/tags` lists ≥1 model; Claude CLI `--version` answers. No model call, no spend |
| `power` | At least one of Ollama-with-model / Claude CLI present |
| `container-start` | `POST /computer/sessions` creates a throwaway session that reaches `running` |
| `screen-stream` | Session carries `screen.novncPath`; ticket viewer HTML (RFB bootstrap) **and** noVNC `core/rfb.js` asset return 200 through the daemon proxy |
| `action-verify` | Real control action on the throwaway session: `pause → paused → resume → running` |
| `cleanup` (info) | Throwaway session deleted (or `--keep` leaves it for eyeball/screenshot) |

## Honest limits — read before claiming anything

- **No pixel screenshot over HTTP.** The daemon has no screenshot endpoint;
  screenshots live inside the VM (`computer-mcp` `observe`). `screen-stream`
  proves the live stream path (ticket + viewer + asset). Pixels still need a
  human eyeball/screenshot of the browser — that is step 5 of the Mac prompt.
  `proof.mjs --computer`'s "snapshot" is metadata only (`recordSnapshot`),
  not a screenshot; do not cite it as one.
- **Two separate pairings.** Daemon token pairing (`/auth/pair`,
  same-host auto-pair) and companion pairing (Origin + code on `:47832`,
  guest container for famous-job recipes) are different systems. This proof
  reports them separately; one passing does not imply the other.
- **Container, not microVM.** The computer session is a hardened GUI
  container (no nested KVM on the Oracle Ampere VPS; locally it rides your
  Docker engine). Never claim "VM" where a container ran. Runner mode with
  `vmAttach:false` cannot power `/vm/start` — the proof says so in the
  `daemon` line instead of discovering it mid-run.
- **Companion code handling.** The code is a bearer secret for a local
  guest launcher. Pass it via `WINKIT_COMPANION_CODE` env only; never paste
  it into chat, commits, or artifacts (the proof never prints it).

## Blocker → fix

| Blocker | Fix |
|---|---|
| `docker-engine-down` | Start Docker Desktop / Colima / OrbStack |
| `daemon-down` | `make winkit-local-vm` (host daemon :7777 + web :3000), leave it open |
| `no-token` / `token-rejected` | Pair in the web app, or use same-host auto-pair via `make winkit-local-vm`; stale token = re-pair |
| `companion-down` | `node apps/winkit/public/winkit-companion.mjs https://winkit.live`, leave it open |
| `companion-code-needed` | Re-run with `WINKIT_COMPANION_CODE=<code from companion terminal>` |
| `companion-rejected` | Code/origin mismatch — companion must be started for the exact origin being probed (`--origin`) |
| `no-power` | Start Ollama with a model pulled, or install Claude Code / set `WINKIT_CLAUDE_BIN` |
| `computer-not-mounted` | Daemon build/config has no computer routes — restart a current local daemon; do not claim VM proof |
| `computer-unavailable` | Capacity/Docker/image: check engine size, computer image presence, daemon logs |
| `no-screen-ticket` | Session runs but UI would show no screen — this is a product bug to fix, not an operator error |
| `screen-asset-unproven` / `screen-broken` | noVNC proxy path broken — check websockify/session logs before any live claim |

## Exact Mac operator prompt

Print it any time: `node ops/scripts/paired-proof.mjs --print-mac-prompt`
(single source of truth in `ops/scripts/paired-proof.mjs`; the text below is
a copy for reading — if they ever differ, the script wins and this doc is
the bug).

> You are the Mac operator for Winkit paired VM/companion proof. Repo:
> ~/Desktop/Winkit (verify HEAD is current origin/main first: git fetch
> origin && git log --oneline -1 origin/main; do not deploy, do not touch
> the VPS or NPM sslip 55.conf, do not post or spend).
> 1. Start Docker (Docker Desktop/Colima/OrbStack) and confirm: docker info
> 2. Start the local stack in a terminal you leave open: make winkit-local-vm
>    (daemon :7777 + web :3000, auto-pair on)
> 3. In a second terminal start the companion and leave it open:
>    node apps/winkit/public/winkit-companion.mjs https://winkit.live
>    (it prints a pairing code — do not paste that code into chat)
> 4. In a third terminal run the one-command proof, passing the companion
>    code only via env:
>    WINKIT_COMPANION_CODE=<code-from-step-3> make paired-proof ARGS="--out /tmp/paired-proof.json"
> 5. Open http://127.0.0.1:3000, confirm the VM/computer screen is visible
>    beside the agent activity, and screenshot that window yourself.
> Report back exactly: proof verdict + exit code, every check line
> (PASS/FAIL/UNCERTAIN/SKIP), daemon commit from /health, whether the screen
> was visible in the browser, and your screenshot. If any check is
> UNCERTAIN/FAIL, paste its blocker line verbatim — do not retry with
> different flags, do not deploy, and do not claim PASS from a detect-only
> (--no-start/--dry-run) run.

## Tests

```bash
node --test tests/e2e/paired-proof.test.mjs
```

Fixture-driven verdict logic (fake daemon/companion/Ollama/Docker/Claude —
no network, no container) plus real companion subprocess wiring: usage
guard, `--help`, and a true Origin+Bearer `/health` pairing against the
spawned companion on `:47832`.
