#!/usr/bin/env python3
"""Winkit persistent VM control daemon (docs/notes/04).

Listens on the Unix socket /run/winkit/vm.sock and serves newline-delimited JSON requests
from the computer-mcp.cjs shim: {"id", "method", "params"} -> {"id", "result"} | {"id", "error"}.

- Capture: mss (X11 shared memory) encoded as WebP; falls back to Pillow ImageGrab, then scrot.
- Input: persistent python-xlib XTest; falls back to xdotool when python-xlib is unavailable.
- Coordinates: integer 0..1000 grid on both axes, mapped with round(n / 1000 * (size - 1)).
- Settle: 50 ms frame-diff polling until diff < 0.25% or a 450 ms cap.
- Verification: full_diff_pct and 120x80 roi_diff_pct, VERIFY_WARN on zero delta.
- SoM: AT-SPI2 walk with a 200 ms deadline, depth <= 12, <= 120 nodes, numbered overlay.
- HITL: refuses input while /run/winkit/hitl.lock exists.
"""
import base64
import io
import json
import os
import socket
import socketserver
import subprocess
import sys
import threading
import time

SOCKET_PATH = os.environ.get("WINKIT_VM_SOCK", "/run/winkit/vm.sock")
HITL_LOCK = os.environ.get("WINKIT_HITL_LOCK", "/run/winkit/hitl.lock")
DISPLAY = os.environ.get("DISPLAY", ":1")
SETTLE_INTERVAL_S = 0.05
SETTLE_CAP_S = 0.45
SETTLE_DIFF_PCT = 0.25
MAX_BATCH = 8
SOM_DEADLINE_S = 0.2
SOM_MAX_DEPTH = 12
SOM_MAX_NODES = 120
DIFF_THRESHOLD = 24

INPUT_ACTIONS = {"move", "click", "double_click", "right_click", "middle_click", "drag", "type", "paste", "key", "scroll"}
ACTIONS = INPUT_ACTIONS | {"screenshot", "wait"}

KEYMAP = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "backspace": "BackSpace",
    "tab": "Tab", "space": "space", "delete": "Delete", "del": "Delete", "up": "Up", "down": "Down",
    "left": "Left", "right": "Right", "home": "Home", "end": "End", "pageup": "Prior", "page_up": "Prior",
    "pagedown": "Next", "page_down": "Next", "ctrl": "Control_L", "control": "Control_L", "cmd": "Super_L",
    "command": "Super_L", "meta": "Super_L", "win": "Super_L", "super": "Super_L", "alt": "Alt_L",
    "option": "Alt_L", "shift": "Shift_L",
}


HITL_STALE_MS = 10 * 60 * 1000


def _pid_alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return True


def hitl_locked():
    """True while a human holds the desktop. A lock older than 10 minutes is stale once either its
    recorded owner PID is gone (same PID namespace) or the host daemon stopped refreshing its
    heartbeat (host.alive, touched every few seconds by the host daemon). Stale locks are removed."""
    if not os.path.exists(HITL_LOCK):
        return False
    try:
        with open(HITL_LOCK, "r", encoding="utf-8") as f:
            lock = json.loads(f.read() or "{}")
    except Exception:
        lock = {}
    if not isinstance(lock, dict):
        lock = {}
    ts = lock.get("ts")
    if not isinstance(ts, (int, float)):
        try:
            ts = os.path.getmtime(HITL_LOCK) * 1000.0
        except OSError:
            return False
    if time.time() * 1000.0 - ts <= HITL_STALE_MS:
        return True
    # The lock is written by the host daemon, whose PID lives in another PID namespace, so the host
    # refreshes /run/winkit/host.alive; a heartbeat older than 10 minutes means that daemon is gone.
    pid = lock.get("pid")
    if lock.get("pidNs") == "host":
        heartbeat = os.path.join(os.path.dirname(HITL_LOCK) or ".", "host.alive")
        try:
            stale = time.time() - os.path.getmtime(heartbeat) > HITL_STALE_MS / 1000.0
        except OSError:
            stale = False  # no heartbeat yet: leave recovery to the host daemon
    else:
        stale = isinstance(pid, int) and not _pid_alive(pid)
    if stale:
        try:
            os.unlink(HITL_LOCK)
        except OSError:
            pass
        return False
    return True


