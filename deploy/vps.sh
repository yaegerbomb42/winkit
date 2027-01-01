#!/usr/bin/env bash
# Puts the Winkit match server on this machine behind HTTPS. Safe to run again: it updates in place.
#
#   git clone https://github.com/yaegerbomb42/winkit.git && cd winkit && ./deploy/vps.sh
#
# Optional: WINKIT_HOST=play.example.com   use your own name (its DNS must point here)
#           NTFY_URL=https://ntfy.sh/name bug reports go there; empty keeps them in the log
#           LOBBIES=4                     public matches at once, up to 50 people each; one is kept for each of solo, teams and Farwake that has none
#           PRIVATE_ROOMS=2               private and practice matches at once
#           WORKERS=3                     game processes; one core each, by default all but one
#           FARWAKE=1                     the second game at /farwake/; 0 takes it and its button away
#           BUILD_CHARGES=12              how building plays, and four more: see docs/DEPLOY.md
# It never edits the firewall and never stops anything it did not start.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '\n%s\n' "$*"; }
SUDO=""; [ "$(id -u)" = 0 ] || SUDO=sudo

if ! command -v docker >/dev/null; then say "Installing Docker"; curl -fsSL https://get.docker.com | $SUDO sh; fi
DOCKER=docker; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"
$DOCKER compose version >/dev/null 2>&1 || { say "Docker Compose is missing. Install the docker-compose-plugin package, then run this again."; exit 1; }

CORES="$(nproc)"; ASKED="${FARWAKE:-}"
[ -f .env ] && { set -a; . ./.env; set +a; }
FARWAKE="${ASKED:-${FARWAKE:-1}}" # What was asked for now, then what was chosen before
export FARWAKE FARWAKE_URL="$([ "$FARWAKE" = 1 ] && echo http://farwake:2568 || true)"
if [ -z "${WINKIT_HOST:-}" ]; then
  IP="$(curl -4fsS --max-time 10 https://api.ipify.org)"
  WINKIT_HOST="${IP//./-}.sslip.io"   # A public name that always resolves to that address.
fi
printf 'WINKIT_HOST=%s\nLOBBIES=%s\nPRIVATE_ROOMS=%s\nWORKERS=%s\nMETRICS=%s\nWINKIT_PORT=%s\nNTFY_URL=%s\nFARWAKE=%s\nFARWAKE_URL=%s\n' "$WINKIT_HOST" "${LOBBIES:-4}" "${PRIVATE_ROOMS:-2}" "${WORKERS:-$((CORES > 1 ? CORES - 1 : 1))}" "${METRICS:-0}" "${WINKIT_PORT:-2567}" "${NTFY_URL-https://ntfy.sh/winkit}" "$FARWAKE" "$FARWAKE_URL" > .env
env | grep -E "^(BUILD|SHOP|STRIPE)_" >> .env || true # Settings of building and the shop that were given now or before
chmod 600 .env # It may hold keys

# Build before pausing public rounds. The running container keeps its old image.
export WINKIT_RELEASE="$(git rev-parse HEAD)"
$DOCKER compose build winkit
# Farwake never holds Battle Royale up: whatever goes wrong with it, the rest goes on without it
if [ "$FARWAKE" = 1 ]; then $DOCKER compose build farwake || { say "Farwake did not build. Its page will say it is resting."; NO_FARWAKE=1; }; fi
farwake() {
  if [ "$FARWAKE" != 1 ]; then $DOCKER compose --profile farwake rm -sf farwake >/dev/null 2>&1 || true; return 0; fi
  [ -z "${NO_FARWAKE:-}" ] || return 0
  if $DOCKER compose --profile farwake up -d --no-build --no-deps farwake; then
    for _ in $(seq 1 30); do curl -fsS --max-time 4 "http://127.0.0.1:${WINKIT_PORT:-2567}/farwake/health" >/dev/null 2>&1 && { say "Farwake answers at /farwake/"; return 0; }; sleep 2; done
  fi
  say "Farwake did not start. Battle Royale is not affected. Look at: docker compose --profile farwake logs farwake"; return 0
}
OLD="$($DOCKER compose ps -q winkit)"
if [ -n "$OLD" ]; then
  say "Waiting for public rounds to finish"
  clear_pause() { $DOCKER exec "$OLD" rm -f /tmp/winkit-drain >/dev/null 2>&1 || true; }
  trap clear_pause EXIT
  $DOCKER exec -i "$OLD" node --input-type=module < deploy/drain.mjs
fi

wait_for_server() {
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 4 "http://127.0.0.1:${WINKIT_PORT:-2567}/health" >/dev/null 2>&1 &&
       curl -fsS --max-time 4 "http://127.0.0.1:${WINKIT_PORT:-2567}/release" | grep -Fq "$WINKIT_RELEASE"; then
      return 0
    fi
    sleep 2
  done
  say "Updated server did not become ready. Check docker compose logs winkit."
  return 1
}

OURS="$($DOCKER compose --profile tls ps -q caddy 2>/dev/null || true)"
if [ -z "$OURS" ] && ss -ltnH '( sport = :80 or sport = :443 )' | grep -q .; then
  $DOCKER compose up -d --no-build winkit
  wait_for_server
  farwake
  say "The game server is running on 127.0.0.1:${WINKIT_PORT:-2567}, but another program already uses port 80 or 443, so HTTPS was not started.
Add this to that web server instead. Caddy:

  $WINKIT_HOST {
    reverse_proxy 127.0.0.1:${WINKIT_PORT:-2567}
  }

nginx (inside a server block that already has a certificate for the name):

  location / {
    proxy_pass http://127.0.0.1:${WINKIT_PORT:-2567};
    proxy_http_version 1.1;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection \"upgrade\";
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_read_timeout 3600s;
  }"
  exit 0
fi

say "Starting the new release"
$DOCKER compose --profile tls up -d --no-build
wait_for_server
farwake
say "Waiting for https://$WINKIT_HOST"
for _ in $(seq 1 45); do
  if curl -fsS --max-time 5 "https://$WINKIT_HOST/health" >/dev/null 2>&1; then
    say "Ready. The whole game is already playable at https://$WINKIT_HOST
To connect the GitHub Pages site, set the repository variable WINKIT_SERVER to:

  https://$WINKIT_HOST

then run the Pages workflow again. With the GitHub CLI:

  gh variable set WINKIT_SERVER --body https://$WINKIT_HOST && gh workflow run pages.yml"
    exit 0
  fi
  sleep 4
done
say "The containers run, but https://$WINKIT_HOST does not answer yet. Almost always this is the cloud firewall:
in the Oracle console open Networking, your VCN, the subnet's security list, and add ingress rules for
TCP 80 and TCP 443 from 0.0.0.0/0. Then run this script again.

Certificate log:"
$DOCKER compose --profile tls logs --tail 15 caddy
exit 1
