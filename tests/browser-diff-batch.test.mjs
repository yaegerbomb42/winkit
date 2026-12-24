// Token-efficiency slice: signed-in browser operator snapshot diff + batch.
// The VM fast path (vm/browser-fast.cjs) already diffs; the daemon operator
// returned the full DOM (<=120 elements + <=12000 chars text) on every call
// and took one action per round trip. These tests pin the wired behavior:
// diff elides unchanged @eN elements + unchanged page text, batch executes
// many steps in one call and returns ONE diff, @refs resolve for click/type,
// and the consequential-approval gate sees inside batches.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BrowserOperator, BrowserOperatorError, diffDomSnapshots, isConsequentialBrowserAction,
} from "../daemon/computer/browser-operator.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-browser-diff-"));

// 150-element page fixture; `mutate` edits the element list / text.
function fixtureDom(mutate) {
  const elements = [];
  for (let i = 0; i < 150; i++) {
    elements.push({
      selector: "#field-" + i,
      label: "Field number " + i + " label",
      role: i % 3 === 0 ? "button" : "textbox",
      value: "value-" + i,
    });
  }
  const dom = {
    url: "https://example.com/app",
    title: "Fixture App",
    text: "lorem ipsum dolor sit amet ".repeat(160).slice(0, 4000),
    elements,
  };
  if (mutate) mutate(dom);
  return dom;
}

function fakeDriver(domQueue) {
  const calls = [];
  let domCalls = 0;
  return {
    calls,
    async navigate(url) { calls.push(["navigate", url]); return { url, title: "Fixture App" }; },
    async dom() {
      const dom = typeof domQueue === "function" ? domQueue(domCalls) : domQueue[Math.min(domCalls, domQueue.length - 1)];
      domCalls++;
      return structuredClone(dom);
    },
    async click(selector) { calls.push(["click", selector]); return { url: "https://example.com/app", title: "Fixture App" }; },
    async type(selector, text) { calls.push(["type", selector, text]); return { url: "https://example.com/app", title: "Fixture App" }; },
    async key(key) { calls.push(["key", key]); return { url: "https://example.com/app", title: "Fixture App" }; },
    async scroll(dy) { calls.push(["scroll", dy]); return { url: "https://example.com/app", title: "Fixture App" }; },
    async labelFor(selector) { return selector === "#buy" ? "Buy now" : "Go"; },
    async close() { calls.push(["close"]); },
  };
}

async function operatorWith(driver) {
  const op = new BrowserOperator({ root: tmp(), workspaceId: "default", driverFactory: async () => driver });
  await op.start();
  return op;
}

test("diff: 150-element snapshot, 1 change -> only changed @eN returned, text elided, measured", async () => {
  const before = fixtureDom();
  const after = fixtureDom((d) => { d.elements[42].value = "value-42-EDITED"; });
  const op = await operatorWith(fakeDriver([before, after]));
  const full = await op.act({ action: "dom", diff: true });
  assert.equal(full.dom.diff, false, "first snapshot is full (nothing to diff against)");
  assert.equal(full.dom.elements.length, 150);
  assert.equal(full.dom.elements[42].ref, "@e43");
  const second = await op.act({ action: "dom", diff: true });
  assert.equal(second.dom.diff, true);
  assert.equal(second.dom.unchanged, 149);
  assert.equal(second.dom.changed.length, 1);
  assert.equal(second.dom.changed[0].ref, "@e43");
  assert.equal(second.dom.changed[0].value, "value-42-EDITED");
  assert.equal(second.dom.added.length, 0);
  assert.equal(second.dom.removed.length, 0);
  assert.equal(second.dom.text, null, "unchanged page text is elided");
  assert.equal(second.dom.textUnchanged, true);
  // Honest fixture measurement: JSON chars the model would receive, and a
  // chars/4 token ESTIMATE (not a tokenizer count).
  const fullChars = JSON.stringify(full.dom).length;
  const diffChars = JSON.stringify(second.dom).length;
  console.log("MEASURE browser-diff " + JSON.stringify({
    elements: 150, changed: 1, fullChars, diffChars,
    fullTokensEst: Math.ceil(fullChars / 4), diffTokensEst: Math.ceil(diffChars / 4),
    savedPct: Math.round((1 - diffChars / fullChars) * 1000) / 10,
  }));
  assert.ok(diffChars < fullChars * 0.05, `diff ${diffChars} chars vs full ${fullChars}`);
});