class ControlError(Exception):
    def __init__(self, message, code="error"):
        super().__init__(message)
        self.code = code


def normalize_to_pixel(n, size):
    """Map a 0..1000 normalized coordinate onto a 0..size-1 pixel index."""
    if size <= 1:
        return 0
    try:
        v = float(n)
    except (TypeError, ValueError):
        raise ControlError("coordinate must be a number", "bad_request")
    if v != v:
        raise ControlError("coordinate must be a number", "bad_request")
    v = max(0.0, min(1000.0, v))
    return int(round(v / 1000.0 * (size - 1)))


def _gray_small(img, w, h):
    return img.convert("L").resize((w, h))


def frame_diff_pct(a, b, roi=None):
    """Percentage (0..100) of sampled pixels whose luminance changed by more than DIFF_THRESHOLD."""
    if a is None or b is None:
        return 100.0
    if roi:
        a = a.crop(roi)
        b = b.crop(roi)
    if a.size != b.size:
        b = b.resize(a.size)
    ga = _gray_small(a, 160, 100)
    gb = _gray_small(b, 160, 100)
    pa = ga.tobytes()
    pb = gb.tobytes()
    changed = sum(1 for x, y in zip(pa, pb) if abs(x - y) > DIFF_THRESHOLD)
    return round(changed * 100.0 / max(1, len(pa)), 3)


def roi_around(img, points, radius=60):
    pts = [p for p in points if p is not None]
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    w, h = img.size
    return (max(0, min(xs) - radius), max(0, min(ys) - radius), min(w, max(xs) + radius), min(h, max(ys) + radius))


def dhash(img):
    g = _gray_small(img, 9, 8)
    px = list(g.tobytes())
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (1 if px[row * 9 + col] > px[row * 9 + col + 1] else 0)
    return "%016x" % bits


class Capture:
    def __init__(self):
        self.backend = None
        self._mss = None

    def grab(self):
        from PIL import Image
        if os.environ.get("WINKIT_FAKE_CAPTURE"):
            # Deterministic frame for tests that have no X display: a marker moves every grab so
            # settle/verification can assert real diffs without touching the desktop.
            from PIL import ImageDraw
            self.backend = "fake"
            self._fake_n = getattr(self, "_fake_n", 0) + 1
            img = Image.new("RGB", (320, 200), (10, 12, 16))
            x = 20 + (self._fake_n * 7) % 280
            ImageDraw.Draw(img).rectangle([x, 80, x + 12, 92], fill=(90, 220, 190))
            return img
        if self.backend in (None, "mss"):
            try:
                import mss
                if self._mss is None:
                    self._mss = mss.mss()
                mon = self._mss.monitors[1] if len(self._mss.monitors) > 1 else self._mss.monitors[0]
                raw = self._mss.grab(mon)
                self.backend = "mss"
                return Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
            except Exception:
                self.backend = "pil"
        if self.backend == "pil":
            try:
                from PIL import ImageGrab
                img = ImageGrab.grab(xdisplay=DISPLAY)
                return img.convert("RGB")
            except Exception:
                self.backend = "scrot"
        path = "/tmp/winkit-shot.png"
        subprocess.run(["scrot", "-o", path], env=dict(os.environ, DISPLAY=DISPLAY), timeout=10, check=True)
        return Image.open(path).convert("RGB")

    @staticmethod
    def encode(img, quality=72, roi=None):
        if roi:
            img = img.crop(roi)
        buf = io.BytesIO()
        try:
            img.save(buf, format="WEBP", quality=int(quality))
            return base64.b64encode(buf.getvalue()).decode("ascii"), "image/webp"
        except Exception:
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            return base64.b64encode(buf.getvalue()).decode("ascii"), "image/png"


