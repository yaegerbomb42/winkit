import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const studio = fs.readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
test("studio first-task ideas visible without opening More ways to start", () => {
  const ideas = studio.indexOf('id="ideas"');
  const advanced = studio.indexOf('<details id="advanced">');
  assert.ok(ideas > -1 && advanced > -1);
  assert.ok(ideas < advanced, "ideas row must render before/outside the disclosure");
  assert.match(studio, /Try a first task/);
});
test("legacy home first-task chips visible without opening Advanced", () => {
  assert.ok(html.indexOf('id="first-task-row"') < html.indexOf('<details class="advanced"'));
});
