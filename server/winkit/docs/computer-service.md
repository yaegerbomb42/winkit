# Winkit computer service (MVP, behind `WINKIT_COMPUTER=on`)

## Persistent admin computer (`WINKIT_COMPUTER_PERSISTENT_ADMIN=on`, 2026-12-23)

James's single persistent computer on the VPS: implies the service is on,
forces **one slot**, **admin/host-operator only** (tenants get
`access:"denied"` state + 403 `computer_admin_only` on actions), **no
TTL/idle expiry and no idle suspend** (manual pause/suspend/kill only),
boot auto-ensure for the operator, and a durable workspace whose
`.winkit-computer/browser-profile` + `downloads` survive container
recreation and daemon restarts (Chromium wrapper uses
`--user-data-dir=$WINKIT_BROWSER_PROFILE`). Kill switch:
`POST /computer/kill` (idempotent; workspace/profile persist, `ensure`
restarts). State carries `mode:"persistent-admin"`, `adminOnly`,
`persistent`, and the honest label "persistent computer (hardened GUI
container, not a VM)" — Oracle Ampere has no nested KVM; the feasibility
probe would report `microvm` on a host that gains `/dev/kvm`, but no
microVM launcher exists. Deploy wiring: `deploy-vps.yml` sets the env,
`ops/scripts/vps.mjs` pulls/builds the image, pins env (slots 1, egress
allowlist, 20 GiB quota, host-identical root owned by uid 10001, docker
gid) and composes with `docker-compose.computer.yml`. Rollback/disable:
unset the env + plain compose up (socket revoked, volume stays).

A free agent computer per user: GUI desktop (browser, terminal, files,
optional Blender) in a container, queued fairly on one small host.
**Default off.** Nothing here runs unless `WINKIT_COMPUTER=on`; the daemon
mounts it via `createComputerService()` in
`daemon/computer/session-manager.mjs`, which returns `null` when off.
The existing desktop broker (`daemon/computer/broker.mjs`) is untouched —
this service owns *session lifecycle*, the broker owns *verified input*
inside a desktop. Journal events share the broker's `{type:"winkit",…}`
shape.

## Feasibility — measured constraints, not vibes

| Isolation | Needs | On the Oracle Ampere VPS (aarch64, 4 vCPU / 23 GiB) |
|---|---|---|
| Firecracker / Cloud Hypervisor / Kata microVM | usable `/dev/kvm` (nested virt) + VMM binary | **Infeasible**: OCI VM shapes don't expose nested KVM; `/dev/kvm` is absent |
| gVisor (`runsc`) container | runsc installed + registered as a Docker runtime | Feasible if installed; preferred container boundary (user-space kernel) |
| runc container | Docker/Podman + cgroups | Feasible today; **shares the host kernel** — weakest boundary of the three |

`daemon/computer/feasibility.mjs` probes arch, `/dev/kvm` presence *and*
usability, cgroup version, and docker/podman/runsc/firecracker/
cloud-hypervisor/kata on PATH, then returns a verdict
(`microvm` / `container` / `unavailable`) with explicit reasons. On a host
that later gains `/dev/kvm` (bare metal, nested-virt shape) the same code
reports `microvm` — but no microVM launcher exists yet; the container path
is the only implemented one. Don't claim otherwise.

## Capacity math (4 vCPU / 23 GiB)

Reserve for daemon + proxy + OS: **1 vCPU / 3 GiB**. Remaining: 3 vCPU /
20 GiB.

| Profile | Per session | Slots that fit | Binding constraint |
|---|---|---|---|
| Standard (GUI + Chromium + terminal) | 1 vCPU / 4 GiB | **3** | CPU (mem would allow 5) |
| Heavy (Blender / game build) | 2 vCPU / 8 GiB | **1** | CPU |

`capacitySlots()` computes this; config `WINKIT_COMPUTER_SLOTS` is clamped
to 1–3 and further capped by what the probed host fits. 3 concurrent
standard sessions is the honest ceiling on this VPS — a 4th would starve
the daemon. Blender at 1–2 vCPU software rendering suits scripting and
headless renders, not interactive sculpting; games are 2D/light only
(no GPU). Say so in the UI.

## Queue & lifecycle (`session-manager.mjs`)

- States: `queued → starting → running ⇄ paused`, `snapshotting`,
  `stopped`, `failed`, `uncertain`. Invalid transitions throw.
- **Fairness:** effective priority = tier base (free 0, paid 6) + waited /
  5 min aging, uncapped. Paid jumps a fresh queue; a free request waiting
  ≳30 min outranks any newly arriving paid request (anti-starvation).
  Ties break FIFO. Newcomers never bypass an existing queue.
- **Per user:** one live (queued or active) session — no queue flooding.
  Queue cap 64.
- **Expiry:** 2 h TTL from admission, 20 min idle (heartbeat resets),
  30 min max queue wait. `sweep()` returns expired ids for the caller to
  stop containers.
- **`uncertain`** (lifecycle action's effect unknown, e.g. Docker timeout
  mid-start) keeps holding its slot until reconciled to
  running/stopped/failed — never admit on top of a maybe-live container.
- Snapshots: metadata only here (`snapshotId`, bytes, location); byte
  storage is the caller's job.

## Container spec (`container-spec.mjs` + `deploy/computer/`)

