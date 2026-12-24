# Enabling the computer service (`WINKIT_COMPUTER=on`)

**Persistent admin computer (production, since 2026-12-23):**
`deploy-vps.yml` commissions `WINKIT_COMPUTER_PERSISTENT_ADMIN=on` on every
release; `ops/scripts/vps.mjs` then pulls `ghcr.io/yaegerbomb42/winkit-computer:latest`
(native `build.sh standard` fallback), retags `winkit/computer:latest`,
creates `~/winkit-computer` (uid 10001), pins computer env in the runner
`.env`, and composes with the override. Verify:
`curl -fsS https://api.winkit.live/winkit/health` shows
`computer:{enabled:true,mode:"persistent-admin",adminOnly:true,persistent:true,isolation:"container"}`
and `vmAttach:false` (honest: container, not VM). The desktop itself is
admin-session-only; until the admin account is seeded
(`WINKIT_ADMIN_EMAIL` + setup token/hash production secrets) nobody can
open it — boot-ensure still starts the one container on its volume.

Deploy enablement for the GUI computer sessions described in
`computer-service.md`. Default remains **off**; nothing here changes a
plain runner deploy. One operator on the VPS at a time; deploy only via
`ops/scripts/vps.mjs` for the daemon itself (root `AGENTS.md` rules).

## What CI produces

`.github/workflows/computer-image.yml` builds both variants multi-arch
(amd64 + arm64), smoke-tests the desktop (noVNC serves, tools present,
non-root), runs the Blender proof task on the blender variant, and on
`main` publishes:

- `ghcr.io/yaegerbomb42/winkit-computer:latest` (standard)
- `ghcr.io/yaegerbomb42/winkit-computer:blender` (+ Blender)
- each also tagged `:<variant>-<commit-sha>` for rollback pinning

## Get the image onto the VPS (pick one)

Pull + retag (fast, uses CI build):

```bash
docker pull ghcr.io/yaegerbomb42/winkit-computer:latest
docker tag ghcr.io/yaegerbomb42/winkit-computer:latest winkit/computer:latest
docker pull ghcr.io/yaegerbomb42/winkit-computer:blender
docker tag ghcr.io/yaegerbomb42/winkit-computer:blender winkit/computer:blender
```

Or build natively on the aarch64 VPS (no registry dependency):

```bash
cd ~/winkit-runner-src/deploy/computer && ./build.sh all
```

The daemon references `winkit/computer:latest` by default
(`daemon/computer/container-spec.mjs`).

## Egress proxy image

The allowlist sidecar is a plain tinyproxy container. It defaults to
`tinyproxy/tinyproxy:latest` and is overridden with
`WINKIT_COMPUTER_PROXY_IMAGE` (forwarded by
`deploy/runner/docker-compose.computer.yml`). To pin it or avoid a
registry pull, build the bundled multi-arch (amd64 + arm64) image
natively on the VPS:

```bash
cd ~/winkit-runner-src/deploy/computer
docker build -f Dockerfile.tinyproxy -t winkit/tinyproxy:latest .
# then set WINKIT_COMPUTER_PROXY_IMAGE=winkit/tinyproxy:latest
```

It runs as uid 10001 (winkit) so it can read the daemon-generated
`/etc/tinyproxy/{tinyproxy.conf,filter}` files (mode 0600).

## Turn it on

The runner normally has **no Docker socket**. Enabling computer
sessions deliberately grants it (socket ≈ host root — read the warning
in the override file first):

```bash
mkdir -p ~/winkit-computer   # host-identical workspace root
cd ~/winkit-runner-src/deploy/runner
docker compose -f docker-compose.yml -f docker-compose.computer.yml up -d --build
```

The override (`deploy/runner/docker-compose.computer.yml`) builds the
runner with the docker CLI, sets `WINKIT_COMPUTER=on`, slots (default
3, capacity-capped), egress allowlist, 2 GiB workspace quota, and
mounts the socket + workspace root at its host-identical path (the
daemon passes workspace paths to the host Docker daemon as bind
sources, so the path must match on both sides).

## Verify

```bash
curl -fsS https://api.winkit.live/winkit/health
# computer state (authenticated daemon route):
curl -fsS https://api.winkit.live/winkit/computer/state
docker images winkit/computer
docker ps --filter name=winkit-computer
```

Expect feasibility verdict `container` on the Oracle Ampere VPS
(no nested KVM — microVM claims would be false), slots ≤3, egress
`allowlist`. Then start one session from the chat computer pane and
confirm the noVNC screen loads through the daemon proxy ticket.

## Blender template task (proof design)

`deploy/computer/blender-proof.py` is the canonical proof: headless
Blender builds a scene by script, renders 320×240 (Workbench engine,
software rendering), writes `proof.png` + `proof.blend` + `proof.json`
(measured version/bytes/elapsed). CI gates the blender image on it.
User-facing template: "Make a 3D scene of X" → agent writes a Blender
Python script in the session workspace, runs
`blender -b --python scene.py`, artifacts (PNG/.blend) surface from the
workspace; GUI Blender over noVNC is for inspection only (1 heavy slot,
2 vCPU/8 GiB, no GPU — no interactive sculpting claims).

## Rollback / disable

```bash
cd ~/winkit-runner-src/deploy/runner
docker compose -f docker-compose.yml up -d --build   # plain, socket revoked
docker ps --filter name=winkit-computer             # stop leftovers if any
```

Workspaces under `~/winkit-computer` stay on disk (quota-governed,
never auto-deleted). Pin a previous image with the `:<variant>-<sha>`
GHCR tag + retag if a new image misbehaves.
