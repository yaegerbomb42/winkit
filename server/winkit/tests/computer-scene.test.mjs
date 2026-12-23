import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "./helpers.mjs";
import {
  buildScene, renderSceneText, validateScene, mergeElements, domCandidates,
  calibrateDom, needsOcr, createOcrCache, estimateTokens, MAX_SCENE_BYTES,
} from "../shared/computer-scene.mjs";

const DISPLAY = { width: 1280, height: 800 };
const FG = { app: "Chromium", title: "Invoice editor", windowId: "ax-0-0", modal: false };

function scene(sources, extra = {}) {
  return buildScene({
    display: DISPLAY, foreground: FG, sources,
    sourceStatus: { ax: "ok", dom: "ok", ocr: "unavailable" },
    frame: { dhash: "0123456789abcdef" }, desktopEpoch: "epoch-1", ...extra,
  });
}

test("scene: AX-only fixture builds a valid bounded SceneV1", () => {
  const s = scene({ ax: [
    { role: "push button", label: "Save", x: 1024, y: 36, w: 96, h: 32, enabled: true, windowId: "ax-0-0" },
    { role: "entry", label: "Filename", x: 320, y: 200, w: 400, h: 36, enabled: true, focused: true, windowId: "ax-0-0" },
  ] });
  assert.equal(validateScene(s).ok, true, validateScene(s).errors.join(","));
  assert.equal(s.display.coordinateSpace, "normalized-1000");
  const save = s.elements.find((e) => e.label === "Save");
  assert.equal(save.role, "button");
  assert.deepEqual(save.bounds, [800, 45, 75, 40]);
  assert.deepEqual(save.actions, ["activate", "focus"]);
  assert.equal(s.focus, s.elements.find((e) => e.label === "Filename").ref);
  assert.match(renderSceneText(s), /Scene s\S+ · Chromium · Invoice editor/);
});

test("scene: DOM-only calibrated geometry lands on the desktop", () => {
  const viewport = { innerWidth: 1200, innerHeight: 700, outerWidth: 1216, outerHeight: 780, screenX: 32, screenY: 10, devicePixelRatio: 1 };
  assert.ok(calibrateDom(viewport, DISPLAY));
  const dom = domCandidates(
    [{ tag: "button", label: "Pay", rect: { x: 600, y: 350, w: 120, h: 40 }, enabled: true }],
    viewport, DISPLAY, "ax-0-0");
  const s = scene({ dom });
  const pay = s.elements.find((e) => e.label === "Pay");
  // origin = (32+8, 10+(80-8)) = (40,82); rect -> (640,432)px -> normalized (500,540)
  assert.deepEqual(pay.bounds.slice(0, 2), [500, 540]);
  assert.equal(pay.domOnly, undefined);
});

test("scene: uncalibrated DOM is marked domOnly and never merges", () => {
  const viewport = { innerWidth: 1200, innerHeight: 700, outerWidth: 900, outerHeight: 780, screenX: 0, screenY: 0, devicePixelRatio: 1 };
  assert.equal(calibrateDom(viewport, DISPLAY), null);
  const dom = domCandidates(
    [{ tag: "button", label: "Save", rect: { x: 600, y: 350, w: 120, h: 40 }, enabled: true }],
    viewport, DISPLAY, "ax-0-0");
  const s = scene({ dom, ax: [
    { role: "push button", label: "Save", x: 640, y: 400, w: 120, h: 40, enabled: true, windowId: "ax-0-0" },
  ] });
  assert.equal(s.elements.filter((e) => e.label === "Save").length, 2);
  assert.ok(s.elements.some((e) => e.domOnly === true));
});

test("scene: OCR-only text is evidence, not a clickable control", () => {
  const s = scene({ ocr: [
    { role: "text", label: "Total due $42.00", x: 100, y: 100, w: 200, h: 24, confidence: 0.8 },
  ] }, { sourceStatus: { ax: "unavailable", dom: "unavailable", ocr: "ok" } });
  const el = s.elements[0];
  assert.deepEqual(el.actions, []);
  assert.ok(el.confidence <= 0.75);
  assert.equal(s.sources.ocr, "ok");
});

test("scene: AX+DOM+OCR duplicates merge into one corroborated element", () => {
  const s = scene({
    ax: [{ role: "push button", label: "Save", x: 1024, y: 36, w: 96, h: 32, enabled: true, windowId: "ax-0-0" }],
    dom: [{ role: "button", label: "Save", bounds: [802, 46, 73, 39], windowId: "ax-0-0" }],
    ocr: [{ role: "text", label: "Save", x: 1040, y: 42, w: 60, h: 20, confidence: 0.7 }],
  });
  assert.equal(s.elements.length, 1);
  assert.deepEqual(s.elements[0].sources.sort(), ["ax", "dom", "ocr"]);
  assert.ok(s.elements[0].confidence > 0.9);
});

