# One-click local runtime: VM + no-click Ollama

The stranger flow: one command, no account setup, no clicking through install
wizards. Winkit installs on the user's own machine, starts a hardware-matched
local Ollama model, creates a persistent per-user VM/container workspace, pairs
the browser with `https://winkit.live` and leaves the runtime ready for the
first task. The VPS relays/persists session metadata only; execution is local.

## Stranger flow (download -> click -> VM + model ready -> task starts)

1. **Download / start** (macOS, Linux, or Windows via WSL2):
   ```bash
   curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --helper
   ```
   Windows: run `scripts/install.ps1 -Helper` (installs native Ollama + the
   RAM-matched model via winget), then run the printed WSL2 command:
   ```powershell
   wsl bash -lc "curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --helper --model qwen3:8b"
   ```
2. **OS / runtime detect** (`shared/runtime-matrix.mjs`): picks the first
   usable runtime — Docker (Desktop / Colima / OrbStack), Podman, or WSL2 on
   Windows. If none is available the helper stops before downloading anything
   and prints the exact install + re-run step. `--no-vm` opts into native
   runner mode (no VM; needs the Claude Code CLI on `PATH`).
3. **Ollama + model, no clicks** (`scripts/lib/helper.mjs ensureOllama`):
   reuse a running Ollama, otherwise install it user-locally under
   `~/.winkit/ollama` (no sudo, no system service), start `ollama serve`, pull
   the model matched to CPU/GPU/RAM/disk (`shared/hardware.mjs` tiers).
   Progress events are emitted (`detect -> download -> extract ->
   serve -> pull -> ready`) for UI progress; `--events` prints them as NDJSON
   and `--json` includes them.
4. **Daemon start**: the existing installer clones/updates, builds, writes
   `~/.winkit/install.json` and starts the daemon on `127.0.0.1:7777`
   (`~/.winkit/bin/winkit start|status|logs|doctor|stop`).
5. **Per-user VM/container workspace**: the helper asks the daemon's existing
   `/vm/start` to create/start the sized container (`winkit-vm-<workspace>`),
   with bind mounts for `/workspace` and `/home/winkit` under
   `~/.winkit/workspaces/<id>/` so files persist across restarts. Local
   installs set `WINKIT_VM_PERSIST=1`: the container is created with
   `--restart unless-stopped`, so it comes back after a host reboot once the
   container engine starts (explicit stop / idle-stop still stops it).
6. **Pairing (no copy/paste)**: the helper requests a fresh one-time pairing
   code (valid ~2 min) from the loopback daemon and opens
   `https://winkit.live/#pair=<code>`. The hosted bar pairs to the local daemon;
   the model, VM and files stay on the user's machine.
7. **First task**: the paired app starts a run immediately against the local
   Ollama model / Claude Code engine (`daemon/runs/claude-code.mjs`) inside the
   persistent workspace.

## OS fallback matrix

| OS | Preferred (VM/computer) | Next | Last fallback | Missing WSL2 |
|---|---|---|---|---|
| macOS arm64/x64 | Docker (Desktop / Colima / OrbStack) | Podman machine | Native runner (no VM) | n/a |
| Linux x64/arm64 | Docker Engine | Podman | Native runner (no VM) | n/a |
| Windows 10/11 | WSL2 + Docker Desktop integration | WSL2 handoff (native Ollama + model, daemon in WSL2) | blocked until WSL2 | Error `WSL2_MISSING` + `wsl --install -d Ubuntu` |

Each candidate carries `detail` and `recovery`; errors never pretend success.
The matrix is pure (`runtimeMatrix(probe)`) and the smoke tests mock all three
OSes and every tool combination.

## Persistent workspace, caps, egress, snapshot/resume

- **Workspace persistence**: `~/.winkit/workspaces/<id>/workspace` and `home`
  are bind mounts; container restart policy `unless-stopped` when
  `WINKIT_VM_PERSIST=1` (default for local installs, off for `--runner` and
  hosted).
- **Resource caps**: CPU / RAM / swap / shm are clamped by the daemon's
  existing compute clamp (`clampCompute` / `desiredSpec`); the runtime matrix
  also clamps requested caps to host-safe ceilings (`clampRuntimeCaps`, shown
  in status). The workspace disk cap is enforced by the daemon's existing
  disk-quota pause guard (`checkWorkspaceQuota`). Requests above host limits
  are clamped with a note, never silently honored.
- **Egress allowlist**: `WINKIT_COMPUTER_EGRESS` / `WINKIT_RUNTIME_EGRESS`
  (`allowlist` default, `none`, `open`) with
  `WINKIT_COMPUTER_EGRESS_ALLOWLIST` / `WINKIT_RUNTIME_EGRESS_ALLOWLIST`.
  Computer-session containers enforce it through the existing tinyproxy
  egress sidecar (`daemon/computer/egress.mjs`). For the workspace VM the
  policy and allowlist are surfaced in `/runtime/status`; the workspace
  container keeps normal Docker bridge egress (honest note in the payload).
- **Snapshot / resume**:
  ```bash
  node scripts/runtime.mjs snapshot            # ~/.winkit/runtime/snapshot.json (no secrets, 0600)
  node scripts/runtime.mjs resume              # ensure model + POST /vm/start with saved caps
  ```
  The helper saves a snapshot at the end of setup. The daemon exposes the same
  over auth: `POST /runtime/snapshot` and `POST /runtime/resume`; resume calls
  the existing `/vm/start` (daemon clamping/hardening stay authoritative) and
  reports an honest error + recovery if Docker or the daemon is down.
- **Health/status API for the UI pill**:
  `GET /runtime/status` (auth) returns:
  `pill {state: offline|blocked|setup|ready, label, detail, recovery}`,
  `os`, `runtime {selected, candidates, errors, warnings}`,
  `daemon {up, mode, vm}`, `ollama {online, model, modelPulled}`,
  `vm {state, workspaceId}`, `caps {cpus, memGb, diskGb, notes}`,
  `egress`, `snapshot` and `recovery[]`. CLI equivalent:
  `node scripts/runtime.mjs status --json`.
- **Uninstall**: `node scripts/helper.mjs --uninstall` stops the daemon/web and
  removes launcher/state/logs; `--purge --yes` removes the prefix. Ollama and
  downloaded models are shared software and are left untouched.
- **Honest errors**: every hard stop names the failed step, the cause and the
  recovery (install Docker/Podman, `wsl --install -d Ubuntu`, free disk, start
  the engine, re-run resumes completed steps).

## Live-unverified (blockers)

Real Ollama downloads/pulls, real Docker/Podman/WSL2 VM boots, real Windows
winget installs, reboot persistence and a timed stranger run on clean
hardware cannot be verified in CI. The tests mock the OS matrix, probes,
daemon and Ollama seams. Before launch, run the stranger flow once on macOS
arm64, Linux x64 and Windows 11/WSL2 and record wall time + screenshot.
