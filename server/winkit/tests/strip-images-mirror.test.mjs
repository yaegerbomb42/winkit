import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (queued triage after #768): server
// stripImagesForTextModel recurses nested content, strips image_url
// blocks, any images[] array, and falls back to c.source for the
// placeholder. The apps daemon only stripped top-level image blocks
// and tool_result.images, so a text-only model on the local daemon
// could still receive raw image payloads nested in tool_result
// content or as image_url — violating the no-raw-images-to-text-only
// hard rule.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-strip-images-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const img = () => ({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_1x1 } });

test("apps stripImagesForTextModel strips nested tool_result content images", () => {
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "observed" }, img()] },
  ] }] };
  const { req: out, replaced } = daemon.stripImagesForTextModel(req, "mercury-3");
  assert.equal(replaced, 1);
  const flat = JSON.stringify(out);
  assert.ok(!flat.includes(PNG_1x1), "raw image data never reaches text-only model");
  assert.match(flat, /cannot see images/);
  assert.match(flat, /observed/, "semantic text preserved");
});

test("apps stripImagesForTextModel strips image_url blocks", () => {
  const req = { messages: [{ role: "user", content: [
    { type: "text", text: "look" },
    { type: "image_url", image_url: { url: "data:image/png;base64," + PNG_1x1 } },
  ] }] };
  const { req: out, replaced } = daemon.stripImagesForTextModel(req, "mercury-3");
  assert.equal(replaced, 1);
  assert.ok(!JSON.stringify(out).includes(PNG_1x1));
  assert.match(JSON.stringify(out), /cannot see images/);
});

test("apps stripImagesForTextModel strips images[] on any block and deeply nested groups", () => {
  const req = { messages: [{ role: "user", content: [
    { type: "group", content: [{ type: "note", text: "n", images: [{ data: PNG_1x1, mediaType: "image/png" }] }] },
  ] }] };
  const { req: out, replaced } = daemon.stripImagesForTextModel(req, "mercury-3");
  assert.equal(replaced, 1);
  assert.ok(!JSON.stringify(out).includes(PNG_1x1));
  assert.match(JSON.stringify(out), /cannot see images/);
});

test("apps stripImagesForTextModel no-image request is unchanged", () => {
  const req = { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
  const { req: out, replaced } = daemon.stripImagesForTextModel(req, "mercury-3");
  assert.equal(replaced, 0);
  assert.equal(out, req);
});
