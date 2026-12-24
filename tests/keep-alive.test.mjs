/* Keep-alive honesty: Wake Lock for long browser runs, visible badge,
   honest >1h warning, fallback when unsupported/denied, release on
   finish. Run: node tests/keep-alive.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("landing/index.html");
const studio = read("assets/studio.js");
const css = read("assets/studio.css");
const sw = read("sw.js");
const ka = read("assets/keep-alive.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const keepAliveNeeded = eval("(" + extract(ka, "keepAliveNeeded").replace(/^function keepAliveNeeded/, "function") + ")");
const keepAliveWarningText = eval("(" + extract(ka, "keepAliveWarningText")
  .replace(/^function keepAliveWarningText/, "function") + ")");

assert.equal(keepAliveNeeded({ ms: 10 * 60e3 }), false, "10m needs no wake lock");
assert.equal(keepAliveNeeded({ ms: 60 * 60e3 }), false, "1h boundary needs no warning");
assert.equal(keepAliveNeeded({ ms: 12 * 3600e3 }), true, "overnight needs keep-alive");
assert.equal(keepAliveNeeded({ ms: null }), true, "until-done needs keep-alive");
assert.equal(keepAliveWarningText({ label: "1h", ms: 3600e3 }), "", "no warning at 1h");
const warn = keepAliveWarningText({ label: "Overnight", ms: 12 * 3600e3 });
assert.match(warn, /tab open/i); assert.match(warn, /sleep stops it/i);
assert.match(warn, /Wake Lock/); assert.match(warn, /plug in/i);
assert.match(warn, /Resume from checkpoint/);
assert.match(warn, /UNCERTAIN\/redone/);
assert.match(warn, /daemon runs keep going tab-closed/i);

/* wiring: acquire only for long browser runs, release on finish,
   re-acquire after visibility return, honest fallback states */
assert.match(ka, /navigator\.wakeLock\.request\("screen"\)/);
assert.match(html, /if \(keepAliveNeeded\(preset\)\) void acquireWakeLock\(\)/);
assert.match(html, /function finishRun\(status, output\) \{\s*if \(!active\) return;\s*void releaseWakeLock\(\);/);
assert.match(ka, /visibilitychange/);
assert.match(ka, /keepAlive\.state="unsupported"/);
assert.match(ka, /keepAlive\.state="denied"/);
assert.match(ka, /Wake Lock unavailable here/);
assert.match(ka, /Wake Lock denied/);
assert.match(ka, /Keeping this machine awake — Wake Lock on/);
assert.equal((html.match(/void acquireWakeLock\(\)/g) || []).length + (ka.match(/void acquireWakeLock\(\)/g) || []).length, 2, "acquire only from browser run start + visibility re-acquire");

/* both shells expose warning + badge; warning refreshes with preset */
for (const id of ["keepalive-warning", "keepalive-badge"]) assert.ok(html.includes('id="' + id + '"'), id);
for (const id of ["studio-keepalive-warning", "studio-keepalive-badge"]) assert.ok(studio.includes('id="' + id + '"'), id);
assert.match(html, /renderKeepAliveWarning\(\);/, "preset hint refresh updates warning");
assert.ok(html.includes("assets/keep-alive.js"), "external keep-alive asset loaded");
assert.match(studio, /renderKeepAliveWarning\(\)/, "studio layout refreshes warning");
assert.match(css, /\.keepalive-warning/); assert.match(css, /\.keepalive-badge\.on/);
assert.match(sw, /keep-alive/, "service worker cache bumped");
console.log("keep-alive: ok");
