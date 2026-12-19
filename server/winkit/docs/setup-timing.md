# Winkit setup: one command, honest timing

## The one command

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash -s -- --helper
```

That single command, in order, idempotently (re-running skips finished steps):

1. **Preflight, before any download** — detects OS/arch/CPU/RAM/GPU/disk,
   recommends an Ollama model + VM size for your tier
   (`shared/hardware.mjs`, the one tier table), and stops early with the fix
   named if disk is too small for the model, Docker is missing for the VM,
   or (with `--no-vm`) no agent CLI is on PATH.
2. **Ollama** — reuses an existing install, otherwise installs it
   user-locally under `~/.winkit/ollama` (no sudo, no system service),
   starts it, and pulls the recommended model.
3. **Daemon** — installs/starts the Winkit daemon via the existing
   installer. The web bar is hosted, so there is no local web build by
   default (`--web-url http://127.0.0.1:3000` opts into one).
4. **VM (optional, real mechanism)** — the "VM" is a Docker container
   (`winkit-vm-<workspace>`) created/started through the daemon's existing
   `/vm/start`; the daemon owns Docker and compute clamping. It needs
   Docker Desktop / Colima / OrbStack / Podman. Without Docker the helper
   stops at preflight and tells you to install one or re-run with
   `--no-vm` (headless runner mode). There is no hypervisor VM and the
   helper never pretends one exists.
5. **Auto-pair** — requests a fresh one-time pairing code (valid ~2 min)
   and opens `https://yaegerbomb42.github.io/#pair=<code>`. The bar is
   hosted; the daemon, model, and your files stay on your machine.

Preview without changing anything: add `--dry-run` (or `--check`).
Remove: `node scripts/helper.mjs --uninstall` keeps your data;
`--uninstall --purge` deletes the whole `~/.winkit` prefix. Ollama and
downloaded models are left alone either way (shared software).

Windows: the daemon runs in WSL2. The helper installs Ollama + the model
natively (winget) and prints the exact WSL command for the rest.

## Timing: cold vs warm, honestly

**No end-to-end install time has been measured on real stranger hardware
yet, so this document publishes no "under N minutes" claim.** What can be
stated without measuring is which parts dominate and how they scale:

### Cold (first run, nothing cached)

The model download dominates. Catalog download sizes by tier:

| RAM tier | Model | Download |
|---|---|---|
| <10 GB | llama3.2:3b | ~2.0 GB |
| 10 GB | qwen3:4b | ~2.5 GB |
| 16 GB | qwen3:8b | ~5.2 GB |
| 24 GB | qwen3:14b | ~9.3 GB |
| 32 GB+ | qwen3:32b | ~20 GB |

Arithmetic, not a measurement: download minutes ≈ GB × 8,000 ÷ your
connection's Mbps ÷ 60. A 5.2 GB model is ~14 min at 50 Mbps, ~3.5 min at
200 Mbps, ~70 min at 10 Mbps — before anything else happens. On top of
that, cold setup also pays for: the Ollama download itself, cloning
Winkit + `npm ci`, and (only if you use the VM) building/pulling the VM
container image on first `/vm/start`. None of those have published
measured times; treat any total anyone quotes you as unverified until a
timed stranger test exists.

### Warm (re-run, or Ollama + model already present)

Every step is a no-op check: model already pulled, daemon already
installed, VM already created. A warm re-run is bounded by process
starts and health checks, not downloads. This also has not been timed
end-to-end on stranger hardware — "fast" is a design property of the
skip logic, not a measured number.

### What would make these numbers real

A timed run on a clean machine per tier (macOS arm64, Linux x64,
Windows/WSL2), recording each step's wall time and connection speed.
Until then: **cold = download-bound, warm = skip-bound, totals
unmeasured.**

## Model supply: free tiers, labeled as they are

Checked 2026-12-19 against provider docs (secondary sources; per-account
limits are only visible in each provider's console). The daemon serves
this catalog at `GET /providers/free`, validates a key at
`POST /providers/validate`, and configures a profile at
`POST /providers/configure` (profile in `~/.winkit/providers.json`,
mode 0600; the key itself only in the encrypted `~/.winkit/vault.enc`,
never logged, never in a URL).

| Provider | Status | Free models / limits (as checked) |
|---|---|---|
| Google Gemini | free tier | gemini-4-hydrogen, gemini-3.8-flash, gemini-3.5-flash-lite. Limits per project, shown only in AI Studio (reported ~20 req/day main Flash, ~500/day Flash-Lite — reported, unverified). Free prompts may train Google models. |
| OpenRouter | free tier | `:free` models + `openrouter/free` router: 20 req/min, 50 req/day (1,000/day after buying $10 credits ever). Live free list rotates; validation reads it live. |
| Groq | free plan | openai/gpt-oss-120b, openai/gpt-oss-20b, qwen/qwen3.8-27b: 10 req/min, 100 req/day, 8K tok/min, 200K tok/day per org (cut from 30/min + 1,000/day in Dec 2026 — expect change). |
| Cerebras | **trial, not free** | No permanent free tier. One-time $5 credit, 30 days, payment method required; then access pauses. |
| Mistral | **not free** | Free mode has no API usage; keys return HTTP 402 until pay-as-you-go/paid plan. A paid key configures fine. |
| Ollama | local | No key, no quota. Cost is the model download above + your hardware. |

A validated key proves the provider accepts it and which free models it
can see; it does not prove quota remains. 401/402/429 at call time are
translated to plain sentences by the gateway, not hidden.
