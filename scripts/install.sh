#!/usr/bin/env sh
# One-command Winkit install (macOS / Linux).
#
#   curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh | bash
#   ./scripts/install.sh --dry-run
#
# From a checkout this runs the local installer. When piped, it downloads the
# installer AND the modules it imports (lib/install-config.mjs,
# local-service.mjs) into a temp scripts/ layout and runs that; the installer
# then clones Winkit (branch winkit-source) into ~/.winkit/app. No sudo.
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "Winkit needs Node.js 22 or newer: https://nodejs.org" >&2
  exit 1
fi

# Local checkout only when invoked as a real file next to install.mjs.
# Piped via stdin, $0 is the shell name and there is no local installer.
case "$0" in
  */install.sh|install.sh)
    here=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)
    if [ -f "$here/install.mjs" ] && [ -f "$here/lib/install-config.mjs" ] && [ -f "$here/local-service.mjs" ]; then
      exec node "$here/install.mjs" "$@"
    fi
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required for the one-command install (or clone the repo and run scripts/install.sh)" >&2
  exit 1
fi

base="${WINKIT_INSTALL_BASE_URL:-https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
mkdir -p "$tmp/scripts/lib"
curl -fsSL "$base/install.mjs" -o "$tmp/scripts/install.mjs"
curl -fsSL "$base/lib/install-config.mjs" -o "$tmp/scripts/lib/install-config.mjs"
curl -fsSL "$base/local-service.mjs" -o "$tmp/scripts/local-service.mjs"
set +e
node "$tmp/scripts/install.mjs" "$@"
status=$?
set -e
rm -rf "$tmp"
trap - EXIT INT TERM
exit "$status"
