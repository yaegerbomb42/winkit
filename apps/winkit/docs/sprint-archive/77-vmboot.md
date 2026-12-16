# 77 — VM boot drill: verdict SKIP-NO-IMAGE (gate held, by design)

The last unproven layer of the recovery chain — *a VM actually booting inside
a restored home* — now has a complete, gated drill. On this machine today the
gate correctly stops it: **the exact VM image the current daemon would use is
not present locally**, and this drill never builds or pulls images.

```bash
node sprint/77-vmboot.mjs --preflight-only   # gate checks only (exit 0 = GO or SKIP-NO-IMAGE)
node sprint/77-vmboot.mjs                    # full drill, only proceeds on preflight GO
node sprint/77-vmboot.mjs --vm-timeout-sec 600 --port 17995 --json
```

## Verdict & evidence (real machine, quoted)

```
VM BOOT PREFLIGHT 77 — verdict: SKIP-NO-IMAGE (expected image: winkit-vm:99cf85c6b0)
  GO     docker-cli            Docker version 29.5.2, build 79eb04c7d8
  GO     docker-daemon         server 29.2.1
  SKIP   vm-image              exact image winkit-vm:99cf85c6b0 absent locally …
  GO     port-free             127.0.0.1:17995 free
  GO     secret-bridge-port    127.0.0.1:8787 free
  GO     disk-space            ~139.5 GB free (need ≥ 2 GiB)
  GO     daemon-entry          public/winkit.mjs present
  GO     compose-chain         16, 42, 46, 58, 71 present
```

Full drill (`node sprint/77-vmboot.mjs`, exit 0): preflight SKIP in 176ms →
`default-untouched` PASS → `original-unchanged` PASS → `cleanup` PASS
(total 213ms). **No compose, no daemon boot, no container was started** —
stopping at the gate is the spec'd behaviour, not a failure to run.

Why exact-hash matters: the daemon computes its VM image name at boot as
`winkit-vm:` + sha256(build-context contents).slice(0,10)
(`buildContext()` in `public/winkit.mjs`; preflight computes it via the
daemon's own exported `exportVmContext()` into a temp dir). Local tags found
(`69c20ed165`, `346cf623d8`, `e6b7655e3d`, `5984349363`, `85073bb89c`,
`3691f16236`, `62796ab4f9`, plus `ghcr.io/yaegerbomb42/winkit-desktop:e6b7655e3d`)
are all from older daemon builds. With `winkit-vm:99cf85c6b0` absent,
`vmStartInner` would pull the prebuilt GHCR image (30-min timeout) and tag
it, or build locally (`docker build`) — both explicitly out of scope here.
Tagging a stale image as current would be dishonest and is never done.

**Cleanup proof:** `docker ps -a --filter name=winkit-vm` before and after is
identical — only `winkit-vm-default | Exited (143) | 24a5c2cac055`, same id:
- drill inspect of `winkit-vm-default` before === after (id/status/running/paused)
- no `winkit-vm-drill77` container was created; nothing pruned, ever

## What the full drill does (implemented, gate-held until image exists)

1. **Preflight** (above; injected-dependency core `runChecks(deps)`).
2. **Compose** via BUILDER-71 as a subprocess (`--json --keep-temp`): its
   report's temp `homeR` becomes the composed home (16+46+42 proven in 71).
3. **Pre-seed `drill77`**: there is no create-workspace route in the daemon
   router (verified by reading it) — `ws(id)` lazily creates workspace dirs
   on access, so the drill pre-seeds `workspaces/drill77/` with a
   `DRILL77.md` marker before boot and documents the substitution.
4. **Boot** the real daemon on the composed home **without**
   `WINKIT_DEFER_DOCKER_START` (plus `WINKIT_NO_PREBUILT_VM_IMAGE=1` as a
   belt-and-braces against pulls), pair via the stdout code.
5. **VM start** via the only real route: `POST /workspaces/drill77/vm/start`
   (NDJSON lifecycle stream; `ready` frame = success). The stream is watched:
   any pull/build log frame aborts the drill immediately. Then poll
   `docker inspect winkit-vm-drill77` to `running` within `--vm-timeout-sec`
   (default 600), `docker exec … sh -c "hostname; cat /workspace/DRILL77.md"`,
   re-check `/ping`.
6. **Cleanup hard rules:** `docker rm -f winkit-vm-drill77` **only**, and only
   after inspect proves the exact name *and* `com.winkit.workspace=drill77`
   label; assert gone; `winkit-vm-default` compared before/after; daemon
   SIGTERM; all temps removed+verified. Every failure path (including VM
   timeout) still runs this cleanup in `finally`, with the daemon log tail
   and container state-so-far reported.

## Tests (6/6 pass, no real docker VM touched)

`node --test sprint/77-vmboot.test.mjs`: `runChecks` with stubbed runners
(no-docker → NO-GO; exact-image-absent → SKIP-NO-IMAGE; happy path → GO),
plus a fake `docker` shell stub on a temp `PATH` (state-file driven
info/images/inspect/exec/ps/rm) proving: preflight GO through the real
`defaultRunner`, exec probe output, **exact-name cleanup removes only
`winkit-vm-drill77` while `winkit-vm-default` survives untouched**, and the
name/label guard refusing `rm` when inspect doesn't match. The real VM
portion is intentionally CLI-only (manual), keeping the suite fast and
deterministic.

## Remaining gaps (explicit)

- **Not yet executed on a real VM:** compose→boot→vm/start→exec against real
  Docker. The code path is implemented and its helpers stub-proven, but the
  NDJSON stream handling, daemon-side `waitScreen` (VNC probe), GPU/caps
  detection, and container-create args have not run against a live
  `winkit-vm:` image in this drill. First GO run should be watched like a
  production change.
- **To unblock:** an operator gets `winkit-vm:99cf85c6b0` present by using
  the daemon normally once (it pulls the matching GHCR prebuilt
  `ghcr.io/yaegerbomb42/winkit-desktop:99cf85c6b0` or builds locally when a
  VM is first started from the UI) — then re-run this drill. The drill itself
  must never be the thing that builds/pulls it.
- **Claude Code run inside the VM is the NEXT layer and was not attempted**
  (no `/run` POST, no provider spend). **VNC viewing was not attempted**
  (no ticket/viewer; `waitScreen` inside the daemon still probes the VNC
  HTTP endpoint as part of vm-start, unexercised here).
- Note the expected image hash tracks daemon source (`secretBridge.toString()`
  etc. feed the hash): editing the daemon changes the expected tag and will
  legitimately re-SKIP until that image exists locally.