class XTestInput:
    name = "xtest"

    def __init__(self):
        from Xlib import X, display
        from Xlib.ext import xtest
        self.X = X
        self.xtest = xtest
        self.d = display.Display(DISPLAY)

    def sync(self):
        self.d.sync()

    def move(self, x, y):
        self.xtest.fake_input(self.d, self.X.MotionNotify, x=int(x), y=int(y))
        self.sync()

    def button(self, b, press):
        self.xtest.fake_input(self.d, self.X.ButtonPress if press else self.X.ButtonRelease, b)
        self.sync()

    def click(self, b, count=1):
        for i in range(count):
            self.button(b, True)
            self.button(b, False)
            if i + 1 < count:
                time.sleep(0.08)

    def keysym(self, name):
        from Xlib import XK
        ks = XK.string_to_keysym(name)
        if ks == 0 and len(name) == 1:
            ks = ord(name)
        return ks

    def keycode(self, name):
        ks = self.keysym(name)
        return self.d.keysym_to_keycode(ks) if ks else 0

    def key(self, code, press):
        self.xtest.fake_input(self.d, self.X.KeyPress if press else self.X.KeyRelease, code)
        self.sync()

    def combo(self, combo):
        parts = [p.strip() for p in str(combo).split("+") if p.strip()]
        codes = []
        for p in parts:
            mapped = KEYMAP.get(p.lower(), p)
            code = self.keycode(mapped)
            if not code and len(mapped) == 1:
                code = self.keycode(mapped.lower())
            if not code:
                raise ControlError("unknown key " + p, "bad_request")
            codes.append(code)
        for c in codes:
            self.key(c, True)
        for c in reversed(codes):
            self.key(c, False)

    def type_text(self, text):
        shift = self.keycode("Shift_L")
        for ch in str(text):
            if ch == "\n":
                self.combo("Return")
                continue
            if ch == "\t":
                self.combo("Tab")
                continue
            ks = self.keysym(ch)
            if ks == 0:
                continue
            code = self.d.keysym_to_keycode(ks)
            if not code:
                continue
            needs_shift = self.d.keycode_to_keysym(code, 0) != ks
            if needs_shift:
                self.key(shift, True)
            self.key(code, True)
            self.key(code, False)
            if needs_shift:
                self.key(shift, False)
            time.sleep(0.008)


class XdoInput:
    name = "xdotool"

    def _x(self, *args):
        subprocess.run(["xdotool", *[str(a) for a in args]], env=dict(os.environ, DISPLAY=DISPLAY), timeout=20, check=True)

    def move(self, x, y):
        self._x("mousemove", int(x), int(y))

    def button(self, b, press):
        self._x("mousedown" if press else "mouseup", b)

    def click(self, b, count=1):
        self._x("click", "--repeat", count, "--delay", 80, b)

    def combo(self, combo):
        parts = [KEYMAP.get(p.strip().lower(), p.strip()) for p in str(combo).split("+") if p.strip()]
        parts = ["ctrl" if p == "Control_L" else "super" if p == "Super_L" else "alt" if p == "Alt_L" else "shift" if p == "Shift_L" else p for p in parts]
        self._x("key", "--", "+".join(parts))

    def type_text(self, text):
        self._x("type", "--delay", 8, "--", str(text))


def make_input():
    try:
        return XTestInput()
    except Exception:
        return XdoInput()


def paste_text(driver, text):
    try:
        p = subprocess.Popen(["xclip", "-selection", "clipboard"], stdin=subprocess.PIPE, env=dict(os.environ, DISPLAY=DISPLAY))
        p.communicate(str(text).encode("utf-8"), timeout=10)
        driver.combo("ctrl+v")
    except Exception:
        driver.type_text(text)