test("scene: identical labels in different windows stay separate", () => {
  const s = scene({ ax: [
    { role: "push button", label: "Close", x: 1200, y: 10, w: 40, h: 30, windowId: "ax-0-0" },
    { role: "push button", label: "Close", x: 1205, y: 12, w: 40, h: 30, windowId: "ax-1-0" },
  ] });
  assert.equal(s.elements.filter((e) => e.label === "Close").length, 2);
});

test("scene: modal dialog outranks background controls", () => {
  const s = scene({ ax: [
    { role: "push button", label: "Background", x: 10, y: 10, w: 100, h: 30, enabled: true, windowId: "ax-0-0" },
    { role: "dialog", label: "Save As", x: 400, y: 250, w: 480, h: 300, windowId: "ax-0-0" },
  ] }, { foreground: { ...FG, modal: true, title: "Save As" } });
  assert.equal(s.elements[0].role, "dialog");
  assert.match(renderSceneText(s), /modal/);
});

test("scene: source status passes through missing OCR and timeouts", () => {
  const s = scene({ ax: [] }, { sourceStatus: { ax: "timeout", dom: "unavailable", ocr: "timeout" } });
  assert.deepEqual(s.sources, { ax: "timeout", dom: "unavailable", ocr: "timeout" });
  assert.equal(needsOcr({ ax: [], dom: [] }), true);
  assert.equal(needsOcr({ ax: [{ label: "a" }, { label: "b" }, { label: "c" }] }), false);
  assert.equal(needsOcr({ ax: [] }, false), false);
  assert.equal(needsOcr({ ax: [{ label: "a" }, { label: "b" }, { label: "c" }] }, true), true);
});

test("scene: unicode labels survive merge and rendering", () => {
  const s = scene({
    ax: [{ role: "push button", label: "保存 💾", x: 100, y: 100, w: 120, h: 36, windowId: "ax-0-0" }],
    ocr: [{ role: "text", label: "保存", x: 110, y: 106, w: 60, h: 24, confidence: 0.66 }],
  });
  assert.equal(s.elements.length, 1);
  assert.match(renderSceneText(s), /保存/);
});

test("scene: ROI-relative bounds map back to full-desktop coordinates", () => {
  const { elements } = mergeElements({ ocr: [
    { role: "text", label: "In ROI", bounds: [500, 500, 200, 100], roi: { x: 400, y: 250, w: 200, h: 500 } },
  ] }, DISPLAY, null);
  assert.deepEqual(elements[0].bounds, [500, 500, 40, 50]);
});

test("scene: resize changes display geometry; diff reports window/focus changes", () => {
  const prev = scene({ ax: [
    { role: "entry", label: "Filename", x: 320, y: 200, w: 400, h: 36, focused: true, windowId: "ax-0-0" },
  ] });
  const next = buildScene({
    display: { width: 800, height: 600 }, foreground: { ...FG, title: "Save As", modal: true },
    sources: { ax: [
      { role: "push button", label: "Save", x: 600, y: 500, w: 100, h: 36, focused: true, windowId: "ax-0-0" },
    ] },
    sourceStatus: { ax: "ok" }, desktopEpoch: "epoch-2", previous: prev,
  });
  assert.equal(next.display.width, 800);
  assert.ok(next.changes.some((c) => c.kind === "window"));
  assert.ok(next.changes.some((c) => c.kind === "appeared" && c.label === "Save"));
  assert.ok(next.changes.some((c) => c.kind === "disappeared" && c.label === "Filename"));
});

test("scene: element and byte caps hold under adversarial volume", () => {
  const ax = Array.from({ length: 400 }, (_, i) => ({
    role: "push button", label: "Button " + i + " " + "x".repeat(100),
    x: (i * 37) % 1200, y: (i * 53) % 750, w: 80, h: 30, windowId: "ax-0-0",
  }));
  const s = scene({ ax });
  assert.ok(s.elements.length <= 120);
  assert.equal(s.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(s), "utf8") <= MAX_SCENE_BYTES);
  assert.equal(validateScene(s).ok, true);
  const text = renderSceneText(s);
  assert.ok(estimateTokens(text) <= 4000, "text tokens " + estimateTokens(text));
});

test("scene: sensitive controls are masked before serialization", () => {
  const s = scene({
    ax: [{ role: "password text", label: "hunter2", x: 300, y: 300, w: 300, h: 36, sensitive: true, windowId: "ax-0-0" }],
    dom: [{ tag: "input", inputType: "password", label: "Password", bounds: [235, 375, 234, 45], windowId: "ax-0-0" }],
  });
  const json = JSON.stringify(s);
  assert.ok(!json.includes("hunter2"));
  assert.ok(s.elements.every((e) => !e.sensitive || e.label === "[sensitive]"));
  assert.equal(validateScene(s).ok, true);
});

