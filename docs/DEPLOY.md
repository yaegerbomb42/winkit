# Deployment

Two pieces, both free:

- **The match server** on your VPS. It also serves the whole game, so it works alone.
- **The GitHub Pages site** at `https://<you>.github.io/winkit/`, which loads fast and connects to that server.

You do not need to buy a domain. Pages is HTTPS, so the browser insists the server has a certificate too. The script uses `<your-ip>.sslip.io`, a free public name that points at your IP, and Caddy obtains the certificate.

## 1. The server (Oracle VPS or any Linux machine)

Open the ports first. In the Oracle console: Networking, your VCN, the subnet's security list, then two ingress rules for TCP **80** and **443** from `0.0.0.0/0`.

Then on the VPS:

```sh
git clone https://github.com/yaegerbomb42/winkit.git && cd winkit && ./deploy/vps.sh
```

It installs Docker if it is missing, builds for the machine's own processor (Arm or x86), starts the server behind HTTPS, waits until it answers and prints the address. It does not touch the firewall or anything else running there. If ports 80 or 443 are already in use, it starts only the game server and prints the few lines to add to your existing web server.

For updates run `git pull && ./deploy/vps.sh`. The script builds first, then holds new public rounds while live ones finish. It waits for all workers to report zero live public rounds for 12 seconds, then replaces the container and verifies the release. The VPS client offers a refresh between rounds. Private rooms and practice may disconnect. Direct Compose restarts skip this protection.

The first upgrade from a release without /release waits for an empty public server. Use a quiet window as the legacy server cannot prevent new joins. If a deployment stops before replacement, the pause expires within a minute. Retry the script after fixing the cause.
The site updates itself on every push, the server does not. After a change to the map, movement or messages, the menu says the server needs an update until this is run.

To use your own name: `WINKIT_HOST=play.example.com ./deploy/vps.sh`.

### Farwake, the second game

The same `./deploy/vps.sh` also starts Farwake at `/farwake/` and puts a small Farwake survival button in the menu. It needs no new port, name, certificate or change to your web server: the game server hands everything under `/farwake/` to a second container.

- **It can't take Battle Royale down.** It has its own container with at most 0.8 of a core, 640 MB and 24 players, and comes last when the machine is busy. If it does not build, start or answer, its page says it is resting and nothing else changes.
- **Its world** is in the Docker volume `winkit_farwake`. A copy: `docker compose --profile farwake exec farwake node --no-warnings -e "new (require('node:sqlite').DatabaseSync)('/data/alder.sqlite').exec(\"VACUUM INTO '/data/copy.sqlite'\")"`, then `docker compose --profile farwake cp farwake:/data/copy.sqlite .`
- **Copies** are kept by themselves in `/data/copies`: one a day, the last seven, and one from before each change of save format. To go back to one, or to an older Farwake that cannot read the newer save: `docker compose --profile farwake stop farwake`, then `docker compose --profile farwake run --rm --entrypoint sh farwake -c "ls /data/copies; cp /data/copies/NAME.sqlite /data/alder.sqlite && rm -f /data/alder.sqlite-wal /data/alder.sqlite-shm"`, then `./deploy/vps.sh`.
- **Take it away, button included:** `FARWAKE=0 ./deploy/vps.sh`. The world is kept. `FARWAKE=1 ./deploy/vps.sh` brings it back. The choice is remembered.
- **Stop it at once, without a release:** `docker compose --profile farwake stop farwake`
- **Go back to the release before:** `git checkout <commit> && ./deploy/vps.sh`, and `git checkout main` when it is mended. The address `/release` names the commit that is running.

## 2. GitHub Pages

In the repository: Settings, Pages, Source: **GitHub Actions**. Then connect it to the address the script printed:

```sh
gh variable set WINKIT_SERVER --body https://203-0-113-7.sslip.io
gh workflow run pages.yml
```

or Settings, Secrets and variables, Actions, Variables, New variable. It is a public address, not a secret.

## Docker without the script

```sh
docker compose up -d --build                                          # http://localhost:2567
WINKIT_HOST=play.example.com docker compose --profile tls up -d --build   # with HTTPS
```

## Settings

