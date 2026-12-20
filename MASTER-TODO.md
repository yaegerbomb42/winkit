# MASTER-TODO — Winkit

The site is Winkit-only: one app (`apps/winkit/`) and its daemon
(`server/winkit/`, branch `winkit-source`), operated via `ops/`.

## Now

- [ ] Winkit core loop working end-to-end for a real user (open site → set up
      model/key → input bar → agent runs → output + saved work/replay).
- [ ] Couple-click setup: hardware-matched local model or bring-your-own key.
- [ ] Persistent daemon on the VPS so tasks continue after leaving the page.

## Ops

- [ ] Unify Winkit deploy: daemon from `main:server/winkit` only; retire the
      `winkit-source` branch flow as one deliberate change with rollback.
- [ ] Migrate `55.conf` routing into the NPM DB, or version the file in
      `ops/proxy/` with a restore script. Never recreate the sslip host in
      the NPM UI.
