import test from "node:test";
import assert from "node:assert/strict";

const preview = await import("../src/lib/preview.ts");
const {
  parseListeningPorts,
  detectDevPorts,
  isPreviewablePort,
  validateProxyTarget,
  previewProxyUrl,
  rewriteHtmlForPreview,
  shapeConsoleError,
  buildErrorPrompt,
  artifactKind,
  markdownToHtml,
  PREVIEW_MESSAGE_MARKER,
} = preview;

// /proc/net/tcp fixture: 3000 (0BB8) + 5173 (1435) LISTEN, 8080 (1F90) established (01), 5900 (170C) LISTEN.
const PROC_TCP = [
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
  "   0: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345",
  "   1: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12346",
  "   2: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 12347",
  "   3: 0100007F:170C 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12348",
  "garbage row",
  "   4: 00000000:ZZZZ 00000000:0000 0A",
].join("\n");

test("parseListeningPorts extracts only LISTEN ports", () => {
  assert.deepEqual(parseListeningPorts(PROC_TCP), [3000, 5173, 5900]);
  assert.deepEqual(parseListeningPorts(""), []);
  assert.deepEqual(parseListeningPorts("nonsense"), []);
});

test("detectDevPorts puts known dev ports first and drops infra/privileged", () => {
  const found = detectDevPorts([5900, 6080, 9222, 80, 12345, 5173, 3000, 3000]);
  assert.deepEqual(
    found.map((p) => p.port),
    [3000, 5173, 12345],
  );
  assert.equal(found[0].known, true);
  assert.match(found[0].label, /Next/);
  assert.equal(found[2].known, false);
});

test("isPreviewablePort rejects infra and privileged ports", () => {
  for (const bad of [0, 80, 443, 5900, 6080, 9222, 8787, 65536, -1, 3000.5, "3000", null]) {
    assert.equal(isPreviewablePort(bad), false, String(bad));
  }
  assert.equal(isPreviewablePort(3000), true);
});

test("validateProxyTarget accepts detected ports and rebuilds paths", () => {
  assert.deepEqual(validateProxyTarget("3000", [], [3000]), { port: 3000, path: "/" });
  assert.deepEqual(validateProxyTarget("5173", ["assets", "app js.js"], [5173]), {
    port: 5173,
    path: "/assets/app%20js.js",
  });
  assert.deepEqual(validateProxyTarget("3000", ["api", "users"], [3000, 5173]), { port: 3000, path: "/api/users" });
});

test("validateProxyTarget rejects undetected, infra, and traversal targets", () => {
  assert.equal(validateProxyTarget("3000", [], [5173]), null, "not listening");
  assert.equal(validateProxyTarget("5900", [], [5900]), null, "VNC infra");
  assert.equal(validateProxyTarget("9222", [], [9222]), null, "CDP infra");
  assert.equal(validateProxyTarget("80", [], [80]), null, "privileged");
  assert.equal(validateProxyTarget("abc", [], [3000]), null);
  assert.equal(validateProxyTarget("3000", ["..", "etc", "passwd"], [3000]), null);
  assert.equal(validateProxyTarget("3000", ["%2e%2e", "etc"], [3000]), null);
  assert.equal(validateProxyTarget("3000", ["a%2fb"], [3000]), null);
  assert.equal(validateProxyTarget("3000", ["a\\b"], [3000]), null);
  assert.equal(validateProxyTarget("3000", ["a/b"], [3000]), null);
});

test("previewProxyUrl scopes workspace in the path", () => {
  assert.equal(previewProxyUrl("default", 3000), "/api/preview/proxy/default/3000/");
  assert.equal(previewProxyUrl("ws-1", 5173, "/app"), "/api/preview/proxy/ws-1/5173/app");
});

test("rewriteHtmlForPreview injects base + capture script into head", () => {
  const html = "<!doctype html><html><head><title>x</title></head><body>hi</body></html>";
  const out = rewriteHtmlForPreview(html, "/api/preview/proxy/default/3000/");
  assert.ok(out.includes('<base href="/api/preview/proxy/default/3000/">'));
  assert.ok(out.includes(PREVIEW_MESSAGE_MARKER));
  assert.ok(out.indexOf("<base") < out.indexOf("<title>"), "injected before app content");
  const bare = rewriteHtmlForPreview("<p>fragment</p>", "/api/preview/proxy/default/3000/");
  assert.ok(bare.startsWith('<base href="/api/preview/proxy/default/3000/">'));
});

test("shapeConsoleError validates marker and clamps fields", () => {
  assert.equal(shapeConsoleError(null), null);
  assert.equal(shapeConsoleError({ marker: "other", message: "x" }), null);
  assert.equal(shapeConsoleError({ marker: PREVIEW_MESSAGE_MARKER, message: "" }), null);
  const shaped = shapeConsoleError({
    marker: PREVIEW_MESSAGE_MARKER,
    kind: "exception",
    message: "boom",
    stack: "Error: boom\n at f",
    url: "http://x/",
    at: 123,
  });
  assert.deepEqual(shaped, { kind: "exception", message: "boom", stack: "Error: boom\n at f", url: "http://x/", at: 123 });
  const long = shapeConsoleError({ marker: PREVIEW_MESSAGE_MARKER, message: "x".repeat(5000) });
  assert.equal(long.message.length, 2000);
});

test("buildErrorPrompt includes kind, message, and port", () => {
  const prompt = buildErrorPrompt([{ kind: "console.error", message: "fetch failed", at: 1 }], 5173);
  assert.match(prompt, /VM port 5173/);
  assert.match(prompt, /\[console\.error\] fetch failed/);
});

test("artifactKind detects html/svg/markdown only", () => {
  assert.equal(artifactKind("out/index.html"), "html");
  assert.equal(artifactKind("chart.SVG"), "svg");
  assert.equal(artifactKind("report.md"), "markdown");
  assert.equal(artifactKind("data.json"), null);
  assert.equal(artifactKind("script.js"), null);
  assert.equal(artifactKind(""), null);
});

test("markdownToHtml escapes raw HTML and renders structure", () => {
  const html = markdownToHtml('# Title\n\n<script>alert(1)</script>\n\n- **bold** item\n- `code`\n\n```\n<x>\n```');
  assert.ok(html.includes("<h1>Title</h1>"));
  assert.ok(!html.includes("<script>"), "raw HTML escaped");
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<code>code</code>"));
  assert.ok(html.includes("&lt;x&gt;"), "code fence escaped");
  const link = markdownToHtml("[x](javascript:alert(1)) and [ok](https://example.com)");
  assert.ok(!link.includes('href="javascript:'), "non-http links not linked");
  assert.ok(link.includes('href="https://example.com"'));
});

test("rewriteHtmlForPreview injects HMR websocket rewrite only with a daemon target", () => {
  const html = "<html><head><title>x</title></head><body>hi</body></html>";
  const plain = rewriteHtmlForPreview(html, "/api/preview/proxy/default/5173/");
  assert.ok(plain.includes("WS=null"), "WS rewrite inert without daemon target");
  const withWs = rewriteHtmlForPreview(html, "/api/preview/proxy/default/5173/", {
    url: "ws://127.0.0.1:7777/workspaces/default/preview/ws/5173",
    ticket: "t0ken",
  });
  assert.ok(withWs.includes("WSRewrite"));
  assert.ok(withWs.includes("ws://127.0.0.1:7777/workspaces/default/preview/ws/5173"));
  assert.ok(withWs.includes("t0ken"));
});
