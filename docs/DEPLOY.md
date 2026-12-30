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

To update later: `git pull && ./deploy/vps.sh`. Running matches end when the server restarts.
The site updates itself on every push, the server does not. After a change to the map, movement or messages, the menu says the server needs an update until this is run.

To use your own name: `WINKIT_HOST=play.example.com ./deploy/vps.sh`.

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
| `LOBBIES` | server | 2 | Public matches at once, up to 50 people each. When all are running, whoever comes watches one and plays the next |
| `PRIVATE_ROOMS` | server | 2 | Private and practice matches at once; further ones are refused politely |
| `WORKERS` | server | 1 | Game processes. Each uses one core and runs its share of the matches; `deploy/vps.sh` picks all cores but one |
| `BUILD_CHARGES`, `BUILD_RECHARGE` | server | 12, 4 | Building charges somebody holds at most, and the seconds until one comes back |
| `BUILD_HEALTH` | server | 150 | What a wooden piece can take; a rifle round to the chest does 24 |
| `BUILD_PER_PLAYER`, `BUILD_PER_MATCH` | server | 120, 1500 | Pieces standing at once. Past the first, somebody's oldest piece goes. Values out of bounds are ignored |
| `METRICS` | server | 0 | `1` enables `/metrics`. Caddy never exposes it publicly |
| `NTFY_URL` | server | `https://ntfy.sh/winkit` in Docker, else empty | Where bug reports are sent as phone notifications. Anyone who knows a topic's name can read it and write to it, so a name that is hard to guess is safer. Empty: reports only go to the log |
| `WINKIT_HOST` | compose, script | from your IP | Public name for the certificate |
| `WINKIT_PORT` | compose, script | 2567 | Local port of the container |
| `VITE_SERVER_URL` | client build | same origin | Where the match server is |
| `BASE_PATH` | client build | `/` | Path the site is served under |
| `WINKIT_SERVER` | Pages workflow | none | Becomes `VITE_SERVER_URL` |

## Checking on it

```sh
docker compose --profile tls ps
docker compose logs -f winkit
docker compose logs winkit | grep -E "\[(error|bug report|browser error)\]"   # what went wrong
curl https://<host>/health
curl https://<host>/status          # players online, and people and bots in each public match
```