test("diff: add/remove/url-change and legacy full dom shape", async () => {
  const a = fixtureDom();
  const b = fixtureDom((d) => {
    d.elements.splice(0, 1);
    d.elements.push({ selector: "#new", label: "Brand new", role: "button", value: "" });
    d.text = "totally different page text";
  });
  const c = fixtureDom((d) => { d.url = "https://example.com/other"; });
  const op = await operatorWith(fakeDriver([a, b, c, c]));
  await op.act({ action: "dom", diff: true });
  const second = await op.act({ action: "dom", diff: true });
  assert.equal(second.dom.added.length, 1);
  assert.equal(second.dom.added[0].label, "Brand new");
  assert.equal(second.dom.removed.length, 1);
  assert.equal(second.dom.text, "totally different page text", "changed text is included");
  const third = await op.act({ action: "dom", diff: true });
  assert.equal(third.dom.diff, false, "URL change forces a full snapshot");
  assert.equal(third.dom.elements.length, 150);
  const legacy = await op.act({ action: "dom" });
  assert.equal(legacy.dom.elements.length, 150, "no diff flag = legacy full shape");
  assert.equal(typeof legacy.dom.text, "string");
  assert.equal(legacy.dom.elements[0].ref, "@e1", "refs are additive on the legacy shape");
});

test("diffDomSnapshots pure: refuses cross-url, identity is role+label occurrence", () => {
  const snap = (url, els) => ({ url, title: "t", text: "x", elements: els.map((e, i) => ({ ref: "@e" + (i + 1), ...e })) });
  const prev = snap("https://a.test/", [{ selector: "#a", label: "Go", role: "button", value: "" }]);
  assert.equal(diffDomSnapshots(prev, snap("https://b.test/", [])).diffable, false);
  const next = snap("https://a.test/", [{ selector: "#a2", label: "Go", role: "button", value: "" }]);
  const d = diffDomSnapshots(prev, next);
  assert.equal(d.diffable, true);
  assert.equal(d.changed.length, 1, "selector move under same role+label is a change, carrying the new ref");
});

test("@ref resolution: click/type by @eN, unknown ref refused", async () => {
  const driver = fakeDriver([fixtureDom()]);
  const op = await operatorWith(driver);
  await op.act({ action: "dom", diff: true });
  await op.act({ action: "click", selector: "@e43" });
  await op.act({ action: "type", selector: "@e2", text: "hi" });
  assert.deepEqual(driver.calls.filter((c) => c[0] === "click"), [["click", "#field-42"]]);
  assert.deepEqual(driver.calls.filter((c) => c[0] === "type"), [["type", "#field-1", "hi"]]);
  await assert.rejects(() => op.act({ action: "click", selector: "@e999" }), /unknown ref @e999/);
  assert.equal(await op.labelFor("@e43"), "Go", "labelFor resolves refs (approval gate path)");
});

