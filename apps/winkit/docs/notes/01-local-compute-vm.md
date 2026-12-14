# Implementation Note 01: Local Compute VM Powering (CPU / RAM / GPU)

> Source: Architecture & code spec for `public/winkit.mjs`, `src/lib/daemon.ts`, `src/lib/settings.ts`, and `SettingsDrawer.tsx`.

## Key Gaps Identified in Current `public/winkit.mjs`
1. **Dual-ceiling blindness**: `cpus` is only clamped against `os.cpus().length`, and `memGb` is uncapped. On macOS/Windows (Docker Desktop, OrbStack, Colima, WSL2), the Docker Engine runs inside a Linux utility VM whose CPU/RAM ceiling is often smaller than physical hardware.
2. **Stale container specs on restart**: When `NAME` already exists, `docker start` ignores new `--cpus` and `--memory` values.
3. **Uncontrolled swap & `/dev/shm`**: Passing `--memory` without `--memory-swap` silently grants `2x` memory (50% swap thrashing), while hardcoding `--shm-size=2g` can OOM a 2–4 GB container.

---

## 1. Dual-Ceiling Clamping & Hot-Update vs. Recreate
- **CPUs**: Floor `1` (0.5 steps). Safe ceiling `min(hostCores - hostCpuReserve, engineNCPU)` (`1` reserved on <=4 cores, `2` on 6–12 cores, `max(2, floor(cores * 0.15))` on >=16 cores).
- **RAM**: Floor `2 GiB`. Safe ceiling `min(hostRamGb - hostRamReserveGb - sidecarReserveGb, engineMemGb - engineOverheadGb)` (`hostRamReserveGb = max(4, ceil(hostRam * 0.25))`; `engineOverheadGb = 1` on VM-backed Docker, `0.5` on native Linux).
- **Swap**: `0 GiB` default; `min(requestedSwapGb, memGb)` via `--memory-swap=${memGb + swapGb}g` (only when `dockerInfo.SwapLimit === true`).
- **Soft Limit**: `--memory-reservation` at `floor(memGb * 0.85 * 1024)m` for gentle cgroup reclaim before hard OOM.
- **`/dev/shm`**: `clamp(floor(memGb * 1024 * 0.25), 512, 2048)m` (<= 50% of `memGb`).
- **Hot-Update vs. Recreate**:
  - Store `com.winkit.compute.immutable-hash` label on container creation (hashing `image`, `shmMb`, `gpuBackend`, `gpuArgs`, `oomScoreAdj`, `pidsLimit`).
  - If immutable hash matches -> `docker update` (`--cpus`, `--memory`, `--memory-reservation`, `--memory-swap` in one call; if older Docker rejects raising `--memory` above old `--memory-swap`, momentarily `--memory-swap -1` then retry).
  - If immutable hash differs -> `docker rm -f` + `docker run` (`/workspace` bind mount preserves all files).
  - Always guard lifecycle mutations with an in-memory `vmLock` mutex (409 Conflict if concurrent).

### Telemetry Validation (`readVmTelemetry`)
- Validate via `docker inspect` + inside-container cgroup v2 check (`/sys/fs/cgroup/memory.max`, `cpu.max`, `nvidia-smi`), plus surface `State.OOMKilled` with a one-click "+2 GiB & Restart" recovery banner.

---

## 2. Tiered Cross-OS GPU Strategy
| Tier / OS | Hardware | Mechanism | Flags / Env |
| :--- | :--- | :--- | :--- |
| **Linux** | NVIDIA | NVIDIA Container Toolkit (`nvidia` runtime / CDI) | `--gpus all` (or `device=...`) + `NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,video` |
| **Linux** | AMD / Intel | Kernel DRM/KFD passthrough | `--device /dev/dri` (+ `/dev/kfd`), `--group-add <numeric host gid>` resolved via `fs.statSync` |
| **Windows (WSL2)** | NVIDIA | `/dev/dxg` CUDA paravirtualization | `--gpus all` + `NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,video` |
| **Windows (WSL2)** | AMD / Intel | WSL2 D3D12 | `--device /dev/dxg -v /usr/lib/wsl/lib:/usr/lib/wsl/lib:ro -e LD_LIBRARY_PATH=/usr/lib/wsl/lib` |
| **macOS (Default)** | Apple Silicon | Host-Native Metal Sidecar (Ollama `:11434`, MLX `:8080`, LM Studio `:1234`) | `WINKIT_GPU_SIDECAR_URL=http://host.docker.internal:<port>/v1` + `sidecarMemReserveGb` subtracted from VM RAM ceiling |
| **macOS (Opt-in)** | Apple Silicon | `krunkit` (libkrun + Virtio-GPU `venus` -> MoltenVK) | Experimental non-Docker backend |
| **Fallback** | Any | Software GL (`LIBGL_ALWAYS_SOFTWARE=1`) | Auto-fallback on GPU init error when `gpuStrict === false` |

---

## 3. Contracts to Add
- **`src/lib/settings.ts`**: Flat `ComputeSettings` (`cpus`, `memGb`, `swapGb`, `shmMb`, `gpuMode`, `gpuDeviceIds`, `gpuStrict`, `computeBackend`, `hostSidecarUrl`, `sidecarMemReserveGb`, `thermalPolicy`, `allowUnsafeLimits`) + `pickComputeSettings(s)`.
- **`src/lib/daemon.ts`**: `ComputeCapabilities`, `VmAppliedCompute`, `VmStartEvent` (`log | clamped | fallback | ready | error`), `updateVmResources(s)` calling `POST /vm/resources`.
- **`SettingsDrawer.tsx` -> Compute Tab**: `computeDiffMode(s, applied, caps)` returning `"clean" | "hot-update" | "recreate-required"` to drive `Apply Live (No Restart)` vs `Apply & Recreate VM`.

---

## 4. Host Protection & Edge Cases
- **`--oom-score-adj=500`** & **`--pids-limit=2048`** on container creation so the kernel reaps the VM before the host desktop/IDE and blocks fork bombs.
- **Thermal throttling**: Poll every 10s (`pmset -g therm` on macOS, `/sys/class/thermal` on Linux). Hysteresis: 3 consecutive throttled samples (30s) -> step down CPU 25%; 6 consecutive cool samples (60s) -> step back up.
- **Fallback loop prevention**: When falling back to `cpu`, set `com.winkit.compute.gpu-backend=cpu` label so UI doesn't loop "Recreate required".
