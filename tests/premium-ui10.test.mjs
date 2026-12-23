/* Premium custom UI slice 10 (James 2026-12-22 priorities): agent
   output markdown finish. Measured before (index.html renderMarkdown
   on 12e136b0): the tiny subset emitted only h2/h3/ul/li/pre/p/code/
   strong, so run output containing GFM tables, blockquotes, ordered
   lists, links, hr, italic or strikethrough rendered as raw
   pipe/>/1./[..](..) text on the product's main reading surface
   (#output-body); assets/studio.css had no table/th/td/blockquote/
   border-collapse rules at all. Fix: minimal escape-first extension
   of renderMarkdown in index.html (no libs/CDN; http/https/mailto
   links only, javascript:/data: stay literal text) + cascade-last
   hand-built layer in assets/studio.css. Tests extract esc +
   renderMarkdown from index.html and execute them.
   Run: node --test tests/premium-ui10.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("index.html");
const css = read("assets/studio.css");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 10"));

const escSrc = html.match(/const esc = \(s\) =>[^\n]*/);
const mdSrc = html.match(/function renderMarkdown\(text\) \{[\s\S]*?\n\}/);
if (!escSrc || !mdSrc) throw new Error("esc + renderMarkdown extractable from index.html");
const renderMarkdown = new Function(`${escSrc[0]}\n${mdSrc[0]}\nreturn renderMarkdown;`)();

test("GFM table: thead/th, alignment, ragged rows, escaped pipe", () => {
  const out = renderMarkdown(
    "| Name | Count | Note |\n|:-----|------:|:----:|\n| a \\| b | 12 | mid |\n| short |\n| x | 1 | y | extra |");
  assert.match(out, /<div class="md-table"><table><thead><tr>/);
  assert.match(out, /<th style="text-align:left">Name<\/th>/);
  assert.match(out, /<th style="text-align:right">Count<\/th>/);
  assert.match(out, /<th style="text-align:center">Note<\/th>/);
  assert.match(out, /<td style="text-align:left">a \| b<\/td>/, "escaped pipe stays literal");
  assert.match(out, /<td style="text-align:right">12<\/td>/);
  assert.match(out, /<tr><td style="text-align:left">short<\/td><td style="text-align:right"><\/td><td style="text-align:center"><\/td><\/tr>/,
    "ragged row padded");
  assert.ok(!out.includes("extra"), "over-wide row truncated");
  assert.match(out, /<\/tbody><\/table><\/div>/);
  assert.ok(!out.includes("|:---"), "delimiter row never leaks raw");
});

test("table inside code fence stays raw; non-table pipes stay prose", () => {
  const fenced = renderMarkdown("```\n| a | b |\n|---|---|\n| 1 | 2 |\n```");
  assert.match(fenced, /<pre>\| a \| b \|/);
  assert.ok(!fenced.includes("<table>"));
  const prose = renderMarkdown("a | b with no delimiter\nnext line");
  assert.ok(!prose.includes("<table>"));
  assert.match(prose, /<p>a \| b with no delimiter<\/p>/);
});

test("blockquote, ordered list, hr render as elements", () => {
  const out = renderMarkdown("> quoted **words**\n> second line\n\n3. third\n4. fourth\n\n---\n\nafter");
  assert.match(out, /<blockquote><p>quoted <strong>words<\/strong> second line<\/p><\/blockquote>/);
  assert.match(out, /<ol start="3"><li>third<\/li><li>fourth<\/li><\/ol>/);
  assert.match(out, /<hr>/);
  assert.ok(!out.includes("&gt; quoted"), "no raw > leak");
  const plain = renderMarkdown("1. one\n2. two");
  assert.match(plain, /<ol><li>one<\/li><li>two<\/li><\/ol>/);
});

test("links: http/https/mailto linkified safe, javascript:/data: literal", () => {
  const out = renderMarkdown("see [docs](https://example.com/a?b=1&c=2) and [mail](mailto:a@b.c)");
  assert.match(out, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(out, /<a href="mailto:a@b\.c" target="_blank" rel="noopener noreferrer">mail<\/a>/);
  for (const bad of ["[x](javascript:alert(1))", "[x](data:text/html;base64,PHNjcmlwdD4=)", "[x](vbscript:msgbox)"]) {
    const o = renderMarkdown(bad);
    assert.ok(!o.includes("<a "), `${bad} must not linkify: ${o}`);
    assert.ok(!o.includes('href="javascript:') && !o.includes('href="data:'));
  }
});

test("italic/strikethrough without breaking bold or snake_case", () => {
  const out = renderMarkdown("**bold** and *italic* and _also_ and ~~gone~~ and snake_case_words stay");
  assert.match(out, /<strong>bold<\/strong>/);
  assert.match(out, /<em>italic<\/em>/);
  assert.match(out, /<em>also<\/em>/);
  assert.match(out, /<s>gone<\/s>/);
  assert.ok(out.includes("snake_case_words"), "snake_case untouched");
  assert.ok(!out.includes("<em>case</em>"));
  const code = renderMarkdown("`*not italic* [x](https://e.com)`");
  assert.match(code, /<code>\*not italic\* \[x\]\(https:\/\/e\.com\)<\/code>/,
    "code span content never formatted");
});

test("XSS: markup in cell/quote/link text stays escaped", () => {
  const out = renderMarkdown(
    "| <script>alert(1)</script> |\n|---|\n| <img src=x onerror=alert(1)> |\n\n> <script>alert(2)</script>\n\n[<b>click</b>](https://example.com/\"onclick=\"alert(3))");
  assert.ok(!out.includes("<script>"), out);
  assert.ok(!out.includes("<img"), out);
  assert.ok(!out.includes("<b>click</b>"), out);
  assert.match(out, /&lt;script&gt;/);
  assert.ok(!/href="[^"]*"onclick/.test(out), "quote cannot break out of href");
});

test("slice-10 CSS layer: cascade-last, warm-only, table/quote designed", () => {
  assert.ok(layer.length > 400, "slice-10 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 10") > css.indexOf("Premium custom UI slice 9"),
    "slice 10 layers after slice 9");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-10 layer`);
  }
  assert.match(layer, /:where\(\.md-table\)\{[^}]*overflow-x:auto/, "wide tables scroll, never blow the pane");
  assert.match(layer, /:where\(table\)\{[^}]*border-collapse:collapse[^}]*font-variant-numeric:tabular-nums/);
  assert.match(layer, /:where\(th\)\{[^}]*text-transform:uppercase/);
  assert.match(layer, /:where\(blockquote\)\{[^}]*border-left:/);
  assert.ok(sw.includes("premium-ui10"), "sw cache bumped for slice 10");
});
