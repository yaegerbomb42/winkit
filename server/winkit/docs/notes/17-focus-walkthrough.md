# Focus-plan clean-machine walkthrough (landing → agent working < 2 min)

Integration branch `focus/integration`: helper installer, Ollama catalog,
BYO-key, landing, leave-and-return, saved-work replay, Persistent Mode
(engine + governor + UI), capability store — merged and seam-wired.

The <2-minute clock starts when the landing page is interactive on an
already-installed machine (model present). A first-ever install also pulls
a multi-GB model and builds the web app; that time is real, is shown as
progress, and is **not** counted as "<2 min" anywhere. The P0 gate
(`scripts/p0-gate.mjs`) encodes the same budgets and refuses to pass on
fixtures.

## Timed checkpoints (P0 gate budgets)

| # | Step | Budget | What "done" means |
|---|------|--------|-------------------|
| 1 | landing | 10s | Landing interactive: one input bar, 3 example tasks, two model lanes (Ollama recommended / BYO key) |
| 2 | detect | 15s | Hardware known (helper profile via daemon `state.helper`, else daemon host report, else manual RAM pick) + Ollama probe answered |
| 3 | model | 45s | Model ready: local Ollama model connected, or BYO key validated + vault-saved server-side |
| 4 | size | 10s | VM size pre-selected from hardware (small/medium/large fitted, headroom reserved for OS + local model); user may change it |
| 5 | boot | 30s | Paired daemon online; VM running or runner ready |
| 6 | first-task | 10s | Task submitted (typed or example chip) and agent working; a task typed before ready was queued, never discarded |

Total budget: 120s. Steps overlap in practice (VM boots while you connect
a model; the input bar queues from second zero).

## Owner Mac test — exact commands

Prereqs: macOS, Node 20+ (22 LTS recommended), ~10 GB free disk for the
16 GB-tier model. Docker Desktop/Colima/OrbStack optional (VM); without
it the size is recorded and the VM is created on first open once Docker
exists. Ollama optional pre-install (helper installs it user-locally,
no sudo; an existing Ollama is reused).

```bash
# 0. Dry run first — prints detected hardware, model tier, VM plan; changes nothing
./scripts/install.sh --dry-run

# 1. Install (from this checkout)
./scripts/install.sh
#    …or the one-command path once this branch is the published snapshot:
#    curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash
#    BYO-key instead of local model:  ./scripts/install.sh --byo-key
#    Pick a model / VM size:          ./scripts/install.sh --model qwen3:8b --vm-size medium

# 2. Verify what the helper detected and chose
cat ~/.winkit/helper.json          # hardware, model, vm, warnings (no secrets)
~/.winkit/bin/winkit status        # daemon + web health
~/.winkit/bin/winkit doctor        # ports, vault, version skew
ollama list                        # pulled model present

# 3. Open the web app (pairing link printed by installer; expires ~2 min,
#    restart daemon for a fresh one: ~/.winkit/bin/winkit stop && ~/.winkit/bin/winkit start)
open http://127.0.0.1:3000

# 4. In the browser, stopwatch running:
#    a. Landing shows your real cores/RAM in the VM-size section ("Fits you"
#       on the recommended size) — not "Hardware not detected".
#    b. Ollama lane auto-detects; pick the pulled model → "Use this model".
#       (Or BYO-key lane: paste a key or .env → "Connect & test"; a rejected
#       key is NOT saved and the paste stays for fixing.)
#    c. Type a task (or tap an example chip) → Run. Agent starts working.
#    Record the six checkpoint times above.

# 5. Leave-and-return: close the tab mid-run, reopen — run + trajectory
#    restored. Sleep the Mac mid-run, wake it — run pauses cleanly
#    (journal frame) and resumes; budget clock excludes the sleep.

# 6. Saved work: open the runs library, replay a finished run, create a
#    share link, revoke it.

# 7. Persistent Mode: Inspector → Persistent tab → objective + budget
#    (start with 10m) → confirm the burn warning → start. Pause, resume,
#    kill from the panel. Close the tab; reopen — status is daemon-owned.

# 8. P0 gate with your measured times (see script help for input format)
node scripts/p0-gate.mjs --help

# Cleanup when done
./scripts/install.sh --uninstall   # keeps data; add --purge --yes to delete
```

## What is simulated / unverified (honest list)

Verified in the integration environment (unit/integration tests, typecheck,
lint, build): all lane logic, merge unions, seam wiring (helper profile →
daemon state → landing; machine-presence gating; persistent panel ↔ engine
API shapes; governor tick/usage/progress/ceiling/stall; one-catalog
derivation; BYO-key route use).

**Not verified here — no Ollama, no GPU, no browser, no clean Mac:**

- Real Ollama install/pull/serve on macOS (incl. Apple Silicon unified
  memory sizing) and real tool-calling reliability of the tier picks
  (catalog `toolCalling: "native"` is family support, not a measured
  score; `scripts/ollama-tool-harness.mjs` measures it).
- The landing flow in a real browser: localhost Ollama probe behavior,
  pairing deep-link, localStorage helper-profile cache on a hosted page.
- VM boot times and the 30s boot budget with/without Docker present.
- Machine sleep/wake pause-resume on real hardware (logic is tested with
  injected clocks; the daemon heartbeat + sweep ordering is unit-pinned
  only for gating, not for an actual sleep cycle).
- Persistent Mode against a real model for a full budget window
  (accelerated-clock chains only); governor `checkAction` is **not**
  wired — the chain executor has no per-tool hook yet, so destructive-
  action approval still flows through the normal run approval gates, and
  governor scope/approval decisions do not gate individual tool calls.
- Capability Store auto-install against real registries/credentials.
- The <2-minute total itself: budgets are encoded and each step is
  individually testable, but no clean-machine timed run exists yet.
  Step 4 above is that run; record it before claiming the number.

## Known gaps (documented, not hidden)

1. Governor `checkAction`/scope guard: unwired (see above). Territory is
   recorded (workspace path) and journaled; enforcement needs a tool-call
   hook in the chain executor.
2. Remote-machine presence: when the daemon is not on the user's machine
   (VPS coordination), it deliberately does **not** heartbeat as the
   machine. The real helper must `POST /presence/heartbeat
   {kind:"machine", deviceId}` every ~15s; that sender does not exist yet
   outside the local daemon itself.
3. Helper tier change: 12 GB machines now get Qwen3 4B (was Qwen2.5-Coder
   7B) because the one-catalog rule reserves 4 GB for OS+VM
   (`minRamGb = minRamGB + DEFAULT_RESERVE_GB`). `--model` overrides.
4. Persistent governor usage seeding on daemon restart covers
   tokens/cost; governor elapsed/stall state restarts (engine budget
   clock remains authoritative for total elapsed).
