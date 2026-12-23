/* Premium custom UI slice 23 (James 2026-12-22 priorities): select-menu
   finish. CSS-only, zero inline bytes. Measured before (probe on
   5e48ab43): the closed select was designed in slice 7 (gradient
   chevron), but the open menu stayed pure UA — ::picker rules 0,
   appearance:base-select 0, ::picker-icon 0, option::checkmark 0,
   option hover/focus/checked rules 0 (only option/optgroup bg+ink),
   across 5 real selects (schedule/waitlist-tier/model/feedback-rating/
   computer-tier; the invisible .chip overlay select excluded). This
   layer opts into customizable select behind @supports so engines
   without it keep the slice-7 UA menu byte-for-byte, and designs the
   picker panel, options, checked state and chevron in the warm
   language. Amber is the checked wink only.
   Run: node --test tests/premium-ui23.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 23");

test("slice-23 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-23 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 23") > css.indexOf("Premium custom UI slice 22"),
    "slice 23 layers after slice 22");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-23 layer`);
  }
  assert.ok(sw.includes("premium-ui23"), "sw cache bumped for slice 23");
});

test("customizable select is @supports-gated, chip overlay excluded", () => {
  assert.match(layer, /@supports selector\(::picker\(select\)\)\{/,
    "whole layer gated: no-picker engines keep the slice-7 UA menu");
  assert.match(layer, /:is\(#studio,\.wrap,#provider-picker\) select:not\(\.chip select\)\{appearance:base-select;background-image:none;padding-right:12px\}/,
    "base-select opt-in retires the slice-7 gradient chevron (picker-icon replaces it)");
  assert.ok(!/\.chip select\)::picker/.test(layer.replace(/select:not\(\.chip select\)/g, "")),
    "invisible chip overlay select never gets a designed picker");
});

test("picker panel + options designed warm, checked is the amber wink", () => {
  assert.match(layer, /select:not\(\.chip select\)::picker\(select\)\{appearance:base-select;background:#171614;color:var\(--wk-ink,#f5f1e8\);border:1px solid var\(--wk-hairline-strong,#f5f1e82e\);border-radius:14px;padding:6px;box-shadow:0 24px 60px #00000073/,
    "picker is a warm panel: hairline, radius, soft shadow, not a UA menu");
  assert.match(layer, /select:not\(\.chip select\) option\{padding:9px 12px;border-radius:9px/,
    "options get designed padding + radius");
  assert.match(layer, /option:is\(:hover,:focus\)\{background:color-mix\(in srgb,currentColor 9%,transparent\)\}/,
    "hover/keyboard-focus option wash, currentColor so dark+light surfaces share it");
  assert.match(layer, /option:checked\{background:color-mix\(in srgb,#ffc43d 16%,transparent\)\}/,
    "checked option amber tint");
  assert.match(layer, /option::checkmark\{color:var\(--wk-amber,#ffc43d\)\}/,
    "checked checkmark is the amber wink");
});

test("chevron rotates open, entry rises, reduced-motion/forced-colors parity", () => {
  assert.match(layer, /select:not\(\.chip select\)::picker-icon\{color:var\(--wk-muted,#a8a29a\);transition:rotate var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "picker-icon muted, eases at the standard duration");
  assert.match(layer, /select:not\(\.chip select\):open::picker-icon\{rotate:180deg\}/,
    "chevron flips while the menu is open");
  assert.match(layer, /@starting-style\{[\s\S]*::picker\(select\)\{opacity:0;transform:translateY\(-4px\)\}/,
    "picker entry rises 4px instead of snapping");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*::picker-icon\{transition:none\}[\s\S]*::picker\(select\)\{transition:none\}/,
    "reduced-motion: menu and chevron are instant");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*::picker\(select\)\{background:Canvas;color:CanvasText;border-color:ButtonText\}[\s\S]*option:checked\{background:Highlight;color:HighlightText\}/,
    "forced-colors: system panel + Highlight checked option");
});
