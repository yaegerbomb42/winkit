import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sc = await import("../src/lib/shortcuts.ts");

test("toggle: ? outside text fields, mod+/ anywhere, alt never", () => {
  assert.equal(sc.isShortcutsToggle({ key: "?" }, false), true);
  assert.equal(sc.isShortcutsToggle({ key: "?" }, true), false);
  assert.equal(sc.isShortcutsToggle({ key: "/", metaKey: true }, true), true);
  assert.equal(sc.isShortcutsToggle({ key: "/", ctrlKey: true }, false), true);
  assert.equal(sc.isShortcutsToggle({ key: "/", metaKey: true, altKey: true }, false), false);
  assert.equal(sc.isShortcutsToggle({ key: "?", altKey: true }, false), false);
  assert.equal(sc.isShortcutsToggle({ key: "/" }, false), false);
  assert.equal(sc.isShortcutsToggle({ key: "k", metaKey: true }, false), false);
});

test("editable: inputs, textarea, select, contentEditable only", () => {
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(sc.isEditableTarget({ tagName }), true);
  assert.equal(sc.isEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(sc.isEditableTarget({ tagName: "DIV" }), false);
  assert.equal(sc.isEditableTarget({ tagName: "BUTTON" }), false);
  assert.equal(sc.isEditableTarget(null), false);
  assert.equal(sc.isEditableTarget(undefined), false);
});

test("registry: platform chord, inspector entry only when bindings live", () => {
  const mac = sc.buildShortcuts({ mac: true, inspectorTabs: ["Context", "Memory"] });
  assert.deepEqual(mac.find((s) => s.id === "palette").keys, ["⌘", "K"]);
  const insp = mac.find((s) => s.id === "inspector-tabs");
  assert.deepEqual(insp.keys, ["Alt", "1–2"]);
  assert.match(insp.note, /1 Context · 2 Memory/);

  const win = sc.buildShortcuts({ mac: false, inspectorTabs: null });
  assert.deepEqual(win.find((s) => s.id === "palette").keys, ["Ctrl", "K"]);
  assert.equal(win.find((s) => s.id === "inspector-tabs"), undefined);
  assert.match(win.find((s) => s.id === "shortcuts").note, /Ctrl \//);

  const ids = mac.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, "ids unique");
  for (const s of mac) {
    assert.ok(s.label && s.group && s.keys.length, `${s.id} complete`);
  }
});

test("filter: tokens must all match label/group/keys/note", () => {
  const all = sc.buildShortcuts({ mac: true, inspectorTabs: null });
  assert.equal(sc.filterShortcuts(all, "").length, all.length);
  assert.equal(sc.filterShortcuts(all, "  ").length, all.length);
  assert.deepEqual(sc.filterShortcuts(all, "palette").map((s) => s.id), ["palette", "palette-nav", "palette-run", "palette-ends", "close"]);
  assert.deepEqual(sc.filterShortcuts(all, "alt n").map((s) => s.id), ["new-session"]);
  assert.deepEqual(sc.filterShortcuts(all, "composer slash").map((s) => s.id), ["slash", "slash-nav", "slash-run"]);
  assert.deepEqual(sc.filterShortcuts(all, "nope"), []);
});

test("registry honesty: every listed binding exists in the components", () => {
  const read = (f) => readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8");
  const workspace = read("Workspace.tsx");
  const input = read("InputBar.tsx");
  const palette = read("CommandPalette.tsx");
  const log = read("ActivityLog.tsx");
  const split = read("SplitHandle.tsx");
  // Global chords
  assert.match(workspace, /e\.key\.toLowerCase\(\) === "k"/);
  assert.match(workspace, /isShortcutsToggle/);
  assert.match(workspace, /e\.code === "KeyN"/);
  assert.match(workspace, /Digit\(\[1-9\]\)/);
  // Composer
  assert.match(input, /e\.key === "Enter" && !e\.shiftKey/);
  assert.match(input, /\^\\\/\(\[\^\\s\]\*\)\$/);
  // Palette navigation
  for (const k of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"]) assert.ok(palette.includes(`"${k}"`), `palette ${k}`);
  // Replay + resize
  assert.match(log, /replaying && ev\.key === "ArrowDown"/);
  assert.match(split, /e\.shiftKey \? 24 : 8/);
});
