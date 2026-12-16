# 98 — VM image pinning patch (research + merge-ready patch, not applied)

Pins every floating input in the generated VM Dockerfile to an exact,
evidence-backed version. **The patch is NOT applied to the real daemon** —
the orchestrator merges it (applying it changes the expected image tag; the
current tag is already absent locally, so merging carries no regression risk
to a working image). Real daemon sha256 before == after this builder:
`6d5f39d0369a91cd…` (verified by `shasum -a 256` at start and end).

Deliverable: `sprint/98-pinning.patch` (repo-root relative,
`apps/winkit/public/winkit.mjs`, 2 hunks).

## Research evidence (all queries read-only, 2026-12-16)

| Input | Source / query | Result |
|---|---|---|
| `@anthropic-ai/claude-code` | `npm view @anthropic-ai/claude-code version dist-tags time.modified` | `version=2.1.348`, dist-tags `{stable: 2.1.345, latest: 2.1.348, next: 2.1.348}`; `time.modified 2026-12-15T20:15:34Z`; per-version times: 2.1.345 published 2026-12-10T19:01Z, 2.1.348 published 2026-12-15T17:10Z |
| `@playwright/mcp` | `npm view @playwright/mcp version dist-tags time.modified` | `version=0.0.87`, dist-tags `{latest: 0.0.87, next: 0.0.79-alpha-…}`; 0.0.87 published 2026-12-10T23:05Z |
| Node (setup script) | `curl -fsSL https://deb.nodesource.com/setup_22.x` (121 lines) | script hardcodes `NODE_VERSION="22.x"` (line 114) — it only configures the floating `node_22.x` apt repo; exact version is whatever apt serves latest |
| Node (versioned setup URL) | `curl -I https://deb.nodesource.com/setup_22.24.0` and `…/setup_22.24` | **404 for both** (`setup_22.x` itself: 200). A `setup_<exact>` pin does not exist to point at — not proposed |
| Node (apt index, empirical current) | `curl https://deb.nodesource.com/node_22.x/dists/nodistro/main/binary-{amd64,arm64}/Packages` | newest `nodejs` in both arches: **`22.24.0-1nodesource1`** (then 22.23.5, 22.23.4) — this is what `setup_22.x` + `apt-get install nodejs` installs today |
| Debian base | `curl https://hub.docker.com/v2/repositories/library/debian/tags/bookworm-slim` | manifest-list digest **`sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e`**, last_updated 2026-11-24T05:24:34Z; per-arch: amd64 `311f7a19…`, arm64 `2c7d65be…` |

Pin choices, deliberately: claude-code → **2.1.348** (the exact version an
unpinned install resolves *today* — pinning changes reproducibility, not
behaviour; the `stable` dist-tag 2.1.345 is the conservative alternative if
the operator prefers Anthropic's stable channel over latest). Playwright MCP
→ **0.0.87** (latest). Node → apt-exact `nodejs=22.24.0-1nodesource1` inside
the existing NodeSource line (mechanism unchanged, version frozen; note the
apt repo must still carry that version at build time — re-verify at bump
time via the same Packages query). Debian → manifest-list digest (one pin,
correct on amd64+arm64).

## Patch summary (`sprint/98-pinning.patch`)

Two hunks against current `public/winkit.mjs` (context re-verified at build
time; DOCKERFILE const at :1481, install lines :1482/:1491/:1495):

1. New pinned constants above `DOCKERFILE` with the deliberate-update policy
   comment: `VM_BASE_IMAGE` (digest pin), `VM_NODE_DEB_VERSION`,
   `VM_CLAUDE_CODE_VERSION`, `VM_PLAYWRIGHT_MCP_VERSION`.
2. The three Dockerfile lines now interpolate them:
   `FROM <digest>`, `apt-get install -y nodejs=<ver>`,
   `npm install -g @anthropic-ai/claude-code@<ver> @playwright/mcp@<ver>`.
   Nothing else changes — same build, same layers, same entrypoint.

## Temp-tree verification (quoted, patch applied only in temp copies)

```
APPLY_CHECK_OK            (git apply --check against pristine temp tree)
APPLIED
NODE_CHECK_OK
OLD_TAG winkit-vm:99cf85c6b0        (exportVmContext on unpatched copy)
NEW_TAG winkit-vm:c6262c9d33        (exportVmContext on patched copy)
fromPinned=true nodePinned=true claudePinned=true playwrightPinned=true unpinnedClaudeGone=true
patchedBootPing ok=true version=0.2.0
patchedDaemonExit0=true
smokeHomeRemoved=true
```

Boot smoke ran the *patched copy* (temp tree with `shared/`+`vm/` copied in)
on a temp home/port with Docker deferred — `/ping` only, no VM start, no
image build/pull. All temp trees deleted afterwards.

## Tag-change consequence

Merging changes the expected tag **99cf85c6b0 → c6262c9d33**: the next normal
VM start (operator/UI) will pull `ghcr.io/yaegerbomb42/winkit-desktop:c6262c9d33`
once CI publishes it, or build locally until then — either way the 77/89
gates stay SKIP-NO-IMAGE until that image exists locally, then go GO. The
8 stale tags (89 inventory: Dec 11–13, ~27GB total) remain garbage: delete
them in a deliberate operator prune (`docker rmi <tag>` per tag after
confirming no container references them — see `sprint/29-gitdoctor.*` prune
guidance; **this builder deleted no images**).

## Update cadence proposal

- Bump pins **only** in the same change that re-runs
  `node sprint/89-claudeready.mjs` and records the new expected tag
  (the patch comment states this policy in-code).
- Suggested cadence: monthly, or immediately on a claude-code major/minor you
  want to adopt/reject — never float silently again.
- At bump time re-verify all four sources above (npm latest/stable, NodeSource
  Packages index for the exact deb version on both arches, Docker Hub digest
  + `last_updated`). If a source is unreachable at bump time, mark the pin
  PROPOSED-UNVERIFIED in the commit/PR with the exact query to re-run.

## Merge instructions (orchestrator)

```bash
# from repo root (/Users/yaeger/Desktop/winkit):
git apply --check apps/winkit/sprint/98-pinning.patch   # path is repo-root-relative inside the patch
git apply apps/winkit/sprint/98-pinning.patch
node --check apps/winkit/public/winkit.mjs
node sprint/89-claudeready.mjs   # expect new expected tag winkit-vm:c6262c9d33, still SKIP/BLOCKED until built
```

(If your checkout root is `apps/winkit`, use `git apply -p2` from there, or
apply from the monorepo root as above — patch paths are
`a/apps/winkit/public/winkit.mjs`.)
