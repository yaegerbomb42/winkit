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
import shutil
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
# SceneV1 perception (Astra Worker 03): OCR is a bounded, optional fallback.
OCR_TIMEOUT_S = 1.5
OCR_CACHE_MAX = 32
OCR_MIN_CONFIDENCE = 40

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
        try:
            for c in codes:
                self.key(c, True)
        finally:
            for c in reversed(codes):
                try:
                    self.key(c, False)
                except Exception:
                    pass

    def release_all(self):
        # Best-effort cleanup: no held button/key may survive an interrupted gesture.
        for b in (1, 2, 3):
            try:
                self.button(b, False)
            except Exception:
                pass
        for name in ("Shift_L", "Control_L", "Alt_L", "Super_L"):
            try:
                code = self.keycode(name)
                if code:
                    self.key(code, False)
            except Exception:
                pass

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

    def release_all(self):
        for b in (1, 2, 3):
            try:
                self.button(b, False)
            except Exception:
                pass
        try:
            self._x("keyup", "Shift_L", "Control_L", "Alt_L", "Super_L")
        except Exception:
            pass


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


def ax_scene_walk(screen_size):
    """Enriched AT-SPI2 walk for SceneV1: interactive nodes with enabled/focused/sensitive
    state plus the foreground window. Returns (status, elements, foreground) where status is
    ok|unavailable|timeout. Bounds are desktop pixels; normalization happens in scene.cjs."""
    try:
        import pyatspi
    except Exception:
        return "unavailable", [], None
    deadline = time.monotonic() + SOM_DEADLINE_S
    nodes = []
    foreground = None
    timed_out = False
    interactive = {
        "push button", "toggle button", "check box", "radio button", "menu item", "menu", "link", "entry",
        "text", "combo box", "page tab", "list item", "tree item", "slider", "spin button", "password text",
        "dialog", "alert", "heading",
    }

    def visit(acc, depth, window_id, app_name):
        nonlocal foreground, timed_out
        if len(nodes) >= SOM_MAX_NODES or depth > SOM_MAX_DEPTH:
            return
        if time.monotonic() > deadline:
            timed_out = True
            return
        try:
            role = acc.getRoleName()
            states = acc.getState()
            if role in ("frame", "window", "dialog", "alert") and states.contains(pyatspi.STATE_ACTIVE):
                modal = bool(states.contains(pyatspi.STATE_MODAL)) or role in ("dialog", "alert")
                foreground = {
                    "app": (app_name or "")[:80],
                    "title": (acc.name or "")[:160],
                    "windowId": window_id or "",
                    "modal": modal,
                }
                if role in ("dialog", "alert"):
                    ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                    if ext.width > 0 and ext.height > 0:
                        nodes.append({
                            "role": "dialog", "label": (acc.name or "")[:120],
                            "x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height,
                            "enabled": True, "focused": False, "sensitive": False,
                            "windowId": window_id,
                        })
            if role in interactive and role not in ("dialog", "alert"):
                ext = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                if ext.width > 0 and ext.height > 0 and ext.x < screen_size[0] and ext.y < screen_size[1]:
                    if states.contains(pyatspi.STATE_SHOWING):
                        sensitive = role == "password text"
                        nodes.append({
                            "role": role,
                            # Never serialize a password field's contents or value-like name.
                            "label": "[sensitive]" if sensitive else (acc.name or "")[:120],
                            "x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height,
                            "enabled": bool(states.contains(pyatspi.STATE_ENABLED)),
                            "focused": bool(states.contains(pyatspi.STATE_FOCUSED)),
                            "sensitive": sensitive,
                            "windowId": window_id,
                        })
            for i in range(acc.childCount):
                if len(nodes) >= SOM_MAX_NODES:
                    return
                if time.monotonic() > deadline:
                    timed_out = True
                    return
                child = acc.getChildAtIndex(i)
                if child is not None:
                    visit(child, depth + 1, window_id, app_name)
        except Exception:
            return

    try:
        desktop = pyatspi.Registry.getDesktop(0)
        for i in range(desktop.childCount):
            app = desktop.getChildAtIndex(i)
            if app is None:
                continue
            app_name = ""
            try:
                app_name = app.name or ""
            except Exception:
                pass
            for j in range(app.childCount):
                if time.monotonic() > deadline:
                    timed_out = True
                    break
                win = app.getChildAtIndex(j)
                if win is not None:
                    visit(win, 0, "ax-%d-%d" % (i, j), app_name)
    except Exception:
        return ("timeout" if timed_out else "unavailable"), nodes, foreground
    return ("timeout" if timed_out else "ok"), nodes, foreground


