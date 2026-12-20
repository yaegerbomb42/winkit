#!/usr/bin/env bash
# Deploy Winkit runner to Oracle VPS from Muse's VM.
# Requires Muse's pubkey in ubuntu@147.224.158.118:~/.ssh/authorized_keys
# (see ~/workspace/your_files/winkit-vps-deploy-command.md).
# SSH goes through the egress CONNECT proxy — direct SSH is reset by DPI.
set -euo pipefail
ssh -F /home/hatch/.ssh/config winkit-vps 'bash -s' <<'REMOTE'
set -euo pipefail
SRC_DIR="$HOME/winkit-runner-src"
if [ -d "$SRC_DIR/.git" ]; then
  git -C "$SRC_DIR" fetch origin winkit-source
  git -C "$SRC_DIR" checkout -B winkit-source origin/winkit-source
else
  git clone --branch winkit-source --depth 1 https://github.com/yaegerbomb42/yaegerbomb42.github.io.git "$SRC_DIR"
fi
cd "$SRC_DIR/deploy/runner"
[ -f .env ] || cp .env.example .env
docker compose up -d --build
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:7777/health && { echo; echo "deployed $(git -C "$SRC_DIR" rev-parse --short HEAD)"; exit 0; }
  sleep 2
done
docker compose logs --tail 50 >&2
exit 1
REMOTE
