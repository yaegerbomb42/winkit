import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (queued triage after #776/#781): apps
// eventText/countImages already skip null/non-object content blocks,
// the server daemon does not — a malformed/hostile run frame with a
// null block crashes summarizeContextEvent (context accounting on the
// long-run path). summarizeContextEvent itself throws on a null event
// in both mirrors. cachedTokensFromUsage trusts upstream usage counts:
// server returns Infinity/uncapped/fractional values into receipts and
// ledgers, apps only guards finiteness. estimateCanonicalTokens throws
// on null tool/message entries, non-array tools/messages/content, and
// circular inputSchema/block structures in both mirrors.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-null-guards-home-"));
const server = await import("../public/winkit.mjs");
const apps = await import("../../../apps/winkit/public/winkit.mjs");

const EMPTY = { text: "", tokens: 0, chars: 0, images: 0, toolResult: false };

for (const [label, daemon] of [["server", server], ["apps", apps]]) {
  test(`${label} summarizeContextEvent tolerates null/non-object events`, () => {
    assert.deepEqual(daemon.summarizeContextEvent(null), EMPTY);
    assert.deepEqual(daemon.summarizeContextEvent(undefined), EMPTY);
    assert.deepEqual(daemon.summarizeContextEvent("frame"), EMPTY);
    assert.deepEqual(daemon.summarizeContextEvent(42), EMPTY);
  });

  test(`${label} summarizeContextEvent tolerates null/string/number content blocks`, () => {
    const ev = { type: "user", message: { content: [
      null,
      "hello",
      { type: "text", text: "world" },
      42,
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
      { type: "tool_result", tool_use_id: "t1", content: [null, { type: "image" }] },
    ] } };
    const out = daemon.summarizeContextEvent(ev);
    assert.match(out.text, /hello/);
    assert.match(out.text, /world/);
    assert.equal(out.images, 2);
    assert.equal(out.toolResult, true);
    assert.ok(Number.isFinite(out.tokens) && out.tokens > 0);
  });

  test(`${label} cachedTokensFromUsage rejects non-finite/absurd upstream counts`, () => {
    const f = daemon.cachedTokensFromUsage;
    assert.equal(f(null), 0);
    assert.equal(f(undefined), 0);
    assert.equal(f({ cached_tokens: Infinity }), 0);
    assert.equal(f({ cached_tokens: NaN }), 0);
    assert.equal(f({ cached_tokens: -5 }), 0);
    assert.equal(f({ cached_tokens: 1e12 }), 0, "implausible reads as unmeasured, never fabricated");
    assert.equal(f({ cached_tokens: 12.9 }), 12);
    assert.equal(f({ prompt_tokens_details: { cached_tokens: 42 } }), 42);
    assert.equal(f({ prompt_tokens_details: null, cache_read_input_tokens: 7 }), 7);
  });

  test(`${label} estimateCanonicalTokens tolerates null entries and non-array fields`, () => {
    const req = {
      system: "abcd",
      tools: [null, 42, { name: "tool", description: "does things", inputSchema: { type: "object" } }],
      messages: [
        null,
        42,
        { role: "user", content: [null, { type: "text", text: "abcd" }] },
        { role: "user", content: "not-an-array" },
        { role: "assistant" },
      ],
    };
    const n = daemon.estimateCanonicalTokens(req);
    assert.ok(Number.isFinite(n) && n > 0, `finite positive estimate, got ${n}`);
    assert.equal(daemon.estimateCanonicalTokens({ tools: "nope", messages: "nope" }), 0);
    assert.equal(daemon.estimateCanonicalTokens(null), 0);
  });

  test(`${label} estimateCanonicalTokens tolerates circular schemas/blocks`, () => {
    const schema = { type: "object" };
    schema.self = schema;
    const block = { type: "note" };
    block.self = block;
    const toolUse = { type: "tool_use", name: "t", input: {} };
    toolUse.input.self = toolUse.input;
    const n = daemon.estimateCanonicalTokens({
      tools: [{ name: "tool", inputSchema: schema }],
      messages: [{ role: "user", content: [block, toolUse] }],
    });
    assert.ok(Number.isFinite(n) && n > 0, `finite positive estimate, got ${n}`);
  });
}
