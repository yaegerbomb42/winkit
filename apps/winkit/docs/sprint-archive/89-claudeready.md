# 89 — Claude readiness audit: static verdict BLOCKED on exactly one thing

Read-only audit answering *"can Claude Code execute inside a winkit VM, and
what blocks it today?"* — with `file:line` evidence from `public/winkit.mjs`
(current line numbers as of this audit; concurrent edits may shift them).

```bash
node sprint/89-claudeready.mjs                 # audit table (exit 0 unless --fail-on-blocked)
node sprint/89-claudeready.mjs --json
node sprint/89-claudeready.mjs --fail-on-blocked   # exit 1 when verdict=BLOCKED
```

**Explicitly not done:** no image build or pull, no VM start, no daemon HTTP
calls, no credential reads (provider readiness = file existence + profile
*count* only), no writes to `~/.winkit` (the one daemon-code execution is
`exportVmContext()` into a temp dir to compute the expected image tag,
removed immediately — same method as BUILDER-77).

## Verdict: BLOCKED — on the exact VM image, and only that

| Row | Verdict | Evidence (condensed) |
|---|---|---|
| docker-daemon | GO | CLI 29.5.2, server 29.2.1 |
| **vm-image-exact** | **BLOCKED** | expected `winkit-vm:99cf85c6b0` (recomputed via daemon's `exportVmContext`), **absent locally** |
| vm-image-staleness | UNKNOWN (info) | 8 stale/other-hash tags, 3.29–3.36GB each, built Dec 11–13 |
| claude-code-package | UNKNOWN | `public/winkit.mjs:1495` — installed **unpinned** |
| toolchain-pinning | UNKNOWN | `:1482` `FROM debian:bookworm-slim`; `:1491` NodeSource `setup_22.x` — both float |
| creds-* (8 rows) | GO | traced below with line evidence |
| creds-real-key-isolation | GO | `:4641` "Raw provider/connector credentials stay on the host…" |
| provider-host-material | GO | `vault.enc`, `providers.json` (10 profiles), `connectors.json`, `auth.json` present (names/counts only) |
| workspace-exists | GO | `default`, `u1f4bdb74a8d7-default`, `ws1` |
| run-exec-argv / session-journal-resume / run-bounds-kill | GO | traced below |
| vm-must-be-running | BLOCKED | linked to vm-image-exact; `startRun` 409s unless VM running (`:4572`) |

JSON mode verified: 20 rows — 2 BLOCKED (both the image gate), 3 UNKNOWN
notes, 15 GO. `--fail-on-blocked` exits 1; plain audit exits 0.

### Stale-tag inventory (exact tag absent; what *is* here)

| Tag | Created | Size |
|---|---|---|
| `winkit-vm:69c20ed165` | 2026-12-13 18:37 -0600 | 3.36GB |
| `winkit-vm:346cf623d8` | 2026-12-13 18:29 -0600 | 3.36GB |
| `winkit-vm:e6b7655e3d` | 2026-12-12 14:18 -0600 | 3.36GB |
| `ghcr.io/yaegerbomb42/winkit-desktop:e6b7655e3d` | 2026-12-12 14:18 -0600 | 3.36GB |
| `winkit-vm:5984349363` | 2026-12-12 12:44 -0600 | 3.36GB |
| `winkit-vm:85073bb89c` | 2026-12-12 12:11 -0600 | 3.36GB |
| `winkit-vm:3691f16236` | 2026-12-11 22:49 -0600 | 3.36GB |
| `winkit-vm:62796ab4f9` | 2026-12-11 22:05 -0600 | 3.29GB |

Tag derivation (verified identical in 77 and here): `buildContext()`
sha256-hashes `name+content` for the Dockerfile (`dockerfileText()`, :1526),
entrypoint, generated secret-bridge, and `vm/*` files → `winkit-vm:` +
first 10 hex. The prebuilt GHCR ref swaps the repo prefix
(`prebuiltImageRef`, :1644). **Crucially, the tag covers those file contents —
not resolved package versions** — so an unpinned rebuild later can carry a
different claude-code under the same tag.

## Image contents (static, from `DOCKERFILE` :1481ff)

Base `debian:bookworm-slim`; Node 22.x via NodeSource; **`npm install -g
@anthropic-ai/claude-code @playwright/mcp` (:1495) — neither package is
version-pinned**; `pip3 install mss` unpinned; XFCE + tigervnc/noVNC +
chromium + python3/pyatspi stack; user `winkit` (uid 1000, NOPASSWD sudo);
git URL-rewriting to the local secret bridge (`:1504`). `.claude.json`
onboarding seeded at build and re-seeded by entrypoint if the bind-mounted
home lacks it. Verdict on pinning is UNKNOWN, not BLOCKED: latest-at-build
almost certainly *works* — it just isn't reproducible, which is exactly how
the expected tag drifted from `e6b7655e3d` (Dec 12) to `99cf85c6b0` (today).

## Creds flow (per var class — values never read)

Trace: `startRun` builds the VM env host-side (`:4646`), spawns
`docker exec -i -u winkit -w /workspace … claude -p …` (`:4813`, `:4828`),
then the in-VM bridge (`secretBridge()`, :1574) forwards model traffic to
the host secret proxy, which injects the **real** credentials per request
(`createSecretProxyHandler` :1299; translator branch :1312).

| Var / channel | Class | Injection point | Failure mode |
|---|---|---|---|
| `ANTHROPIC_BASE_URL` | bridge endpoint `http://127.0.0.1:8787/anthropic` | startRun exec env (:4648) | fail-at-use |
| `ANTHROPIC_API_KEY` | per-workspace **proxy token, not a real key** | exec env (:4649); bridge swaps in `x-winkit-proxy-token` header (:1591) | fail-at-use (**401** if token stale/mismatched, :1308) |
| (file) `/run/winkit/proxy-token` | bridge credential, 0400 | `writeRuntimeFiles` (:2103), refreshed at proxy start/run start (:2059, :4580) | fail-at-use |
| `WINKIT_SECRET_PROXY_PORT` | fallback only | container env (:2626); primary = `secret-proxy.port` file re-read per request (:1580-85, written :2092) | fail-at-use (bridge 502) |
| `x-winkit-proxy-token` header | host auth | bridge → host proxy constant-time check (:1307) | fail-at-use (401) |
| translator route `/anthropic/*` | non-Anthropic protocols translated **host-side** (:1312) | `handleTranslatorRequest` wired at :2017 | fail-at-use |
| connector secrets (`GH_TOKEN`, …) | **by name only** in exec argv; values via host 0400 env file → docker CLI env, never argv (:4818-26); service tokens stripped from exec env entirely (:4817, `SERVICE_ENV_NAMES` :1238) | host vault/activation (:4622-44) | fail-at-use (**503** "no credential configured" :1319) |
| static harness (`HOME`, `DISPLAY=:1`, `IS_SANDBOX=1`, `DISABLE_AUTOUPDATER=1`, `CLAUDE_CODE_*`) | constant exec env (:4647) | startRun | fail-at-boot only if image broken |

Net: **no variable in this flow is validated at VM-boot time.** Every
credential failure surfaces at first use inside the run (journal error / API
401·503), except the single hard gate before exec: VM not running → 409
(`:4570-76`, after recreating the secret proxy at :4580).

## Run lifecycle (static trace)

- **Start:** `docker exec -i -u winkit -w /workspace [-e K=V static…]
  [-e NAME…] <container> claude -p --output-format stream-json --verbose
  --dangerously-skip-permissions --mcp-config <json> --append-system-prompt
  <prompt> [--max-turns N] [--resume <sessionId>]`, spawned with pipe
  stdio; secret *values* live only in the spawn env (:4827-37).
- **Session journaling:** `system/init` → `journal.meta.sessionId` (:4843),
  persisted in `runs/<id>.meta.json`; `--resume <id>` passed when the client
  supplies `sessionId` (:4835). (65–71 chain proves these journals restore.)
- **Bounds/kill:** no wall-clock run timeout in `startRun`; bounds are plan
  `maxTurns` (clamped 1–200, enforced at :4861 → `stopRun`) plus idle
  sweepers. `stopRun` (:5000) SIGTERMs the exec proc **and**
  `docker exec pkill -u winkit -f claude`.

## Operator unblock sequence (exact)

```bash
# 0. Get the CURRENT expected tag (it tracks daemon source):
node sprint/89-claudeready.mjs            # note "expected image: winkit-vm:<hash10>"

# 1. ONE normal VM start by hand (this is the step that legitimately
#    creates the image — the audit/drill never do):
#    - open the Winkit web UI against your normal daemon, open any
#      workspace, and start its VM ("Local VM" start), OR equivalently
#      POST /workspaces/<id>/vm/start with a paired session.
#    The daemon pulls ghcr.io/yaegerbomb42/winkit-desktop:<hash10> if
#    published, else builds locally (can take a while; 30-min pull timeout).
#    Do NOT `docker tag` a stale image to the expected name.

# 2. Re-audit — expect vm-image-exact=GO, verdict READY-WITH-NOTES
#    (the two pinning UNKNOWNs remain until the daemon pins packages):
node sprint/89-claudeready.mjs --fail-on-blocked

# 3. Re-run the VM boot drill — now it proceeds past the gate:
node sprint/77-vmboot.mjs                 # compose (71) -> boot -> vm/start -> exec -> exact-rm cleanup

# 4. NEXT LAYER (not built by 77/89): a Claude smoke run inside the VM —
#    pair, POST /workspaces/drill77/run with a trivial prompt, assert the
#    journal gains a completed Claude turn. Deliberately not attempted here:
#    it spends provider tokens against the configured vault profile.
```

Optional hardening (separate daemon changes, not done here): pin
`@anthropic-ai/claude-code@<x.y.z>` (and `@playwright/mcp`) in the
DOCKERFILE, pin the Debian base by digest, and prune the 8 stale 3.36GB
tags (~27GB) once the exact image exists. Recommended daemon follow-ups,
filed as findings only — this audit edited nothing outside `sprint/89-*`.

## Tests

`node --test sprint/89-claudeready.test.mjs` — **8/8 pass**, pure logic only:
tag derivation, `docker images` fixture parsing (created/size preserved),
expected-vs-stale comparison, evidence search skipping >500-char embedded
lines, the creds classifier table (every class above), `runAudit` with
injected runner + fixture daemon text (BLOCKED when exact absent,
READY-WITH-NOTES when present, pinned-line flips package row to GO), and
argv parsing. Docker contact in tests: none (all injected); the real audit's
only docker calls are read-only `images`/`info` with timeouts.
