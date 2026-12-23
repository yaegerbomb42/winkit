/* Premium custom UI slice 12 (James 2026-12-22 priorities): agent-output
   markdown structure finish part 2. Measured before (probe of
   renderMarkdown on 625e19b5): nested ul/ol flattened to one level
   ("- parent\n  - child" -> sibling <li>s), mixed nest split into 3
   sibling lists, reference links/images and their definitions rendered
   as raw prose paragraphs, a linked image leaked the internal
   placeholder glyph inside the anchor, setext =/- headings rendered raw
   (the --- underline became <hr>), and <https://…> autolinks stayed
   literal. Agents emit nested plans and reference-style citations
   constantly. Fix: minimal escape-first extension of renderMarkdown in
   index.html (no libs/CDN; only http/https/mailto links, https-only
   images, javascript:/data: stay literal) + cascade-last layer in
   assets/studio.css. Tests extract esc + renderMarkdown and execute them.
   Run: node --test tests/premium-ui12.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, renderMarkdown, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 12");

test("nested lists nest by indentation (ul, ol, mixed, deep, tasks)", () => {
  const ul = renderMarkdown("- parent\n  - child a\n  - child b\n- second");
  assert.match(ul, /<ul><li>parent<ul><li>child a<\/li><li>child b<\/li><\/ul><\/li><li>second<\/li><\/ul>/);
  const ol = renderMarkdown("1. one\n   1. sub\n   2. sub two\n2. two");
  assert.match(ol, /<ol><li>one<ol><li>sub<\/li><li>sub two<\/li><\/ol><\/li><li>two<\/li><\/ol>/);
  const mixed = renderMarkdown("- a\n  1. first\n  2. second\n- b");
  assert.match(mixed, /<ul><li>a<ol><li>first<\/li><li>second<\/li><\/ol><\/li><li>b<\/li><\/ul>/);
  const deep = renderMarkdown("- a\n  - b\n    - c\n- d");
  assert.match(deep, /<li>a<ul><li>b<ul><li>c<\/li><\/ul><\/li><\/ul><\/li><li>d<\/li>/);
  const task = renderMarkdown("- [x] done\n  - [ ] sub task");
  assert.match(task, /<li class="md-task md-done">.*<ul><li class="md-task">/s);
  const cont = renderMarkdown("- item\n  wrapped detail\n- next");
  assert.match(cont, /<li>item wrapped detail<\/li><li>next<\/li>/, "indented continuation joins its item");
  const plus = renderMarkdown("+ plus bullet\n+ two");
  assert.match(plus, /<ul><li>plus bullet<\/li><li>two<\/li><\/ul>/);
  const flat = renderMarkdown("- one\n- two\n\n3. third\n4. fourth");
  assert.match(flat, /<ul><li>one<\/li><li>two<\/li><\/ul><ol start="3"><li>third<\/li><li>fourth<\/li><\/ol>/,
    "flat lists unchanged");
});

test("reference links/images resolve; definitions never render", () => {
  const out = renderMarkdown(
    'See [the docs][d], [site][], and [guide].\n\n[d]: https://example.com/docs "Docs title"\n[site]: https://example.com\n[guide]: https://example.com/guide');
  assert.match(out, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer" title="Docs title">the docs<\/a>/);
  assert.match(out, /<a href="https:\/\/example\.com"[^>]*>site<\/a>/, "collapsed reference");
  assert.match(out, /<a href="https:\/\/example\.com\/guide"[^>]*>guide<\/a>/, "shortcut reference");
  assert.ok(!out.includes("[d]:"), "definition line removed");
  assert.ok(!out.includes("[site]:"), "definition line removed");
  const img = renderMarkdown("![proof shot][s]\n\n[s]: https://example.com/a.png");
  assert.match(img, /<img class="md-img" src="https:\/\/example\.com\/a\.png" alt="proof shot"/);
  assert.ok(!img.includes("[s]:"), "image definition removed");
  const ci = renderMarkdown("[Docs][D]\n\n[d]: https://example.com");
  assert.match(ci, /<a href="https:\/\/example\.com"[^>]*>Docs<\/a>/, "labels case-insensitive");
  const unknown = renderMarkdown("a [missing][nope] and [bracket] text");
  assert.ok(!unknown.includes("<a "), "undefined references stay literal");
  assert.match(unknown, /\[missing\]\[nope\]/);
  const fenced = renderMarkdown("```\n[d]: https://example.com\n```\n\n[x][d]");
  assert.match(fenced, /\[d\]: https:\/\/example\.com/, "fenced definition stays raw");
  assert.ok(!fenced.includes("<a "), "fenced definition does not resolve");
});

test("linked images render img inside anchor, no placeholder leak", () => {
  const out = renderMarkdown("[![alt text](https://example.com/a.png)](https://example.com/page)");
  assert.match(out, /<a href="https:\/\/example\.com\/page" target="_blank" rel="noopener noreferrer"><img class="md-img" src="https:\/\/example\.com\/a\.png" alt="alt text" loading="lazy" decoding="async" referrerpolicy="no-referrer"><\/a>/);
  assert.ok(!out.includes("\uE000"), "no placeholder glyph leak");
  const ref = renderMarkdown("[![alt][s]][d]\n\n[s]: https://example.com/a.png\n[d]: https://example.com/page");
  assert.match(ref, /<a href="https:\/\/example\.com\/page"[^>]*><img class="md-img" src="https:\/\/example\.com\/a\.png" alt="alt"/);
  assert.ok(!ref.includes("\uE000"), "no placeholder glyph leak (ref)");
});

test("setext headings + closing ATX hashes; hr still hr after blank", () => {
  const out = renderMarkdown("Title Here\n==========\n\nSection Here\n----------\n\nbody\n\n---\n\n## Closed ##");
  assert.match(out, /<h2>Title Here<\/h2>/);
  assert.match(out, /<h3>Section Here<\/h3>/);
  assert.match(out, /<hr>/, "standalone --- after blank stays hr");
  assert.match(out, /<h3>Closed<\/h3>/, "closing hashes stripped (## -> h3, slice-10 mapping)");
  assert.ok(!out.includes("=========="), "no raw setext underline");
  const listFirst = renderMarkdown("- item\n---");
  assert.match(listFirst, /<ul><li>item<\/li><\/ul><hr>/, "list item is not a setext title");
});

test("autolinks + inline link titles", () => {
  const out = renderMarkdown('see <https://example.com/x?a=1&b=2> or <mailto:a@b.c> and [docs](https://example.com "The title")');
  assert.match(out, /<a href="https:\/\/example\.com\/x\?a=1&amp;b=2"[^>]*>https:\/\/example\.com\/x\?a=1&amp;b=2<\/a>/);
  assert.match(out, /<a href="mailto:a@b\.c"[^>]*>mailto:a@b\.c<\/a>/);
  assert.match(out, /<a href="https:\/\/example\.com"[^>]* title="The title">docs<\/a>/);
});

test("XSS: bad schemes stay literal in refs, linked images, autolinks", () => {
  const out = renderMarkdown(
    "[x][j]\n\n[j]: javascript:alert(1)\n\n[![a](https://example.com/a.png)](javascript:alert(2))\n\n![b][k]\n\n[k]: data:image/png;base64,AAAA\n\n<javascript:alert(3)>");
  assert.ok(!out.includes('href="javascript:'), out);
  assert.ok(!out.includes('src="data:'), out);
  assert.ok(!out.includes("<script"), out);
  assert.ok(!out.includes("\uE000"), "no placeholder glyph leak");
  const quote = renderMarkdown('[x][d]\n\n[d]: https://example.com/"onerror="alert(1)');
  assert.ok(!/href="[^"]*"onerror/.test(quote), "quote cannot break out of href");
});

test("slice-12 CSS layer: cascade-last, warm-only, nested rhythm designed", () => {
  assert.ok(layer.length > 300, "slice-12 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 12") > css.indexOf("Premium custom UI slice 11"),
    "slice 12 layers after slice 11");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-12 layer`);
  }
  assert.match(layer, /:where\(li\)>:where\(ul,ol\)\{[^}]*margin:/, "nested list rhythm");
  assert.match(layer, /:where\(li\)>:where\(ul\)\{[^}]*list-style/, "nested marker step-down");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.ok(sw.includes("premium-ui12"), "sw cache bumped for slice 12");
});
