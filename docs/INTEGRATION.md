# WonderID — Cross-Application Platform Layer

WonderID is the shared identity, settings, achievements, social, and search layer for
the Wonderments platform. It is a single self-contained server module plus one small
browser library, designed so any application pod can adopt it in a few lines of code.

## Components

| File | Runs on | Purpose |
| --- | --- | --- |
| `server/yaeger-api/wonderid.mjs` | VPS (`yaeger-api`) | All platform routes: auth, profiles, settings, achievements, friends, presence, activity, search, export, deletion |
| `assets/wonder-id.js` | Hub + any app page | `window.WonderID` client: auth, settings sync, achievements, bus, profile UI |
| `assets/wonder-hub.js` | Hub only | `window.WonderHub`: Ctrl/Cmd+K search palette, favorites, recents, deep links |
| `assets/apps-registry.json` | Hub + server | Single source of truth for the app pods (slug, name, category, tagline, colors, deep-link hrefs); currently 14 apps and kept in sync with `WONDER_APPS` in `server/yaeger-api/wonderid.mjs` |

## Quick start (adopting WonderID in an app)

```html
<!-- in your app's index.html -->
<script src="/assets/wonder-id.js"></script>
<script>
  WonderID.init({ appId: "your-app-slug" }).then(() => {
    // Signed in? Show the profile pill; otherwise show a sign-in button.
    if (WonderID.user) {
      console.log("hello", WonderID.user.name);
    } else {
      WonderID.showAuth(); // built-in modal
    }
  });
</script>
```

That is the entire integration for identity. Everything else is optional:

```js
// Per-app, per-user settings (8 KB cap, server-persisted, offline-first)
const prefs = await WonderID.settings();        // { theme: "dark", ... }
await WonderID.saveSettings({ theme: "light" });

// Achievements (idempotent; re-granting is a no-op)
await WonderID.achievement("first-win", { label: "First Win" });

// Cross-app events on the same browser profile
WonderID.bus.on("level-complete", (e) => console.log(e.detail, e.appId));
WonderID.bus.emit("level-complete", { level: 7 });

// Friends, presence, activity feed
await WonderID.friends();          // { friends: [...], incoming: [...], outgoing: [...] }
await WonderID.setPresence("playing puckoff");
await WonderID.activity("friends"); // friends | public | me

// Cross-app search (apps, users, achievements)
await WonderID.search("puck");
```

## API contract

Base URL: the `yaeger-api` origin, path prefix `/api/wonder`.
All bodies and responses are JSON. Auth is a signed token in the
`Authorization: Bearer wid1.<payload>.<sig>` header (30-day expiry).

| Method + path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/wonder/register` | – | `{ email, password, name? }` → user + token |
| `POST /api/wonder/login` | – | `{ email, password }` → user + token |
| `GET /api/wonder/me` | ✓ | Current profile |
| `PATCH /api/wonder/me` | ✓ | Update `name` / `handle` / `bio` / `avatar` |
| `POST /api/wonder/password` | ✓ | `{ currentPassword, newPassword }` |
| `GET /api/wonder/me/export` | ✓ | Full data export (JSON) |
| `POST /api/wonder/delete` | ✓ | `{ password }` → permanent account + edge cleanup |
| `GET /api/wonder/settings/:appId` | ✓ | Per-app settings object |
| `PUT /api/wonder/settings/:appId` | ✓ | Merge-save settings (8 KB cap) |
| `POST /api/wonder/achievements` | ✓ | `{ id, label? }` — idempotent grant, feeds activity |
| `GET /api/wonder/achievements` | ✓ | Own achievements |
| `POST /api/wonder/friends/request` | ✓ | `{ handle }` → send friend request |
| `POST /api/wonder/friends/respond` | ✓ | `{ requestId, action: "accept"\|"decline" }` |
| `DELETE /api/wonder/friends/:userId` | ✓ | Remove friendship |
| `GET /api/wonder/friends` | ✓ | Friends + pending lists |
| `POST /api/wonder/presence` | ✓ | `{ status? }` — 90 s sliding TTL |
| `GET /api/wonder/presence?ids=a,b` | ✓ | Presence for visible users |
| `GET /api/wonder/activity?scope=friends\|public\|me` | ✓ | Activity feed (500-item cap) |
| `GET /api/wonder/search?q=...` | ✓ | Apps + users + achievements |
| `GET /api/wonder/apps` | – | App registry (9 pods) |

Unauthenticated writes are rejected with `401`; invalid input with `400`; foreign
resources with `403`/`404` (no IDOR leaks). Every route is rate limited per IP:
120 reads/min, 60 writes/min, 10 auth attempts/min.

## Security model

- Passwords: PBKDF2-SHA256, 210 000 iterations, 16-byte random salt, constant-time
  comparison. Plaintext passwords are never stored or logged.
- Tokens: HMAC-SHA256 signed, base64url, 30-day TTL. Secret from `WONDERID_SECRET`
  or `AUTH_SECRET` env (an ephemeral fallback is used with a startup warning if
  neither is set — tokens then reset on restart).
- Authorization is enforced server-side on every route; ownership is checked before
  any read or mutation of user-scoped data.
- Search and friend endpoints never leak email addresses.
- No secrets are committed; configure `WONDERID_SECRET` on the VPS environment.

## Hub integration

`assets/wonder-hub.js` augments the existing React hub without touching the bundle:

- **Ctrl/Cmd+K** opens a cross-app search palette (instant registry matches plus
  server search for signed-in users).
- **Deep links**: `?app=<slug>` opens the matching pod; falls back to direct
  navigation to `/apps/<slug>/index.html`.
- **Favorites** sync to the signed-in user's `_global` settings namespace, so they
  follow the account across browsers; local mirror keeps them working offline.
- **Recents** are tracked when a pod iframe is detected.
- Pod opens emit private activity entries; friend activity surfaces as toasts.

## Deployment

WonderID mounts itself early in the `yaeger-api` request handler
(`server/yaeger-api/server.mjs`), so a normal API deploy picks it up:

```
cd ops && node scripts/vps.mjs deploy-api   # per existing ops tooling
```

Set `WONDERID_SECRET` in the VPS environment before first deploy.

## Tests

- `server/yaeger-api/test-wonderid.mjs` — server integration suite (auth, tokens,
  tamper rejection, settings, achievements, friends, activity, presence, search,
  export, deletion, 401/IDOR, password change). Run: `node test-wonderid.mjs`.
- `test/wonderid-harness.js`, `test/client-harness.js`, `test/hub-harness.js` —
  sandbox harnesses covering the server module (47 checks), the client library
  against a shared mock server (32 checks), and hub boot/deep-link/recents DOM
  flows (7 checks).