test("scene: OCR cache is bounded LRU keyed by frame/roi/language/geometry", () => {
  const cache = createOcrCache(2);
  const k1 = cache.key("f1", null, "eng", "1280x800");
  cache.set(k1, "a");
  cache.set(cache.key("f2", { x: 0, y: 0, w: 500, h: 500 }, "deu", "1280x800"), "b");
  assert.equal(cache.get(k1), "a"); // refresh recency
  cache.set(cache.key("f3", null, "eng", "800x600"), "c");
  assert.equal(cache.size, 2);
  assert.equal(cache.get(k1), "a");
});

// --- Python controller (fake capture; no X display, no tesseract required) ---

// Python controller tests need Pillow (vm/winkit_daemon.py capture/OCR).
// CI installs python3-pil so they gate there; dev machines without it skip
// honestly instead of failing on an environment gap.
const pilSkip = (() => {
  try {
    execFileSync("python3", ["-c", "import PIL"], { stdio: "ignore", timeout: 15000 });
    return false;
  } catch {
    return "python3 Pillow (PIL) unavailable on this machine";
  }
})();


function runPython(script, env = {}) {
  return execFileSync("python3", ["-c", script], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, WINKIT_FAKE_CAPTURE: "1", ...env },
    encoding: "utf8", timeout: 30000,
  }).trim();
}

test("python: observe(scene) returns sources; include_image=false is zero image bytes", { skip: pilSkip }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, "vm")
import winkit_daemon as d
c = d.Controller()
r = c.observe({"scene": True, "include_image": False, "ocr": False})
print(json.dumps({"keys": sorted(r.keys()), "epoch": r["desktopEpoch"],
  "ax": r["scene_sources"]["ax"]["status"], "ocr": r["scene_sources"]["ocr"]["status"],
  "has_image": "image" in r}))
`);
  const r = JSON.parse(out);
  assert.equal(r.has_image, false);
  assert.equal(r.epoch, "epoch-1");
  assert.ok(["ok", "unavailable", "timeout"].includes(r.ax));
});

test("python: no automated observation during human takeover", { skip: pilSkip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-scene-"));
  const lock = path.join(dir, "hitl.lock");
  fs.writeFileSync(lock, JSON.stringify({ ts: Date.now(), pid: process.pid }));
  try {
    const out = runPython(`
import json, sys
sys.path.insert(0, "vm")
import winkit_daemon as d
c = d.Controller()
img = c.capture.grab()
print(json.dumps(c.scene_sources(img, {"ocr": True})))
`, { WINKIT_HITL_LOCK: lock });
    const r = JSON.parse(out);
    assert.equal(r.blocked, "human_control");
    assert.deepEqual(r.ax.elements, []);
    assert.deepEqual(r.ocr.elements, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("python: OCR TSV parsing, missing tesseract, and timeout are honest statuses", { skip: pilSkip }, () => {
  const out = runPython(`
import json, subprocess, sys
sys.path.insert(0, "vm")
import winkit_daemon as d
tsv = "\\n".join([
  "level\\tpage_num\\tblock_num\\tpar_num\\tline_num\\tword_num\\tleft\\ttop\\twidth\\theight\\tconf\\ttext",
  "5\\t1\\t1\\t1\\t1\\t1\\t100\\t50\\t60\\t20\\t92\\tSave",
  "5\\t1\\t1\\t1\\t1\\t2\\t165\\t50\\t40\\t20\\t88\\tfile",
  "5\\t1\\t1\\t1\\t2\\t1\\t100\\t90\\t50\\t20\\t10\\tnoise",
])
els = d.parse_tesseract_tsv(tsv, offset=(10, 5))
from PIL import Image
img = Image.new("RGB", (320, 200))
missing = d.run_ocr(img, which=lambda _: None)
def slow(cmd, data, timeout):
    raise subprocess.TimeoutExpired(cmd, timeout)
timed = d.run_ocr(img, runner=slow, which=lambda _: "/usr/bin/tesseract")
print(json.dumps({"els": els, "missing": missing[0], "timed": timed[0]}))
`);
  const r = JSON.parse(out);
  assert.equal(r.els.length, 1);
  assert.equal(r.els[0].label, "Save file");
  assert.deepEqual([r.els[0].x, r.els[0].y], [110, 55]);
  assert.equal(r.missing, "unavailable");
  assert.equal(r.timed, "timeout");
});

test("python: desktop epoch advances on resize and takeover transitions", { skip: pilSkip }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, "vm")
import winkit_daemon as d
c = d.Controller()
print(json.dumps([c.desktop_epoch((1280, 800), False),
  c.desktop_epoch((1280, 800), False),
  c.desktop_epoch((800, 600), False),
  c.desktop_epoch((800, 600), True),
  c.desktop_epoch((800, 600), False)]))
`);
  assert.deepEqual(JSON.parse(out), ["epoch-1", "epoch-1", "epoch-2", "epoch-3", "epoch-4"]);
});