class OcrCache:
    """Bounded LRU keyed by frame identity + ROI + language + geometry."""

    def __init__(self, max_entries=OCR_CACHE_MAX):
        self.max_entries = max_entries
        self._map = {}

    def key(self, frame_id, roi, language, geometry):
        roi_part = "full" if not roi else ",".join(str(int(roi[k])) for k in ("x", "y", "w", "h"))
        return "|".join([frame_id or "", roi_part, language or "eng", geometry or ""])

    def get(self, k):
        if k not in self._map:
            return None
        value = self._map.pop(k)
        self._map[k] = value
        return value

    def set(self, k, value):
        self._map.pop(k, None)
        self._map[k] = value
        while len(self._map) > self.max_entries:
            self._map.pop(next(iter(self._map)))

    def __len__(self):
        return len(self._map)


def parse_tesseract_tsv(tsv, offset=(0, 0)):
    """Group tesseract TSV words into line elements (desktop-pixel bounds)."""
    lines = {}
    rows = tsv.splitlines()
    if not rows:
        return []
    header = rows[0].split("\t")
    try:
        idx = {name: header.index(name) for name in
               ("block_num", "par_num", "line_num", "left", "top", "width", "height", "conf", "text")}
    except ValueError:
        return []
    for row in rows[1:]:
        cols = row.split("\t")
        if len(cols) <= max(idx.values()):
            continue
        text = cols[idx["text"]].strip()
        try:
            conf = float(cols[idx["conf"]])
            left, top = int(cols[idx["left"]]), int(cols[idx["top"]])
            width, height = int(cols[idx["width"]]), int(cols[idx["height"]])
        except ValueError:
            continue
        if not text or conf < OCR_MIN_CONFIDENCE or width <= 0 or height <= 0:
            continue
        key = (cols[idx["block_num"]], cols[idx["par_num"]], cols[idx["line_num"]])
        line = lines.setdefault(key, {"words": [], "x": left, "y": top, "x1": left + width,
                                      "y1": top + height, "conf": []})
        line["words"].append(text)
        line["x"] = min(line["x"], left)
        line["y"] = min(line["y"], top)
        line["x1"] = max(line["x1"], left + width)
        line["y1"] = max(line["y1"], top + height)
        line["conf"].append(conf)
    elements = []
    for line in lines.values():
        elements.append({
            "role": "text",
            "label": " ".join(line["words"])[:120],
            "x": line["x"] + offset[0], "y": line["y"] + offset[1],
            "w": line["x1"] - line["x"], "h": line["y1"] - line["y"],
            "confidence": round(sum(line["conf"]) / len(line["conf"]) / 100.0, 2),
            "enabled": None, "focused": False, "sensitive": False,
        })
    return elements[:SOM_MAX_NODES]


def run_ocr(img, roi_px=None, language="eng", runner=None, which=None):
    """Local Tesseract OCR. Returns (status, elements); never raises.
    runner/which are injectable for tests. One call is bounded by OCR_TIMEOUT_S."""
    which = which or shutil.which
    if not which("tesseract"):
        return "unavailable", []
    work = img.crop(roi_px) if roi_px else img
    offset = (roi_px[0], roi_px[1]) if roi_px else (0, 0)
    buf = io.BytesIO()
    try:
        work.save(buf, format="PNG")
    except Exception:
        return "unavailable", []
    cmd = ["tesseract", "stdin", "stdout", "-l", language or "eng", "--psm", "11", "tsv"]
    try:
        if runner is not None:
            out = runner(cmd, buf.getvalue(), OCR_TIMEOUT_S)
        else:
            proc = subprocess.run(cmd, input=buf.getvalue(), capture_output=True, timeout=OCR_TIMEOUT_S)
            if proc.returncode != 0:
                return "unavailable", []
            out = proc.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        return "timeout", []
    except Exception:
        return "unavailable", []
    return "ok", parse_tesseract_tsv(out, offset)