def som_walk(screen_size):
    """AT-SPI2 tree walk bounded by deadline, depth and node count. Returns [] when unavailable."""
    try:
        import pyatspi
    except Exception:
        return []
    deadline = time.monotonic() + SOM_DEADLINE_S
    nodes = []
    interactive = {
        "push button", "toggle button", "check box", "radio button", "menu item", "menu", "link", "entry",
        "text", "combo box", "page tab", "list item", "tree item", "slider", "spin button", "password text",
    }

    def visit(acc, depth):
        if time.monotonic() > deadline or len(nodes) >= SOM_MAX_NODES or depth > SOM_MAX_DEPTH:
            return
        try:
            role = acc.getRoleName()
            if role in interactive:
                ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                if ext.width > 0 and ext.height > 0 and ext.x < screen_size[0] and ext.y < screen_size[1]:
                    states = acc.getState()
                    if states.contains(pyatspi.STATE_SHOWING):
                        nodes.append({"role": role, "name": (acc.name or "")[:80], "x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height})
            for i in range(acc.childCount):
                if time.monotonic() > deadline or len(nodes) >= SOM_MAX_NODES:
                    return
                child = acc.getChildAtIndex(i)
                if child is not None:
                    visit(child, depth + 1)
        except Exception:
            return

    try:
        desktop = pyatspi.Registry.getDesktop(0)
        for i in range(desktop.childCount):
            visit(desktop.getChildAtIndex(i), 0)
    except Exception:
        return nodes
    for idx, n in enumerate(nodes):
        n["id"] = idx + 1
        n["cx"] = n["x"] + n["w"] // 2
        n["cy"] = n["y"] + n["h"] // 2
    return nodes


def som_manifest(nodes, size):
    w, h = size
    lines = []
    for n in nodes:
        nx = int(round(n["cx"] * 1000 / max(1, w - 1)))
        ny = int(round(n["cy"] * 1000 / max(1, h - 1)))
        lines.append('[%d] %s "%s" (%d,%d)' % (n["id"], n["role"], n["name"], nx, ny))
    return "\n".join(lines)


def som_overlay(img, nodes):
    try:
        from PIL import ImageDraw
        out = img.copy()
        d = ImageDraw.Draw(out)
        for n in nodes:
            d.rectangle([n["x"], n["y"], n["x"] + n["w"], n["y"] + n["h"]], outline=(255, 64, 64), width=2)
            label = str(n["id"])
            d.rectangle([n["x"], max(0, n["y"] - 12), n["x"] + 7 * len(label) + 4, max(0, n["y"] - 12) + 12], fill=(255, 64, 64))
            d.text((n["x"] + 2, max(0, n["y"] - 12)), label, fill=(255, 255, 255))
        return out
    except Exception:
        return img


class Controller:
    def __init__(self):
        self.capture = Capture()
        self._input = None
        self.lock = threading.Lock()
        self.som = []

    @property
    def input(self):
        if self._input is None:
            self._input = make_input()
        return self._input

    def screen_size(self):
        img = self.capture.grab()
        return img.size

    def point(self, a, size, kx="x", ky="y", element_key="element_id"):
        eid = a.get(element_key)
        if eid is not None:
            for n in self.som:
                if n["id"] == int(eid):
                    return n["cx"], n["cy"]
            raise ControlError("unknown element_id %s; call computer_observe with som=true" % eid, "bad_request")
        if a.get(kx) is None or a.get(ky) is None:
            return None
        return normalize_to_pixel(a[kx], size[0]), normalize_to_pixel(a[ky], size[1])

    def observe(self, p):
        img = self.capture.grab()
        roi = None
        if isinstance(p.get("roi"), dict):
            r = p["roi"]
            x0 = normalize_to_pixel(r.get("x", 0), img.size[0])
            y0 = normalize_to_pixel(r.get("y", 0), img.size[1])
            x1 = normalize_to_pixel(r.get("x", 0) + r.get("w", 1000), img.size[0])
            y1 = normalize_to_pixel(r.get("y", 0) + r.get("h", 1000), img.size[1])
            roi = (min(x0, x1), min(y0, y1), max(x0, x1) + 1, max(y0, y1) + 1)
        result = {"width": img.size[0], "height": img.size[1], "dhash": dhash(img), "backend": {"capture": self.capture.backend}}
        if p.get("som") or p.get("include_ax_tree"):
            self.som = som_walk(img.size)
            result["som"] = som_manifest(self.som, img.size)
            result["som_count"] = len(self.som)
        if p.get("include_image", True):
            shown = som_overlay(img, self.som) if p.get("som") and self.som else img
            data, mime = Capture.encode(shown, p.get("quality", 72), roi)
            result["image"] = {"data": data, "mimeType": mime}
        result["hitl"] = hitl_locked()
        return result

    def do_action(self, a, size):
        kind = a.get("action") or a.get("type")
        if kind not in ACTIONS:
            raise ControlError("unknown action %r" % kind, "bad_request")
        if kind == "screenshot":
            return None
        if kind == "wait":
            time.sleep(max(0, min(10000, int(a.get("ms", 1000)))) / 1000.0)
            return None
        drv = self.input
        pt = self.point(a, size)
        if kind == "move":
            if pt is None:
                raise ControlError("move needs x,y or element_id", "bad_request")
            drv.move(*pt)
        elif kind in ("click", "double_click", "right_click", "middle_click"):
            if pt is not None:
                drv.move(*pt)
            btn = {"right_click": 3, "middle_click": 2}.get(kind, 1)
            drv.click(btn, 2 if kind == "double_click" else 1)
        elif kind == "drag":
            to = self.point(a, size, "to_x", "to_y", "to_element_id")
            if pt is None or to is None:
                raise ControlError("drag needs start and end points", "bad_request")
            drv.move(*pt)
            drv.button(1, True)
            # Hold the press briefly and interpolate slowly: live testing showed Chromium
            # ignores sub-100ms press-move-release drags (no text selection, zero frame diff),
            # while a held press with ~40ms motion steps selects reliably.
            time.sleep(0.15)
            dist = abs(to[0] - pt[0]) + abs(to[1] - pt[1])
            steps = max(8, min(24, int(dist / 40) + 1))
            for i in range(1, steps + 1):
                drv.move(pt[0] + (to[0] - pt[0]) * i / steps, pt[1] + (to[1] - pt[1]) * i / steps)
                time.sleep(0.04)
            time.sleep(0.12)
            drv.button(1, False)
            pt = to
        elif kind == "type":
            text = str(a.get("text", ""))
            if len(text) > 80 or any(ord(c) > 127 for c in text):
                paste_text(drv, text)
            else:
                drv.type_text(text)
        elif kind == "paste":
            paste_text(drv, a.get("text", ""))
        elif kind == "key":
            drv.combo(a.get("text") or a.get("key") or "")
        elif kind == "scroll":
            if pt is not None:
                drv.move(*pt)
            btn = {"up": 4, "down": 5, "left": 6, "right": 7}.get(a.get("direction", "down"), 5)
            drv.click(btn, max(1, min(30, int(a.get("amount", 5)))))
        return pt

    def settle(self, before):
        start = time.monotonic()
        prev = before
        polls = 0
        while True:
            time.sleep(SETTLE_INTERVAL_S)
            cur = self.capture.grab()
            polls += 1
            if frame_diff_pct(prev, cur) < SETTLE_DIFF_PCT and polls > 1:
                return cur, polls, False
            if time.monotonic() - start >= SETTLE_CAP_S:
                return cur, polls, True
            prev = cur

    def act(self, p):
        actions = p.get("actions")
        if actions is None and p.get("action"):
            actions = [p]
        if not isinstance(actions, list) or not actions:
            raise ControlError("actions must be a non-empty array", "bad_request")
        if len(actions) > MAX_BATCH:
            raise ControlError("at most %d actions per batch" % MAX_BATCH, "bad_request")
        # Validate the whole batch before touching the display: bad input is a bad_request even
        # when no X server is reachable.
        for a in actions:
            if not isinstance(a, dict):
                raise ControlError("each action must be an object", "bad_request")
            kind = a.get("action") or a.get("type")
            if kind not in ACTIONS:
                raise ControlError("unknown action %r" % kind, "bad_request")
        wants_input = any((a.get("action") or a.get("type")) in INPUT_ACTIONS for a in actions)
        if wants_input and hitl_locked():
            raise ControlError("human has taken over the desktop (hitl.lock); wait for Resume Agent", "human_control")
        with self.lock:
            before = self.capture.grab()
            size = before.size
            points = []
            done = []
            for a in actions:
                if not isinstance(a, dict):
                    raise ControlError("each action must be an object", "bad_request")
                if hitl_locked() and (a.get("action") or a.get("type")) in INPUT_ACTIONS:
                    break
                points.append(self.do_action(a, size))
                done.append(a.get("action") or a.get("type"))
            after, polls, capped = self.settle(before) if wants_input else (self.capture.grab(), 0, False)
            full = frame_diff_pct(before, after)
            roi = roi_around(after, points)
            roi_pct = frame_diff_pct(before, after, roi) if roi else full
            result = {
                "executed": done,
                "full_diff_pct": full,
                "roi_diff_pct": roi_pct,
                "settle": {"polls": polls, "capped": capped},
                "dhash": dhash(after),
                "width": size[0],
                "height": size[1],
            }
            if p.get("verify", True) and wants_input and full == 0 and roi_pct == 0:
                result["verify"] = "VERIFY_WARN"
                result["verify_message"] = "no visual change detected after actions"
            else:
                result["verify"] = "ok"
            if p.get("return_som"):
                self.som = som_walk(size)
                result["som"] = som_manifest(self.som, size)
            if p.get("include_image", True):
                shown = som_overlay(after, self.som) if p.get("return_som") and self.som else after
                data, mime = Capture.encode(shown, p.get("quality", 72))
                result["image"] = {"data": data, "mimeType": mime}
            return result

    def handle(self, req):
        method = req.get("method")
        params = req.get("params") or {}
        if method == "ping":
            return {"ok": True, "capture": self.capture.backend, "input": self._input.name if self._input else None, "hitl": hitl_locked()}
        if method == "observe":
            return self.observe(params)
        if method == "act":
            return self.act(params)
        raise ControlError("unknown method %r" % method, "bad_request")


CONTROLLER = Controller()


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        for line in self.rfile:
            line = line.strip()
            if not line:
                continue
            rid = None
            try:
                req = json.loads(line)
                rid = req.get("id")
                result = CONTROLLER.handle(req)
                resp = {"id": rid, "result": result}
            except ControlError as e:
                resp = {"id": rid, "error": {"code": e.code, "message": str(e)}}
            except Exception as e:  # keep the daemon alive on unexpected failures
                resp = {"id": rid, "error": {"code": "internal", "message": str(e)}}
            self.wfile.write((json.dumps(resp) + "\n").encode("utf-8"))
            self.wfile.flush()


class ThreadedUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def main():
    directory = os.path.dirname(SOCKET_PATH)
    if directory:
        os.makedirs(directory, exist_ok=True)
    try:
        os.unlink(SOCKET_PATH)
    except FileNotFoundError:
        pass
    server = ThreadedUnixServer(SOCKET_PATH, Handler)
    # /run/winkit is a host bind mount; chmod on a socket over virtiofs can return EINVAL.
    # The socket is already 0600 from the umask-restricted directory, so never die here.
    try:
        os.chmod(SOCKET_PATH, 0o600)
    except OSError:
        pass
    sys.stderr.write("winkit_daemon listening on %s\n" % SOCKET_PATH)
    sys.stderr.flush()
    server.serve_forever()


if __name__ == "__main__":
    main()
