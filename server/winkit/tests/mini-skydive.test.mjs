// Mini-Skydive lane: AX snapshot + diff + screenshot-fallback decision +
// persistent-CDP agent tool wiring, measured against the screenshot path.
// Fixtures only (no Chromium in CI): latency is formatter CPU, token cost is
// chars/4 estimate vs a representative 1280x800 JPEG screenshot payload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import fast from "../vm/browser-fast.cjs";
import { BrowserOperator, normalizeAxNodes } from "../daemon/computer/browser-operator.mjs";

const axNode = (role, name, backendDOMNodeId, extra = {}) => ({
  nodeId: String(backendDOMNodeId),
  backendDOMNodeId,
  role: { type: "role", value: role },
  name: { type: "computedString", value: name },
  properties: extra.properties || [],
  ...(extra.value !== undefined ? { value: { type: "string", value: extra.value } } : {}),
  ...(extra.ignored ? { ignored: true } : {}),
});

function fixtureNodes(n = 150, changedValue = null) {
  const nodes = [axNode("WebArea", "Fixture", 1), axNode("generic", "", 2), axNode("StaticText", "hello", 3)];
  for (let i = 0; i < n; i++) {
    if (i % 3 === 0) nodes.push(axNode("button", "Action " + i, 100 + i));
    else if (i % 3 === 1) nodes.push(axNode("textbox", "Field " + i, 100 + i, { value: i === 1 && changedValue != null ? changedValue : "v" + i }));
    else nodes.push(axNode("link", "Link " + i, 100 + i));
  }
  nodes.push(axNode("button", "Hidden", 999, { ignored: true }));
  nodes.push(axNode("textbox", "Password", 998, { value: "••••••" }));
  return nodes;
}

test("formatAxSnapshot: interactive only, @eN refs, backendNodeId refMap, masked value redacted", () => {
  const snap = fast.formatAxSnapshot(fixtureNodes(30), { url: "https://example.com/", title: "Fixture" });
  assert.equal(snap.source, "ax");
  assert.equal(snap.count, 31); // 30 + password field; WebArea/generic/StaticText/ignored dropped
  assert.equal(snap.elements[0].ref, "@e1");
  assert.equal(snap.refMap["@e1"].backendNodeId, 100);
  assert.match(snap.text, /@e1 button "Action 0"/);
  assert.doesNotMatch(snap.text, /Hidden/);
  assert.doesNotMatch(snap.text, /•/);
  assert.match(snap.text, /\[sensitive\]/);
});

test("AX diff: one changed value in 150 elements is a small fraction of full", () => {
  const a = fast.formatAxSnapshot(fixtureNodes(150), { url: "https://example.com/" });
  const b = fast.formatAxSnapshot(fixtureNodes(150, "typed!"), { url: "https://example.com/" });
  const d = fast.diffCompactSnapshots(a, b);
  assert.equal(d.diffable, true);
  assert.equal(d.changed, 1);
  assert.match(d.text, /typed!/);
  assert.ok(d.text.length < a.text.length * 0.05, `diff ${d.text.length} vs full ${a.text.length}`);
});

test("screenshot fallback decision: empty/canvas/unnamed only", () => {
  const empty = fast.formatAxSnapshot([axNode("WebArea", "x", 1)], { url: "https://e.com/" });
  assert.equal(fast.needsScreenshotFallback(empty).needed, true);
  const canvas = fast.formatAxSnapshot(fixtureNodes(3), { url: "https://e.com/", canvas: 2 });
  assert.equal(fast.needsScreenshotFallback(canvas).needed, false); // 4 named controls is enough
  const canvasOnly = fast.formatAxSnapshot([axNode("button", "Play", 5)], { url: "https://e.com/", canvas: 1 });
  assert.equal(fast.needsScreenshotFallback(canvasOnly).reason, "canvas");
  const unnamed = fast.formatAxSnapshot([axNode("button", "", 5), axNode("button", "", 6), axNode("link", "x", 7)], { url: "https://e.com/" });
  assert.equal(fast.needsScreenshotFallback(unnamed).reason, "unnamed");
  const healthy = fast.formatAxSnapshot(fixtureNodes(30), { url: "https://e.com/" });
  assert.equal(fast.needsScreenshotFallback(healthy).needed, false);
});

test("resolveTarget: AX backendNodeId refs pass through for CDP actuation", () => {
  const snap = fast.formatAxSnapshot(fixtureNodes(3), { url: "https://e.com/" });
  assert.equal(fast.resolveTarget("@e2", snap.refMap), "@e2");
  assert.throws(() => fast.resolveTarget("@e99", snap.refMap), /unknown ref/);
});

test("MEASURE ax vs screenshot path (fixture)", () => {
  const nodes = fixtureNodes(150);
  const t0 = performance.now();
  let snap;
  for (let i = 0; i < 200; i++) snap = fast.formatAxSnapshot(nodes, { url: "https://example.com/" });
  const axMs = (performance.now() - t0) / 200;
  const b = fast.formatAxSnapshot(fixtureNodes(150, "x"), { url: "https://example.com/" });
  const diff = fast.diffCompactSnapshots(snap, b);
  // Representative screenshot payload: 1280x800 JPEG q55 ≈ 90KB binary → 120k base64 chars.
  // Vision token cost is model-side (~1.1k tok at that size on common grids); payload
  // chars are the transport/context upper bound if inlined as text.
  const shotB64Chars = 120_000;
  const est = (chars) => Math.ceil(chars / 4);
  console.log(`MEASURE mini-skydive ax-full chars=${snap.text.length} tok~${est(snap.text.length)} ax-diff chars=${diff.text.length} tok~${est(diff.text.length)} screenshot-b64 chars=${shotB64Chars} tok~${est(shotB64Chars)} format-ms=${axMs.toFixed(3)}`);
  assert.ok(snap.text.length < shotB64Chars / 10);
  assert.ok(diff.text.length < snap.text.length / 20);
  assert.ok(axMs < 5, `format ${axMs}ms`);
});

test("operator action=ax: diff + screenshot fallback when AX empty", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ax-"));
  let axCalls = 0;
  const driver = {
    async ax() {
      axCalls++;
      return axCalls < 3
        ? { url: "https://example.com/", title: "F", canvas: 0, nodes: fixtureNodes(30) }
        : { url: "https://example.com/canvas", title: "C", canvas: 1, nodes: [axNode("WebArea", "C", 1)] };
    },
    async screenshot() { return { mime: "image/jpeg", data: "Zm9v" }; },
    async close() {},
  };
  const op = new BrowserOperator({ root, workspaceId: "default", driverFactory: async () => driver });
  const first = await op.act({ action: "ax" });
  assert.equal(first.ax.source, "ax");
  assert.equal(first.ax.count, 31);
  assert.equal(first.screenshot, undefined);
  const second = await op.act({ action: "ax", diff: true });
  assert.equal(second.ax.diff, true);
  assert.equal(second.ax.unchanged, 31);
  const third = await op.act({ action: "ax", screenshot: "auto" });
  assert.equal(third.ax.fallback, "empty");
  assert.ok(third.screenshot?.dataUrl?.startsWith("data:image/jpeg;base64,"));
  await op.stop();
});

test("normalizeAxNodes matches fast formatter element shape", () => {
  const els = normalizeAxNodes(fixtureNodes(3));
  assert.equal(els.length, 4);
  assert.deepEqual(Object.keys(els[0]).sort(), ["backendNodeId", "label", "ref", "role", "selector"]);
});
