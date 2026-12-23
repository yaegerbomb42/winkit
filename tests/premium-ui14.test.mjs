/* Premium custom UI slice 14 (James 2026-12-22 priorities): agent-output
   alert finish. Measured before (probe of renderMarkdown on 2be91c9b):
   GitHub-style alerts (> [!NOTE] / [!WARNING] ...) render the raw
   "[!NOTE]" marker inside a plain blockquote, and __bold__ renders
   raw (only **bold** worked). Agents emit both constantly. Inline
   budget is nearly exhausted (266,715 of 266,929 regression cap), so
   this slice is CSS-led with a ~182-byte escape-first hook: the
   blockquote renderer rewrites a leading whitelisted alert marker
   into a titled card hook, CSS does the rest. Unknown markers,
   non-leading markers and fenced markers stay literal.
   Run: node --test tests/premium-ui14.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, renderMarkdown, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 14");

test("alerts: all five kinds become titled cards, marker never raw", () => {
  for (const kind of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
    const out = renderMarkdown(`> [!${kind}]\n> Body **text** here.`);
    assert.match(out, new RegExp(
      `<blockquote><p class="md-alert-t ${kind.toLowerCase()}">${kind.toLowerCase()}</p><p>Body <strong>text</strong> here\\.</p></blockquote>`),
      kind);
    assert.ok(!out.includes(`[!${kind}]`), `${kind} marker not raw`);
  }
});

test("alerts: same-line body, lowercase marker, rich inner blocks", () => {
  const same = renderMarkdown("> [!WARNING] Careful with `rm`.\n> Second line.");
  assert.match(same, /<p class="md-alert-t warning">warning<\/p><p>Careful with <code>rm<\/code>\. Second line\.<\/p>/);
  const lower = renderMarkdown("> [!note]\n> quiet");
  assert.match(lower, /<p class="md-alert-t note">note<\/p><p>quiet<\/p>/);
  const rich = renderMarkdown("> [!TIP]\n> Try this:\n>\n> - one\n> - two");
  assert.match(rich, /<p class="md-alert-t tip">tip<\/p><p>Try this:<\/p><ul><li>one<\/li><li>two<\/li><\/ul>/,
    "list inside alert survives (slice-13 inner blocks)");
  const link = renderMarkdown("> [!IMPORTANT]\n> See [docs](https://example.com/x).");
  assert.match(link, /<a href="https:\/\/example\.com\/x"[^>]*>docs<\/a>/);
});

test("alerts: unknown, non-leading, fenced and plain quotes stay literal", () => {
  const unknown = renderMarkdown("> [!FOO]\n> body");
  assert.ok(!unknown.includes("md-alert-t"), "unknown kind is not an alert");
  assert.match(unknown, /\[!FOO\]/);
  const mid = renderMarkdown("> intro first\n> [!NOTE]\n> body");
  assert.ok(!mid.includes("md-alert-t"), "marker must lead the quote");
  const headed = renderMarkdown("> ## Head\n> [!NOTE] body");
  assert.ok(!headed.includes("md-alert-t"), "marker after heading is not an alert");
  const fenced = renderMarkdown("```\n> [!NOTE] code\n```");
  assert.match(fenced, /&gt; \[!NOTE\] code/, "fenced marker stays raw code");
  assert.ok(!fenced.includes("md-alert-t"));
  const plain = renderMarkdown("> quoted **words**");
  assert.match(plain, /<blockquote><p>quoted <strong>words<\/strong><\/p><\/blockquote>/,
    "plain quote unchanged");
  const outside = renderMarkdown("[!NOTE] not a quote");
  assert.ok(!outside.includes("md-alert-t"), "marker outside quote stays prose");
});

test("__bold__: strong parity with **bold**, code spans protected", () => {
  const out = renderMarkdown("__ship it__ and **also bold** and _quiet em_");
  assert.match(out, /<strong>ship it<\/strong>/);
  assert.match(out, /<strong>also bold<\/strong>/, "asterisk bold unchanged");
  assert.match(out, /<em>quiet em<\/em>/, "single underscore em unchanged");
  const code = renderMarkdown("Use `__init__` literally, __really__.");
  assert.match(code, /<code>__init__<\/code>/, "code span not bolded");
  assert.match(code, /<strong>really<\/strong>/);
  const inAlert = renderMarkdown("> [!CAUTION]\n> __Do not__ force-push.");
  assert.match(inAlert, /<p><strong>Do not<\/strong> force-push\.<\/p>/);
});

test("XSS: alerts and __bold__ cannot inject markup", () => {
  const out = renderMarkdown(
    "> [!NOTE]\n> <script>alert(1)</script> [x](javascript:alert(2))\n\n__<img src=x onerror=alert(3)>__");
  assert.ok(!out.includes("<script"), out);
  assert.ok(!out.includes("<img"), out);
  assert.ok(!out.includes('href="javascript:'), out);
  assert.ok(!out.includes("\uE000"), "no placeholder glyph leak");
});

test("slice-14 CSS layer: cascade-last, warm-only, alert card finish", () => {
  assert.ok(layer.length > 400, "slice-14 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 14") > css.indexOf("Premium custom UI slice 13"),
    "slice 14 layers after slice 13");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-14 layer`);
  }
  assert.match(layer, /blockquote:has\(>\.md-alert-t\)\)\{[^}]*border-radius:/, "alert card designed");
  assert.match(layer, /:where\(\.md-alert-t\)\{[^}]*text-transform:capitalize/, "alert title designed");
  assert.match(layer, /\.md-alert-t\.warning/, "warning variant designed");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.ok(sw.includes("premium-ui14"), "sw cache bumped for slice 14");
});