Pure argv builder, executes nothing. Hardening: `--cap-drop ALL`,
`no-new-privileges`, read-only rootfs + tmpfs (`/tmp`, `/run`, cache),
non-root uid 10001, CPU/mem(+swap)/pids limits clamped to ceilings
(2 vCPU / 8 GiB / 512 pids), `--restart no`, exactly one rw mount (the
user's workspace). Only noVNC (6080) is published, **loopback-only**;
raw VNC (5900) binds container-localhost (`x11vnc -localhost`) behind the
daemon's authenticated proxy.

- **VNC password** travels only via a daemon-written `--env-file` (0600).
  Passing a password into the spec builder throws; argv is `ps`-visible.
  VNC auth is DES-based (effectively 8 chars) — a session-local gate, not
  a standalone boundary. The real boundary is daemon auth + loopback.
- **Egress:** `none` (Docker-enforced), `allowlist` (attaches to an
  operator-created filtered network `winkit-egress` — the spec records
  intent via labels; **filtering is the network's job and is not claimed
  by this code**), `open` (bridge, warning emitted).
- Chromium runs `--no-sandbox` (its sandbox needs privileges the spec
  drops); the container is the boundary. Image is `debian:bookworm-slim`
  (multi-arch, builds natively on aarch64); Blender is an opt-in build
  layer (`--build-arg INSTALL_BLENDER=1`).

## Security / abuse notes

- runc = shared kernel. A kernel exploit escapes; gVisor or a future
  microVM host is the upgrade path. Free-tier sessions should get
  `egress=none` or allowlist, shortest TTLs, and the standard profile.
- Abuse vectors: crypto mining (CPU cap + TTL + per-user 1), spam egress
  (default allowlist, never open for free), disk fill (workspace quota
  enforced: `WINKIT_COMPUTER_DISK_GIB`, default 2 GiB, checked at start,
  heartbeat, and sweep; over-quota stops the session, keeps the workspace),
  fork bombs (pids cap).
- No Docker socket is ever mounted into a session. The daemon is the only
  Docker authority, same rule as the existing broker.

## Marketplace stub (design only, not built)

Later: users rent spare capacity / sell session templates. Stub shape:
a `listings` table (owner, profile, price/hr, image digest), sessions gain
`listingId`, payout via the existing billing lane, and host attestation
(feasibility probe result signed by the host daemon) before a stranger's
workload lands. **None of this exists**; it needs the disk-quota and
egress-filtering pieces first, plus a decision on who bears abuse liability
for rented egress.

## Wired (executor lane)

- HTTP routes mounted after daemon auth (`daemon/computer/routes.mjs`):
  `GET /computer/state`, `POST /computer/sessions`,
  `GET|DELETE /computer/sessions/:id`,
  `POST /computer/sessions/:id/pause|resume|heartbeat|snapshot`.
  userId comes from the authenticated session; other users' sessions 404.
  Chat computer pane drives these when paired.
- Container executor (`daemon/computer/executor.mjs`): start/pause/resume/
  stop/inspect via docker argv, 0600 env file (VNC password + proxy env),
  docker timeout => session `uncertain`, sweep expires + enforces quota.
- Egress allowlist enforced (`daemon/computer/egress.mjs`): sessions join
  only an internal network; sole exit is a tinyproxy sidecar with
  default-deny filter (`WINKIT_COMPUTER_EGRESS_ALLOWLIST`, defaults cover
  GitHub/npm/PyPI/Debian/free providers). Proxy-ignoring apps have no route.


### Open web, closed network (`WINKIT_COMPUTER_EGRESS=web`)

What the VPS deploy uses. The desktop can open any public website and nothing
private. It still has no route of its own: the sidecar
(`deploy/computer/egress-proxy.cjs`, run from the computer image) resolves each
name, refuses it if *any* answer is loopback, private, link-local, metadata or
reserved, and connects to the address it checked, so a name cannot be re-pointed
afterwards. Ports 80, 443, 8080 and 8443 only.

The trade-off against `allowlist`: a page that tricks the agent can also send
data to any public site. Sign in on this desktop only to accounts you would let
the agent use. `open` removes the network wall as well; do not use it on a
server.

### Who can use it

The caller's sign-in decides (`mayUseComputer`): an admin session or the
operator token, never a workspace name in the request. A run started by that
person gets the `desk` tools; if the desktop is off, the first use starts it.

## Not yet wired (honest list)

- noVNC screen proxying through the daemon (hostPort is loopback-only;
  pane shows state, screen iframe lands with the auth proxy route).
- ~~Image not built/pushed in CI~~ — done: `computer-image.yml` builds,
  smoke-tests, Blender-proofs, and publishes GHCR images on main;
  enablement in `computer-deploy.md`. tinyproxy sidecar image remains
  operator-provided (`tinyproxy/tinyproxy:latest` default).

## What the agent's processes can reach

`docker-compose.computer.yml` gives the daemon the host's Docker socket, which is
as good as root on the host. The daemon keeps it; nothing it starts does.
`deploy/runner/isolate.mjs` loads first, drops the daemon to uid 10001 and sends
every child through `deploy/runner/as-agent.pl`:

- `docker` runs as container root, only for the daemon's own computer calls.
- Everything else, agents included, runs as uid 10001 with no extra groups and no
  way back to root. Landlock limits it to system folders (read only), `/tmp`,
  its home and the folders of its own run. The vault, tokens and other
  workspaces are out of reach.

At start the daemon launches a real child and has it try the socket and a private
file. If the socket answers, the daemon refuses to start. `/health` reports the
result as `agentIsolation`; `files: "shared"` means the kernel has no Landlock and
only the Docker half holds.

**Autopilot** turns approval prompts off for one run at a time, and only for the
owner. A short list of commands is still refused on the server's shell (wiping a
disk or home folder, force-pushing). The desktop has no such list.
