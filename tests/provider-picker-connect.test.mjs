/* Provider-picker connect honesty: Save/Probe must not claim "Connected"
   with no key (non-local) or no model, disconnect must clear the active
   provider + validated models, and the probe fetch must be bounded
   (timeout + body cap) so a hung/hostile endpoint cannot wedge setup.
   Run: node tests/provider-picker-connect.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const picker = read("assets/provider-picker.js");
const sw = read("sw.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in provider-picker.js");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0)
      return (src.slice(Math.max(0, start - 6), start) === "async " ? "async " : "") + src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const load = (name) => eval("(" + extract(picker, name)
  .replace(new RegExp("^function " + name), "function") + ")");

const connectDecision = load("connectDecision");
const afterDisconnect = load("afterDisconnect");

/* --- no key, non-local: never "connected", probe or save --- */
let d = connectDecision({ local: false, key: "", model: "m1", probe: false });
assert.equal(d.ok, false, "keyless cloud save refused");
assert.match(d.reason, /key/i);
d = connectDecision({ local: false, key: "  ", model: "m1", probe: true });
assert.equal(d.ok, false, "whitespace key is no key");

/* --- no model: save refused; probe may discover one --- */
d = connectDecision({ local: false, key: "k", model: "", probe: false });
assert.equal(d.ok, false, "model-less save refused");
assert.match(d.reason, /model/i);
d = connectDecision({ local: true, key: "", model: "", probe: true });
assert.equal(d.ok, true, "local probe may discover the model list");
d = connectDecision({ local: true, key: "", model: "", probe: false });
assert.equal(d.ok, false, "local save still needs a model");

/* --- happy paths --- */
assert.equal(connectDecision({ local: false, key: "k", model: "m", probe: false }).ok, true);
assert.equal(connectDecision({ local: true, key: "", model: "llama", probe: false }).ok, true,
  "local keyless with model is a real save");

/* --- disconnect clears active provider/model only when it was active --- */
assert.deepEqual(afterDisconnect({ providerId: "groq", model: "m" }, "groq"),
  { providerId: "gemini", model: "" }, "disconnecting active provider resets active route");
assert.deepEqual(afterDisconnect({ providerId: "groq", model: "m" }, "zai"),
  { providerId: "groq", model: "m" }, "disconnecting another provider keeps active route");

/* --- wiring: guard uses the decision, disconnect clears validated,
       probe is timeout/body bounded and single-flight --- */
assert.ok(picker.includes("connectDecision("), "guard consults connectDecision");
assert.ok(picker.includes("delete settings.validated[p.id]"),
  "disconnect clears validated models (local readiness)");
assert.ok(picker.includes("afterDisconnect("), "disconnect resets active route");
assert.ok(picker.includes("AbortController"), "probe fetch has a timeout");
assert.match(picker, /probe.*timed out|timed out.*probe/i, "probe timeout says so");
assert.ok(!picker.includes("await r.json()"), "probe body is read capped, not r.json() unbounded");
assert.ok(picker.includes("pp-probe\").disabled"), "probe is single-flight (buttons disabled)");
assert.match(picker, /not probed|not validated/i,
  "save-without-probe does not claim a verified connection");

/* --- shell change ships with a cache bump --- */
assert.ok(!sw.includes("growth-honest-surfaces-cpst\""),
  "sw cache version bumped for picker change");

/* --- body cap must bound memory while reading, not after buffering ---
   r.text() on a hostile/hung endpoint buffers the whole body before any
   length check runs; the cap has to cancel the stream as soon as the
   limit is crossed. */
const readBodyCapped = load("readBodyCapped");
{
  let pulls = 0, cancelled = false;
  const chunk = new Uint8Array(600).fill(97);
  const hostile = { body: { getReader: () => ({
    read: async () => (++pulls > 100 ? { done: true } : { done: false, value: chunk }),
    cancel: async () => { cancelled = true; },
  }) } };
  await assert.rejects(() => readBodyCapped(hostile, 1024), /too large/);
  assert.ok(cancelled, "over-cap stream is cancelled, not drained");
  assert.ok(pulls <= 3, "reading stops at the cap (pulls=" + pulls + "), body never fully buffered");
}
{
  const ok = { body: { getReader: () => {
    const parts = [new TextEncoder().encode('{"da'), new TextEncoder().encode('ta":[]}')];
    return { read: async () => parts.length ? { done: false, value: parts.shift() } : { done: true },
             cancel: async () => {} };
  } } };
  assert.equal(await readBodyCapped(ok, 1024), '{"data":[]}', "under-cap body decodes intact");
  const noStream = { text: async () => "x".repeat(2048) };
  await assert.rejects(() => readBodyCapped(noStream, 1024), /too large/,
    "no-stream fallback still enforces the cap");
}
assert.equal(picker.split("await r.text()").length - 1, 1,
  "only readBodyCapped's no-stream fallback may call r.text(); catalog + probe stream through the cap");

/* --- probe must not silently substitute a different model --- */
assert.match(picker, /not offered|switched/i,
  "probe discloses when the picked model was not offered and another was saved");

console.log("provider-picker-connect: ok");
