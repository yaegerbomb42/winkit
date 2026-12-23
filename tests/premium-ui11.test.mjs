/* Premium custom UI slice 11 (James 2026-12-22 priorities): agent-output
   media & structure finish. Measured before (index.html renderMarkdown +
   assets/studio.css on 36b211e4): headings capped at #{1,3}, so ####/#####
   in run output rendered as raw "#"-text paragraphs; images rendered as
   "!" + a text link (no <img> anywhere, figure/figcaption/img/h5/h6 CSS
   rules = 0); GFM task lists rendered raw "[x]"/"[ ]" text. Proof
   screenshots and checklists are the two things agents emit most after
   tables (slice 10). Fix: minimal escape-first extension of
   renderMarkdown in index.html (no libs/CDN; https-only images with
   lazy/no-referrer, http/data:/javascript:/relative stay literal text,
   standalone image becomes figure+figcaption, task items become
   hand-built disabled checkboxes) + cascade-last layer in
   assets/studio.css. Tests extract esc + renderMarkdown and execute them.
   Run: node --test tests/premium-ui11.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("index.html");
const css = read("assets/studio.css");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 11"));

const escSrc = html.match(/const esc = \(s\) =>[^\n]*/);
const mdSrc = html.match(/function renderMarkdown\(text\) \{[\s\S]*?\n\}/);
if (!escSrc || !mdSrc) throw new Error("esc + renderMarkdown extractable from index.html");
const renderMarkdown = new Function(`${escSrc[0]}\n${mdSrc[0]}\nreturn renderMarkdown;`)();

