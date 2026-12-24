#!/usr/bin/env bash
# Winkit installer entrypoint for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --helper
#     ^ P0 helper: hardware detect + Ollama model + VM + auto-pair (scripts/helper.mjs)
#   ./scripts/install.sh --check          # report the environment, change nothing
#   ./scripts/install.sh --dry-run        # plan the install, change nothing
#   ./scripts/install.sh --help
#
# From a checkout this forwards to scripts/install.mjs. When piped, it downloads
# the installer and the modules it imports into a temporary directory first.
# Everything is installed under ~/.winkit (override with --prefix or
# WINKIT_PREFIX); this script never needs elevated privileges and never runs
# destructive commands.
set -euo pipefail

MIN_NODE_MAJOR=22
RECOMMENDED_NODE_MAJOR=22
DEFAULT_INSTALL_BASE_URL="https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts"
NODE_DOWNLOAD_URL="https://nodejs.org"

usage() {
  cat <<'EOF'
Winkit install (macOS / Linux)

Usage:
  ./scripts/install.sh [options]      # from a checkout
  curl -fsSL <install.sh url> | bash  # one-command install

Platform options:
  --check          Detect OS/arch, Node, Docker/Colima/OrbStack/Podman and print
                   next steps. Reads only; downloads and installs nothing.
  --dry-run        Print the install plan without changing anything.
  -h, --help       Show this help.

Helper options:
  --helper         Full first-run setup: detect CPU/GPU/RAM/disk, recommend and
                   pull an Ollama model (installing Ollama if missing), install
                   Winkit, create/start the VM, open the web app already paired.
                   Extra helper flags pass through (--model, --no-vm, --no-open,
                   --uninstall, --purge). --check/--dry-run stay read-only.
                   Pairing opens https://winkit.live/#pair=<code>
                   (the hosted bar; the daemon + model stay on this machine).
                   Cold vs warm timing, honestly: docs/setup-timing.md.

Installer options (passed through to install.mjs):
  --prefix <dir>   Install root (default: ~/.winkit, or $WINKIT_PREFIX)
  --source <dir>   Use an existing checkout instead of cloning
  --repo <url>     Source repository
  --ref <branch>   Git ref to install
  --runner         Headless runner daemon (VPS; no VM, no Docker, no web)
  --web            Build/start the web app even with --runner
  --no-web         Do not build/start the web app
  --no-start       Prepare the install but start nothing
  --skip-deps      Do not run npm ci
  --skip-build     Do not build the web app
  --force          Reinstall dependencies and rebuild
  --ollama         Local Ollama + recommended model + sized VM (default locally)
  --no-ollama      Skip Ollama/model/VM (alias: --byo-key)
  --model <id>     Pull this Ollama model instead of the hardware-tier pick
  --vm-size <s>    VM size: auto, small, medium, large, none (alias: --no-vm)
  --uninstall      Remove install artifacts, keep your data (--purge --yes deletes it)
  --open/--no-open Open the pairing link in your browser (default: when run in a terminal)
  --purge --yes    With --uninstall: also delete all Winkit data in the prefix
  --json           Machine-readable output

WINKIT_INSTALL_BASE_URL may point the piped download at a mirror; it must be
https (http only for loopback). Winkit needs Node.js 22+ (22 LTS or newer).
Docker is optional:
only the computer-use VM needs it. On Windows use scripts/install.ps1 and WSL2.
EOF
}

have() {
  command -v "$1" >/dev/null 2>&1
}