| Variable | Read by | Default | |
|---|---|---|---|
| `PORT` | server | 2567 | |
| `HOST` | server | 0.0.0.0 | Address to listen on |
| `STATIC_DIR` | server | none | Folder of the built client to serve |
| `LOBBIES` | server | 4 | Public matches at once, solo, teams and Farwake together, up to 50 people each. A place is kept for every kind that has none. When all are running, whoever comes watches one and plays the next |
| `PRIVATE_ROOMS` | server | 2 | Private and practice matches at once; further ones are refused politely |
| `WORKERS` | server | 1 | Game processes. Each uses one core and runs its share of the matches; `deploy/vps.sh` picks all cores but one |
| `BUILD_CHARGES`, `BUILD_RECHARGE` | server | 12, 4 | Building charges somebody holds at most, and the seconds until one comes back |
| `BUILD_HEALTH` | server | 150 | What a wooden piece can take; a rifle round to the chest does 24 |
| `BUILD_PER_PLAYER`, `BUILD_PER_MATCH` | server | 120, 1500 | Pieces standing at once. Past the first, somebody's oldest piece goes. Values out of bounds are ignored |
| `METRICS` | server | 0 | `1` enables `/metrics`. Caddy never exposes it publicly |
| `NTFY_URL` | server | `https://ntfy.sh/winkit` in Docker, else empty | Where bug reports are sent as phone notifications. Anyone who knows a topic's name can read it and write to it, so a name that is hard to guess is safer. Empty: reports only go to the log |
| `DATA_DIR` | server | none; `/app/data` in Docker | Folder for season progress, play counts and bought skins. Without it nothing is sold |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | server | none | Open the shop for skin crates. Both are needed. See [Selling skin crates](#selling-skin-crates) |
| `SHOP_LIVE` | server | none | `1` allows a live key, so real money. Without it a live key keeps the shop closed |
| `SHOP_CONTACT` | server | none | Email or web address shown to buyers. Needed for real money |
| `SHOP_PAGES` | server | `https://winkit.live`; `https://WINKIT_HOST` in Docker | Addresses of the pages that may sell, separated by commas. Stripe sends buyers back there |
| `SHOP_COUNTRIES_OFF` | server | `BE,NL` | Countries crates are not sold to, as two-letter codes; `none` for no country |
| `FARWAKE` | script, client build | 1 | The second game and its button; `0` for none |
| `FARWAKE_URL` | server | none; set by the script | Where `/farwake/` is handed to |
| `FARWAKE_CPUS`, `FARWAKE_PLAYERS` | compose | 0.8, 24 | The most Farwake may use, and take in |
| `WINKIT_HOST` | compose, script | from your IP | Public name for the certificate |
| `WINKIT_PORT` | compose, script | 2567 | Local port of the container |
| `VITE_SERVER_URL` | client build | same origin | Where the match server is |
| `BASE_PATH` | client build | `/` | Path the site is served under |
| `WINKIT_SERVER` | Pages workflow | none | Becomes `VITE_SERVER_URL` |

## Selling skin crates

A crate costs $1.00 and holds 3 random skins. The shop is closed until both secrets are set: no address sells, and the page shows no shop. Builds for games portals never contain it.

**Before real money**

1. **Ask Stripe in writing whether this account may sell random skin crates, and wait for a yes.** Their [list of restricted businesses](https://stripe.com/legal/restricted-businesses) forbids games of chance and restricts in-game items; it does not name loot crates. Without their agreement they can close the account and keep money back.
2. Have somebody who knows the law look at it. Rules for random paid items, for sales to minors, for tax on digital goods and for what a seller must say about themselves differ by country. `client/public/terms.html` and `privacy.html` are a start and not legal advice. They do not name the seller, which many countries require: add it.
3. Mind the fees: Stripe usually takes a fixed part of each payment, which is much of a dollar, and a lost dispute costs far more than a crate.
4. Back up the `progress` volume. It is the only record of who owns what.

**Test mode, which comes first**

1. In Stripe's test mode or a sandbox, take the secret key (`sk_test_…`). A restricted key works too; it needs to write Checkout Sessions and Refunds.
2. Add a webhook endpoint at `https://YOUR_HOST/shop/webhook` with **snapshot** events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`. Take its signing secret (`whsec_…`). On your own computer, `stripe listen --forward-to localhost:2567/shop/webhook` prints one.
3. Put both in the server's environment (`.env` next to `docker-compose.yml`, readable only by you, never in git) and start it again. The log says whether the shop is open, in which mode, or why not.
4. Buy a crate with one of [Stripe's test cards](https://docs.stripe.com/testing). Try a refund in the dashboard: the skins go away.

For real money use the live key and the signing secret of a live endpoint, and set `SHOP_LIVE=1` and `SHOP_CONTACT`.

**How it behaves**

- Crates are handed out only after a signed message from Stripe, once for each payment. Stripe repeats messages for up to three days if the server is down. After a longer break, resend them from the dashboard; unpaid orders are kept for 35 days.
- A full refund takes the crate or its skins back; a partial one does not. A dispute puts them aside until it is decided. Refunds are given in Stripe's dashboard, by the payment. A lost dispute or full refund is final here.
- **Limits of `SHOP_COUNTRIES_OFF`:** the page names the countries and the buyer confirms not living there. The billing country is only known once they have paid, so such a payment is taken, no crate is given and the money goes back by itself; Stripe usually keeps its fee. A wrong billing address gets past it. That the buyer is an adult is only what they tick.
- To stop selling, remove the two secrets. Crates and skins stay usable. Refunds and disputes are then no longer noticed here, so rather leave the secrets in place until old payments can no longer be disputed.

## Checking on it

```sh
docker compose --profile tls ps
docker compose logs -f winkit
docker compose --profile farwake logs -f farwake
docker compose logs winkit | grep -E "\[(error|bug report|browser error)\]"   # what went wrong
curl https://<host>/health
curl https://<host>/status          # players online, and people and bots in each public match
```