class Controller:
    def __init__(self):
        self.capture = Capture()
        self._input = None
        self.lock = threading.Lock()
        self.som = []
        self.ocr_cache = OcrCache()
        self._epoch_n = 0
        self._epoch_size = None
        self._epoch_hitl = False

    def desktop_epoch(self, size, hitl):
        """Epoch changes on display resize and on takeover/resume transitions,
        invalidating scene refs issued against the previous desktop state."""
        if self._epoch_size != size or self._epoch_hitl != hitl:
            self._epoch_n += 1
            self._epoch_size = size
            self._epoch_hitl = hitl
        return "epoch-%d" % self._epoch_n

    def scene_sources(self, img, p, roi_px=None):
        """Collect AX + OCR evidence for SceneV1. DOM is added by computer-mcp.
        No automated observation while a human owns the desktop."""
        if hitl_locked():
            return {"blocked": "human_control", "ax": {"status": "unavailable", "elements": []},
                    "ocr": {"status": "unavailable", "elements": []}, "foreground": None}
        ax_status, ax_elements, foreground = ax_scene_walk(img.size)
        labeled = [e for e in ax_elements if e.get("label") and e["label"] != "[sensitive]"]
        want_ocr = p.get("ocr") is True or (p.get("ocr") is not False and len(labeled) < 3)
        ocr_status, ocr_elements = "unavailable", []
        if want_ocr:
            language = str(p.get("language") or "eng")[:16]
            roi_norm = p.get("roi") if isinstance(p.get("roi"), dict) else None
            cache_key = self.ocr_cache.key(
                dhash(img), roi_norm, language, "%dx%d" % img.size)
            cached = self.ocr_cache.get(cache_key)
            if cached is not None:
                ocr_status, ocr_elements = cached
            else:
                ocr_status, ocr_elements = run_ocr(img, roi_px, language)
                if ocr_status == "ok":
                    self.ocr_cache.set(cache_key, (ocr_status, ocr_elements))
        return {
            "ax": {"status": ax_status, "elements": ax_elements},
            "ocr": {"status": ocr_status, "elements": ocr_elements},
            "foreground": foreground,
        }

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
        if p.get("scene"):
            # SceneV1 evidence (additive): AX/OCR/foreground from here, DOM merged
            # by computer-mcp via scene.cjs. Epoch invalidates stale scene refs.
            result["desktopEpoch"] = self.desktop_epoch(img.size, hitl_locked())
            result["scene_sources"] = self.scene_sources(img, p, roi)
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
            try:
                steps = 8
                for i in range(1, steps + 1):
                    if hitl_locked():
                        raise ControlError("human took over mid-drag", "human_control")
                    drv.move(pt[0] + (to[0] - pt[0]) * i / steps, pt[1] + (to[1] - pt[1]) * i / steps)
                    time.sleep(0.01)
            finally:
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
            outcomes = []
            interrupted = None
            for idx, a in enumerate(actions):
                kind = a.get("action") or a.get("type")
                if hitl_locked() and kind in INPUT_ACTIONS:
                    interrupted = "human_control"
                    outcomes.append({"index": idx, "action": kind, "executed": False, "code": "HUMAN_CONTROL"})
                    for rest in actions[idx + 1:]:
                        outcomes.append({"index": len(outcomes), "action": rest.get("action") or rest.get("type"),
                                         "executed": False, "code": "HUMAN_CONTROL"})
                    break
                try:
                    points.append(self.do_action(a, size))
                    done.append(kind)
                    outcomes.append({"index": idx, "action": kind, "executed": True})
                except ControlError as e:
                    outcomes.append({"index": idx, "action": kind, "executed": False, "code": e.code})
                    if e.code == "human_control":
                        interrupted = "human_control"
                        for rest in actions[idx + 1:]:
                            outcomes.append({"index": len(outcomes), "action": rest.get("action") or rest.get("type"),
                                             "executed": False, "code": "HUMAN_CONTROL"})
                        break
                    raise
                finally:
                    if interrupted and self._input is not None:
                        try:
                            self._input.release_all()
                        except Exception:
                            pass
            after, polls, capped = self.settle(before) if wants_input else (self.capture.grab(), 0, False)
            full = frame_diff_pct(before, after)
            roi = roi_around(after, points)
            roi_pct = frame_diff_pct(before, after, roi) if roi else full
            result = {
                "executed": done,
                "outcomes": outcomes,
                "interrupted": interrupted,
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
