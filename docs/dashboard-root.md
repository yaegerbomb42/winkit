# Dashboard at root (lane D, James 2026-12-23 18:51 CST)

James: `https://winkit.live/apps/winkit/` "looks awesome that should be the
main dashboard". Routing/deploy/backend wiring only — no visual redesign,
CEO2 UI surfaces (`index.html`, `assets/studio.*`, `assets/workspace-*`)
untouched in source.

## Decision: serve, not redirect

`winkit.live/` **serves** the `apps/winkit/index.html` Next export;
`/apps/winkit/` keeps working as an alias. Previous root (SEO landing +
workspace shell) is preserved at **`/welcome/`**. Transform is pure and
fail-closed in `ops/scripts/lib/root-dashboard.mjs`, applied at deploy
staging in `ops/scripts/vps.mjs` (`deploy site`): staged `index.html` =
dashboard + canonical/OG for `/`; staged `welcome/index.html` = old root +
`<base href="/"/>` + canonical/OG for `/welcome/`. Wrong-source markers
abort the deploy instead of serving the wrong surface.

Evidence for serve over redirect:

- **SEO canonical**: root keeps `https://winkit.live/`; a redirect would
  move equity to `/apps/winkit/` and add a hop. Sitemap generator lists
  `/` and `/welcome/` plus legal/SEO pages (`ops/scripts/seo-generate.mjs`).
- **`#pair=` links**: pairing links target `/#pair=<code>`; the dashboard
  reads `location.hash` client-side (`Workspace.tsx`), so serving at `/`
  keeps them verbatim. No redirect can drop the fragment. Daemon
  `validateRequest` top-level-navigation exception unchanged.
- **PWA**: `manifest.webmanifest` scope/start_url already `./` (root);
  theme/background now dashboard `#08090b`. Existing root service worker
  is network-first for navigations and bypasses `/apps/*`, so a fresh
  deploy is not masked; dashboard assets under `/apps/winkit/_next/` are
  absolute and load unchanged at `/`.

## Preserved surfaces

`/welcome/` (old root), `/apps/winkit/` (alias), `/privacy/` `/terms/`
`/security/` `/docs/` `/why/` `/legal/*`, `/admin/`, `/seo/*` + sitemaps,
provider picker + trajectory/receipt assets (`assets/`, `trajectory-run-view.*`
via `/welcome/` base href), `manifest.webmanifest`, `sw.js`, static assets,
API routes on `api.winkit.live`. Doctor strict-200 probes include
`welcome/index.html` and `apps/winkit/index.html` (`SITE_PUBLIC_PATHS`);
release proof grades root by dashboard markers (`#08090b`,
"Agents with their own computer.", `/apps/winkit/_next/`).

## Backend contracts the dashboard consumes (existing, verified)

Base: `https://api.winkit.live`. No new endpoint added by this lane; shapes
below are what CEO2 S1–S5 / dashboard panes should consume.

- `GET /health` → `{ok, version, commit, mode, runner, vmAttach}` —
  health==main proof.
- `GET /admin/status` (public) → `{configured, setupRequired,
  setupAvailable, seedConfigured, authenticated}`. Live after #888: seed pinned
  (`configured:false, setupAvailable:true, seedConfigured:true`); James
  completes first-run setup in `/admin`, provider keys pasted once there
  (never GitHub env).
- `GET /admin/providers` (admin session) → `{providers:[{id,label,
  protocol,baseUrl,defaultModel,profileId,configured,fingerprint,
  configuredModel,configuredBaseUrl}], connectors:[…]}` — 12 chat
  providers (litellm-pool first) + NewsAPI connector = 13; secrets never
  echoed, fingerprint only.
- `POST /admin/providers/import` (admin, #890) `{envText, validate?}` →
  `{ok, results:[{providerId,label,kind:chat|connector,ok,note?|error?}],
  unknown:[envNames]}` — one-paste .env hook for S4.
- `POST /admin/providers/configure` (admin) single-provider configure.
- `GET /computer/state` (auth; 401 unauthenticated proves mounted) →
  `{ok, enabled, mode:"persistent-admin", adminOnly, persistent, label,
  access, feasibility:{verdict,isolation,reasons}, stats,
  egress:{policy,allowlist}, quota:{limitBytes}, adapters, session,
  durable}` — persistent-computer pane data (#891 merged d263d42b, live
  in `/health` computer block; non-admin gets honest `access:"denied"`,
  session null). Full S3 contract: `docs/workspace-contracts.md` (#893).

Missing / not wired by this lane: no unified `/dashboard/state` aggregate
(deliberate — avoids shared-file collision with #891/#892/#893; panes call
the endpoints above), admin setup pending James first-run, CEO2 UI redesign
paused until James lifts it directly.
