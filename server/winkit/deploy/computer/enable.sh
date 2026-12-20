#!/bin/sh
# One-command computer-service enablement + live session proof.
# Run ON the VPS (or any docker host) from the deployed source tree:
#   cd ~/winkit-runner-src/deploy/computer && ./enable.sh
# Steps: get image (GHCR pull+retag, native build fallback) -> compose
# override up (WINKIT_COMPUTER=on) -> health/state verify -> start one
# real session via daemon API if WINKIT_TOKEN is set, else print the
# exact curl. Never prints secrets. Rollback: plain compose up (see
# docs/computer-deploy.md).
set -eu
cd "$(dirname "$0")"
RUNNER_DIR="../runner"
HOST_ROOT="${WINKIT_COMPUTER_HOST_ROOT:-$HOME/winkit-computer}"
DAEMON="${WINKIT_DAEMON_URL:-http://127.0.0.1:7777}"

echo "== image: pull GHCR, fallback native build =="
if docker pull ghcr.io/yaegerbomb42/winkit-computer:latest >/dev/null 2>&1; then
  docker tag ghcr.io/yaegerbomb42/winkit-computer:latest winkit/computer:latest
  echo "pulled ghcr.io/yaegerbomb42/winkit-computer:latest"
else
  echo "GHCR pull unavailable (not published yet or private); building natively"
  ./build.sh standard
fi
docker image inspect winkit/computer:latest >/dev/null

echo "== workspace root: $HOST_ROOT =="
mkdir -p "$HOST_ROOT"

echo "== compose up with computer override =="
cd "$RUNNER_DIR"
WINKIT_COMPUTER_HOST_ROOT="$HOST_ROOT" docker compose \
  -f docker-compose.yml -f docker-compose.computer.yml up -d --build

echo "== verify daemon health + computer state =="
i=0
until curl -fsS "$DAEMON/health" >/dev/null 2>&1 || [ "$i" -ge 30 ]; do
  i=$((i + 1)); sleep 2
done
curl -fsS "$DAEMON/health"; echo
if [ -n "${WINKIT_TOKEN:-}" ]; then
  curl -fsS -H "Authorization: Bearer $WINKIT_TOKEN" "$DAEMON/computer/state"; echo
  echo "== start one real session (proof) =="
  curl -fsS -X POST -H "Authorization: Bearer $WINKIT_TOKEN" \
    -H 'content-type: application/json' -d '{}' \
    "$DAEMON/computer/sessions"; echo
  sleep 5
  docker ps --filter name=winkit-computer --format '{{.Names}} {{.Status}}'
else
  echo "WINKIT_TOKEN not set: state/session proof needs an authenticated token."
  echo "  curl -H 'Authorization: Bearer <token>' $DAEMON/computer/state"
  echo "  curl -X POST -H 'Authorization: Bearer <token>' $DAEMON/computer/sessions"
  echo "Or open https://winkit.live, pair the daemon, use the chat computer pane."
fi
echo "enable: done (rollback = plain 'docker compose up -d --build' in $RUNNER_DIR)"