test("deep headings h4/h5/h6 render as elements, 7+ hashes stay prose", () => {
  const out = renderMarkdown("#### Deep\n\n##### Deeper\n\n###### Deepest\n\n####### not a heading");
  assert.match(out, /<h4>Deep<\/h4>/);
  assert.match(out, /<h5>Deeper<\/h5>/);
  assert.match(out, /<h6>Deepest<\/h6>/);
  assert.match(out, /<p>####### not a heading<\/p>/);
  assert.ok(!out.includes("<p>#### "), "no raw #### leak");
  const keep = renderMarkdown("# Title\n\n## Section\n\n### Sub");
  assert.match(keep, /<h2>Title<\/h2><h3>Section<\/h3><h3>Sub<\/h3>/, "slice-10 heading mapping unchanged");
});

test("standalone https image becomes figure + linked img + figcaption", () => {
  const out = renderMarkdown("before\n\n![Proof screenshot](https://example.com/shot.png)\n\nafter");
  assert.match(out, /<figure class="md-figure"><a class="md-figure-link" href="https:\/\/example\.com\/shot\.png" target="_blank" rel="noopener noreferrer"><img src="https:\/\/example\.com\/shot\.png" alt="Proof screenshot" loading="lazy" decoding="async" referrerpolicy="no-referrer"><\/a><figcaption>Proof screenshot<\/figcaption><\/figure>/);
  assert.ok(!out.includes("!<a"), "no bang-link leak");
  const titled = renderMarkdown('![alt text](https://example.com/a.png "The caption")');
  assert.match(titled, /alt="alt text"/);
  assert.match(titled, /<figcaption>The caption<\/figcaption>/, "title wins as caption");
  const bare = renderMarkdown("![](https://example.com/a.png)");
  assert.match(bare, /<figure class="md-figure">/);
  assert.ok(!bare.includes("<figcaption>"), "empty alt/title omits figcaption");
});

test("inline https image renders as img inside the paragraph", () => {
  const out = renderMarkdown("status ![dot](https://example.com/d.png) green");
  assert.match(out, /<p>status <img class="md-img" src="https:\/\/example\.com\/d\.png" alt="dot" loading="lazy" decoding="async" referrerpolicy="no-referrer"> green<\/p>/);
  assert.ok(!out.includes("<figure"), "inline image is not promoted to figure");
});

test("non-https images stay literal text, never an img", () => {
  for (const bad of [
    "![x](http://example.com/a.png)",
    "![x](data:image/png;base64,iVBORw0KGgo=)",
    "![x](javascript:alert(1))",
    "![x](/local/a.png)",
    "![x](//example.com/a.png)",
  ]) {
    const o = renderMarkdown(bad);
    assert.ok(!o.includes("<img"), `${bad} must not render img: ${o}`);
    assert.ok(!o.includes("<figure"), `${bad} must not render figure: ${o}`);
  }
  const fenced = renderMarkdown("```\n![x](https://example.com/a.png)\n```");
  assert.ok(!fenced.includes("<img"), "fenced image stays raw");
  const span = renderMarkdown("`![x](https://example.com/a.png)`");
  assert.ok(!span.includes("<img"), "code-span image stays raw");
});

test("task lists render hand-built disabled checkboxes (ul + ol)", () => {
  const out = renderMarkdown("- [x] shipped **it**\n- [ ] verify live\n- plain item\n- [X] also done");
  assert.match(out, /<li class="md-task md-done"><input type="checkbox" checked disabled aria-label="Done"><span>shipped <strong>it<\/strong><\/span><\/li>/);
  assert.match(out, /<li class="md-task"><input type="checkbox" disabled aria-label="Not done"><span>verify live<\/span><\/li>/);
  assert.match(out, /<li>plain item<\/li>/, "plain items untouched");
  assert.match(out, /<li class="md-task md-done"><input type="checkbox" checked disabled aria-label="Done"><span>also done<\/span><\/li>/);
  assert.ok(!out.includes("[x]") && !out.includes("[ ]"), "no raw checkbox text leak");
  const ordered = renderMarkdown("1. [x] first\n2. [ ] second");
  assert.match(ordered, /<ol><li class="md-task md-done">/);
  assert.match(ordered, /<li class="md-task"><input type="checkbox" disabled/);
  const notTask = renderMarkdown("- [y] nope\n\nmid [x] sentence");
  assert.ok(!notTask.includes("md-task"), "[y] and mid-sentence [x] are not tasks");
});

test("XSS: alt/caption/task text escaped, quote cannot break src/href", () => {
  const out = renderMarkdown(
    '!["><script>alert(1)</script>](https://example.com/a.png)\n\n- [x] <img src=x onerror=alert(2)>\n\n![x](https://example.com/a.png"onerror="alert(3))');
  assert.ok(!out.includes("<script>"), out);
  assert.ok(!out.includes("onerror=alert(2)>"), out);
  assert.match(out, /&lt;script&gt;/);
  assert.ok(!/src="[^"]*"onerror/.test(out), "quote cannot break out of src");
  assert.ok(!/href="[^"]*"onerror/.test(out), "quote cannot break out of href");
});

test("slice-11 CSS layer: cascade-last, warm-only, media/task designed", () => {
  assert.ok(layer.length > 400, "slice-11 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 11") > css.indexOf("Premium custom UI slice 10"),
    "slice 11 layers after slice 10");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-11 layer`);
  }
  assert.match(layer, /:where\(\.md-figure\)\{[^}]*margin:/, "figure rhythm");
  assert.match(layer, /:where\(\.md-figure\) :where\(img\)\{[^}]*max-width:100%[^}]*height:auto[^}]*border-radius:/,
    "proof images never blow the pane");
  assert.match(layer, /:where\(figcaption\)\{[^}]*color:color-mix/, "muted caption");
  assert.match(layer, /:where\(\.md-figure-link\)\{[^}]*color:inherit/,
    "broken-image alt never renders UA link blue");
  assert.match(layer, /:where\(\.md-img\)\{[^}]*max-width:100%[^}]*max-height:/,
    "inline image capped both ways (natural-size SVG cannot blow the line)");
  assert.match(layer, /:where\(h5\)[^{]*\{[^}]*font-size:/, "h5 designed");
  assert.match(layer, /:where\(h6\)[^{]*\{[^}]*font-size:/, "h6 designed");
  assert.match(layer, /:where\(\.md-task\)\{[^}]*list-style:none/, "task marker suppressed");
  assert.match(layer, /\.md-task input\[type="checkbox"\]:disabled\{[^}]*opacity:1[^}]*cursor:default/,
    "disabled task checkbox not muted/not-allowed (slice-5 override)");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.ok(sw.includes("premium-ui11"), "sw cache bumped for slice 11");
});
