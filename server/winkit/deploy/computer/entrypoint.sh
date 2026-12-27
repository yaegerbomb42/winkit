#!/bin/bash
# Winkit computer entrypoint: Xvfb -> XFCE -> x11vnc/noVNC -> desk controller.
# VNC_PASSWORD arrives via the daemon's --env-file (0600), never argv. VNC auth
# truncates to 8 chars: it is a session-local gate behind the daemon's
# authenticated proxy and loopback-only publish, not a boundary of its own.
set -u

if [[ -z "${VNC_PASSWORD:-}" ]]; then
  echo "winkit-computer: VNC_PASSWORD is required (via --env-file)" >&2
  exit 1
fi

STATE="${WINKIT_COMPUTER_HOME:-$HOME/workspace/.winkit-computer}"
PROFILE_DIR="${WINKIT_BROWSER_PROFILE:-$STATE/browser-profile}"
# Everything worth keeping lives in the workspace mount; HOME itself is read-only.
export XDG_RUNTIME_DIR=/tmp/runtime XDG_DATA_HOME="$STATE/data" XDG_STATE_HOME="$STATE/state" ICEAUTHORITY=/tmp/.ICEauthority
mkdir -p "$PROFILE_DIR" "$STATE/downloads" "$STATE/run" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$CLAUDE_CONFIG_DIR" "$HOME/.vnc" "$XDG_RUNTIME_DIR"
chmod 700 "$STATE/run" "$XDG_RUNTIME_DIR" "$CLAUDE_CONFIG_DIR"

printf '%s' "$VNC_PASSWORD" | vncpasswd -f > "$HOME/.vnc/passwd"
chmod 600 "$HOME/.vnc/passwd"
unset VNC_PASSWORD

# -noreset: by default Xvfb restarts itself whenever its last client leaves, and
# whatever connects during that moment is refused. On a busy machine that was the
# window manager, which took the whole desktop down with it.
Xvfb :99 -screen 0 "${WINKIT_RESOLUTION:-1280x800x24}" -nolisten tcp -noreset >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!
for _ in $(seq 50); do [[ -S /tmp/.X11-unix/X99 ]] && break; sleep 0.2; done
[[ -S /tmp/.X11-unix/X99 ]] || { echo "winkit-computer: Xvfb did not start" >&2; tail -5 /tmp/xvfb.log >&2; exit 1; }
# Root color so "on" shows a desktop, not a black frame, while XFCE starts.
xsetroot -solid "#0b0b0c" || true

# One session bus for the desktop, its accessibility tree and the controller.
eval "$(dbus-launch --sh-syntax 2>/dev/null)"
gsettings set org.gnome.desktop.interface toolkit-accessibility true 2>/dev/null || true
/usr/libexec/at-spi-bus-launcher --launch-immediately >/tmp/atspi.log 2>&1 &

mkdir -p "$HOME/.config/xfce4/xfconf/xfce-perchannel-xml"
cat > "$HOME/.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml" <<'X'
<?xml version="1.0"?><channel name="xfwm4" version="1.0"><property name="general" type="empty"><property name="use_compositing" type="bool" value="false"/><property name="workspace_count" type="int" value="1"/></property></channel>
X
xfwm4 >/tmp/xfwm4.log 2>&1 &
WM_PID=$!
xfce4-panel --disable-wm-check >/tmp/panel.log 2>&1 &

x11vnc -display :99 -rfbauth "$HOME/.vnc/passwd" -localhost -forever -shared -noxdamage -wait 20 >>/tmp/x11vnc.log 2>&1 &
VNC_PID=$!
websockify --web=/usr/share/novnc 6080 localhost:5900 >>/tmp/websockify.log 2>&1 &
WS_PID=$!

# Doors into this desktop. The unix sockets sit in the workspace mount, so the
# Winkit daemon reaches the screen even when it runs in a container of its own;
# published ports only ever land on the host's loopback. 9222 relays to
# Chromium's loopback-only debugging port.
python3 - "$STATE/run/screen.sock" >/tmp/relay.log 2>&1 <<'P' &
import os, socket, sys, threading
def pipe(a, b):
    try:
        while (d := a.recv(65536)):
            b.sendall(d)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try: s.shutdown(socket.SHUT_RDWR)
            except OSError: pass
def serve(srv, port):
    while True:
        c, _ = srv.accept()
        try:
            u = socket.create_connection(("127.0.0.1", port), timeout=5)
            u.settimeout(None)
        except OSError:
            c.close(); continue
        for a, b in ((c, u), (u, c)):
            threading.Thread(target=pipe, args=(a, b), daemon=True).start()
try: os.unlink(sys.argv[1])
except FileNotFoundError: pass
screen = socket.socket(socket.AF_UNIX)
screen.bind(sys.argv[1])
os.chmod(sys.argv[1], 0o600)
screen.listen(32)
threading.Thread(target=serve, args=(screen, 6080), daemon=True).start()
serve(socket.create_server(("0.0.0.0", 9222), backlog=32), 9223)
P

node /opt/winkit/seed-claude.cjs || echo "winkit-computer: could not register the desktop tools with Claude Code" >&2

# The controller is restarted if it dies; the desktop stays up either way.
(while :; do desk serve >>/tmp/desk.log 2>&1; sleep 1; done) &

# Signed-in browser on its persistent profile. A container that was killed
# leaves a profile lock behind, and Chromium then refuses to start: this
# container is the only user of the profile, so clearing it is safe.
rm -f "$PROFILE_DIR/SingletonLock" "$PROFILE_DIR/SingletonCookie" "$PROFILE_DIR/SingletonSocket"
chromium --start-maximized about:blank >>/tmp/chromium.log 2>&1 &

trap 'kill $WS_PID $VNC_PID $WM_PID $XVFB_PID 2>/dev/null; exit 0' TERM INT
# Exit non-zero if a core process dies, so the session manager sees a failed
# container instead of a zombie desktop.
while kill -0 "$XVFB_PID" 2>/dev/null && kill -0 "$VNC_PID" 2>/dev/null && kill -0 "$WS_PID" 2>/dev/null && kill -0 "$WM_PID" 2>/dev/null; do
  sleep 2 & wait $!
done
echo "winkit-computer: a core process exited" >&2
for f in /tmp/xfwm4.log /tmp/x11vnc.log /tmp/websockify.log; do echo "--- $f"; tail -20 "$f" 2>/dev/null; done >&2
exit 1
