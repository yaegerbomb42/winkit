// Dead-button sweep: attribute parsing and classification honesty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, collectInteractive } from "../../ops/scripts/dead-buttons.mjs";

test("attribute parser handles quoted, bare, spaced and boolean attrs", () => {
  const html = `<button id="a" disabled>X</button><a href=/x data-foo="1 2">Y</a>` +
    `<button onclick="go()" aria-label = 'Hi there'>Z</button>`;
  const els = collectInteractive(html);
  assert.deepEqual(els.map((e) => e.attrs), [
    { id: "a", disabled: "" },
    { href: "/x", "data-foo": "1 2" },
    { onclick: "go()", "aria-label": "Hi there" },
  ]);
  assert.deepEqual(els.map((e) => classify(e, "")), ["disabled", "handled", "handled"]);
});

test("unreferenced button is suspect, script-referenced id is handled", () => {
  const [bare] = collectInteractive(`<button id="lonely">B</button>`);
  assert.equal(classify(bare, ""), "suspect");
  assert.equal(classify(bare, `$("lonely").addEventListener("click", go)`), "handled");
});