check_environment() {
  local dry_run=$1
  local os arch arch_label os_label os_ok node_ok node_detail node_major node_version
  local npm_detail npm_ok git_detail docker_cmd docker_detail candidate colima_found orbstack_found desktop_found

  os=$(uname -s 2>/dev/null || printf 'unknown')
  arch=$(uname -m 2>/dev/null || printf 'unknown')

  case "$arch" in
    arm64|aarch64) arch_label="arm64" ;;
    x86_64|amd64) arch_label="x86_64" ;;
    *) arch_label=$arch ;;
  esac

  os_ok=1
  case "$os" in
    Darwin) os_label="macOS ($arch_label)" ;;
    Linux) os_label="Linux ($arch_label)" ;;
    *)
      os_label="$os ($arch_label)"
      os_ok=0
      ;;
  esac

  node_ok=1
  node_major=0
  node_version=""
  if have node; then
    node_version=$(node --version 2>/dev/null || true)
    node_version=${node_version#v}
    node_major=${node_version%%.*}
    case "$node_major" in
      ''|*[!0-9]*) node_major=0 ;;
    esac
  fi
  if ! have node; then
    node_ok=0
    node_detail="not found (install Node ${MIN_NODE_MAJOR}+ from ${NODE_DOWNLOAD_URL})"
  elif [ -z "$node_version" ]; then
    node_ok=0
    node_detail="node found but its version could not be read"
  elif [ "$node_major" -ge "$MIN_NODE_MAJOR" ]; then
    node_detail="v${node_version} (>= ${MIN_NODE_MAJOR})"
    if [ "$node_major" -lt "$RECOMMENDED_NODE_MAJOR" ]; then
      node_detail="${node_detail}; Node ${RECOMMENDED_NODE_MAJOR} LTS recommended"
    fi
  else
    node_ok=0
    node_detail="v${node_version} is too old (need >= ${MIN_NODE_MAJOR})"
  fi

  npm_ok=1
  if have npm; then
    npm_detail=$(npm --version 2>/dev/null || printf 'found')
  else
    # The installer runs npm ci / npm run build; without npm the install
    # cannot work, so --check must fail rather than print next steps.
    npm_ok=0
    npm_detail="not found (required: the installer runs npm ci; it usually ships with Node.js)"
  fi

  if have git; then
    git_detail="found"
  else
    git_detail="not found (the one-command install clones with git; installing from a checkout does not need it)"
  fi

  docker_cmd=""
  for candidate in docker podman; do
    if have "$candidate"; then
      docker_cmd=$candidate
      break
    fi
  done
  colima_found=0
  if have colima; then
    colima_found=1
  fi
  orbstack_found=0
  if have orb || [ -d "/Applications/OrbStack.app" ]; then
    orbstack_found=1
  fi
  desktop_found=0
  if [ -d "/Applications/Docker.app" ]; then
    desktop_found=1
  fi

  if [ -n "$docker_cmd" ]; then
    docker_detail="$docker_cmd CLI found (optional)"
  else
    docker_detail="not found (optional)"
  fi
  if [ "$colima_found" -eq 1 ]; then
    docker_detail="$docker_detail; Colima"
  fi
  if [ "$orbstack_found" -eq 1 ]; then
    docker_detail="$docker_detail; OrbStack"
  fi
  if [ "$desktop_found" -eq 1 ]; then
    docker_detail="$docker_detail; Docker Desktop"
  fi

  if [ "$dry_run" -eq 1 ]; then
    printf '\nWinkit platform check (dry run: no changes)\n\n'
  else
    printf '\nWinkit platform check\n\n'
  fi
  printf '  %-8s %s\n' "os" "$os_label"
  printf '  %-8s %s\n' "node" "$node_detail"
  printf '  %-8s %s\n' "npm" "$npm_detail"
  printf '  %-8s %s\n' "git" "$git_detail"
  printf '  %-8s %s\n' "docker" "$docker_detail"
  if have ollama; then
    printf '  %-8s %s\n' "ollama" "found (the installer reuses it and pulls the model your hardware tier recommends)"
  else
    printf '  %-8s %s\n' "ollama" "not found (the installer sets it up user-locally under ~/.winkit without admin rights; --byo-key skips it)"
  fi
  printf '\n'
  printf 'Docker is optional: only the computer-use VM needs it. Runner mode never does.\n'

  if [ "$os_ok" -eq 0 ]; then
    printf '\nThis installer supports macOS and Linux.\n'
    printf 'On Windows run scripts/install.ps1, then use WSL2 for the Linux install.\n'
    return 1
  fi
  if [ "$node_ok" -eq 0 ]; then
    printf '\nInstall Node.js %s+ from %s and re-run --check.\n' "$MIN_NODE_MAJOR" "$NODE_DOWNLOAD_URL"
    return 1
  fi
  if [ "$npm_ok" -eq 0 ]; then
    printf '\nInstall npm (it ships with Node.js %s+ from %s) and re-run --check.\n' "$MIN_NODE_MAJOR" "$NODE_DOWNLOAD_URL"
    return 1
  fi
  if [ "$node_major" -lt "$RECOMMENDED_NODE_MAJOR" ]; then
    printf '\nNode %s LTS is recommended for Winkit. Upgrade from %s if the installer asks.\n' "$RECOMMENDED_NODE_MAJOR" "$NODE_DOWNLOAD_URL"
  fi

  printf '\nNext steps\n'
  printf '  %s\n' "./scripts/install.sh --dry-run          # review the plan"
  printf '  %s\n' "./scripts/install.sh                    # install under ~/.winkit and start"
  printf '  %s\n' "~/.winkit/bin/winkit status             # health check"
  printf '  %s\n' "~/.winkit/bin/winkit doctor             # deeper diagnostics"
  if [ -z "$docker_cmd" ]; then
    printf '\nNo Docker engine found. Everything works without it; install Docker Desktop,\n'
    printf 'Colima, OrbStack or Podman only when you want the computer-use VM.\n'
  fi
  printf '\n'
  return 0
}

