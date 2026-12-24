#!/bin/sh
# Winkit computer session entrypoint: Xvfb -> fluxbox -> x11vnc -> noVNC.
# VNC_PASSWORD arrives via the daemon's --env-file (0600), never argv.
# Note: VNC auth is DES-based and effectively truncates passwords to 8
# chars; it is a session-local gate behind the daemon's authenticated
# proxy + loopback-only port publish, not a standalone security boundary.
set -eu

if [ -z "${VNC_PASSWORD:-}" ]; then
  echo "winkit-computer: VNC_PASSWORD is required (via --env-file)" >&2
  exit 1
fi

mkdir -p "$HOME/.vnc" "$HOME/workspace" "$HOME/.fluxbox" "$HOME/.config" "$HOME/.cache"
# Durable browser profile/downloads inside the workspace mount (survives
# container recreation); daemon also pre-creates these host-side.
PROFILE_DIR="${WINKIT_BROWSER_PROFILE:-$HOME/workspace/.winkit-computer/browser-profile}"
mkdir -p "$PROFILE_DIR" "$HOME/workspace/.winkit-computer/downloads"
ln -sfn "$HOME/workspace/.winkit-computer/downloads" "$HOME/Downloads" 2>/dev/null || true
# vncpasswd -f reads the password from stdin; the stored file is DES-obfuscated.
printf '%s' "$VNC_PASSWORD" | vncpasswd -f > "$HOME/.vnc/passwd"
chmod 600 "$HOME/.vnc/passwd"
unset VNC_PASSWORD

Xvfb :99 -screen 0 "${WINKIT_RESOLUTION:-1280x800x24}" -nolisten tcp &
XVFB_PID=$!

# Wait for the X server socket before starting clients.
i=0
while [ ! -S /tmp/.X11-unix/X99 ] && [ "$i" -lt 50 ]; do
  i=$((i + 1)); sleep 0.2
done
[ -S /tmp/.X11-unix/X99 ] || { echo "winkit-computer: Xvfb did not start" >&2; exit 1; }

# fluxbox needs writable ~/.fluxbox (tmpfs in spec); log failures, never swallow.
DISPLAY=:99 fluxbox >>/tmp/fluxbox.log 2>&1 &
FLUXBOX_PID=$!
# Wallpaper/root color so "on" shows a desktop, not black Xvfb.
DISPLAY=:99 xsetroot -solid "#1a1d23" 2>>/tmp/fluxbox.log || echo "winkit-computer: xsetroot failed" >&2
xterm -geometry 100x30+10+10 >>/tmp/xterm.log 2>&1 &

# -localhost: raw VNC reachable only inside the container; websockify is
# the single bridge to the published (loopback-only) noVNC port.
x11vnc -display :99 -rfbauth "$HOME/.vnc/passwd" -localhost -forever -shared \
  -noxdamage -wait 20 >>/tmp/x11vnc.log 2>&1 &
VNC_PID=$!

websockify --web=/usr/share/novnc 6080 localhost:5900 >>/tmp/websockify.log 2>&1 &
WS_PID=$!

# Autostart the signed-in browser (persistent profile) so the agent's
# browser-local MCP can drive it over CDP immediately; not a core process
# (agent/user may close and reopen it without killing the desktop).
DISPLAY=:99 chromium about:blank >>/tmp/chromium.log 2>&1 &

trap 'kill $WS_PID $VNC_PID $FLUXBOX_PID $XVFB_PID 2>/dev/null || true' TERM INT
# Exit (non-zero) if any core process dies so the session manager sees a
# failed container instead of a zombie desktop.
while kill -0 "$XVFB_PID" 2>/dev/null && kill -0 "$VNC_PID" 2>/dev/null && kill -0 "$WS_PID" 2>/dev/null && kill -0 "$FLUXBOX_PID" 2>/dev/null; do
  sleep 2
done
echo "winkit-computer: a core process exited" >&2
for f in /tmp/fluxbox.log /tmp/x11vnc.log /tmp/websockify.log; do echo "--- $f"; tail -20 "$f" 2>/dev/null || true; done >&2
kill "$WS_PID" "$VNC_PID" "$FLUXBOX_PID" "$XVFB_PID" 2>/dev/null || true
exit 1
