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


/* --- custom/local endpoint: locality comes from the entered base ---
   +Custom endpoint starts with an empty catalog api and a generic name,
   so judging locality by provider id/name alone refused every keyless
   loopback/LAN server (Ollama/LMStudio/vLLM on this or another machine)
   even though safeProviderBase explicitly allows keyless LAN http. */
const isLocalBase = load("isLocalBase");
const localityDecision = load("localityDecision");
for (const base of ["http://localhost:11434/v1", "http://127.0.0.1:1234/v1",
  "http://[::1]:8080/v1", "http://192.168.1.50:8080/v1", "http://10.0.0.9:8000/v1",
  "http://172.16.0.9:8000/v1", "http://100.64.1.2:11434/v1", "http://my-mac.local:1234/v1",
  "https://localhost:8443/v1"])
  assert.equal(isLocalBase(base), true, base + " is a local base");
for (const base of ["https://api.groq.com/openai/v1", "http://8.8.8.8/v1",
  "http://172.32.0.9/v1", "http://100.128.0.9/v1", "http://localhost.evil.example/v1",
  "http://localhost@evil.example/v1", "not a url", ""])
  assert.equal(isLocalBase(base), false, base + " is not a local base");

let loc = localityDecision({ providerLocal: false, providerKind: "paid",
  base: "http://192.168.1.50:11434/v1", key: "", custom: true });
assert.deepEqual(loc, { local: true, notFree: false },
  "keyless custom LAN endpoint connects as local, not paid");
assert.equal(connectDecision({ local: loc.local, key: "", model: "llama", probe: true }).ok, true,
  "keyless custom LAN probe is allowed (model discovery)");

loc = localityDecision({ providerLocal: false, providerKind: "paid",
  base: "http://localhost:4000/v1", key: "sk-proxy", custom: true });
assert.deepEqual(loc, { local: false, notFree: true },
  "keyed local proxy keeps its key and paid honesty (run path drops keys for local)");

loc = localityDecision({ providerLocal: false, providerKind: "paid",
  base: "http://localhost:4000/v1", key: "", custom: false });
assert.deepEqual(loc, { local: true, notFree: true },
  "catalog paid provider repointed at a local proxy: keyless usable, never relabeled free");

loc = localityDecision({ providerLocal: false, providerKind: "free",
  base: "https://api.example.com/v1", key: "", custom: false });
assert.deepEqual(loc, { local: false, notFree: false },
  "keyless cloud stays non-local (connectDecision still refuses it)");

assert.ok(picker.includes("localityDecision("), "guard consults localityDecision");
assert.ok(picker.includes("local: c.local"), "picker persists base-derived local flag");

console.log("provider-picker-connect: ok");

/* --- orphan probe: closing/Esc/pasting a second provider mid-probe must
   invalidate the in-flight probe; a stale completion may not save a key,
   switch the active provider, write status into the new detail, or close
   the dialog over the user's second connect --- */
assert.ok(picker.includes("probeGeneration"), "probe carries a generation token");
assert.ok((picker.match(/if \(stale\(\)\) return;/g) || []).length >= 2,
  "stale probe bails after fetch and after body read, before save");
assert.match(picker, /addEventListener\("close"[^;]*probeGeneration\+\+/,
  "dialog close (X or Esc) invalidates an in-flight probe");
assert.match(picker, /function renderDetail\([^)]*\) \{\s*probeGeneration\+\+/,
  "opening another provider detail supersedes an in-flight probe");
assert.match(picker, /function renderList\(\) \{\s*probeGeneration\+\+/,
  "returning to the list supersedes an in-flight probe");

/* --- disclosure must be visible: save(offered) closed the dialog before
   the probe appended the substitution note, and the storage-persist
   warning was likewise hidden by the close. Close only on a clean,
   exactly-as-picked, persisted probe connection. --- */
const connectCloseDecision = load("connectCloseDecision");
assert.equal(connectCloseDecision({ offered: true, substituted: false, persistFailed: false }), true,
  "clean probe connect closes to the task bar");
assert.equal(connectCloseDecision({ offered: true, substituted: true, persistFailed: false }), false,
  "model substitution stays open so the note is actually seen");
assert.equal(connectCloseDecision({ offered: true, substituted: false, persistFailed: true }), false,
  "storage-persist failure stays open so the warning is actually seen");
assert.equal(connectCloseDecision({ offered: false, substituted: false, persistFailed: false }), false,
  "save-without-probe never auto-closes");
assert.ok(picker.includes("connectCloseDecision("), "save consults connectCloseDecision");
assert.ok(!picker.includes('statusEl.textContent += " Probe OK'),
  "probe note is composed before save/close, not appended into a closed dialog");

/* --- post-connect studio refresh + custom model + catalog race ---
   Picker save/disconnect only refreshed the legacy shell; studio kept
   "No model yet" after connect (and "ready" after disconnect), close
   focused the inert legacy #task, custom endpoints could not type a
   model id (sole __custom option, input hidden, onchange never fires),
   and renderList crashed on null catalog during load. */
const studio = read("assets/studio.js");
assert.ok((picker.match(/winkit:provider-changed/g) || []).length >= 2,
  "picker save AND disconnect emit winkit:provider-changed");
assert.match(studio, /addEventListener\("winkit:provider-changed"/,
  "studio listens for provider changes");
assert.match(studio, /winkit:provider-changed[\s\S]{0,200}layout\(\)[\s\S]{0,80}renderFirstRun\(\)/,
  "studio refreshes engine label/Start and first-run on provider change");
assert.ok(picker.includes('getElementById("prompt")'),
  "probe-connect close focuses studio #prompt when present");
assert.match(picker, /pp-model-custom"\)\.hidden = \$id\("pp-model"\)\.value !== "__custom"/,
  "custom model input unhidden at render when __custom is the selected/sole option");
assert.match(picker, /function renderList\(\) \{[\s\S]{0,300}if \(!catalog\)/,
  "renderList guards null catalog during load");
assert.ok(picker.includes("detailOpen"),
  "catalog load resolution does not wipe an open detail form");
