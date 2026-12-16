# Implementation Note 02: Live-Updating Capabilities Registry (MCPs, Tools, Connectors)

> Source: Architecture & code spec for `src/lib/catalog.ts`, `src/lib/catalog-schema.ts`, `src/lib/catalog-aggregator.ts`, `/api/catalog`, `/api/catalog/refresh`, and `/api/vm/mcp/install`.

## Key Problems Solved
1. `src/lib/catalog.ts` uses non-serializable closures (`config: (s: Settings) => ...`) and `RegExp` instances that cannot cross network boundaries.
2. Unpinned `npx -y` commands execute arbitrary upstream code on every launch.
3. **Solution**: Separate declarative JSON metadata (`/api/catalog` -> Zod-validated `CatalogSnapshot`) from runtime materialization (`materializeMcpServerConfig()`).

---

## 1. Registry Aggregation & Multi-Layer Caching
- **Priority Tiers**:
  1. `src/lib/catalog.ts` (static seed + guaranteed offline fallback)
  2. Official MCP Registry (`GET https://registry.modelcontextprotocol.io/v0.1/servers`, keyed by canonical `server.name`, never remote URL)
  3. GitHub MCP Servers Index (reference verification, deprecation, stars)
  4. npm / PyPI / OCI registries (exact versions, SRI SHA-512, PyPI SHA-256, OCI `@sha256:`)
- **Next.js 16 Caching**:
  - Enable `cacheComponents: true` in `next.config.ts`.
  - Wrap `getAggregatedCatalog()` in `'use cache'` with `cacheTag("winkit-catalog")` and `cacheLife({ stale: 300, revalidate: 900, expire: 86_400 })`.
  - HTTP conditional caching: Weak ETag `W/"<sha256-16>"` + `304 Not Modified` + `Cache-Control: public, max-age=60, stale-while-revalidate=300`.
  - Client persistence: IndexedDB snapshot + `etag`, falling back to `offline-fallback` seed.
  - On-demand refresh: `POST /api/catalog/refresh` calls `revalidateTag("winkit-catalog", { expire: 0 })` (with 15s cooldown).

---

## 2. File Layout & Schemas
```text
src/
├── lib/
│   ├── catalog.ts                  # Existing static seed (backward-compatible exports)
│   ├── catalog-schema.ts           # Zod schemas + materializeMcpServerConfig()
│   ├── catalog-seed-adapter.ts     # Adapts static groups -> normalized entries
│   ├── catalog-aggregator.ts       # 'use cache' upstream fetcher, trust scorer, ETag
│   └── catalog-security.ts         # Command allowlist, SSRF/namespace checks, digest resolver
└── app/api/
    ├── catalog/route.ts            # GET /api/catalog (ETag/304, ?trust=, fallback)
    ├── catalog/refresh/route.ts    # POST /api/catalog/refresh
    └── vm/mcp/install/route.ts     # POST /api/vm/mcp/install
```
- **Trust Tiers**: `"builtin" | "official" | "verified" | "community" | "blocked"`.
- **Transports**: `stdio` (`npx --no-install pkg@ver`, `uvx pkg==ver`, `docker run -i --rm --read-only --network=none`), `streamable-http` (HTTPS only outside localhost), `sse` (deprecated).
- **Materializer**: `materializeMcpServerConfig(entry, settings)` resolves `{{secret:KEY}}` and `{{workspace}}` templates and returns `{ config, missingSecrets }`.

---

## 3. Security & Sandboxing Checklist
- Ban floating versions & `npx -y`; require exact semver + npm SRI / PyPI SHA-256 / OCI `@sha256:` stored in `winkit-mcp.lock.json`.
- Run npm installs with `--ignore-scripts`; allow only `docker`, `node`, `python`, `uvx`, locked `npx --no-install`.
- Hash `tools/list` JSON schema on first connect (anti-rug-pull detection).
- Per-server micro-sandbox: `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `512 MB / 1 vCPU`, `--network=none` by default (or `allowedHosts` egress allowlist), and per-server scoped env vars only (never dump full `connectorEnv(s)`).
- Block non-HTTPS remote URLs (except localhost) and SSRF ranges (`169.254.169.254`, RFC1918, link-local).

---

## 4. UI Search & Install Pipeline
- Precomputed search index (`MiniSearch` or normalized strings) + `useDeferredValue(query)` + `@tanstack/react-virtual`.
- 3-state install pipeline (`POST /api/vm/mcp/install`): Ready Check (`missingSecrets`) -> Trust Gate (auto for `builtin`/`official` pinned; approval modal for `community`) -> Daemon Handshake (writes `winkit-mcp.lock.json`, hot-reloads server, runs `initialize` + `tools/list`).