# Download one installer file. The protocol is pinned for the initial
# request and every redirect, so an https base can never be downgraded.
# A failed download (network down, 404, ...) is a plain, actionable
# error: say which file could not be fetched, tell the operator to
# check the connection, and stop. Without this, `set -e` would kill
# the script with curl's own terse message.
fetch_install_file() {
  local proto="$1" url="$2" out="$3"
  if ! curl -fsSL --proto "=$proto" --proto-redir "=$proto" "$url" -o "$out"; then
    printf 'install failed: could not download %s (check your connection)\n' "$url" >&2
    exit 1
  fi
}

want_helper() {
  for a in "$@"; do [ "$a" = "--helper" ] && return 0; done
  return 1
}

run_installer() {
  local here tmp base proto status

  # Local checkout only when invoked as a real file next to install.mjs.
  # Piped via stdin, $0 is the shell name and there is no local installer.
  case "$0" in
    */install.sh|install.sh)
      here=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)
      if [ -f "$here/install.mjs" ] && [ -f "$here/lib/install-config.mjs" ] && [ -f "$here/lib/helper.mjs" ] && [ -f "$here/lib/atomic-write.mjs" ] && [ -f "$here/lib/timing.mjs" ] && [ -f "$here/lib/service-unit.mjs" ] && [ -f "$here/../package.json" ] && [ -f "$here/../public/winkit.mjs" ] && [ -f "$here/../shared/hardware.mjs" ] && [ -f "$here/../shared/ollama-catalog.mjs" ] && [ -f "$here/local-service.mjs" ]; then
        for a in "$@"; do
          if [ "$a" = "--helper" ]; then
            # Strip --helper; the rest are helper.mjs flags (array-safe).
            helper_args=()
            for b in "$@"; do [ "$b" = "--helper" ] || helper_args+=("$b"); done
            exec node "$here/helper.mjs" ${helper_args[@]+"${helper_args[@]}"}
          fi
        done
        exec node "$here/install.mjs" "$@"
      fi
      ;;
  esac

  if ! have curl; then
    printf '%s\n' "curl is required for the one-command install (or clone the repo and run scripts/install.sh)" >&2
    return 1
  fi
  if ! have node; then
    printf 'install failed: node is required (Node 22 or newer) to run the downloaded installer\n' >&2
    return 1
  fi

  base=${WINKIT_INSTALL_BASE_URL:-$DEFAULT_INSTALL_BASE_URL}
  while case "$base" in */) true ;; *) false ;; esac; do base=${base%/}; done
  # Piped mode downloads code and executes it: refuse a cleartext or
  # non-http base (loopback http is allowed for a local dev mirror) and
  # any embedded credentials, before fetching anything.
  case "$base" in
    *' '*|*://*@*)
      printf '%s\n' "WINKIT_INSTALL_BASE_URL must be an https URL without credentials (got: $base)" >&2
      return 1
      ;;
    https://*) proto=https ;;
    http://127.0.0.1|http://127.0.0.1[:/]*|http://localhost|http://localhost[:/]*|'http://[::1]'|'http://[::1]'[:/]*) proto=http ;;
    *)
      printf '%s\n' "WINKIT_INSTALL_BASE_URL must be an https URL (http only for loopback; got: $base)" >&2
      return 1
      ;;
  esac
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/winkit-install.XXXXXX")
  # tmp is local to run_installer; the EXIT trap can fire after that scope
  # is gone, so expand defensively (an unset tmp must not error under -u).
  trap 'rm -rf "${tmp:-}"' EXIT INT TERM
  mkdir -p "$tmp/scripts/lib" "$tmp/shared"
  fetch_install_file "$proto" "$base/install.mjs" "$tmp/scripts/install.mjs"
  fetch_install_file "$proto" "$base/lib/install-config.mjs" "$tmp/scripts/lib/install-config.mjs"
  fetch_install_file "$proto" "$base/lib/helper.mjs" "$tmp/scripts/lib/helper.mjs"
  fetch_install_file "$proto" "$base/lib/atomic-write.mjs" "$tmp/scripts/lib/atomic-write.mjs"
  fetch_install_file "$proto" "$base/lib/timing.mjs" "$tmp/scripts/lib/timing.mjs"
  fetch_install_file "$proto" "${base%/scripts}/shared/hardware.mjs" "$tmp/shared/hardware.mjs"
  fetch_install_file "$proto" "${base%/scripts}/shared/ollama-catalog.mjs" "$tmp/shared/ollama-catalog.mjs"
  fetch_install_file "$proto" "$base/local-service.mjs" "$tmp/scripts/local-service.mjs"
  # Helper files only when --helper was requested (plain installs fetch
  # exactly what install.mjs imports, nothing more). Same layout as the
  # repo so relative imports resolve.
  if want_helper "$@"; then
    fetch_install_file "$proto" "$base/helper.mjs" "$tmp/scripts/helper.mjs"
    # helper.mjs imports lib/helper.mjs + shared/hardware.mjs (fetched above),
    # lib/service-unit.mjs, lib/runtime.mjs and shared/runtime-matrix.mjs.
    fetch_install_file "$proto" "$base/lib/service-unit.mjs" "$tmp/scripts/lib/service-unit.mjs"
    fetch_install_file "$proto" "$base/lib/runtime.mjs" "$tmp/scripts/lib/runtime.mjs"
    fetch_install_file "$proto" "${base%/scripts}/shared/runtime-matrix.mjs" "$tmp/shared/runtime-matrix.mjs"
  fi

  entry="$tmp/scripts/install.mjs"
  for a in "$@"; do
    if [ "$a" = "--helper" ]; then
      entry="$tmp/scripts/helper.mjs"
      helper_args=()
      for b in "$@"; do [ "$b" = "--helper" ] || helper_args+=("$b"); done
      set -- ${helper_args[@]+"${helper_args[@]}"}
      break
    fi
  done
  if node "$entry" "$@"; then
    status=0
  else
    status=$?
  fi
  rm -rf "$tmp"
  trap - EXIT INT TERM
  return "$status"
}

main() {
  local arg want_check=0 want_dry_run=0 want_help=0

  for arg in "$@"; do
    case "$arg" in
      --check) want_check=1 ;;
      --dry-run) want_dry_run=1 ;;
      --help|-h) want_help=1 ;;
    esac
  done

  if [ "$want_help" -eq 1 ]; then
    usage
    return 0
  fi

  # --check is answered entirely by this script: no downloads, no installer,
  # no changes. Combining it with --dry-run is allowed and equally read-only.
  if [ "$want_check" -eq 1 ]; then
    if check_environment "$want_dry_run"; then
      return 0
    fi
    return 1
  fi

  run_installer "$@"
}

main "$@"
