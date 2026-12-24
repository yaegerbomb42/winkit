# Implementation Note 12: App Adapters, Trust & Surface Policy

> Source: Architecture & code spec for `shared/app-adapters.mjs`, `shared/route-outcomes.mjs`, `public/winkit.mjs` (`loadWorkspacePlugins`, `routeTier`, `GET /workspace/plugins`) and `vm/plugins-mcp.cjs`.

An app adapter is a manifest that says which integration serves an app and on
which surface. The registry is one pure contract used by the host daemon and
tests. Execution stays where it already lives: declarative
shell / `cdp_eval` actions and full-MCP plugins run through
`vm/plugins-mcp.cjs`, DOM through the browser broker, GUI through the verified
computer-use runtime. This module only decides *which* adapter serves an app
and *on which surface*.

## Surfaces and tiers

| Surface | Meaning | `routeTier()` tier |
|---|---|---|
| `plugin` | Declarative or full-MCP app plugin | 0 · plugin |
| `code` | Shell / file / CLI work | 1 · code |
| `dom` | Browser DOM automation (`cdp_eval`) | 2 · dom |
| `gui` | Vision + computer-use | 3 · vision |

Preference order is Plugin > Code > DOM > Vision. A manifest that declares no
`surfaces` is a legacy plugin and resolves as `["plugin"]`.

## Manifest

`manifestVersion` is `1` (absent means 1). `id` and `actions`/`mcp` are
required; every other field is optional, but when present it must be
well-formed:

| Field | Contract |
|---|---|
| `id` | `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `name` / `description` | String, at most 120 / 500 chars |
| `version` | Semver, e.g. `1.2.3` (prerelease/build suffix allowed) |
| `surfaces` | Non-empty, duplicate-free subset of the four surfaces |
| `capabilities` | At most 32 non-empty strings (each at most 200 chars) |
| `riskTier` | `read` \| `write` \| `execute` \| `destructive_or_external` |
| `authScope` | `none` \| `workspace` \| `user` \| `company` |
| `match` | `apps` / `domains` / `keywords`, each at most 32 strings |
| `actions` | Map of action name to `{ type: "shell", argv }` or `{ type: "cdp_eval", expression }` |
| `mcp` | `{ command, args? }` instead of `actions` |

Validation is fail-closed: an unknown surface, risk tier or auth scope, a
malformed action or an oversized match list rejects the whole manifest. Shell
actions take argv arrays (never a shell string), and an `argv[0]` containing `/`
must live under `/usr/`, `/opt/` or `/workspace/`. `cdp_eval` actions require
the `dom` surface when `surfaces` is declared, so resolution cannot route
around the declared surface. Legacy workspace plugin manifests (`id` plus
`actions`/`mcp` only) stay valid.

## Trust and provenance

- **Company adapters must be signed.** They require `version` and
  `signature: "sha256:<hash>"`, where the hash is the SHA-256 of the canonical
  JSON (sorted keys, recursive) with the `signature` field removed. Unsigned or
  tampered company manifests are rejected, never downgraded.
- **Workspace adapters may be unsigned.** They are labeled `trust:
  "unsigned"`. A workspace manifest that carries a signature must have a valid
  one.
- A manifest can never assert its own trust level: the loader/normalizer
  assigns it.
- Each registry entry records provenance: `source` (`builtin` | `workspace` |
  `company`), `installedBy`, `file`, content `hash` and `trust` (`signed` |
  `unsigned`).

## Registry precedence

Sources rank `builtin` < `workspace` < `company`. When two sources ship the
same adapter id the higher rank wins and the loser is reported in `shadowed`
(`{ id, source, shadowedBy }`) — duplicates are never silently merged.
Same-source duplicates keep the first entry and report the rest, so loading is
deterministic rather than last-write-wins. Entries are sorted by id and also
available through `byId`.

## Loading

`loadWorkspacePlugins(workDir)` in the daemon reads:

- `<work>/.winkit/plugins/*.json` as `workspace`,
- `<work>/.winkit/adapters/company/*.json` as `company`,
- `<work>/.winkit/adapter-policy.json` as the surface policy.

It returns `{ plugins, shadowed, errors, policy }` and is served by
`GET /workspace/plugins`. Bad manifests land in `errors`; an invalid policy is
reported there and ignored, so resolution keeps its defaults.

The loader is fail-closed on files as well as content: symlinks and other
non-regular files are refused (a workspace cannot point the loader outside its
`.winkit` tree), and manifests/policies larger than 256 KiB are rejected
instead of read. Each rejection is reported in `errors` (and audited when an
audit sink is passed); unreadable files never abort the rest of the load.
JSON parse failures are reported without echoing manifest content, since the
native parser message can quote a snippet of the input.

The VM's `winkit-plugins` meta-MCP is the execution side. It reads
`/workspace/.winkit/plugins` and `/opt/winkit/plugins` and exposes three tools
so plugin schemas do not bloat the agent's tool list: `plugin_list_active`,
`plugin_describe` and `plugin_invoke`.

## Resolution

`resolveAdapter(registry, ctx)` takes `{ app, domain, task/text, capability,
pin, surface, policy, outcomes }`:

- Match score: app exact `+4`, domain exact-or-subdomain `+3`, keyword
  `+min(hits, 2)`, capability `+2`.
- An explicit `pin` (adapter id) wins over scoring.
- Ties break by score, then source precedence, then id.
- The result carries `adapterId`, `version`, `surface`, `surfaceSource`,
  `tier`, `name`, `score` (`null` when pinned), `reason` and `provenance`.
- No candidate returns `null`; the caller falls back to `routeTier()`'s
  generic tiers. `routeTier({ adapter })` uses a resolution when one is passed.

## Surface policy as data

`.winkit/adapter-policy.json`:

```json
{
  "policyVersion": 1,
  "defaultSurfaceOrder": ["dom", "plugin"],
  "apps": {
    "acme-crm": { "pinSurface": "dom", "disabledSurfaces": ["gui"] }
  },
  "measured": { "enabled": true, "minOutcomes": 10 }
}
```

- `policyVersion` must be `1`; unknown keys or surfaces, duplicates, a pin on a
  disabled surface, or more than 128 app policies reject the whole document.
  The resolver also validates any policy handed to it directly and ignores an
  invalid one, so a malformed policy can never steer surface choice.
- Surface precedence is deterministic: explicit `surface` pin (even a
  policy-disabled one) > app `pinSurface` > app `surfaceOrder` >
  `defaultSurfaceOrder` > measured success > the default declared order.
- Measured success reads route-outcome records that carry
  `adapterId`/`adapterSurface`. Only mature buckets count (10 comparable
  outcomes by default), ranked by conservative Beta posterior, ties broken by
  the default surface order. Provider outages, cancellations and unknown
  outcomes carry no competence evidence.

## Sandbox enforcement decisions

`checkAdapterEgress(adapter, url)` and `checkAdapterFsAccess(adapter, path, mode)`
are pure decision functions over the adapter's *declared* sandbox scope (a
normalized entry, a raw manifest, or nothing). They decide one url / one path
for one adapter and never grant access that was not declared:

- **Undeclared scope is not sandboxed.** A legacy adapter (no declared
  `sandbox`) gets `allowed: false` for every egress and every fs access,
  with an honest reason — it is never reported as allowed "by sandbox".
- **Egress** honors the mode: `none` allows no url; `allowlist` allows only
  urls whose host matches a declared entry (exact host, or `*.domain`
  matching exactly one extra label — `foo.acme.example` matches
  `*.acme.example`, but the bare `acme.example` and deeper
  `a.b.acme.example` do not); `open` allows any public host.
  A url must be an absolute http/https URL with a bare DNS host and a
  valid TCP port (1..65535) when a port is present.
- **Private/loopback hosts are always denied**, even if allowlisted.
- **fs**: mode `read` requires the path to live under a declared read
  root; mode `write` requires a declared write root. Write does not imply
  read. Paths must be relative workspace paths with no `..` segments,
  no absolute paths, no `~`, no NUL or backslash.
- **Every denial emits one redacted `adapterAuditEvent`** (kind
  `adapter-egress-denied` / `adapter-fs-denied`) through the existing
  audit shape: ids, tiers, declared scope and provenance only — the url
  and path never appear. Pass `{ audit }` as the third/fourth argument to
  receive the events; the sink is optional and must not break the decision.

## Current wiring

Registry + policy loading and `GET /workspace/plugins` exist in the daemon;
resolution is exported and consumed by `routeTier()`. The agent run loop does
not call `resolveAdapter()` yet, so the generic tiers remain the live fallback
until that handoff lands.

## Troubleshooting

| Symptom | Check |
|---|---|
| Adapter missing from `GET /workspace/plugins` | Read `errors[]`: invalid JSON, bad id, or no `actions`/`mcp` |
| Company adapter rejected | Needs `version` and a signature over the canonical manifest |
| Workspace copy disappeared | A company adapter with the same id shadows it; check `shadowed[]` |
| Policy has no effect | `errors[]` mentions `adapter-policy.json`; fix `policyVersion`/keys |
| Unexpected surface | Pin > policy > measured > default; a pin overrides `disabledSurfaces` |
| `cdp_eval` manifest rejected | Declare `dom` in `surfaces` |
| Plugin invisible inside the VM | The VM reads `/workspace/.winkit/plugins` and `/opt/winkit/plugins` only |