test("batch: many steps, one call, one trailing diff; abort marks rest skipped", async () => {
  const before = fixtureDom();
  const after = fixtureDom((d) => { d.elements[1].value = "typed"; });
  const driver = fakeDriver([before, after, after]);
  const op = await operatorWith(driver);
  await op.act({ action: "dom", diff: true });
  const r = await op.act({
    action: "batch",
    steps: [
      { action: "type", selector: "@e2", text: "typed" },
      { action: "key", key: "Tab" },
      { action: "scroll", dy: 300 },
      { action: "wait", ms: 1 },
      { action: "click", selector: "@e4" },
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.steps.length, 5);
  assert.ok(r.steps.every((s) => s.ok));
  assert.equal(r.dom.diff, true, "batch returns one diff snapshot, not five DOM dumps");
  assert.equal(r.dom.changed.length, 1);
  assert.deepEqual(driver.calls.map((c) => c[0]), ["type", "key", "scroll", "click"]);

  const bad = await op.act({
    action: "batch",
    steps: [{ action: "click", selector: "@e999" }, { action: "key", key: "Enter" }],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.steps[0].ok, false);
  assert.equal(bad.steps[1].skipped, true);
});

test("batch validation: caps, SSRF navigate, unknown step action", async () => {
  const op = await operatorWith(fakeDriver([fixtureDom()]));
  await assert.rejects(() => op.act({ action: "batch", steps: [] }), BrowserOperatorError);
  await assert.rejects(
    () => op.act({ action: "batch", steps: Array.from({ length: 26 }, () => ({ action: "key", key: "Tab" })) }),
    /at most 25/,
  );
  await assert.rejects(
    () => op.act({ action: "batch", steps: [{ action: "navigate", url: "http://127.0.0.1:7777/" }] }),
    BrowserOperatorError,
  );
  await assert.rejects(
    () => op.act({ action: "batch", steps: [{ action: "eval", script: "1" }] }),
    BrowserOperatorError,
  );
  await assert.rejects(
    () => op.act({ action: "batch", steps: [{ action: "wait", ms: 99999 }] }),
    BrowserOperatorError,
  );
});

test("approval gate sees inside batch: consequential click step classified, canonical payload stable", async () => {
  const driver = fakeDriver([fixtureDom()]);
  const op = await operatorWith(driver);
  await op.act({ action: "dom", diff: true });
  const benign = await op.batchGate([{ action: "type", selector: "@e2", text: "x" }, { action: "key", key: "Tab" }]);
  assert.equal(benign.consequential, false);
  const risky = await op.batchGate([{ action: "type", selector: "@e2", text: "x" }, { action: "click", selector: "#buy" }]);
  assert.equal(risky.consequential, true);
  assert.equal(risky.label, "Buy now");
  assert.deepEqual(risky.canonical[1], { action: "click", selector: "#buy" });
  assert.equal(isConsequentialBrowserAction({ action: "batch", consequential: true }), true);
  assert.equal(isConsequentialBrowserAction({ action: "batch", steps: [] }), false,
    "batch classification is via batchGate labels, not the bare action name");
});

test("morph: first act after start reports browser-operator engagement once", async () => {
  const op = await operatorWith(fakeDriver([fixtureDom()]));
  const first = await op.act({ action: "dom", diff: true });
  assert.deepEqual(first.morph, { form: "browser-operator", engaged: true });
  const second = await op.act({ action: "dom", diff: true });
  assert.equal(second.morph, undefined);
  await op.stop();
  await op.start();
  const again = await op.act({ action: "dom", diff: true });
  assert.deepEqual(again.morph, { form: "browser-operator", engaged: true });
});

test("batch diffSource ax: one trailing AX diff, no DOM dump (lane G gap)", async () => {
  const axNode = (name, id, value) => ({
    nodeId: String(id), backendDOMNodeId: id,
    role: { type: "role", value: "textbox" },
    name: { type: "computedString", value: name },
    properties: [],
    ...(value !== undefined ? { value: { type: "string", value } } : {}),
  });
  let axCalls = 0;
  const driver = fakeDriver([fixtureDom()]);
  driver.ax = async () => {
    axCalls++;
    return { url: "https://example.com/app", title: "Fixture App", canvas: 0,
      nodes: [axNode("Field 1", 101, axCalls > 1 ? "typed" : "v1"), axNode("Field 2", 102, "v2")] };
  };
  const op = await operatorWith(driver);
  await op.act({ action: "ax", diff: true });
  const r = await op.act({
    action: "batch", diffSource: "ax",
    steps: [{ action: "key", key: "Tab" }, { action: "wait", ms: 1 }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.dom, undefined, "AX trailer replaces the DOM dump");
  assert.equal(r.ax.source, "ax");
  assert.equal(r.ax.diff, true);
  assert.equal(r.ax.changed.length, 1);
  assert.equal(r.url, "https://example.com/app");
  // Default batch shape unchanged (DOM trailer).
  const legacy = await op.act({ action: "batch", steps: [{ action: "key", key: "Tab" }] });
  assert.ok(legacy.dom, "default batch still trails DOM");
  assert.equal(legacy.ax, undefined);
});
