import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const idx = fs.readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const studio = fs.readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");

// Browsers ignore inline text inside a <script src=...> tag. The
// example-gallery copy handler lived there, so all 20 .copy-task
// buttons were dead while looking wired. Guard both halves: no
// src-script carries an inline body, and studio.js binds the buttons.
test("no src script tag carries ignored inline code", () => {
  for (const m of idx.matchAll(/<script[^>]*\bsrc="[^"]*"[^>]*>([\s\S]*?)<\/script>/g)) {
    assert.equal(m[1].trim(), "", `inline body inside src script: ${m[0].slice(0, 80)}`);
  }
});

test("studio.js binds every .copy-task button with honest failure copy", () => {
  assert.match(studio, /querySelectorAll\("\.copy-task"\)/);
  assert.match(studio, /navigator\.clipboard\.writeText\(b\.dataset\.copy/);
  assert.match(studio, /Copy failed/);
  assert.equal((idx.match(/class="ghost copy-task"/g) || []).length, 20);
});
