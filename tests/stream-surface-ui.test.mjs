import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const page = fs.readFileSync(new URL("../stream/index.html", import.meta.url), "utf8");
const low = page.toLowerCase();

test("stream surface: grouped containers, elapsed, collapsed details", () => {
  for (const s of ["data-verb", "elapsed", "<details", "thinking", "browsing", "tooling", "connecting", "checkpointing"])
    assert.ok(low.includes(s), s);
});
test("stream surface: one-row input mode/model/attach/send/stop + slash autocomplete", () => {
  for (const s of ['id="mode"', 'id="model"', 'id="attach"', 'id="send"', 'id="stop"', 'id="palette"', "autocomplete", "/compact", "/summarize", "/goal", "/autonomous", "/revert2checkpoint", "/start", "/stop"])
    assert.ok(low.includes(s.toLowerCase()), s);
});
test("stream surface: trial card honest, keys transition, no pooling claims", () => {
  assert.match(page, /first 10 on us/i);
  assert.match(page, /then your keys/i);
  assert.match(page, /\/winkit\/stream\/trial/, "counter reads server trial status");
  assert.match(page, /id="trialCount"/);
  assert.match(page, /count unknown/i, "honest unknown when signed out/unreachable");
  assert.match(page, /server counter/i);
  assert.doesNotMatch(page, /trial counter[^<]*unwired|unwired[^<]*trial counter/i, "counter no longer labelled unwired");
  assert.ok(!/fleet|pooling|rotat/i.test(page.replace(/no pooling/gi, "")), "no fleet/pooling claims");
  assert.match(page, /consent/i);
  assert.match(page, /secure import/i);
});
test("stream surface: VM/contexts on demand, workspace+settings+admin findable", () => {
  for (const s of ["vm", "contexts", "workspace", "provider", "admin"])
    assert.ok(low.includes(s), s);
  assert.match(page, /href="\/"/);
});
test("stream surface: user text escaped (no raw innerHTML interpolation)", () => {
  assert.ok(!/innerHTML\s*=\s*i>0/.test(page), "old unescaped verb interpolation gone");
  assert.match(page, /textContent/);
  assert.ok(!/\.innerHTML\s*=.*\$\{/.test(page), "no template innerHTML");
});
test("stream surface: honest unwired labels, no fake run", () => {
  assert.match(page, /unwired/i);
  assert.ok(!/queued for agent/i.test(page));
});
