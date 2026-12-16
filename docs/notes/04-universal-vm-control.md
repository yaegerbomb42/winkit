# Implementation Note 04: Universal LLM Full VM Control (Claude Code + Browser-Use + Vision/DOM/Code)

> Source: Architecture & code spec for `public/winkit.mjs`, `/opt/winkit/computer-mcp.cjs`, `/opt/winkit/winkit_daemon.py`, `src/components/VmScreen.tsx`, and `Contexts` orchestration.

## Core Architectural Shift
Replace the slow `execFileSync("xdotool")` + `scrot` (`/tmp` disk I/O) loop in `computerMcp()` with a **thin Node stdio MCP shim** (`/opt/winkit/computer-mcp.cjs`) talking over a Unix domain socket (`/run/winkit/vm.sock`) to a **persistent Python VM daemon** (`winkit_daemon.py`).

---

## 1. Persistent VM Daemon (`winkit_daemon.py`) & MCP Upgrade
- **Capture**: `mss` (X11 MIT-SHM in RAM) + WebP quality 72 (~18–35ms vs ~320ms `scrot`).
- **Input**: Persistent `python-xlib` XTest (<5ms vs ~45ms `xdotool` fork); `paste` via `xclip` + `ctrl+v` for Unicode/long text; `InputDriver` interface for future Wayland (`ydotool` + `grim`).
- **Dynamic Settle**: 50ms frame-diff polling (`diff < 0.25%` or 450ms cap) instead of fixed `Atomics.wait(700)`.
- **Normalized Coordinates**: Integer `0..1000` grid on both axes (`round((nx / 1000) * (W - 1))`), resolution-independent and token-efficient.
- **Hybrid Set-of-Marks (SoM) + AT-SPI2**:
  - Boot container with `GTK_MODULES=gail:atk-bridge`, `QT_ACCESSIBILITY=1`, `ACCESSIBILITY_ENABLED=1`, Chromium `--force-renderer-accessibility`, and `Xtigervnc -dpi 96` (`GDK_SCALE=1`).
  - Walk `pyatspi` with hard 200ms deadline, max depth 12, max 120 nodes, cross-filtered against `_NET_CLIENT_LIST_STACKING`.
  - Return numbered SoM overlay + compact text manifest (`[12] push button "Save" (820,45)`) supporting `click({ element_id })` or `click({ x, y })`.
- **Upgraded MCP Tools**:
  - `computer_observe({ som, include_image, include_ax_tree, roi, quality })`
  - `computer_act({ actions: [...1..8], verify, return_som })` — batches multi-step sequences into one LLM turn.

---

## 2. Tri-Modal Execution Router (Code vs. DOM vs. Vision)
**Tier Priority**: `Tier 0: App Plugin` (~50ms) -> `Tier 1: Bash / CLI / Files` (~100ms) -> `Tier 2: Local CDP / Browser` (~250ms) -> `Tier 3: Vision + AT-SPI SoM`.
- **Fix `browser-use` Split-Brain**:
  - **Default (`browser-local`)**: Launch Chromium inside the VM with `--remote-debugging-port=9222 --force-renderer-accessibility` and attach local Playwright/CDP MCP so DOM actions happen live on `VmScreen.tsx` and share `/workspace`.
  - **Optional (`browser-cloud`)**: Keep `api.browser-use.com/v3/mcp` for parallel headless web research.
- **Deterministic Escalation**: OS file picker (`GtkFileChooserDialog`), 2x selector miss, or `<canvas>`/`WebGL` -> fall back to `computer_act` with SoM. Multi-file/CSV/git/REST -> enforce Bash/Code.

---

## 3. Plugin & Custom Adapter Protocol (`winkit-plugin.json`)
- Supports **Full MCP Plugins** (`body.mcp`) and **Declarative Manifests** (`/workspace/.winkit/plugins/*.json`) binding `wm_class` / `url_patterns` / `binaries` to `shell` (`execFile`/argv arrays, never shell interpolation) or `cdp_eval` actions.
- **Avoid Tool-Schema Bloat**: Mount a single `winkit-plugins` meta-MCP with 3 tools: `plugin_list_active()`, `plugin_describe(plugin_id)`, `plugin_invoke(plugin_id, action, args)` (with host-side secret injection).

---

## 4. Multi-Context Orchestration (`Contexts` Panel)
Five-plane token budget:
1. **System + Active VM Env** (~8% fixed, replaced in-place)
2. **Long-Term Memory (LTM)** (~10% top-k via SQLite + `sqlite-vec`)
3. **Short-Term Memory (STM)** (~12% pinned JSON scratchpad `{ goal, plan_steps, completed_facts, active_blockers, artifact_paths }`)
4. **Conversation & Tool History** (~45%, Observation Masking: mask raw tool outputs > 4 turns old into 1-line digests)
5. **Screenshot / DOM Ring Buffer** (~25%, keep latest 2–3 images in LLM payload; archive older frames for `VmScreen.tsx` scrubbing)
- For Claude Code CLI (`--output-format stream-json`), enforce budget at boundary via `computer-mcp.cjs` image/AT-SPI caps + `PreCompact` / `SessionStart` hooks.

---

## 5. Reliability, LoopGuard & HITL Takeover
- **Frame Diff Verification**: Report `full_diff_pct` and 120x80 `roi_diff_pct`; emit `VERIFY_WARN` on zero visual/DOM delta.
- **3-Layer `LoopGuard`** (in `winkit.mjs`): Action signature repetition (>=3 in 6 steps, 40x40px quantized), 64-bit dHash A-B-A-B visual cycle, and 3x zero-progress budget -> Strike 1 steering, Strike 2 tier switch, Strike 3 `HUMAN_CONTROL`.
- **HITL Takeover (`VmScreen.tsx`)**: `rfb.viewOnly = true` during `RUNNING`; "Take Over" writes `/run/winkit/hitl.lock` atomically, lets in-flight `mouseup` finish, flips `rfb.viewOnly = false`, and on "Resume Agent" injects a `human_takeover_completed` delta snapshot.
- **Guardrails**: `PreToolUse` Bash policy hook + semantic GUI gate pausing on high-stakes patterns (`Pay`, `Purchase`, `Delete Account`, `Transfer`, `Send Email`, `Publish`).

---

## Recommended Rollout Order
1. **Phase 1**: `winkit_daemon.py` + `computer-mcp.cjs` shim, `0..1000` coords, batched actions, `frame_diff` settle.
2. **Phase 2**: Local Chromium CDP `:9222` + `browser-local` MCP + AT-SPI2 SoM overlays.
3. **Phase 3**: `/run/winkit/hitl.lock`, `VmScreen.tsx` takeover/approval UI, `LoopGuard`, `PreToolUse` hooks.
4. **Phase 4**: `winkit-plugins` meta-MCP + 5-plane `Contexts` compaction & SSE meter.
