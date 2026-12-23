/* Premium custom UI slice 13 (James 2026-12-22 priorities): agent-output
   citations/annotation finish. Measured before (probe of renderMarkdown
   on ace1e32b): footnote refs [^1] and definitions [^1]: text render
   raw, definition lists (term + ": definition") render raw,
   ==highlight== / ^superscript^ / ~subscript~ render raw, and
   blockquote content is paragraphs-only (headings/lists inside >
   flatten to inline text). Agents cite sources and annotate constantly.
   Fix: minimal escape-first extension of renderMarkdown in index.html
   (no libs/CDN; footnote text inline-formatted with http/https/mailto
   links only, undefined refs stay literal, fenced definitions never
   resolve) + cascade-last layer in assets/studio.css. Tests extract
   esc + renderMarkdown and execute them.
   Run: node --test tests/premium-ui13.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, renderMarkdown, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 13");

test("footnotes: numbered sup anchors + end section with backlinks", () => {
  const out = renderMarkdown(
    "First claim.[^b] Second.[^a] Again.[^b]\n\n[^a]: Alpha **note**\n[^b]: Beta [source](https://example.com/x)");
  assert.match(out, /<sup class="md-fn-ref" id="fnref-1"><a href="#fn-1" aria-label="Footnote 1">1<\/a><\/sup>/,
    "first referenced (b) numbers 1, order of reference not definition");
  assert.match(out, /<sup class="md-fn-ref" id="fnref-2"><a href="#fn-2" aria-label="Footnote 2">2<\/a><\/sup>/);
  assert.match(out, /<sup class="md-fn-ref" id="fnref-1-2"><a href="#fn-1" aria-label="Footnote 1">1<\/a><\/sup>/,
    "duplicate ref reuses number, unique id");
  assert.match(out, /<section class="md-footnotes"><hr><ol>/);
  assert.match(out, /<li id="fn-1">Beta <a href="https:\/\/example\.com\/x"[^>]*>source<\/a> <a class="md-fn-back" href="#fnref-1" aria-label="Back to reference 1">/);
  assert.match(out, /<li id="fn-2">Alpha <strong>note<\/strong> <a class="md-fn-back" href="#fnref-2"/);
  assert.ok(!out.includes("[^a]:"), "definitions never render inline");
  assert.ok(!out.includes("[^b]:"), "definitions never render inline");
  assert.ok(out.indexOf('class="md-footnotes"') > out.indexOf("Again"), "section at end");
});

test("footnotes: undefined/unreferenced/fenced stay safe and literal", () => {
  const undef = renderMarkdown("Missing.[^nope] text");
  assert.match(undef, /\[\^nope\]/, "undefined ref stays literal");
  assert.ok(!undef.includes("md-footnotes"), "no section without resolved refs");
  const unref = renderMarkdown("Body text.\n\n[^unused]: Never cited");
  assert.ok(!unref.includes("Never cited"), "unreferenced definition dropped, not rendered");
  assert.ok(!unref.includes("md-footnotes"));
  const fenced = renderMarkdown("```\n[^x]: fenced note\n```\n\nCite.[^x]");
  assert.match(fenced, /\[\^x\]: fenced note/, "fenced definition stays raw code");
  assert.ok(!fenced.includes("md-fn-ref"), "fenced definition does not resolve");
  const inCode = renderMarkdown("Use `[^1]` literally.\n\n[^1]: Real note\n\nCite.[^1]");
  assert.match(inCode, /<code>\[\^1\]<\/code>/, "code span not linkified");
  assert.match(inCode, /id="fnref-1"/, "real cite still resolves as 1");
  const cont = renderMarkdown("Cite.[^n]\n\n[^n]: First part\n    continued here");
  assert.match(cont, /<li id="fn-1">First part continued here /, "indented continuation joins definition");
  const bad = renderMarkdown("Cite.[^j]\n\n[^j]: [click](javascript:alert(1)) and <script>alert(2)</script>");
  assert.ok(!bad.includes('href="javascript:'), bad);
  assert.ok(!bad.includes("<script"), bad);
});

test("definition lists: dl/dt/dd, multi-term, multi-def, groups", () => {
  const out = renderMarkdown(
    "Latency\n: Time to first token\n: Also p95 in reports\n\nThroughput\nTokens per second\n: Output rate\n\nPlain paragraph after.");
  assert.match(out, /<dl><dt>Latency<\/dt><dd>Time to first token<\/dd><dd>Also p95 in reports<\/dd>/);
  assert.match(out, /<dt>Throughput<\/dt><dt>Tokens per second<\/dt><dd>Output rate<\/dd><\/dl>/,
    "blank-separated group stays one dl, multi-term shares definition");
  assert.match(out, /<p>Plain paragraph after\.<\/p>/, "following prose not swallowed as term");
  const fmt = renderMarkdown("**Cache** hit\n: Served from `prefix` cache\n  with warm start");
  assert.match(fmt, /<dt><strong>Cache<\/strong> hit<\/dt><dd>Served from <code>prefix<\/code> cache with warm start<\/dd>/,
    "inline formatting + indented continuation");
  const lone = renderMarkdown(": orphan definition\n\nTime is 12:30 sharp");
  assert.ok(!lone.includes("<dl>"), "orphan colon line is not a definition list");
  assert.match(lone, /12:30/);
  const noDef = renderMarkdown("Just a line\nAnother line\n\n- list item");
  assert.ok(!noDef.includes("<dl>"), "lines without : definition stay prose");
});

test("highlight, superscript, subscript; strike untouched", () => {
  const out = renderMarkdown("==key result== and H~2~O and x^2^ and ~~gone~~ and a ~ b");
  assert.match(out, /<mark>key result<\/mark>/);
  assert.match(out, /H<sub>2<\/sub>O/);
  assert.match(out, /x<sup>2<\/sup>/);
  assert.match(out, /<s>gone<\/s>/, "double tilde stays strike");
  assert.ok(!out.includes("<sub> b"), "spaced tilde stays literal");
  const nested = renderMarkdown("==**bold** mark== and `==code==` and ==a == b==");
  assert.match(nested, /<mark><strong>bold<\/strong> mark<\/mark>/);
  assert.match(nested, /<code>==code==<\/code>/, "code span protected");
  const eq = renderMarkdown("a == b and x = y");
  assert.ok(!eq.includes("<mark>"), "spaced == comparison stays literal");
});

test("blockquote inner block markdown: headings, lists, nested quote", () => {
  const out = renderMarkdown(
    "> ## Quoted head\n> intro line\n> continues here\n>\n> - one\n> - two\n>   - nested\n>\n> > inner quote\n\nAfter.");
  assert.match(out, /<blockquote><h3>Quoted head<\/h3>/, "heading inside quote (## -> h3 mapping)");
  assert.match(out, /<p>intro line continues here<\/p>/, "plain lines join one paragraph");
  assert.match(out, /<ul><li>one<\/li><li>two<ul><li>nested<\/li><\/ul><\/li><\/ul>/, "nested list inside quote");
  assert.match(out, /<blockquote><p>inner quote<\/p><\/blockquote>/, "nested blockquote");
  assert.match(out, /<p>After\.<\/p>/);
  const dl = renderMarkdown("> Term\n> : Quoted definition");
  assert.match(dl, /<blockquote><dl><dt>Term<\/dt><dd>Quoted definition<\/dd><\/dl><\/blockquote>/);
  const fn = renderMarkdown("> Quoted claim.[^q]\n\n[^q]: Quote source");
  assert.match(fn, /<blockquote><p>Quoted claim\.<sup class="md-fn-ref" id="fnref-1">/,
    "footnote ref inside quote resolves to outside definition");
  assert.match(fn, /<li id="fn-1">Quote source /, "footnote section still at document end");
  const plain = renderMarkdown("> quoted **words**\n> second line");
  assert.match(plain, /<blockquote><p>quoted <strong>words<\/strong> second line<\/p><\/blockquote>/,
    "slice-10 plain quote unchanged");
});

test("XSS: annotations and quotes cannot inject markup", () => {
  const out = renderMarkdown(
    '==<img src=x onerror=alert(1)>== ^<script>^ ~<b>~\n\n> ## <script>alert(1)</script>\n\nTerm <script>\n: Def [x](javascript:alert(1))');
  assert.ok(!out.includes("<script"), out);
  assert.ok(!out.includes("<img"), out);
  assert.ok(!out.includes('href="javascript:'), out);
  assert.ok(!out.includes("\uE000"), "no placeholder glyph leak");
});

test("slice-13 CSS layer: cascade-last, warm-only, annotation finish", () => {
  assert.ok(layer.length > 400, "slice-13 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 13") > css.indexOf("Premium custom UI slice 12"),
    "slice 13 layers after slice 12");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-13 layer`);
  }
  assert.match(layer, /:where\(\.md-footnotes\)\{[^}]*font-size:/, "footnotes designed");
  assert.match(layer, /:where\(mark\)\{[^}]*background:/, "highlight designed");
  assert.match(layer, /:where\(dt\)\{[^}]*font-weight:/, "definition term designed");
  assert.match(layer, /:where\(blockquote\)>:where\(blockquote\)\{[^}]*margin/, "nested quote rhythm");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.ok(sw.includes("premium-ui13"), "sw cache bumped for slice 13");
});
