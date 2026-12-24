// Token economy lane: protected-line regex regression, duplicate
// elision/collapse, slice memo byte-stability, threshold, compiler O(n).
import test from "node:test";
import assert from "node:assert/strict";
import { sliceToolResult, ToolEconomy, compileContext, estimateTokens,
  isProtectedLine } from "../daemon/runs/pillar2.mjs";
import { sliceRequestToolResults } from "../daemon/runs/wiring.mjs";

const code = (n) => Array.from({ length: n }, (_, i) =>
  `export const handler${i} = route("/api/resource/${i}", guard${i});`).join("\n");

test("protected regex: errno stays case-sensitive, prose/code not protected", () => {
  // Regression: E[A-Z]{3,} under /i matched "e + any 3 letters", marking
  // nearly every real line protected and no-opping the slicer.
  for (const line of ["export const x = 1;", "resource processed successfully",
    "the server responded with content", "terrific weather today"])
    assert.equal(isProtectedLine(line), false, line);
  for (const line of ["error_code: EEXIST index: 1024", "exit_code: 1",
    "FAIL assertion expected 1 got 2", "tests: 40 passed 2 failed",
    "open failed: ENOENT", "schema: v2"])
    assert.equal(isProtectedLine(line), true, line);
});

test("slicer actually slices code-like output, protected verbatim", () => {
  const raw = code(600) + "\nerror_code: EEXIST index: 1024\nexit_code: 1 tests: 40 passed 2 failed\n" + code(600);
  const r = sliceToolResult(raw, { query: "handler7" });
  assert.ok(r.tokens < r.rawTokens / 3, `${r.rawTokens} -> ${r.tokens}`);
  assert.ok(r.text.includes("error_code: EEXIST index: 1024"));
  assert.equal(r.protectedKept, r.protectedTotal);
  assert.equal(r.exhaustive, false);
});

test("duplicate lines collapse; protected duplicates never collapse", () => {
  const spam = Array.from({ length: 2000 },
    () => "routine heartbeat ok status nominal shard 3").join("\n");
  const raw = spam + "\nexit_code: 1\nexit_code: 1\nexit_code: 1\n" + spam;
  const r = sliceToolResult(raw, { query: "heartbeat" });
  assert.ok(r.duplicatesCollapsed > 3000, `collapsed ${r.duplicatesCollapsed}`);
  assert.match(r.text, /exact-duplicate lines collapsed/);
  assert.equal(r.text.split("exit_code: 1").length - 1, 3,
    "every protected occurrence kept verbatim");
  assert.ok(r.tokens < r.rawTokens / 10);
});

test("duplicate tool results elided losslessly, latest kept", () => {
  const file = code(200) + "\nerror_code: EEXIST index: 9";
  const req = { messages: [
    { role: "user", content: [{ type: "tool_result", text: file }] },
    { role: "assistant", content: [{ type: "text", text: "checking" }] },
    { role: "user", content: [{ type: "tool_result", text: file },
      { type: "tool_result", text: "small" },
      { type: "tool_result", text: "small" }] },
  ] };
  const out = sliceRequestToolResults(req, { query: "handler" });
  assert.equal(out.deduped, 1, "only the earlier large duplicate elides");
  assert.ok(out.savedTokens > 1000);
  const stub = out.req.messages[0].content[0].text;
  assert.match(stub, /duplicate elided: identical tool result/);
  assert.ok(stub.includes("error_code: EEXIST index: 9"),
    "protected lines ride the stub verbatim");
  assert.equal(out.req.messages[2].content[0].text, file, "latest copy verbatim");
  assert.equal(req.messages[0].content[0].text, file, "input not mutated");
  assert.equal(out.req.messages[2].content[2].text, "small",
    "small duplicates untouched (stub would not pay)");
});

test("slice memo: byte-stable across changing queries (economy + stateless)", () => {
  const raw = code(800) + "\n" + Array.from({ length: 800 }, (_, i) =>
    `event${i} processed queue depth ${i % 31}`).join("\n");
  const req = () => ({ messages: [{ role: "user",
    content: [{ type: "tool_result", text: raw }] }] });
  const economy = new ToolEconomy();
  const a = sliceRequestToolResults(req(), { economy, query: "event17 handler3" });
  const b = sliceRequestToolResults(req(), { economy, query: "event999 totally different" });
  assert.equal(a.req.messages[0].content[0].text,
    b.req.messages[0].content[0].text, "economy memo: prefix bytes stable");
  const c = sliceRequestToolResults(req(), { query: "event17 handler3" });
  const d = sliceRequestToolResults(req(), { query: "event999 totally different" });
  assert.equal(c.req.messages[0].content[0].text,
    d.req.messages[0].content[0].text, "stateless memo: prefix bytes stable");
  // Breaker trip changes gamma/head-tail key: re-slice, no stale memo.
  for (let i = 0; i < 10; i++) economy.record({ refetched: i < 5 });
  const e = sliceRequestToolResults(req(), { economy, query: "event17" });
  assert.match(e.req.messages[0].content[0].text, /truncated, not exhaustive/);
});

test("threshold: medium results slice by default, opt-out respected", () => {
  const medium = code(320); // ~5k tokens: under old 8k, over new 4k
  assert.ok(estimateTokens(medium) > 4000 && estimateTokens(medium) < 8000);
  const req = () => ({ messages: [{ role: "user",
    content: [{ type: "tool_result", text: medium }] }] });
  assert.equal(sliceRequestToolResults(req(), {}).sliced, 1);
  assert.equal(sliceRequestToolResults(req(),
    { thresholdTokens: 8000 }).sliced, 0);
});

test("compileContext running total respects budget at scale", () => {
  const pool = Array.from({ length: 500 }, (_, i) => ({
    id: `f${i}`, text: `fact ${i} ` + "x".repeat(400), recomputable: true,
    reuse: 1, rederiveCost: 10000, value: 500 - i, risk: 0 }));
  const c = compileContext({ state: { goal: "g" }, turns: [], pool },
    { budgetTokens: 2000 });
  assert.ok(c.tokens <= 2000, `tokens ${c.tokens}`);
  assert.ok(c.pointers.length > 400);
  assert.ok(c.text.includes("fact 0"), "highest value kept first");
});

test("session bench shape: >80% saved, protected recall 100%", () => {
  const file = code(600);
  const log = Array.from({ length: 2400 },
    () => "routine heartbeat ok status nominal shard 3").join("\n")
    + "\nerror_code: EEXIST index: 1024\nexit_code: 1 tests: 40 passed 2 failed\n"
    + Array.from({ length: 800 }, (_, i) =>
      `event${i} processed queue depth ${i % 31}`).join("\n");
  const history = [file, log, file, file].map((text) =>
    ({ role: "user", content: [{ type: "tool_result", text }] }));
  const economy = new ToolEconomy();
  let rawTotal = 0, sentTotal = 0;
  for (let turn = 0; turn < 10; turn++) {
    const req = { messages: history };
    rawTotal += history.reduce((s, m) => s + estimateTokens(m.content[0].text), 0);
    const out = sliceRequestToolResults(req,
      { economy, query: `event${turn * 17} error` });
    sentTotal += out.req.messages.reduce(
      (s, m) => s + estimateTokens(m.content[0].text), 0);
    assert.ok(out.req.messages[1].content[0].text
      .includes("error_code: EEXIST index: 1024"));
  }
  assert.ok(sentTotal < rawTotal / 5, `${rawTotal} -> ${sentTotal}`);
});

test("long single line keeps a head slice, not dropped whole", () => {
  const raw = JSON.stringify({ items: Array.from({ length: 2000 }, (_, i) =>
    ({ id: i, name: `item-${i}`, value: i * 7 })) });
  const r = sliceToolResult(raw, { query: "item-3" });
  assert.ok(r.tokens < r.rawTokens / 3);
  assert.ok(r.text.includes('"id":0'), "head of the line retained");
  assert.equal(r.exhaustive, false);
});

test("executed tool_use inputs: oversized string fields elided, structure kept", () => {
  // Measured 2026-12-23: a 12,718-token write_file content field resent
  // verbatim every turn (sliced 0, saved 0) — pillar2 only touched
  // tool_result text; compaction shrinks inputs only over budget.
  const content = code(800);
  assert.ok(estimateTokens(content) > 10_000);
  const req = { messages: [
    { role: "assistant", content: [{ type: "tool_use", id: "t1",
      name: "write_file", input: { path: "src/api.mjs", content,
        opts: { note: "short", nested: [content] } } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1",
      text: "wrote src/api.mjs" }] },
    { role: "user", content: [{ type: "text", text: "now add tests" }] },
  ] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.inputElided, 2, "top-level + nested oversized strings");
  assert.ok(out.savedTokens > 20_000, `saved ${out.savedTokens}`);
  const input = out.req.messages[0].content[0].input;
  assert.equal(input.path, "src/api.mjs", "short fields verbatim");
  assert.equal(input.opts.note, "short");
  assert.match(input.content, /pillar2 tool input elided/);
  assert.match(input.content, /sha256:[0-9a-f]{12}/);
  assert.ok(estimateTokens(input.content) < 120,
    `marker+preview bounded: ${estimateTokens(input.content)}`);
  assert.equal(req.messages[0].content[0].input.content, content,
    "input request not mutated");
  // Byte-stable: same history next turn elides to identical bytes
  // (cache prefix), regardless of the new user query.
  const again = sliceRequestToolResults(req, { query: "different" });
  assert.equal(again.req.messages[0].content[0].input.content,
    input.content);
});

test("tool_use input elision: pending, small, and id-less calls untouched", () => {
  const content = code(800);
  const pending = { messages: [
    { role: "assistant", content: [{ type: "tool_use", id: "t9",
      name: "write_file", input: { path: "a.mjs", content } }] },
    { role: "user", content: [{ type: "text", text: "?" }] },
  ] };
  const outP = sliceRequestToolResults(pending, {});
  assert.equal(outP.inputElided, 0, "no matching result: never elide");
  assert.equal(outP.req, pending, "unchanged request returned as-is");
  const small = { messages: [
    { role: "assistant", content: [{ type: "tool_use", id: "t2",
      name: "edit_file", input: { path: "a.mjs", old: "x".repeat(400) } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t2",
      text: "ok" }] },
  ] };
  assert.equal(sliceRequestToolResults(small, {}).inputElided, 0,
    "small fields ride verbatim (exact old_string stays available)");
  // Opt-out via threshold above the field size.
  const big = { messages: [
    { role: "assistant", content: [{ type: "tool_use", id: "t3",
      name: "write_file", input: { content } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t3",
      text: "ok" }] },
  ] };
  assert.equal(sliceRequestToolResults(big,
    { inputThresholdTokens: 99_999 }).inputElided, 0);
});

test("image history budget: only most recent images ride verbatim", () => {
  // Measured 2026-12-23: 20 screenshots in history = ~32,000 tokens
  // (1,600/image, canonicalBlockTokens) + 4,002,774 request bytes resent
  // every turn; pillar2 sliced/deduped/inputElided/saved all 0 and
  // compaction elides images only past 80% of budget. The model already
  // acted on older frames; the latest frames are current state.
  const img = (i) => ({ mediaType: "image/png",
    data: Buffer.alloc(150_000, i).toString("base64") });
  const req = { messages: Array.from({ length: 20 }, (_, i) => ({
    role: "user", content: [{ type: "tool_result", toolUseId: `t${i}`,
      text: `screenshot ${i}`, images: [img(i)] }] })) };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.imagesElided, 17, "keep most recent 3 by default");
  assert.ok(out.savedTokens > 26_000, `saved ${out.savedTokens}`);
  assert.ok(JSON.stringify(out.req).length < 700_000,
    `bytes ${JSON.stringify(out.req).length} (was 4,002,774)`);
  const first = out.req.messages[0].content[0];
  assert.deepEqual(first.images, []);
  assert.match(first.text, /screenshot 0\n\[pillar2 image elided/);
  assert.match(first.text, /sha256:[0-9a-f]{12}/);
  assert.match(first.text, /image\/png/);
  for (const i of [17, 18, 19])
    assert.equal(out.req.messages[i].content[0].images[0].data,
      req.messages[i].content[0].images[0].data, `recent ${i} verbatim`);
  assert.equal(req.messages[0].content[0].images.length, 1,
    "input request not mutated");
  // Byte-stable: same history next turn elides to identical bytes.
  const again = sliceRequestToolResults(req, { query: "different" });
  assert.equal(again.req.messages[0].content[0].text, first.text);
});

test("image history budget: top-level images, keep count, opt-out", () => {
  const img = (i) => ({ mediaType: "image/jpeg",
    data: Buffer.alloc(60_000, i).toString("base64") });
  const req = { messages: [
    { role: "user", content: [{ type: "text", text: "look" },
      { type: "image", image: img(1) }] },
    { role: "assistant", content: [{ type: "text", text: "seen" }] },
    { role: "user", content: [{ type: "image", image: img(2) },
      { type: "tool_result", toolUseId: "t1", text: "shot",
        images: [img(3), img(4)] }] },
  ] };
  const out = sliceRequestToolResults(req, { imageKeepRecent: 2 });
  assert.equal(out.imagesElided, 2, "oldest two of four elide");
  assert.equal(out.req.messages[0].content[1].type, "text");
  assert.match(out.req.messages[0].content[1].text,
    /\[pillar2 image elided/);
  assert.equal(out.req.messages[2].content[0].type, "text",
    "second-oldest top-level image elides too");
  assert.equal(out.req.messages[2].content[1].images.length, 2,
    "most recent two (tool_result) verbatim");
  assert.equal(req.messages[0].content[1].type, "image",
    "input request not mutated");
  // At/under the keep count nothing changes; huge keep = opt-out.
  const few = { messages: req.messages.slice(2) };
  assert.equal(sliceRequestToolResults(few, {}).imagesElided, 0);
  assert.equal(sliceRequestToolResults(req,
    { imageKeepRecent: 999 }).imagesElided, 0);
  assert.equal(sliceRequestToolResults(req,
    { imageKeepRecent: 999 }).req, req, "unchanged request as-is");
});

test("pretty-JSON tool results minify losslessly before dedupe/slice", () => {
  // Measured 2026-12-23: 200-record pretty JSON (gh/curl|jq shape) =
  // 50,982 B / ~12,746 tok resent every turn; compact = 37,581 B /
  // ~9,396 tok. Steps 1-4 saved 0 of the 3,350-tok whitespace tax.
  const recs = Array.from({ length: 200 }, (_, i) => ({
    id: 1000 + i, name: `file-${i}.mjs`,
    path: `server/winkit/daemon/runs/module-${i}.mjs`,
    size: 12345 + i, ok: true, tags: ["alpha", "beta"],
    note: "keep  inner   spaces\nand \"quotes\" \\ backslash",
  }));
  const pretty = JSON.stringify(recs, null, 2);
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: pretty }] }] };
  // thresholdTokens raised to isolate minify (step 2 would also slice
  // a 9.4k-token result in the real path, compounding the saving).
  const out = sliceRequestToolResults(req, { thresholdTokens: 999999 });
  assert.equal(out.jsonMinified, 1);
  assert.ok(out.savedTokens > 3000, `saved ${out.savedTokens}`);
  const text = out.req.messages[0].content[0].text;
  // Steps 0i/0j legend-factor repeated keys/values on top of
  // minify; expanding via the header legend recovers the records.
  const legend = {};
  for (const m of text.slice(0, text.indexOf("\n"))
    .matchAll(/(\$v?\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  const walk = (v) => Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v)
        .map(([k, x]) => [legend[k] || k, walk(x)]))
      : legend[v] ?? v;
  assert.deepEqual(walk(JSON.parse(text.slice(text.indexOf("\n") + 1))),
    recs, "semantically identical");
  assert.ok(text.includes("keep  inner   spaces"),
    "string contents verbatim");
  assert.equal(req.messages[0].content[0].text, pretty,
    "input request not mutated");
  // Byte-stable + idempotent: same history resends identical bytes,
  // and minified output does not re-minify.
  assert.equal(sliceRequestToolResults(req,
    { query: "other", thresholdTokens: 999999 })
    .req.messages[0].content[0].text, text);
  assert.equal(sliceRequestToolResults(out.req,
    { thresholdTokens: 999999 }).jsonMinified, 0);
});

test("JSON minify preserves big ints/dup keys; non-JSON untouched", () => {
  // Scanner strips only whitespace outside strings (parse validates,
  // never re-serializes), so >2^53 ids and duplicate keys survive —
  // JSON.parse->stringify would silently corrupt both.
  const rows = Array.from({ length: 60 }, (_, i) =>
    `  {\n    "id": 9007199254740993,\n    "id": ${i},\n`
    + `    "label": "row ${i}  with   spaces"\n  }`).join(",\n");
  const pretty = `[\n${rows}\n]`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: pretty },
    { type: "tool_result", toolUseId: "t2",
      text: "{\n  not json, just braces\n".repeat(200) },
    { type: "tool_result", toolUseId: "t3",
      text: pretty + "\ntrailing prose line" },
    { type: "tool_result", toolUseId: "t4", text: '{\n  "a": 1\n}' },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.jsonMinified, 1, "only the pure pretty JSON minifies");
  const text = out.req.messages[0].content[0].text;
  assert.ok(text.includes("9007199254740993"), "big int verbatim");
  assert.equal(text.split('"id":').length - 1, 120, "dup keys kept");
  assert.equal(out.req.messages[0].content[1].text,
    req.messages[0].content[1].text, "invalid JSON untouched");
  assert.equal(out.req.messages[0].content[2].text,
    req.messages[0].content[2].text, "JSON+prose untouched");
  assert.equal(out.req.messages[0].content[3].text, '{\n  "a": 1\n}',
    "small JSON under threshold untouched");
  // Env/option opt-out: huge threshold disables.
  assert.equal(sliceRequestToolResults(req,
    { jsonMinifyMinTokens: 999999 }).jsonMinified, 0);
});

test("pretty vs compact copies of same JSON dedupe after minify", () => {
  const recs = Array.from({ length: 80 }, (_, i) => ({
    id: i, name: `entry-${i}`, value: "x".repeat(40) }));
  const req = { messages: [
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1",
      text: JSON.stringify(recs, null, 2) }] },
    { role: "assistant", content: [{ type: "text", text: "again" }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t2",
      text: JSON.stringify(recs) }] },
  ] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.jsonMinified, 1);
  assert.equal(out.deduped, 1, "minified pretty == compact, elided");
  assert.match(out.req.messages[0].content[0].text, /duplicate elided/);
  // Latest copy rides factored (step 0j: repeated value -> $v legend);
  // both copies factor identically, which is why dedupe still fires.
  assert.match(out.req.messages[2].content[0].text,
    /^\[pillar2 json values factored: 80 value/);
});

const ESC = "\x1b";
const coloredRun = () => {
  const lines = [`${ESC}[1m${ESC}[36m RUN ${ESC}[0m tests ${ESC}]8;;https://example.com/ci\x07(ci log)${ESC}]8;;\x07`];
  for (let i = 0; i < 120; i++)
    lines.push(`${ESC}[32m ✓ ${ESC}[0m ${ESC}[2msuite/module-${i}.test.mjs${ESC}[0m ${ESC}[33m${(i % 9) + 1} tests${ESC}[0m`);
  lines.push(`${ESC}[31m ✗ FAIL ${ESC}[0m src/handler.mjs:42 error_code: EEXIST index: 1024`);
  let prog = "";
  for (let p = 0; p <= 100; p += 2)
    prog += `\r${ESC}[36mbuilding${ESC}[0m [${"#".repeat(p / 5)}${"-".repeat(20 - p / 5)}] ${p}%`;
  lines.push(prog + "\r\n");
  lines.push(`${ESC}[1m${ESC}[32m Tests  119 passed${ESC}[0m ${ESC}[31m1 failed${ESC}[0m exit_code: 1`);
  lines.push(`${ESC}]0;build finished\x07done`);
  return lines.join("\r\n");
};

test("ANSI/CR tax stripped before dedupe, visible+protected text verbatim", () => {
  // Measured 2026-12-23: colored test-runner/build result 13,304 B /
  // ~3,326 tok, 1,177 ESC + 176 CR resent every turn; steps 0-4 saved 0.
  const raw = coloredRun();
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: raw }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.ansiStripped, 1);
  assert.ok(out.savedTokens > 900, `saved ${out.savedTokens}`);
  const text = out.req.messages[0].content[0].text;
  assert.ok(!text.includes(ESC) && !text.includes("\r"), "no ESC/CR left");
  assert.ok(text.includes("✓  suite/module-7.test.mjs 8 tests"));
  assert.ok(text.includes("✗ FAIL  src/handler.mjs:42 error_code: EEXIST index: 1024"),
    "protected line visible text verbatim");
  assert.ok(text.includes("Tests  119 passed 1 failed exit_code: 1"));
  assert.ok(text.includes("(ci log)"), "OSC hyperlink text kept, URL dropped");
  assert.ok(!text.includes("example.com"), "OSC target stripped");
  assert.ok(text.includes("building [####################] 100%"),
    "CR progress collapses to final visible frame");
  assert.ok(!text.includes("building [----------"), "intermediate frames gone");
  assert.ok(text.endsWith("done"), "OSC title stripped, text kept");
  assert.equal(req.messages[0].content[0].text, raw, "caller not mutated");
  // Byte-stable + idempotent.
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, text);
  assert.equal(sliceRequestToolResults(out.req, {}).ansiStripped, 0);
});

test("ANSI strip: CR overlay semantics, plain/small untouched, opt-out", () => {
  const pad = Array.from({ length: 40 }, (_, i) =>
    `${ESC}[32mok${ESC}[0m line ${i} ${"x".repeat(30)}`).join("\n");
  const raw = pad + "\nabcdef\rXY\nspinner -\rspinner \\\rspinner |\rspinner /\n" + `${ESC}(B${ESC}[?25l${ESC}[2Kclear-line`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: raw },
    { type: "tool_result", toolUseId: "t2", text: "plain text\nno codes\n" },
    { type: "tool_result", toolUseId: "t3", text: `${ESC}[31mred${ESC}[0m` },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.ansiStripped, 1, "only the big colored result strips");
  const text = out.req.messages[0].content[0].text;
  assert.ok(text.includes("\nXYcdef\n"), "short CR overwrite keeps visible tail");
  assert.ok(text.includes("\nspinner /\n"), "spinner collapses to final frame");
  assert.ok(text.endsWith("clear-line"), "charset/private-mode/erase CSI stripped");
  assert.equal(out.req.messages[0].content[1].text, "plain text\nno codes\n",
    "plain text byte-identical");
  assert.equal(out.req.messages[0].content[2].text, `${ESC}[31mred${ESC}[0m`,
    "under min-savings: verbatim (raw-code debugging evidence kept)");
  assert.equal(sliceRequestToolResults(req,
    { ansiStripMinSavedTokens: 999999 }).ansiStripped, 0, "opt-out");
  const plain = { messages: [{ role: "user", content: [
    { type: "tool_result", text: "just text" }] }] };
  assert.equal(sliceRequestToolResults(plain, {}).req, plain,
    "unchanged request returned as-is");
});

test("colored vs plain copies of same output dedupe after strip", () => {
  const plain = Array.from({ length: 80 }, (_, i) =>
    `suite/module-${i}.test.mjs passed in ${100 + i}ms`).join("\n");
  const colored = plain.split("\n")
    .map((l) => `${ESC}[32m${l}${ESC}[0m`).join("\r\n");
  const req = { messages: [
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1",
      text: colored }] },
    { role: "assistant", content: [{ type: "text", text: "again" }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t2",
      text: plain }] },
  ] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.ansiStripped, 1);
  assert.equal(out.deduped, 1, "stripped colored == plain, elided");
  assert.match(out.req.messages[0].content[0].text, /duplicate elided/);
  // Latest copy retained in full: step 0e may factor its shared
  // "suite/module-" prefix, but expanding the marker restores it.
  const latest = out.req.messages[2].content[0].text;
  assert.equal(latest.split("\n").slice(1).join("\n")
    .replace(/^\u2026/gm, "suite/module-"), plain,
    "latest copy retained losslessly");
});

// Deterministic pseudo-random base64 (no crypto import needed): LCG bytes.
const blobB64 = (bytes) => {
  let s = 0x2545f491; const buf = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; buf[i] = s >> 8; }
  return buf.toString("base64");
};

test("base64 blob tax elided: gh-api JSON, data URI, wrapped cmd output", () => {
  // Measured 2026-12-23: each shape ~8.1-8.4 KB / ~2,030-2,108 tok
  // resent every turn; steps 0a-4 saved 0 (under slice threshold).
  const b64 = blobB64(6000);
  const gh = JSON.stringify({ name: "logo.png", path: "assets/logo.png",
    sha: "a".repeat(40), size: 6000, encoding: "base64",
    content: b64.match(/.{1,60}/g).join("\n") }, null, 2);
  const html = `<html><body><h1>Hi</h1><img src="data:image/png;base64,${b64}">`
    + `<p>exit_code: 0 done</p></body></html>`;
  const cmd = "$ base64 icon.png\n" + b64.match(/.{1,76}/g).join("\n")
    + "\nexit_code: 0 tests: 40 passed 0 failed";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: gh },
    { type: "tool_result", toolUseId: "t2", text: html },
    { type: "tool_result", toolUseId: "t3", text: cmd },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.base64Elided, 3, "one blob per result elided");
  assert.ok(out.savedTokens > 5000, `saved ${out.savedTokens}`);
  const [ghOut, htmlOut, cmdOut] =
    out.req.messages[0].content.map((b) => b.text);
  for (const t of [ghOut, htmlOut, cmdOut]) {
    assert.match(t, /\[pillar2 base64 elided: ~\d+ tokens, \d+ chars, sha256:[0-9a-f]{12}/);
    assert.ok(!t.includes(b64.slice(100, 300)), "blob bytes gone");
  }
  // Surrounding evidence verbatim; JSON stays parseable after elide+minify.
  const parsed = JSON.parse(ghOut);
  assert.equal(parsed.name, "logo.png");
  assert.equal(parsed.sha, "a".repeat(40), "40-char sha untouched");
  assert.match(parsed.content, /base64 elided/);
  assert.ok(htmlOut.includes("data:image/png;base64,[pillar2 base64 elided"),
    "data URI scheme/mime kept, payload elided");
  assert.ok(htmlOut.includes("exit_code: 0 done"), "protected line verbatim");
  assert.ok(cmdOut.startsWith("$ base64 icon.png\n"));
  assert.ok(cmdOut.includes("exit_code: 0 tests: 40 passed 0 failed"));
  assert.equal(req.messages[0].content[0].text, gh, "caller not mutated");
  // Byte-stable + idempotent.
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, ghOut);
  assert.equal(sliceRequestToolResults(out.req, {}).base64Elided, 0);
});

test("base64 elide: short ids/hashes/code untouched, opt-out, min-savings", () => {
  const small = blobB64(200); // 268 chars, under 512 floor
  const raw = [
    `commit ${"b".repeat(40)} tree ${"c".repeat(64)}`,
    `uuid 550e8400-e29b-41d4-a716-446655440000 jwt ${blobB64(90).replaceAll("+", "-").replaceAll("/", "_")}.${blobB64(60).replaceAll("+", "-").replaceAll("/", "_")}.sig`,
    `icon = "${small}"`,
    "export const handler = route(\"/api/resource\", guard);".repeat(20),
    "error_code: EEXIST index: 1024",
  ].join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: raw }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.base64Elided, 0, "nothing long enough to elide");
  assert.equal(out.req, req, "unchanged request returned as-is");
  const big = { messages: [{ role: "user", content: [
    { type: "tool_result", text: "x " + blobB64(6000) }] }] };
  assert.equal(sliceRequestToolResults(big,
    { base64ElideMinSavedTokens: 999999 }).base64Elided, 0, "opt-out");
});

test("same blob in two results elides to identical bytes", () => {
  const b64 = blobB64(3000);
  const text = `assets/logo.png data:image/png;base64,${b64}\nexit_code: 0`;
  const req = { messages: [
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1", text }] },
    { role: "assistant", content: [{ type: "text", text: "again" }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t2", text }] },
  ] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.base64Elided, 2);
  // Elided copies are byte-identical (cache-stable) and now far under
  // the dedupe floor, so no stub is needed on top.
  assert.equal(out.req.messages[0].content[0].text,
    out.req.messages[2].content[0].text);
  assert.match(out.req.messages[2].content[0].text, /base64 elided/);
});

test("repeated lines collapse: build/eslint/poll logs under slice threshold", () => {
  // Measured 2026-12-23: fixtures 3,672 / 1,801 / 3,153 tok resent
  // every turn, steps 0a-4 saved 0 (under 4,000-tok slice threshold);
  // exact-duplicate warning/poll lines are 76-97% of payload.
  let build = "$ npm run build\n";
  for (let i = 0; i < 60; i++)
    build += `compiling module-${i} src/feature-${i}/index.ts (${120 + i}ms)\n`
      + "warning: the `legacy-peer-deps` setting is deprecated and will be removed in a future release\n"
      + "warning: chunk size limit exceeded for some chunks, consider using dynamic import() to code-split\n";
  build += "\n".repeat(12) + "exit_code: 0 tests: 412 passed 0 failed\n";
  let eslint = "$ npx eslint src\n";
  for (let i = 0; i < 40; i++)
    eslint += `/repo/src/file-${i}.ts\n`
      + "  12:5  warning  Unexpected console statement  no-console\n"
      + "  30:1  warning  Missing return type on function  explicit-module-boundary-types\n";
  eslint += "problems: 80 warnings\nexit_code: 0\n";
  const poll = "$ kubectl rollout status deploy/api\n"
    + "waiting for deployment \"api\" rollout to finish: 1 of 3 updated replicas are available...\n".repeat(140)
    + "\n".repeat(60)
    + "deployment \"api\" successfully rolled out\nexit_code: 0\n";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: build },
    { type: "tool_result", toolUseId: "t2", text: eslint },
    { type: "tool_result", toolUseId: "t3", text: poll },
  ] }] };
  const rawTok = [build, eslint, poll].reduce((s, t) => s + estimateTokens(t), 0);
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.repeatCollapsed > 400, `collapsed ${out.repeatCollapsed} lines`);
  assert.ok(out.savedTokens > rawTok * 0.7,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [b, e, p] = out.req.messages[0].content.map((x) => x.text);
  for (const t of [b, e, p])
    assert.match(t, /\[pillar2 repeated lines collapsed: \d+ duplicate line\(s\) \(\d+ distinct, max x\d+\)/);
  // First occurrences + unique + protected lines verbatim.
  assert.equal(b.split("legacy-peer-deps").length - 1, 1);
  assert.ok(b.includes("compiling module-59"));
  assert.ok(b.includes("exit_code: 0 tests: 412 passed 0 failed"));
  // Step 0e factors the shared "/repo/src/file-" prefix (0d's 16-char
  // floor missed it); the file-39 line is retained under the marker.
  assert.ok(e.includes('"\/repo\/src\/file-"') || e.includes('"/repo/src/file-"'));
  assert.ok(e.includes("\u202639.ts"));
  assert.equal(e.split("Unexpected console statement").length - 1, 1);
  assert.ok(p.includes("successfully rolled out"));
  assert.ok(!p.includes("\n\n\n"), "blank runs collapsed to one blank line");
  assert.equal(req.messages[0].content[0].text, build, "caller not mutated");
  // Byte-stable + idempotent (cache-stable prefix).
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, b);
  assert.equal(sliceRequestToolResults(out.req, {}).repeatCollapsed, 0);
});

test("repeat collapse safeguards: protected/fence/JSON/short/small untouched", () => {
  const warn = "warning: something repeated often enough to matter here ok\n";
  const raw = [
    "exit_code: 1 tests: 3 passed 2 failed",
    "exit_code: 1 tests: 3 passed 2 failed",
    "exit_code: 1 tests: 3 passed 2 failed",
    "```js",
    ...Array(30).fill("const repeated = computeSomething(argumentOne, argumentTwo);"),
    "```",
    ...Array(30).fill("}"),
    "unique tail line for the safeguard fixture here",
  ].join("\n") + "\n";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: raw }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.repeatCollapsed, 0,
    "protected + fenced + short lines never collapse");
  assert.equal(out.req, req, "unchanged request returned as-is");
  // Pure JSON: repeated long lines are structure, never collapsed.
  const json = JSON.stringify(Array.from({ length: 60 },
    () => ({ note: "identical record payload text here", ok: true })), null, 2);
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.repeatCollapsed, 0);
  const jtext = jout.req.messages[0].content[0].text;
  assert.doesNotThrow(() => JSON.parse(
    jtext.startsWith("[pillar2 ") ? jtext.slice(jtext.indexOf("\n") + 1)
      : jtext), "JSON body stays parseable under any 0i/0j header");
  // Below min-savings floor / opt-out: verbatim.
  const small = { messages: [{ role: "user", content: [
    { type: "tool_result", text: warn.repeat(4) }] }] };
  assert.equal(sliceRequestToolResults(small, {}).repeatCollapsed, 0,
    "small repeat rides verbatim");
  const big = { messages: [{ role: "user", content: [
    { type: "tool_result", text: warn.repeat(80) }] }] };
  assert.equal(sliceRequestToolResults(big,
    { repeatCollapseMinSavedTokens: 999999 }).repeatCollapsed, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big, {}).repeatCollapsed >= 79);
});

test("path prefix factored: grep/find/stack results, lossless header", () => {
  // Measured 2026-12-23: grep -rn fixture 3,068 tok and find fixture
  // 2,138 tok resent every turn, steps 0a-4 saved 0; the shared
  // absolute directory prefix alone is ~1,170-1,250 tok of each.
  const prefix = "/home/user/projects/winkit/server/winkit/daemon/runs/";
  let grep = "$ grep -rn computeThing server\n";
  for (let i = 0; i < 100; i++)
    grep += `${prefix}module-${i % 20}.mjs:${40 + i}:  const value${i} = computeThing(argument${i}, options);\n`;
  grep += `${prefix}broken.mjs:9: error_code: EEXIST index: 1024\n`;
  grep += "exit_code: 0\n";
  let find = "";
  for (let i = 0; i < 120; i++)
    find += `${prefix}sub-${i % 12}/file-${i}.mjs\n`;
  let stack = "TypeError: cannot read properties of undefined\n";
  for (let i = 0; i < 60; i++)
    stack += `    at processItem${i} (${prefix}stage-${i % 9}.mjs:${100 + i}:${10 + (i % 30)})\n`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: grep },
    { type: "tool_result", toolUseId: "t2", text: find },
    { type: "tool_result", toolUseId: "t3", text: stack },
  ] }] };
  const rawTok = [grep, find, stack]
    .reduce((s, t) => s + estimateTokens(t), 0);
  const out = sliceRequestToolResults(req,
    { templateMinSavedTokens: 999999 }); // isolate step 0d from 0g
  assert.equal(out.pathPrefixFactored, 280, "100 grep + 120 find + 60 stack lines");
  assert.ok(out.savedTokens > 2500,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [g, f, s] = out.req.messages[0].content.map((x) => x.text);
  for (const t of [g, f, s])
    assert.ok(t.startsWith(
      `[pillar2 path prefix factored: `) && t.includes(prefix),
      "header names the factored prefix");
  assert.ok(g.includes("./module-19.mjs:139:  const value99"));
  assert.ok(f.includes("./sub-11/file-119.mjs"));
  assert.ok(s.includes("at processItem59 (./stage-5.mjs:159:"));
  // Lossless: drop header, expand ./ at line starts / after stack "(",
  // and the original bytes return (protected line was never factored).
  const expand = (t) => t.split("\n").slice(1).join("\n")
    .replaceAll("(./", `(${prefix}`).replace(/^\.\//gm, prefix);
  assert.equal(expand(g), grep);
  assert.equal(expand(f), find);
  assert.equal(expand(s), stack);
  assert.ok(g.includes(`${prefix}broken.mjs:9: error_code: EEXIST index: 1024`),
    "protected line verbatim, full path kept");
  assert.equal(req.messages[0].content[0].text, grep, "caller not mutated");
  // Byte-stable + idempotent (cache-stable prefix).
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, g);
  assert.equal(sliceRequestToolResults(out.req, {}).pathPrefixFactored, 0);
});

test("path prefix safeguards: few/distinct/relative/fenced/JSON untouched", () => {
  const prefix = "/home/user/projects/winkit/server/winkit/daemon/runs/";
  const few = Array.from({ length: 5 }, (_, i) =>
    `${prefix}module-${i}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n");
  const distinct = Array.from({ length: 40 }, (_, i) =>
    `/srv/volume-${i}/data/file-${i}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n");
  const relative = Array.from({ length: 60 }, (_, i) =>
    `server/winkit/daemon/runs/module-${i % 9}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n");
  const fenced = "```text\n" + Array.from({ length: 60 }, (_, i) =>
    `${prefix}module-${i % 9}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n") + "\n```";
  const urls = Array.from({ length: 60 }, (_, i) =>
    `https://example.com/some/long/path/segment/page-${i} status 200`).join("\n");
  for (const text of [few, distinct, relative, fenced, urls]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    const out = sliceRequestToolResults(req, {});
    assert.equal(out.pathPrefixFactored, 0, text.slice(0, 60));
    // Relative-path / URL lines are step 0g territory (template
    // factoring subsumes 0e prefix factoring for numeric-varying
    // lines); the rest ride verbatim, request returned as-is.
    if (text === relative) // code lines (;) stay 0e territory
      assert.ok(out.linePrefixFactored >= 60, text.slice(0, 60));
    else if (text === urls)
      assert.ok(out.templateFactored >= 60, text.slice(0, 60));
    else assert.equal(out.req, req, "unchanged request returned as-is");
  }
  // Pure JSON: path strings are structure, never factored.
  const json = JSON.stringify(Array.from({ length: 60 }, (_, i) =>
    ({ path: `${prefix}module-${i}.mjs`, ok: true })), null, 2);
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.pathPrefixFactored, 0);
  const jtext2 = jout.req.messages[0].content[0].text;
  assert.doesNotThrow(() => JSON.parse(
    jtext2.startsWith("[pillar2 ") ? jtext2.slice(jtext2.indexOf("\n") + 1)
      : jtext2), "JSON body stays parseable under any 0i/0j header");
  // Opt-out via min-savings floor.
  const big = { messages: [{ role: "user", content: [{ type: "tool_result",
    text: Array.from({ length: 80 }, (_, i) =>
      `${prefix}module-${i % 9}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n") }] }] };
  assert.equal(sliceRequestToolResults(big,
    { pathPrefixMinSavedTokens: 999999 }).pathPrefixFactored, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big,
    { templateMinSavedTokens: 999999 }).pathPrefixFactored >= 80);
});

test("line prefix factored: relative grep/compose-log/collect results, lossless", () => {
  // Measured 2026-12-23: relative-path grep 8,677B/~2,170tok, compose
  // log 6,210B/~1,553tok, pytest collect 5,030B/~1,258tok, bracket log
  // 8,370B/~2,093tok resent every turn, steps 0a-4 saved 0 (0d factors
  // absolute paths only); factoring saves 588/632/893/232 tok each.
  let grep = "$ grep -rn useMemo src/components\n";
  for (let i = 0; i < 90; i++)
    grep += `src/components/runs/trajectory/Panel${i % 12}.tsx:${20 + i}:  const value${i} = useMemo(() => compute(${i}), []);\n`;
  grep += "src/components/runs/trajectory/Broken.tsx:9: error_code: EEXIST index: 1024\n";
  grep += "exit_code: 0\n";
  let compose = "";
  for (let i = 0; i < 90; i++)
    compose += `api-server-1  | 2026-12-23T03:00:${String(i % 60).padStart(2, "0")}Z INFO request ${i} handled in ${20 + i}ms\n`;
  let collect = "";
  for (let i = 0; i < 80; i++)
    collect += `tests/integration/runs/test_trajectory_replay.py::test_case_${i}\n`;
  let bracket = "";
  for (let i = 0; i < 90; i++)
    bracket += `[2026-12-23 03:${String(i % 60).padStart(2, "0")}:${String((i * 7) % 60).padStart(2, "0")}] [INFO] [api-server] request handled route=/v1/runs/${i} status=200 ms=${20 + i}\n`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: grep },
    { type: "tool_result", toolUseId: "t2", text: compose },
    { type: "tool_result", toolUseId: "t3", text: collect },
    { type: "tool_result", toolUseId: "t4", text: bracket },
  ] }] };
  const rawTok = [grep, compose, collect, bracket]
    .reduce((s, t) => s + estimateTokens(t), 0);
  const out = sliceRequestToolResults(req,
    { templateMinSavedTokens: 999999 }); // isolate step 0e from 0g
  assert.equal(out.linePrefixFactored, 350, "90+90+80+90 lines");
  assert.ok(out.savedTokens > 2200,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [g, c, p, br] = out.req.messages[0].content.map((x) => x.text);
  assert.ok(g.startsWith("[pillar2 shared prefix factored: ")
    && g.includes('"src/components/runs/trajectory/"'),
    "header names the factored prefix");
  assert.ok(g.includes("\u2026Panel5.tsx:109:"));
  assert.ok(c.includes("\u202605Z INFO request 5 handled"));
  assert.ok(p.includes("\u2026test_case_79"));
  // Lossless: drop header, expand the ellipsis marker at line starts,
  // and the original bytes return (protected line was never factored).
  const expand = (t, prefix) => t.split("\n").slice(1).join("\n")
    .replace(/^\u2026/gm, prefix);
  assert.equal(expand(g, "src/components/runs/trajectory/"), grep);
  assert.equal(expand(c, "api-server-1  | 2026-12-23T03:00:"), compose);
  assert.equal(expand(p,
    "tests/integration/runs/test_trajectory_replay.py::"), collect);
  assert.equal(expand(br, "[2026-12-23 03:"), bracket);
  assert.ok(g.includes(
    "src/components/runs/trajectory/Broken.tsx:9: error_code: EEXIST index: 1024"),
    "protected line verbatim, full prefix kept");
  assert.equal(req.messages[0].content[0].text, grep, "caller not mutated");
  // Byte-stable + idempotent (cache-stable prefix).
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, g);
  assert.equal(sliceRequestToolResults(out.req, {}).linePrefixFactored, 0);
});

test("line prefix safeguards: few/distinct/fenced/JSON/diff untouched", () => {
  const prefix = "src/components/runs/trajectory/";
  const few = Array.from({ length: 5 }, (_, i) =>
    `${prefix}Panel${i}.tsx:${i}: const x${i} = computeThing(${i});`).join("\n");
  const distinct = Array.from({ length: 40 }, (_, i) =>
    `pkg${i}/src/file-${i}.mjs:${i}: const x${i} = computeThing(${i});`).join("\n");
  const fenced = "```text\n" + Array.from({ length: 60 }, (_, i) =>
    `${prefix}Panel${i % 9}.tsx:${i}: const x${i} = computeThing(${i});`).join("\n") + "\n```";
  let diff = "";
  for (let h = 0; h < 12; h++) {
    diff += `diff --git a/src/module${h}.mjs b/src/module${h}.mjs\n@@ -10,8 +10,8 @@ handler${h}\n`;
    for (let k = 0; k < 3; k++)
      diff += `   const value${h}${k} = computeSomething(argument${k}, options);\n`;
    diff += `-  return legacyPath${h}(value0, value1);\n+  return modernPath${h}(value0, value1, options);\n`;
  }
  for (const text of [few, distinct, fenced, diff]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] } ;
    const out = sliceRequestToolResults(req, {});
    assert.equal(out.linePrefixFactored, 0, text.slice(0, 60));
  }
  // Pure JSON: shared prefixes are structure, never factored.
  const json = JSON.stringify(Array.from({ length: 60 }, (_, i) =>
    ({ path: `${prefix}Panel${i}.tsx`, ok: true })), null, 2);
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.linePrefixFactored, 0);
  assert.doesNotThrow(() => JSON.parse(
    jout.req.messages[0].content[0].text));
  // Opt-out via min-savings floor.
  const big = { messages: [{ role: "user", content: [{ type: "tool_result",
    text: Array.from({ length: 80 }, (_, i) =>
      `${prefix}Panel${i % 9}.tsx:${i}: const x${i} = computeThing(${i});`).join("\n") }] }] };
  assert.equal(sliceRequestToolResults(big,
    { linePrefixMinSavedTokens: 999999 }).linePrefixFactored, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big,
    { templateMinSavedTokens: 999999 }).linePrefixFactored >= 80);
});

test("dict factored: repeated UUID/sha/URL tokens, lossless legend", () => {
  // Measured 2026-12-23: candidates dict 3,958tok / suffix 2,488 /
  // HTML 2,920 / trailing-ws 1,455, steps 0a-4 saved 0 on all; dict
  // factoring saves ~1,880tok/turn on this fixture (biggest honest).
  const uuid = "3f8a2c1e-9b4d-4e7a-a1c2-5d6e7f8091a2";
  const sha = "a3adf2549c1e7b4d8f02a6c5e91b3d47f08a2c6e5b19d3047f8a2c6e5b19d3047";
  let log = "";
  for (let i = 0; i < 80; i++)
    log += `worker-${i % 7} job ${1000 + i} trace=${uuid} commit=${sha} `
      + `route https://api.winkit.live/v1/runs/${i}/events status ok ms=${20 + i}\n`;
  log += `error_code: EEXIST trace=${uuid} index: 1024\n`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: log }] }] };
  const rawTok = estimateTokens(log);
  const out = sliceRequestToolResults(req,
    { templateMinSavedTokens: 999999 }); // isolate step 0f from 0g
  assert.equal(out.dictFactored, 160, "80 uuid + 80 sha occurrences");
  assert.ok(out.savedTokens > 1700,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const t = out.req.messages[0].content[0].text;
  assert.ok(t.startsWith("[pillar2 dict factored: "), "legend header");
  assert.ok(t.includes(uuid) && t.includes(sha), "legend names tokens");
  assert.ok(t.includes("trace=$"), "occurrences replaced by $n refs");
  // Lossless: drop legend line, expand $n refs, original bytes return
  // (protected line was never factored, rides verbatim).
  const legend = {};
  for (const m of t.split("\n")[0].matchAll(/\$(\d+)=(\S+)/g))
    legend[m[1]] = m[2].replace(/\]$/, "");
  const expand = t.split("\n").slice(1).join("\n")
    .replace(/\$(\d+)\b/g, (m, n) => legend[n] ?? m);
  assert.equal(expand, log);
  assert.ok(t.includes(`error_code: EEXIST trace=${uuid} index: 1024`),
    "protected line verbatim, full token kept");
  assert.equal(req.messages[0].content[0].text, log, "caller not mutated");
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, t, "byte-stable");
  assert.equal(sliceRequestToolResults(out.req, {}).dictFactored, 0,
    "idempotent");
});

test("dict safeguards: few/distinct/fenced/JSON/$n-collision untouched", () => {
  const uuid = "3f8a2c1e-9b4d-4e7a-a1c2-5d6e7f8091a2";
  const few = Array.from({ length: 3 }, (_, i) =>
    `job ${i} trace=${uuid} status ok handled request number ${i}`).join("\n");
  const distinct = Array.from({ length: 40 }, (_, i) =>
    `job ${i} trace=3f8a2c1e-9b4d-4e7a-a1c2-5d6e7f80${1000 + i} status ok`).join("\n");
  const fenced = "```text\n" + Array.from({ length: 60 }, (_, i) =>
    `job ${i} trace=${uuid} status ok handled`).join("\n") + "\n```";
  const collision = Array.from({ length: 60 }, (_, i) =>
    `job ${i} cost $1 trace=${uuid} status ok handled`).join("\n");
  for (const text of [few, distinct, fenced, collision]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).dictFactored, 0,
      text.slice(0, 60));
  }
  const json = JSON.stringify(Array.from({ length: 60 }, (_, i) =>
    ({ trace: uuid, job: i })), null, 2);
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.dictFactored, 0);
  const jtext2 = jout.req.messages[0].content[0].text;
  assert.doesNotThrow(() => JSON.parse(
    jtext2.startsWith("[pillar2 ") ? jtext2.slice(jtext2.indexOf("\n") + 1)
      : jtext2), "JSON body stays parseable under any 0i/0j header");
  const big = { messages: [{ role: "user", content: [{ type: "tool_result",
    text: Array.from({ length: 80 }, (_, i) =>
      `job ${i} trace=${uuid} status ok handled request ${i}`).join("\n") }] }] };
  assert.equal(sliceRequestToolResults(big,
    { dictMinSavedTokens: 999999 }).dictFactored, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big,
    { templateMinSavedTokens: 999999 }).dictFactored >= 80);
});

test("template factored: near-duplicate log/html/progress lines, lossless", () => {
  // Measured 2026-12-23: request-log 2,389tok (step 0e prefix saves
  // only 292), HTML rows 1,748tok, progress 1,901tok, timestamp
  // heartbeat 2,091tok resent verbatim every turn; lines identical
  // except numbers, so one header template + values-only rows saves
  // ~1,000-1,800tok/turn per fixture, losslessly.
  let reqlog = "";
  for (let i = 0; i < 120; i++)
    reqlog += `GET /api/runs/${1000 + i} completed in ${120 + i * 7}ms `
      + `bytes=${4200 + i * 131} cache=miss upstream=daemon-01\n`;
  reqlog += "error_code: EEXIST route=/api/runs/9 index: 1024\n";
  let html = "";
  for (let i = 0; i < 60; i++)
    html += `<div class="row item-card" data-pos="${i}">`
      + `<span class="label">Item ${i}</span>`
      + `<span class="value">$${i}.99</span></div>\n`;
  let progress = "";
  for (let i = 0; i < 100; i++)
    progress += `uploading chunk ${i + 1}/100 offset=${(i + 1) * 1048576} `
      + `elapsed=${(i * 0.4).toFixed(1)}s rate=${18 + (i % 5)}.2 MB/s `
      + `eta=${40 - i}s\n`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: reqlog },
    { type: "tool_result", toolUseId: "t2", text: html },
    { type: "tool_result", toolUseId: "t3", text: progress },
  ] }] };
  const rawTok = [reqlog, html, progress]
    .reduce((s, t) => s + estimateTokens(t), 0);
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.templateFactored >= 230,
    `template lines ${out.templateFactored} (120 reqlog + 60 html + >=50 progress)`);
  assert.ok(out.savedTokens > 3200,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [r, h, p] = out.req.messages[0].content.map((x) => x.text);
  for (const t of [r, h, p])
    assert.ok(t.includes("[pillar2 template factored: "),
      "header names the template");
  assert.ok(r.includes("completed in {2}ms"), "template in header");
  assert.ok(r.includes("upstream=daemon-01"),
    "constant numbers stay inline in template");
  assert.ok(h.includes("data-pos="), "html template in header");
  // Lossless: expand each values-only row through its header template
  // (after undoing any step-0e prefix factoring) = original bytes.
  const expandTemplate = (t) => {
    const lines = t.split("\n");
    const hi = lines.findIndex((l) => l.startsWith("[pillar2 template factored: "));
    const template = JSON.parse(
      /§ = ("(?:[^"\\]|\\.)*")/.exec(lines[hi])[1]);
    return lines.filter((_, k) => k !== hi).map((line) => {
      if (!line.startsWith("§ ")) return line;
      const vals = line.slice(2).split(" ");
      return template.replace(/\{(\d+)\}/g, (m, n) => vals[Number(n) - 1]);
    }).join("\n");
  };
  const expandPrefix = (t) => {
    const lines = t.split("\n");
    if (!lines[0].startsWith("[pillar2 shared prefix factored: ")) return t;
    const prefix = JSON.parse(/… = ("(?:[^"\\]|\\.)*")/.exec(lines[0])[1]);
    return lines.slice(1).join("\n").replace(/^…/gm, prefix);
  };
  assert.equal(expandPrefix(expandTemplate(r)), reqlog);
  assert.equal(expandTemplate(h), html);
  // Progress splits at eta sign; the unfactored group rides verbatim,
  // so expansion still returns the exact original.
  assert.equal(expandTemplate(p), progress);
  assert.ok(r.includes("error_code: EEXIST route=/api/runs/9 index: 1024"),
    "protected line verbatim");
  assert.equal(req.messages[0].content[0].text, reqlog,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, r, "byte-stable");
  assert.equal(sliceRequestToolResults(out.req, {}).templateFactored, 0,
    "idempotent");
});

test("template safeguards: few/distinct/fenced/JSON/code/§ untouched", () => {
  const few = Array.from({ length: 5 }, (_, i) =>
    `GET /api/runs/${i} completed in ${100 + i}ms bytes=${4000 + i}`).join("\n");
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot",
    "golf", "hotel", "india", "juliet", "kilo", "lima"];
  const distinct = Array.from({ length: 60 }, (_, i) =>
    `worker ${words[i % 12]}-${Math.floor(i / 12)} finished its assigned `
    + `shard processing task in ${100 + i}ms total`).join("\n");
  const fenced = "```text\n" + Array.from({ length: 60 }, (_, i) =>
    `GET /api/runs/${i} completed in ${100 + i}ms bytes=${4000 + i}`).join("\n")
    + "\n```";
  const code = Array.from({ length: 60 }, (_, i) =>
    `        const value${i} = computeSomething(${i}, options);`).join("\n");
  const collision = Array.from({ length: 60 }, (_, i) =>
    `§ section ${i} GET /api/runs/${i} completed in ${100 + i}ms`).join("\n");
  const errors = Array.from({ length: 60 }, (_, i) =>
    `request ${i} error_code: E${1000 + i} after ${50 + i}ms retrying`).join("\n");
  for (const text of [few, distinct, fenced, code, collision, errors]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).templateFactored, 0,
      text.slice(0, 60));
  }
  const json = JSON.stringify(Array.from({ length: 60 }, (_, i) =>
    ({ id: i, name: `record-${i}`, status: "active" })), null, 2);
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.templateFactored, 0);
  const jtext2 = jout.req.messages[0].content[0].text;
  assert.doesNotThrow(() => JSON.parse(
    jtext2.startsWith("[pillar2 ") ? jtext2.slice(jtext2.indexOf("\n") + 1)
      : jtext2), "JSON body stays parseable under any 0i/0j header");
  const big = { messages: [{ role: "user", content: [{ type: "tool_result",
    text: Array.from({ length: 80 }, (_, i) =>
      `GET /api/runs/${i} completed in ${100 + i}ms bytes=${4000 + i} `
      + `cache=miss upstream=daemon-01`).join("\n") }] }] };
  assert.equal(sliceRequestToolResults(big,
    { templateMinSavedTokens: 999999 }).templateFactored, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big, {}).templateFactored >= 80);
});

test("whitespace collapse: table/ls/trailing-ws padding, values verbatim", () => {
  // Measured 2026-12-23: kubectl table 1,804tok, ls -l 1,589tok,
  // trailing-ws code 1,343tok resent verbatim every turn; steps
  // 0a-0g saved 0 on all three (distinct words defeat template/dict,
  // no shared prefix, under slice threshold). Column-alignment
  // padding is presentation: collapse interior runs to one space.
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot",
    "golf", "hotel", "india", "juliet", "kilo", "lima", "mike",
    "november", "oscar", "papa"];
  const pad = (s, n) => String(s).padEnd(n);
  let table = pad("NAME", 28) + pad("READY", 10) + pad("STATUS", 18)
    + pad("RESTARTS", 12) + pad("AGE", 10) + "NODE\n";
  for (let i = 0; i < 80; i++)
    table += pad(`web-${words[i % 16]}-${words[(i * 7) % 16]}-pod`, 28)
      + pad("1/1", 10) + pad(i % 3 ? "Running" : "Pending", 18)
      + pad(String(i % 5), 12) + pad(`${i % 30}d`, 10)
      + `node-${words[(i * 3) % 16]}\n`;
  table += "error_code:    EEXIST    index: 1024\n";
  let ls = "";
  for (let i = 0; i < 80; i++)
    ls += `-rw-r--r--  1  yaeger  staff   ${1000 + i * 137}  Dec 23 `
      + `06:${String(i % 60).padStart(2, "0")}  `
      + `${words[i % 16]}-${words[(i * 5) % 16]}-report-final.md\n`;
  let code = "";
  for (let i = 0; i < 80; i++)
    code += `        const ${words[i % 16]}Value${i} = compute(`
      + `${words[(i * 3) % 16]}Input, options);        \n`;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: table },
    { type: "tool_result", toolUseId: "t2", text: ls },
    { type: "tool_result", toolUseId: "t3", text: code },
  ] }] };
  const rawTok = [table, ls, code]
    .reduce((s, t) => s + estimateTokens(t), 0);
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.wsCollapsed >= 200,
    `ws lines ${out.wsCollapsed} (81 table + 80 ls + 80 code)`);
  assert.ok(out.savedTokens > 900,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [t, l, c] = out.req.messages[0].content.map((x) => x.text);
  for (const text of [t, l, c])
    assert.ok(text.includes("[pillar2 whitespace collapsed: "),
      "header explains the collapse");
  // Field order/values identical: whitespace-split tokens unchanged
  // (header line excluded), protected line + leading indent verbatim.
  const fields = (text) => {
    // 0w ls factoring also renames the ls head/date via legend;
    // expand refs first so field comparison stays about ws.
    const legend = {};
    for (const line of text.split("\n"))
      if (line.startsWith("[pillar2 "))
        for (const m of line
          .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\.)*?"|\S+?)(?=[ \]])/g))
          legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    return text.split("\n")
      .filter((line) => !line.startsWith("[pillar2 "))
      .map((line) => line.replace(/\$[a-z]?\d+/g,
        (ref) => legend[ref] ?? ref))
      .map((line) => line.trim().split(/\s+/).join(" ")).join("\n");
  };
  assert.equal(fields(t), fields(table));
  assert.equal(fields(l), fields(ls));
  assert.ok(t.includes("error_code:    EEXIST    index: 1024"),
    "protected line verbatim, padding included");
  assert.ok(c.includes("\n        const alphaValue0 = compute("),
    "leading indent preserved");
  assert.ok(!/[ \t]{3,}$/m.test(c), "trailing whitespace stripped");
  assert.equal(req.messages[0].content[0].text, table,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, t, "byte-stable");
  assert.equal(sliceRequestToolResults(out.req, {}).wsCollapsed, 0,
    "idempotent");
});

test("whitespace safeguards: fenced/JSON/quoted/diff/pipe/small untouched", () => {
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot",
    "golf", "hotel", "india", "juliet", "kilo", "lima"];
  const row = (i) => `${words[i % 12]}-pod-name        Running        `
    + `node-${words[(i * 5) % 12]}`;
  const fenced = "```text\n" + Array.from({ length: 60 }, (_, i) => row(i))
    .join("\n") + "\n```";
  const quoted = Array.from({ length: 60 }, (_, i) =>
    `const label${i} = "value    with    spaces ${words[i % 12]}";`)
    .join("\n");
  const diff = Array.from({ length: 60 }, (_, i) =>
    `${i % 2 ? "+" : "-"}const value${i}    =    compute${words[i % 12]}();`)
    .join("\n");
  const pipe = Array.from({ length: 60 }, (_, i) =>
    `| ${words[i % 12]}        | Running        | node-${i} |`).join("\n");
  const few = Array.from({ length: 5 }, (_, i) => row(i)).join("\n");
  for (const text of [fenced, quoted, diff, pipe, few]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).wsCollapsed, 0,
      text.slice(0, 60));
  }
  const json = JSON.stringify(Array.from({ length: 60 }, (_, i) =>
    ({ id: i, name: `record-${i}`, status: "active" })), null, 2)
    .replace(/: /g, ":     ");
  const jreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: json }] }] };
  const jout = sliceRequestToolResults(jreq, {});
  assert.equal(jout.wsCollapsed, 0);
  // Step 0i may legend-factor the keys; the JSON body (after any
  // pillar2 header line) must still parse.
  const jtext = jout.req.messages[0].content[0].text;
  assert.doesNotThrow(() => JSON.parse(
    jtext.startsWith("[pillar2 ") ? jtext.slice(jtext.indexOf("\n") + 1)
      : jtext));
  const big = { messages: [{ role: "user", content: [{ type: "tool_result",
    text: Array.from({ length: 80 }, (_, i) =>
      `${words[i % 12]}-${words[(i * 7) % 12]}-pod-${i}        Running`
      + `        node-${words[(i * 5) % 12]}`).join("\n") }] }] };
  assert.equal(sliceRequestToolResults(big,
    { wsCollapseMinSavedTokens: 999999 }).wsCollapsed, 0, "opt-out");
  assert.ok(sliceRequestToolResults(big, {}).wsCollapsed >= 60);
});

test("json key factoring: repeated record keys -> $n legend, values verbatim", () => {
  // Measured 2026-12-23: compact 30-record JSON (gh api shape) =
  // 2,081 tok resent verbatim every turn, steps 0a-0h saved 0
  // (already compact; pure JSON excluded from 0c-0h); the same 9
  // long keys repeat per record. Key-legend factoring saves
  // ~634 tok/turn (30%), JSON body stays parseable.
  const recs = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1000, repository_name: "winkit", owner_login: "yaegerbomb42",
    created_at: "2026-12-23T06:00:00Z", updated_at: "2026-12-23T06:30:00Z",
    stargazers_count: i, open_issues_count: i % 7, default_branch: "main",
    visibility: "public", description: "agent platform record number " + i,
  }));
  const compact = JSON.stringify(recs);
  const nested = JSON.stringify({ items: recs, total_count: 30,
    incomplete_results: false });
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: compact },
    { type: "tool_result", toolUseId: "t2", text: nested },
  ] }] };
  const rawTok = estimateTokens(compact) + estimateTokens(nested);
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.jsonKeysFactored >= 540,
    `key occurrences ${out.jsonKeysFactored} (9 keys x 30 x 2)`);
  assert.ok(out.savedTokens > 1200,
    `saved ${out.savedTokens} of ${rawTok} tok/turn`);
  const [a, b] = out.req.messages[0].content.map((x) => x.text);
  for (const text of [a, b]) {
    assert.ok(text.includes("[pillar2 json keys factored: "),
      "header carries the legend");
    assert.ok(text.includes('$1="repository_name"')
      || text.includes('="repository_name"'), "legend names the key");
    const body = text.slice(text.indexOf("\n") + 1);
    assert.doesNotThrow(() => JSON.parse(body), "body stays parseable");
  }
  // Expand legend aliases back: exact original records.
  const expand = (text) => {
    const header = text.slice(0, text.indexOf("\n"));
    const legend = {};
    for (const m of header.matchAll(/(\$v?\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    const walk = (v) => Array.isArray(v) ? v.map(walk)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v)
          .map(([k, x]) => [legend[k] || k, walk(x)]))
        : legend[v] ?? v;
    return walk(JSON.parse(text.slice(text.indexOf("\n") + 1)));
  };
  assert.deepEqual(expand(a), recs);
  assert.deepEqual(expand(b), { items: recs, total_count: 30,
    incomplete_results: false });
  assert.equal(req.messages[0].content[0].text, compact,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, a, "byte-stable");
  assert.equal(sliceRequestToolResults(out.req, {}).jsonKeysFactored, 0,
    "idempotent");
});

test("json key safeguards: values/short keys/$n collision/small untouched", () => {
  // String VALUES that look like keys/aliases are never renamed;
  // >2^53 integers and duplicate keys survive (span replacement,
  // no re-serialization).
  const tricky = "[" + Array.from({ length: 12 }, (_, i) =>
    `{"repository_name":"$1","owner_login":"x","big_number_value":9007199254740993,"repository_name":"dup${i}"}`)
    .join(",") + "]";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: tricky }] }] };
  const out = sliceRequestToolResults(req, {});
  const text = out.req.messages[0].content[0].text;
  if (out.jsonKeysFactored) {
    const body = text.slice(text.indexOf("\n") + 1);
    assert.ok(body.includes("9007199254740993"), "big int verbatim");
    assert.ok(body.includes(':"$1"'), "alias-shaped value verbatim");
    assert.equal((body.match(/"dup\d+"/g) || []).length, 12,
      "duplicate keys kept");
  }
  // Existing $1 key: alias allocation must skip it, never collide.
  const collide = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ $1: i, repository_name: "winkit", owner_login: "yaegerbomb42",
      created_at: "2026-12-23", description: "record " + i })));
  const creq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: collide }] }] };
  const cout = sliceRequestToolResults(creq, {});
  const ctext = cout.req.messages[0].content[0].text;
  assert.ok(!ctext.includes('$1="repository_name"'),
    "no alias collision with existing $1 key");
  // Short keys / few records / non-JSON prose: verbatim.
  const short = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ id: i, ok: true, n: i })));
  const few = JSON.stringify(Array.from({ length: 3 }, (_, i) =>
    ({ repository_name: "winkit", owner_login: "yaegerbomb42", id: i })));
  const prose = 'the "repository_name" field and "owner_login" field '
    .repeat(30);
  for (const t of [short, few, prose]) {
    const r = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text: t }] }] };
    assert.equal(sliceRequestToolResults(r, {}).jsonKeysFactored, 0,
      t.slice(0, 50));
  }
  const big = { messages: [{ role: "user", content: [
    { type: "tool_result", text: collide }] }] };
  assert.equal(sliceRequestToolResults(big,
    { jsonKeyMinSavedTokens: 999999 }).jsonKeysFactored, 0, "opt-out");
});

test("json value factoring: repeated string values -> $v legend (step 0j)", () => {
  // Measured 2026-12-23: 40-record JSON with short keys but repeated
  // string values (status/region/type/source/env) = 1,068 tok resent
  // verbatim every turn; steps 0a-0i saved 0 (keys too short for 0i,
  // pure JSON excluded from 0c-0h). Value-legend factoring must save
  // a material share, body stays parseable, expand = exact records.
  const recs = Array.from({ length: 40 }, (_, i) => ({ id: i,
    st: "active", rg: "us-east-1", tp: "application/json",
    src: "github-actions", env: "production" }));
  const compact = JSON.stringify(recs);
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: compact }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.jsonValuesFactored >= 200,
    `value occurrences ${out.jsonValuesFactored} (5 values x 40)`);
  assert.ok(out.savedTokens > 300,
    `saved ${out.savedTokens} of ${estimateTokens(compact)} tok/turn`);
  const text = out.req.messages[0].content[0].text;
  assert.ok(text.includes("$v1="), "header carries the value legend");
  const body = text.slice(text.indexOf("\n") + 1);
  assert.doesNotThrow(() => JSON.parse(body), "body stays parseable");
  const header = text.slice(0, text.indexOf("\n"));
  const legend = {};
  for (const m of header.matchAll(/(\$v\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  const walk = (v) => Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v)
        .map(([k, x]) => [k, walk(x)]))
      : legend[v] ?? v;
  assert.deepEqual(walk(JSON.parse(body)), recs, "expand = exact");
  assert.equal(req.messages[0].content[0].text, compact,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(req, { query: "other" })
    .req.messages[0].content[0].text, text, "byte-stable");
  assert.equal(sliceRequestToolResults(out.req, {}).jsonValuesFactored, 0,
    "idempotent");
});

test("json value safeguards: alias-shaped/$v collision/opt-out untouched", () => {
  // Alias-shaped values are never renamed (evidence stays verbatim);
  // an existing "$v1" value forces alias allocation to skip it.
  const aliasy = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ id: i, st: "$1", rg: "$v1", tp: "application/json",
      src: "github-actions", env: "production" })));
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: aliasy }] }] };
  const out = sliceRequestToolResults(req, {});
  const text = out.req.messages[0].content[0].text;
  const body = text.slice(text.indexOf("\n") + 1);
  assert.ok(body.includes(':"$1"'), "alias-shaped value verbatim");
  assert.ok(body.includes(':"$v1"'), "existing $v1 value verbatim");
  assert.ok(!text.includes('$v1="'), "no alias collision with $v1 value");
  assert.ok(out.jsonValuesFactored >= 120, "other values still factor");
  const big = { messages: [{ role: "user", content: [
    { type: "tool_result", text: aliasy }] }] };
  assert.equal(sliceRequestToolResults(big,
    { jsonValueMinSavedTokens: 999999 }).jsonValuesFactored, 0, "opt-out");
  // Few records / short values: verbatim.
  const few = JSON.stringify(Array.from({ length: 3 }, (_, i) =>
    ({ id: i, st: "active", rg: "us-east-1" })));
  const r = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: few }] }] };
  assert.equal(sliceRequestToolResults(r, {}).jsonValuesFactored, 0);
});

test("hexdump factoring: offset+gutter -> header (step 0k)", () => {
  // Measured 2026-12-23: hexdump -C (1,264 tok), xxd (1,088 tok),
  // od -tx1z (1,200 tok) tool results resent verbatim every turn;
  // steps 0a-0j saved 0. Offset column is sequential-predictable
  // and the ASCII gutter is derived from the hex bytes, so both
  // factor losslessly to one header; hex bytes stay verbatim.
  const bytes = (i, n = 16) => Array.from({ length: n },
    (_, k) => (i * 16 + k * 7 + 13) % 256);
  const gutter = (bs) => bs.map((b) =>
    b >= 32 && b < 127 ? String.fromCharCode(b) : ".").join("");
  const hex2 = (bs) => bs.map((b) => b.toString(16).padStart(2, "0"));
  const dumpC = Array.from({ length: 64 }, (_, i) => {
    const bs = bytes(i);
    return (i * 16).toString(16).padStart(8, "0") + "  "
      + hex2(bs).join(" ").replace(/(.{23}) /, "$1  ")
      + "  |" + gutter(bs) + "|";
  }).join("\n") + "\n00000400\n";
  const xxd = Array.from({ length: 64 }, (_, i) => {
    const bs = bytes(i);
    return (i * 16).toString(16).padStart(8, "0") + ": "
      + hex2(bs).join("").replace(/(.{4})/g, "$1 ").trim()
      + "  " + gutter(bs);
  }).join("\n");
  const od = Array.from({ length: 64 }, (_, i) => {
    const bs = bytes(i);
    return (i * 16).toString(16).padStart(6, "0") + " "
      + hex2(bs).join(" ") + "  >" + gutter(bs) + "<";
  }).join("\n");
  for (const [name, raw, minSaved] of [["hexdump-C", dumpC, 400],
      ["xxd", xxd, 350], ["od", od, 350]]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text: raw }] }] };
    const out = sliceRequestToolResults(req, {});
    assert.ok(out.hexdumpFactored >= 64,
      `${name} lines factored ${out.hexdumpFactored}`);
    assert.ok(out.savedTokens > minSaved,
      `${name} saved ${out.savedTokens} of ${estimateTokens(raw)} tok/turn`);
    const text = out.req.messages[0].content[0].text;
    assert.ok(text.includes("[pillar2 hexdump factored:"),
      `${name} header present`);
    assert.equal(req.messages[0].content[0].text, raw,
      `${name} caller not mutated`);
    assert.equal(sliceRequestToolResults(req, { query: "other" })
      .req.messages[0].content[0].text, text, `${name} byte-stable`);
    assert.equal(sliceRequestToolResults(out.req, {}).hexdumpFactored, 0,
      `${name} idempotent`);
    // Expand: header carries start/stride/width/seps/wrapper; hex
    // lines verbatim -> exact original bytes.
    const [header, ...hexLines] = text.split("\n").filter(Boolean);
    const meta = JSON.parse(header.slice(header.indexOf("{"),
      header.lastIndexOf("}") + 1));
    const expanded = hexLines.map((hex, i) => {
      const bs = hex.replace(/ /g, "").match(/../g)
        .map((h) => parseInt(h, 16));
      const off = (meta.start + i * meta.stride).toString(16)
        .padStart(meta.width, "0");
      return off + meta.sep1 + hex.padEnd(meta.hexWidth) + meta.sep2
        + meta.wrap[0] + gutter(bs) + meta.wrap[1];
    }).join("\n") + (meta.endOffset !== null
      ? "\n" + meta.endOffset.toString(16).padStart(meta.width, "0")
        + "\n" : "");
    assert.equal(expanded, raw, `${name} expand = exact bytes`);
  }
});

test("hexdump safeguards: mismatch/non-sequential/fenced/opt-out verbatim", () => {
  const bytes = (i) => Array.from({ length: 16 },
    (_, k) => (i * 16 + k * 7 + 13) % 256);
  const gutter = (bs) => bs.map((b) =>
    b >= 32 && b < 127 ? String.fromCharCode(b) : ".").join("");
  const line = (i, off = i * 16, g = null) => {
    const bs = bytes(i);
    return off.toString(16).padStart(8, "0") + "  "
      + bs.map((b) => b.toString(16).padStart(2, "0")).join(" ")
      + "  |" + (g ?? gutter(bs)) + "|";
  };
  const good = Array.from({ length: 32 }, (_, i) => line(i)).join("\n");
  const cases = [
    // Gutter not derived from hex (hand-edited): evidence, verbatim.
    Array.from({ length: 32 }, (_, i) =>
      line(i, i * 16, "XXXXXXXXXXXXXXXX")).join("\n"),
    // Non-sequential offsets (sparse dump): verbatim.
    Array.from({ length: 32 }, (_, i) => line(i, i * 32)).join("\n"),
    // Fenced code: verbatim.
    "```\n" + good + "\n```",
    // Too few lines to pay: verbatim.
    Array.from({ length: 4 }, (_, i) => line(i)).join("\n"),
  ];
  for (const raw of cases) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text: raw }] }] };
    const out = sliceRequestToolResults(req, {});
    assert.equal(out.hexdumpFactored, 0, raw.slice(0, 60));
    assert.equal(out.req.messages[0].content[0].text, raw,
      "verbatim: " + raw.slice(0, 60));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.equal(sliceRequestToolResults(req,
    { hexdumpMinSavedTokens: 999999 }).hexdumpFactored, 0, "opt-out");
  // Short final line (padded hex area) still factors + expands.
  const shortBs = bytes(32).slice(0, 5);
  const short = good + "\n" + (32 * 16).toString(16).padStart(8, "0")
    + "  " + shortBs.map((b) => b.toString(16).padStart(2, "0"))
      .join(" ").padEnd(47) + "  |" + gutter(shortBs) + "|";
  const sreq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: short }] }] };
  const sout = sliceRequestToolResults(sreq, {});
  assert.ok(sout.hexdumpFactored >= 33,
    `short-tail lines factored ${sout.hexdumpFactored}`);
});

test("line-number gutter factoring: cat -n / read-tool (step 0l)", () => {
  // Measured 2026-12-23: cat -n (2,825 tok), read-tool pipe gutter
  // (2,633 tok), nl spaces (2,880 tok) tool results resent verbatim
  // every turn; steps 0a-0k saved 0 (code lines defeat template,
  // numbers defeat repeat/dict/prefix). The gutter is sequential-
  // predictable, so it factors losslessly to one header per run;
  // content bytes stay verbatim and expansion is exact.
  const src = Array.from({ length: 220 }, (_, i) => i % 23 === 0 ? ""
    : `const value${i} = compute${i % 17}(input${i}, options${i % 5});`);
  const expand = (text) => {
    const lines = text.split("\n"), out = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^\[pillar2 line numbers factored: .*expand with (\{.*\})\]$/
        .exec(lines[i]);
      if (!m) { out.push(lines[i]); continue; }
      const meta = JSON.parse(m[1]);
      for (let k = 0; k < meta.count; k++)
        out.push(String(meta.start + k).padStart(meta.width, meta.pad)
          + meta.sep + lines[++i]);
    }
    return out.join("\n");
  };
  const cases = [
    ["cat-n", src.map((l, i) =>
      `${String(i + 1).padStart(6)}\t${l}`).join("\n"), 300],
    ["read-pipe", src.map((l, i) => `${i + 1}|${l}`).join("\n"), 100],
    ["nl-spaces", src.map((l, i) =>
      `${String(i + 1).padStart(6)}  ${l}`).join("\n"), 300],
    ["offset-401", src.map((l, i) =>
      `${String(i + 401).padStart(6)}\t${l}`).join("\n"), 300],
  ];
  for (const [name, raw, minSaved] of cases) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text: raw }] }] };
    // Steps 0a-0k alone save ~0 on this fixture (floor opt-out).
    assert.equal(sliceRequestToolResults(req,
      { lineNumberMinSavedTokens: 999999 }).savedTokens, 0,
      `${name}: prior steps save 0`);
    const out = sliceRequestToolResults(req, {});
    assert.equal(out.lineNumbersFactored, 220, `${name} factored`);
    assert.ok(out.savedTokens > minSaved,
      `${name} saved ${out.savedTokens} of ${estimateTokens(raw)} tok/turn`);
    const text = out.req.messages[0].content[0].text;
    assert.ok(text.includes("[pillar2 line numbers factored:"),
      `${name} header present`);
    assert.equal(expand(text), raw, `${name} expand exact bytes`);
    assert.equal(sliceRequestToolResults(out.req, {})
      .lineNumbersFactored, 0, `${name} idempotent`);
    assert.equal(req.messages[0].content[0].text, raw,
      `${name} input not mutated`);
  }
  // Protected line breaks the run and rides verbatim with its gutter;
  // both surrounding runs still factor and expansion stays exact.
  const withProtected = src.map((l, i) => i === 110
    ? `${String(i + 1).padStart(6)}\terror_code: EEXIST index: 9`
    : `${String(i + 1).padStart(6)}\t${l}`).join("\n");
  const preq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: withProtected }] }] };
  const pout = sliceRequestToolResults(preq, {});
  assert.equal(pout.lineNumbersFactored, 219, "protected line excluded");
  const ptext = pout.req.messages[0].content[0].text;
  assert.ok(ptext.includes("   111\terror_code: EEXIST index: 9"),
    "protected line verbatim incl. gutter");
  assert.equal(expand(ptext), withProtected, "protected expand exact");
});

test("line-number gutter guards: non-sequential/fenced/prose verbatim", () => {
  const src = Array.from({ length: 80 }, (_, i) =>
    `const value${i} = compute${i % 17}(input${i}, options${i % 5});`);
  const good = src.map((l, i) =>
    `${String(i + 1).padStart(6)}\t${l}`).join("\n");
  const cases = [
    // Non-sequential (step 2): verbatim.
    src.map((l, i) => `${String(i * 2 + 1).padStart(6)}\t${l}`).join("\n"),
    // Fenced code: verbatim.
    "```\n" + good + "\n```",
    // Too few lines to pay: verbatim.
    src.slice(0, 8).map((l, i) =>
      `${String(i + 1).padStart(6)}\t${l}`).join("\n"),
    // Numbered prose (dot separator): verbatim.
    Array.from({ length: 60 }, (_, i) =>
      `${i + 1}. Item number ${i} describes the rollout step in detail`)
      .join("\n"),
    // grep -n colon separator: ambiguous, verbatim by design.
    Array.from({ length: 60 }, (_, i) =>
      `${40 + i}:  return process${i}(request${i % 7}, ctx);`).join("\n"),
    // Pure JSON: verbatim.
    JSON.stringify({ items: src.map((s, i) => ({ id: i, s })) }),
  ];
  for (const raw of cases) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text: raw }] }] };
    const out = sliceRequestToolResults(req, {});
    assert.equal(out.lineNumbersFactored || 0, 0, raw.slice(0, 60));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.equal(sliceRequestToolResults(req,
    { lineNumberMinSavedTokens: 999999 }).lineNumbersFactored, 0,
    "opt-out floor");
});

test("ndjson factoring: per-line records -> legend, lines stay parseable (0m)", () => {
  // Measured 2026-12-23: NDJSON (docker logs / jq -c / API event
  // streams) 30 records = ~2,160 tok resent verbatim every turn;
  // steps 0a-0l saved 133 (dict, uniform) / 0 (varied) because the
  // 0i/0j whole-text JSON.parse gate rejects multi-root text. The
  // same records as one JSON array save ~897 tok via 0i/0j.
  const lv = ["info", "debug", "warn", "info"];
  const sv = ["gateway", "runner", "catalog", "billing"];
  const pr = ["openrouter", "groq", "mistral", "google"];
  const recs = Array.from({ length: 30 }, (_, i) => ({
    timestamp: `2026-12-23T08:${String(i).padStart(2, "0")}:12.123Z`,
    level: lv[i % 4], service: sv[i % 4],
    request_id: `req_${100000 + i * 37}`,
    status: [200, 201, 404, 500][i % 4], duration_ms: 37 + i * 13,
    provider: pr[i % 4],
    message: `handled request ${i} in shard ${i % 7} cache ${i % 3 ? "hit" : "miss"}`,
  }));
  const ndjson = recs.map((r) => JSON.stringify(r)).join("\n");
  const spaced = recs.map((r) => JSON.stringify(r)
    .replace(/":/g, "\": ").replace(/,"/g, ", \"")).join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: ndjson },
    { type: "tool_result", toolUseId: "t2", text: spaced },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.equal(out.ndjsonFactored, 60, "30 records x 2 results");
  assert.ok(out.jsonKeysFactored >= 300,
    `key occurrences ${out.jsonKeysFactored}`);
  assert.ok(out.savedTokens > 600, // measured 659
    `saved ${out.savedTokens} tok/turn across both results`);
  // Spaced copy minifies+factores to identical bytes, so dedupe
  // then elides it -- assert that instead of a second legend.
  assert.ok(out.req.messages[0].content[0].text
    .includes("[pillar2 duplicate elided:"), "earlier copy dedupes");
  for (const block of [out.req.messages[0].content[1]]) {
    assert.ok(block.text.includes("[pillar2 ndjson"),
      "header names ndjson legend");
    const body = block.text.slice(block.text.indexOf("\n") + 1);
    const lines = body.split("\n").filter(Boolean);
    assert.equal(lines.length, 30, "one record per line kept");
    const header = block.text.slice(0, block.text.indexOf("\n"));
    const legend = {};
    for (const m of header.matchAll(/(\$v?\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    const expand = (v) => Array.isArray(v) ? v.map(expand)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v)
          .map(([k, x]) => [legend[k] || k, expand(x)]))
        : legend[v] ?? v;
    // Every line still parses; expanding the legend is exact.
    assert.deepEqual(lines.map((l) => expand(JSON.parse(l))), recs);
  }
  assert.equal(req.messages[0].content[0].text, ndjson,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).ndjsonFactored || 0, 0,
    "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, out.req.messages[0].content[0].text,
    "byte-stable");
});

test("ndjson safeguards: mixed/prose/few/short lines ride verbatim (0m)", () => {
  const rec = (i) => JSON.stringify({ timestamp: "2026-12-23T08:00:00Z",
    service: "winkit-daemon", request_id: `req_${i}`, status: 200,
    message: "request completed successfully" });
  const good = Array.from({ length: 20 }, (_, i) => rec(i)).join("\n");
  const mixed = good + "\nplain log line not json at all here";
  const few = Array.from({ length: 5 }, (_, i) => rec(i)).join("\n");
  const scalars = Array.from({ length: 20 }, (_, i) => `${i}`).join("\n");
  const shortKeys = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify({ id: i, ok: true })).join("\n");
  for (const text of [mixed, few, scalars, shortKeys]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).ndjsonFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.equal(sliceRequestToolResults(req,
    { jsonKeyMinSavedTokens: 999999,
      jsonValueMinSavedTokens: 999999 }).ndjsonFactored || 0, 0,
    "opt-out floors");
});

test("csv factoring: repeated cell values -> legend, expand exact (0n)", () => {
  // Measured 2026-12-23: 60-row CSV export = 995 tok resent verbatim
  // every turn; steps 0a-0m saved 0 (varied word cells defeat
  // template, values <24 chars defeat dict, no shared prefix).
  const cities = ["Chicago", "Austin", "Denver", "Seattle", "Miami",
    "Boston"];
  const plans = ["pro-monthly", "team-annual", "free", "enterprise"];
  const stats = ["active", "trialing", "past-due", "cancelled"];
  const src = ["organic-search", "referral", "paid-social", "direct"];
  const rows = Array.from({ length: 60 }, (_, i) =>
    [1000 + i, `user${i}name`, cities[i % 6], plans[i % 4],
     stats[i % 4], src[i % 4],
     `2026-11-${String(i % 28 + 1).padStart(2, "0")}`, i % 9 + 1]
      .join(","));
  const csv = "id,name,city,plan,status,source,signup_date,seats\n"
    + rows.join("\n");
  const tsv = csv.replaceAll(",", "\t");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: csv },
    { type: "tool_result", toolUseId: "t2", text: tsv },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.csvFactored >= 200,
    `cell occurrences ${out.csvFactored}`);
  assert.ok(out.savedTokens > 300, // measured 342
    `saved ${out.savedTokens} tok/turn across both results`);
  for (const [block, delim, orig] of [
    [out.req.messages[0].content[0], ",", csv],
    [out.req.messages[0].content[1], "\t", tsv]]) {
    assert.ok(block.text.includes("[pillar2 csv factored:"),
      "header names csv legend");
    const nl = block.text.indexOf("\n");
    const header = block.text.slice(0, nl);
    const legend = {};
    for (const m of header.matchAll(/(\$c\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    assert.ok(Object.keys(legend).length >= 8, "legend entries");
    const expanded = block.text.slice(nl + 1).split("\n")
      .map((l) => l.split(delim).map((c) => legend[c] ?? c)
        .join(delim)).join("\n");
    assert.equal(expanded, orig, "expand = exact bytes");
  }
  assert.equal(req.messages[0].content[0].text, csv,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).csvFactored || 0, 0,
    "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, out.req.messages[0].content[0].text,
    "byte-stable");
});

test("csv safeguards: few/distinct/fenced/$c/prose ride verbatim (0n)", () => {
  const head = "id,name,city,plan,status,source\n";
  const row = (i, c = "Chicago") =>
    `${1000 + i},user${i}name,${c},pro-monthly,active,referral`;
  const few = head + Array.from({ length: 5 }, (_, i) => row(i))
    .join("\n");
  const distinct = head + Array.from({ length: 30 }, (_, i) =>
    `${1000 + i},user${i}name,city${i},plan${i},status${i},src${i}`)
    .join("\n");
  const good = head + Array.from({ length: 30 }, (_, i) =>
    `${1000 + i},user${i}name,${["Chicago", "Austin", "Denver"][i % 3]},`
    + `${["pro-monthly", "team-annual"][i % 2]},active,referral`)
    .join("\n");
  const fenced = "```csv\n" + good + "\n```";
  const collision = good + "\nnote,$c1,already,here,now,ok";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the quick brown fox ${i}, jumps over, the lazy dog, again`)
    .join("\n");
  for (const text of [few, distinct, fenced, collision, prose]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).csvFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).csvFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { csvMinSavedTokens: 999999 }).csvFactored || 0, 0,
    "opt-out floor");
});

test("markup factoring: repeated tags/attrs -> legend, expand exact (0o)", () => {
  // Measured 2026-12-23: 40-record XML = ~1,550 tok and 40-row HTML
  // = ~1,682 tok resent verbatim every turn; steps 0a-0n saved 0
  // on both (varied ids/names defeat template, fragments <24 chars
  // defeat dict, not JSON/CSV).
  const cities = ["Austin", "Denver", "Miami", "Seattle", "Chicago",
    "Boston", "Phoenix", "Atlanta"];
  const plans = ["starter", "growth", "scale", "enterprise"];
  const xml = Array.from({ length: 40 }, (_, i) =>
    `<record id="${1000 + i}" status="active" region="us-east-1" `
    + `source="import"><name>user-${i * 7 % 53}</name>`
    + `<city>${cities[i % 8]}</city><plan>${plans[i % 4]}</plan>`
    + `<score>${i * 13 % 97}</score></record>`).join("\n");
  const html = Array.from({ length: 40 }, (_, i) =>
    `<div class="card user-card" data-testid="user-row" `
    + `data-region="us-east-1" data-status="active">`
    + `<span class="name">user-${i * 7 % 53}</span>`
    + `<span class="city">${cities[i % 8]}</span></div>`).join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: xml },
    { type: "tool_result", toolUseId: "t2", text: html },
  ] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.markupFactored >= 300,
    `markup occurrences ${out.markupFactored}`);
  assert.ok(out.savedTokens > 1000, // measured 1,279 (427+852)
    `saved ${out.savedTokens} tok/turn across both results`);
  for (const [block, orig] of [
    [out.req.messages[0].content[0], xml],
    [out.req.messages[0].content[1], html]]) {
    assert.ok(block.text.includes("[pillar2 markup factored:"),
      "header names markup legend");
    const nl = block.text.indexOf("\n");
    const legend = {};
    for (const m of block.text.slice(0, nl)
      .matchAll(/(\$m\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    const expanded = block.text.slice(nl + 1)
      .replace(/\$m\d+/g, (r) => legend[r] ?? r);
    assert.equal(expanded, orig, "expand = exact bytes");
  }
  assert.ok(out.req.messages[0].content[0].text.includes('id="1000"'),
    "varied attribute values verbatim");
  assert.equal(req.messages[0].content[0].text, xml,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).markupFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, out.req.messages[0].content[0].text,
    "byte-stable");
});

test("markup safeguards: few/distinct/fenced/$m/prose/comment verbatim (0o)", () => {
  const row = (i) => `<record id="${1000 + i}" status="active" `
    + `region="us-east-1"><name>user-${i}</name></record>`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `<item${i} key${i}="value-${i}-abcdefghij">text ${i}</item${i}>`)
    .join("\n");
  const cities = ["Austin", "Denver", "Miami", "Seattle", "Chicago",
    "Boston", "Phoenix", "Atlanta"];
  const plans = ["starter", "growth", "scale", "enterprise"];
  const good = Array.from({ length: 30 }, (_, i) =>
    `<record id="${1000 + i}" status="active" region="us-east-1" `
    + `source="import"><name>user-${i * 7 % 53}</name>`
    + `<city>${cities[i % 8]}</city><plan>${plans[i % 4]}</plan>`
    + `</record>`).join("\n");
  const fenced = "```xml\n" + good + "\n```";
  const collision = good + "\nnote $m1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the status="active" region="us-east-1" note ${i} here`)
    .join("\n");
  const commented = Array.from({ length: 30 }, (_, i) =>
    `<!-- ${row(i)} -->`).join("\n");
  for (const text of [few, distinct, fenced, collision, prose,
    commented]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).markupFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).markupFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { markupMinSavedTokens: 999999 }).markupFactored || 0, 0,
    "opt-out floor");
});

test("form factoring: repeated pairs/keys -> legend, expand exact (0p)", () => {
  // Measured 2026-12-23: 40 form-encoded/query-string lines = 1,579
  // tok resent verbatim every turn; steps 0a-0o saved 0 (varied ids
  // defeat template 0g, fragments <24 chars defeat dict 0f, not
  // JSON/CSV/markup). Constant/categorical pairs (format=json,
  // timezone=...) and repeated keys (user_id=, session_id=) repeat
  // per line even when values vary.
  const form = Array.from({ length: 40 }, (_, i) =>
    `user_id=${1000 + i}&session_id=sess_${i * 37}`
    + `&action=${["view", "click", "edit", "delete"][i % 4]}`
    + `&format=json&locale=en_US&timezone=America%2FChicago`
    + `&device=${["desktop", "mobile", "tablet"][i % 3]}`
    + `&referrer=dashboard&version=2.4.1&trace=${i * 7919}`)
    .join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: form }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.formFactored >= 380,
    `form occurrences ${out.formFactored}`);
  assert.ok(out.savedTokens > 600,
    `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 form factored:"),
    "header names form legend");
  const nl = block.text.indexOf("\n");
  const legend = {};
  for (const m of block.text.slice(0, nl)
    .matchAll(/(\$f\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  assert.ok(Object.keys(legend).length >= 10, "legend entries");
  const expanded = block.text.slice(nl + 1).split("\n").map((line) =>
    line.split("&").map((seg) => {
      if (legend[seg]) return legend[seg]; // whole pair
      const m = /^(\$f\d+)(=.*)$/.exec(seg); // key ref + =value
      return m && legend[m[1]] ? legend[m[1]] + m[2] : seg;
    }).join("&")).join("\n");
  assert.equal(expanded, form, "expand = exact bytes");
  assert.ok(block.text.includes("=1000&"), "varied values verbatim");
  assert.ok(block.text.includes("sess_0"), "varied values verbatim");
  assert.equal(req.messages[0].content[0].text, form,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).formFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("form safeguards: few/distinct/fenced/$f/prose/JSON verbatim (0p)", () => {
  const row = (i) => `user_id=${1000 + i}&session_id=sess_${i * 37}`
    + `&action=${["view", "click", "edit", "delete"][i % 4]}`
    + `&format=json&locale=en_US&timezone=America%2FChicago`
    + `&device=${["desktop", "mobile", "tablet"][i % 3]}`
    + `&referrer=dashboard&version=2.4.1&trace=${i * 7919}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `alpha${i}=value${i}&bravo${i}=other${i}&charlie${i}=third${i}`)
    .join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $f1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the format=json and locale=en_US note ${i} here`).join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ user_id: 1000 + i, format: "json", locale: "en_US" })));
  for (const text of [few, distinct, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).formFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).formFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { formMinSavedTokens: 999999 }).formFactored || 0, 0,
    "opt-out floor");
});

test("sql factoring: INSERT prefix/literals -> legend, expand exact (0q)", () => {
  // Measured 2026-12-23: 60 SQL INSERT lines = 2,470 tok resent
  // verbatim every turn; steps 0a-0p saved 0 (varied ids/emails
  // defeat template 0g, fragments defeat dict 0f, not JSON/CSV/
  // markup/form). The INSERT INTO ...(cols) VALUES ( prefix and
  // categorical quoted literals repeat per line.
  const sql = Array.from({ length: 60 }, (_, i) =>
    `INSERT INTO user_accounts (user_id, display_name, email_address, `
    + `account_status, subscription_tier) VALUES (${1000 + i}, `
    + `'user_${i}', 'user${i}@example.com', 'active', 'pro');`)
    .join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: sql }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.sqlFactored >= 120,
    `sql occurrences ${out.sqlFactored}`);
  assert.ok(out.savedTokens > 1000,
    `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 sql factored:"),
    "header names sql legend");
  const nl = block.text.indexOf("\n");
  const legend = {};
  for (const m of block.text.slice(0, nl)
    .matchAll(/(\$s\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  assert.ok(Object.keys(legend).length >= 3, "legend entries");
  const expanded = block.text.slice(nl + 1)
    .replace(/(\$s\d+) ?/g, (m, ref) => legend[ref] ?? m);
  assert.equal(expanded, sql, "expand = exact bytes");
  assert.ok(block.text.includes("1000,"), "varied values verbatim");
  assert.ok(block.text.includes("'user_0'"), "varied values verbatim");
  assert.equal(req.messages[0].content[0].text, sql,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).sqlFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("sql safeguards: few/distinct/fenced/$s/prose/JSON verbatim (0q)", () => {
  const row = (i) =>
    `INSERT INTO user_accounts (user_id, display_name, email_address, `
    + `account_status, subscription_tier) VALUES (${1000 + i}, `
    + `'user_${i}', 'user${i}@example.com', 'active', 'pro');`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `INSERT INTO table_${i} (col_${i}) VALUES (${i});`).join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const fenced = "```sql\n" + good + "\n```";
  const collision = good + "\n-- note $s1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the insert into user_accounts note ${i} here`).join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ user_id: 1000 + i, account_status: "active" })));
  for (const text of [few, distinct, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).sqlFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).sqlFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { sqlMinSavedTokens: 999999 }).sqlFactored || 0, 0,
    "opt-out floor");
});

test("py-repr factoring: dict keys/literals -> legend, expand exact (0r)", () => {
  // Measured 2026-12-23: 40 Python dict-repr lines (print/log of
  // records) = 1,443 tok resent verbatim every turn; steps 0a-0q
  // saved 0 (varied ids/emails defeat template 0g, fragments defeat
  // dict 0f, single quotes are not JSON/CSV/markup/form/SQL). The
  // 'key': tokens and categorical literals ('active', False, None)
  // repeat per line even when row values vary.
  const py = Array.from({ length: 40 }, (_, i) =>
    `{'id': ${1000 + i}, 'name': 'user_${i}', `
    + `'email': 'user${i}@example.com', `
    + `'status': '${i % 3 ? "active" : "pending"}', `
    + `'plan': '${i % 2 ? "pro" : "free"}', `
    + `'score': ${(i * 7) % 100}.5, 'admin': False, 'notes': None}`)
    .join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: py }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.pyReprFactored >= 200,
    `py-repr occurrences ${out.pyReprFactored}`);
  assert.ok(out.savedTokens > 300,
    `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 py-repr factored:"),
    "header names py-repr legend");
  const nl = block.text.indexOf("\n");
  const legend = {};
  for (const m of block.text.slice(0, nl)
    .matchAll(/(\$p\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  assert.ok(Object.keys(legend).length >= 8, "legend entries");
  const expanded = block.text.slice(nl + 1)
    .replace(/\$p\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, py, "expand = exact bytes");
  assert.ok(block.text.includes("1000,"), "varied values verbatim");
  assert.ok(block.text.includes("'user_0'"), "varied values verbatim");
  assert.equal(req.messages[0].content[0].text, py,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).pyReprFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("py-repr safeguards: few/distinct/fenced/$p/prose/JSON verbatim (0r)", () => {
  const row = (i) => `{'id': ${1000 + i}, 'name': 'user_${i}', `
    + `'status': 'active', 'plan': 'pro', 'admin': False, `
    + `'notes': None, 'score': ${i}.5, 'email': 'u${i}@x.io'}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `{'alpha${i}': ${i}, 'bravo${i}': 'v${i}', 'charlie${i}': True}`)
    .join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const fenced = "```python\n" + good + "\n```";
  const collision = good + "\nnote $p1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the status is 'active' and plan is 'pro' note ${i} here`)
    .join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ id: 1000 + i, status: "active", plan: "pro" })));
  // Hostile: key-shaped text inside a string value must not factor
  // (scanner consumes whole string literals), and a value holding
  // an escaped quote stays byte-exact under expansion.
  const hostile = Array.from({ length: 30 }, (_, i) =>
    `{'id': ${1000 + i}, 'status': 'active', 'plan': 'pro', `
    + `'notes': "it's 'status': fake ${i}", 'admin': False}`)
    .join("\n");
  for (const text of [few, distinct, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).pyReprFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).pyReprFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { pyReprMinSavedTokens: 999999 }).pyReprFactored || 0, 0,
    "opt-out floor");
  const hReq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: hostile }] }] };
  const hOut = sliceRequestToolResults(hReq, {});
  if (hOut.pyReprFactored) {
    const block = hOut.req.messages[0].content[0];
    const nl = block.text.indexOf("\n");
    const legend = {};
    for (const m of block.text.slice(0, nl)
      .matchAll(/(\$p\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    const expanded = block.text.slice(nl + 1)
      .replace(/\$p\d+/g, (ref) => legend[ref] ?? ref);
    assert.equal(expanded, hostile, "hostile expand = exact bytes");
    assert.ok(block.text.includes(`"it's 'status': fake 0"`),
      "string contents untouched");
  }
});

test("cargo factoring: verb lead + registry path -> legend, expand exact (0s)", () => {
  // Measured 2026-12-23: 40 cargo Compiling lines = 1,253 tok resent
  // verbatim every turn; steps 0a-0r saved 0 (varied crate
  // names/versions defeat template 0g, the registry path is an infix
  // fragment so dict 0f maximal tokens differ per crate, indent-led
  // lines are excluded from line-prefix 0e). The right-aligned verb
  // lead and the parenthesized registry path prefix repeat per line
  // even when crate names vary.
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export"];
  const cargo = Array.from({ length: 40 }, (_, i) => {
    const name = `${words[i % 10]}-${words[(i + 8) % 10]}`;
    const ver = `0.${i % 9}.${i % 17}`;
    return `   Compiling ${name} v${ver} `
      + `(/home/yaeger/.cargo/registry/src/`
      + `index.crates.io-6f17d22bba15001f/${name}-${ver})`;
  }).join("\n")
    + "\n    Finished `release` profile [optimized] target(s) in 42.17s";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: cargo }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.cargoFactored >= 80,
    `cargo occurrences ${out.cargoFactored}`);
  assert.ok(out.savedTokens > 600,
    `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 cargo factored:"),
    "header names cargo legend");
  const nl = block.text.indexOf("\n");
  const legend = {};
  for (const m of block.text.slice(0, nl)
    .matchAll(/(\$b\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  assert.ok(Object.keys(legend).length >= 2, "legend entries");
  const expanded = block.text.slice(nl + 1)
    .replace(/\$b\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, cargo, "expand = exact bytes");
  assert.ok(block.text.includes("auth-upload v0.0.0"),
    "varied crate names verbatim");
  assert.ok(block.text.includes("Finished `release` profile"),
    "non-cargo lines verbatim");
  assert.equal(req.messages[0].content[0].text, cargo,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).cargoFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("cargo safeguards: few/distinct/fenced/$b/prose/JSON verbatim (0s)", () => {
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export"];
  const name = (i) => `${words[i % 10]}-${words[(i + 3) % 10]}-${i}`;
  const row = (i) => `   Compiling ${name(i)} v1.0.${i} `
    + `(/home/yaeger/.cargo/registry/src/`
    + `index.crates.io-6f17d22bba15001f/${name(i)}-1.0.${i})`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const verbs = ["Compiling", "Checking", "Documenting",
    "Downloading", "Downloaded", "Fresh"];
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `${" ".repeat(i % 5)}${verbs[i % 6]} ${name(i)} v1.0.${i} `
    + `(/srv/build-${i}/registry-${i}/${name(i)}-1.0.${i})`).join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $b1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `compiling module-${i} took ${i} seconds on the build host`)
    .join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ crate: `crate-${i}`, version: `1.0.${i}`, status: "compiled" })));
  for (const text of [few, distinct, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).cargoFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).cargoFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { cargoMinSavedTokens: 999999 }).cargoFactored || 0, 0,
    "opt-out floor");
  // Mixed verbs + Windows registry paths expand byte-exact.
  const mixed = Array.from({ length: 30 }, (_, i) => {
    const verb = ["   Compiling", "    Checking", "  Downloaded"][i % 3];
    return `${verb} ${name(i)} v2.1.${i} `
      + `(C:\\Users\\yaeger\\.cargo\\registry\\src\\`
      + `index.crates.io-6f17d22bba15001f\\${name(i)}-2.1.${i})`;
  }).join("\n");
  const mReq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: mixed }] }] };
  const mOut = sliceRequestToolResults(mReq, {});
  assert.ok(mOut.cargoFactored > 0, "windows/mixed fixture factors");
  const block = mOut.req.messages[0].content[0];
  // Dict step 0f may factor the registry hash token first on
  // backslash paths; expand every pillar2 legend header on top.
  const lines = block.text.split("\n");
  const legend = {};
  let bodyAt = 0;
  while (lines[bodyAt]?.startsWith("[pillar2 ")) {
    for (const m of lines[bodyAt]
      .matchAll(/(\$b?\d+)=("(?:[^"\\]|\\.)*"|\S+?)(?=[ \]])/g))
      legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    bodyAt++;
  }
  assert.ok(bodyAt >= 1, "legend header(s) present");
  let expanded = lines.slice(bodyAt).join("\n");
  for (let pass = 0; pass < 4; pass++) // $b expansion may reveal $n
    expanded = expanded
      .replace(/\$b?\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, mixed, "windows expand = exact bytes");
});

test("pytest factoring: nodeid head + status -> legend, expand exact (0t)", () => {
  // Measured 2026-12-23: realistic pytest -v 60 items = 1,522 tok
  // resent verbatim every turn; steps 0a-0s saved 0 (varied test
  // names/percentages defeat template 0g, nodeid head is an infix
  // fragment for dict 0f). File+class head and " PASSED [" repeat
  // per line even when test names vary. FAILED/ERROR lines are
  // protected and must stay verbatim.
  const head = "============================= test session starts "
    + "==============================\n"
    + "platform linux -- Python 3.12.4, pytest-8.3.2, pluggy-1.5.0"
    + " -- /home/yaeger/venv/bin/python\n"
    + "rootdir: /home/yaeger/projects/service\ncollected 61 items\n\n";
  const rows = Array.from({ length: 60 }, (_, i) =>
    `tests/integration/test_service_${i % 8}.py::TestServiceHandler`
    + `::test_handles_request_${i} PASSED `
    + `[ ${String(Math.round((i + 1) / 61 * 100)).padStart(3)}%]`);
  rows.splice(30, 0,
    "tests/integration/test_service_3.py::TestServiceHandler"
    + "::test_broken_case FAILED [ 50%]");
  const pytest = head + rows.join("\n")
    + "\n\n=========================== 1 failed, 60 passed "
    + "in 4.21s ===========================";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: pytest }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.pytestFactored >= 100,
    `pytest occurrences ${out.pytestFactored}`);
  assert.ok(out.savedTokens > 400,
    `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 pytest factored:"),
    "header names pytest legend");
  const nl = block.text.indexOf("\n");
  const legend = {};
  for (const m of block.text.slice(0, nl)
    .matchAll(/(\$t\d+)=("(?:[^"\\]|\\.)*")/g))
    legend[m[1]] = JSON.parse(m[2]);
  assert.ok(Object.keys(legend).length >= 2, "legend entries");
  const expanded = block.text.slice(nl + 1)
    .replace(/\$t\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, pytest, "expand = exact bytes");
  assert.ok(block.text.includes("test_handles_request_7"),
    "varied test names verbatim");
  assert.ok(block.text.includes("::test_broken_case FAILED [ 50%]"),
    "protected FAILED line verbatim");
  assert.equal(req.messages[0].content[0].text, pytest,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).pytestFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("pytest safeguards: few/distinct/fenced/$t/prose/JSON verbatim (0t)", () => {
  const row = (i) => `tests/integration/test_service_${i % 8}.py`
    + `::TestServiceHandler::test_case_${i} PASSED [ 50%]`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const distinct = Array.from({ length: 30 }, (_, i) =>
    `pkg${i}/mod${i}/test_${i}.py::Cls${i}::test_${i} PASSED [ 50%]`)
    .join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $t1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the service test ${i} passed with flying colors today`).join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ test: `test_${i}`, status: "PASSED" })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).pytestFactored || 0, 0,
      text.slice(0, 50));
  }
  // Distinct heads: only the shared status suffix may factor, and
  // expansion must still be byte-exact.
  const dReq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: distinct }] }] };
  const dOut = sliceRequestToolResults(dReq, {});
  if (dOut.pytestFactored) {
    const block = dOut.req.messages[0].content[0];
    const nl = block.text.indexOf("\n");
    const legend = {};
    for (const m of block.text.slice(0, nl)
      .matchAll(/(\$t\d+)=("(?:[^"\\]|\\.)*")/g))
      legend[m[1]] = JSON.parse(m[2]);
    assert.equal(block.text.slice(nl + 1)
      .replace(/\$t\d+/g, (ref) => legend[ref] ?? ref),
      distinct, "distinct expand = exact bytes");
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).pytestFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { pytestMinSavedTokens: 999999 }).pytestFactored || 0, 0,
    "opt-out floor");
  // Parametrized ids + SKIPPED/XFAIL statuses expand byte-exact.
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export"];
  const mixed = Array.from({ length: 30 }, (_, i) => {
    const status = ["PASSED", "SKIPPED", "XFAIL"][i % 3];
    return `tests/unit/test_widget_${i % 5}.py::TestWidget`
      + `::test_render_${words[i % 10]}_${words[(i + 3) % 10]}`
      + `[case-${i}] ${status} `
      + `[ ${String(i * 3 % 100).padStart(3)}%]`;
  }).join("\n");
  const mReq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: mixed }] }] };
  const mOut = sliceRequestToolResults(mReq, {});
  assert.ok(mOut.pytestFactored > 0, "mixed fixture factors");
  const block = mOut.req.messages[0].content[0];
  const lines = block.text.split("\n");
  const legend = {};
  let bodyAt = 0;
  while (lines[bodyAt]?.startsWith("[pillar2 ")) {
    for (const m of lines[bodyAt]
      .matchAll(/(\$t?\d+)=("(?:[^"\\]|\\.)*"|\S+?)(?=[ \]])/g))
      legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    bodyAt++;
  }
  assert.ok(bodyAt >= 1, "legend header(s) present");
  let expanded = lines.slice(bodyAt).join("\n");
  for (let pass = 0; pass < 4; pass++)
    expanded = expanded
      .replace(/\$t?\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, mixed, "mixed expand = exact bytes");
});

test("docker-ps factoring: registry/command/status/ports -> legend (0u)", () => {
  // Measured 2026-12-23: docker ps 30 rows = 1,141 tok resent
  // verbatim every turn; steps 0a-0t saved 0 (varied ids/images/
  // ports/names defeat template 0g, registry prefix and quoted
  // command are infix fragments for dict 0f). Jest 40 = 506/0,
  // ls -la 618/0 and tsc 843/0 are protected-verbatim. Exited
  // rows are failure state and must stay verbatim.
  const pad = (s, n) => s.padEnd(n);
  const head = pad("CONTAINER ID", 15) + pad("IMAGE", 45)
    + pad("COMMAND", 25) + pad("CREATED", 15) + pad("STATUS", 15)
    + pad("PORTS", 25) + "NAMES";
  const row = (i) => pad(`a1b2c3d4e5${String(i).padStart(2, "0")}`, 15)
    + pad(`registry.example.com/team/service-${i % 6}:v1.2.${i}`, 45)
    + pad('"/docker-entrypoint.…"', 25)
    + pad(`${i % 9 + 2} hours ago`, 15)
    + pad(`Up ${i % 9 + 2} hours`, 15)
    + pad(`0.0.0.0:${8000 + i}->80/tcp`, 25) + `service-${i}`;
  const rows = Array.from({ length: 30 }, (_, i) => row(i));
  const exited = pad("f0e1d2c3b4a5", 15)
    + pad("registry.example.com/team/service-1:v1.2.3", 45)
    + pad('"/docker-entrypoint.…"', 25) + pad("3 days ago", 15)
    + pad("Exited (1) 2 days ago", 28) + "service-dead";
  rows.splice(15, 0, exited);
  const docker = head + "\n" + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: docker }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.dockerFactored >= 90,
    `docker occurrences ${out.dockerFactored}`);
  assert.ok(out.savedTokens > 200, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 docker factored:"),
    "header names docker legend");
  const lines = block.text.split("\n");
  const legend = {};
  let bodyAt = 0;
  while (lines[bodyAt]?.startsWith("[pillar2 ")) {
    for (const m of lines[bodyAt]
      .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
      legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    bodyAt++;
  }
  assert.ok(Object.keys(legend).length >= 3, "legend entries");
  let expanded = lines.slice(bodyAt).join("\n");
  for (let pass = 0; pass < 4; pass++)
    expanded = expanded
      .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, docker, "expand = exact bytes");
  assert.ok(block.text.includes(exited), "Exited row verbatim");
  assert.ok(block.text.includes(head), "header row verbatim");
  assert.ok(block.text.includes("service-7"), "varied names verbatim");
  assert.equal(req.messages[0].content[0].text, docker,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).dockerFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("docker safeguards: few/fenced/$d/prose/JSON/exited-only verbatim (0u)", () => {
  const pad = (s, n) => s.padEnd(n);
  const row = (i, status = `Up ${i % 9 + 2} hours`) =>
    pad(`a1b2c3d4e5${String(i).padStart(2, "0")}`, 15)
    + pad(`registry.example.com/team/service-${i % 6}:v1.2.${i}`, 45)
    + pad('"/docker-entrypoint.…"', 25)
    + pad(`${i % 9 + 2} hours ago`, 15) + pad(status, 15)
    + pad(`0.0.0.0:${8000 + i}->80/tcp`, 25) + `service-${i}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 30 }, (_, i) => row(i)).join("\n");
  const exitedOnly = Array.from({ length: 30 },
    (_, i) => row(i, "Exited (1) 2 days")).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $d1 already here";
  const prose = Array.from({ length: 30 }, (_, i) =>
    `the container service ${i} is up and running fine`).join("\n");
  const json = JSON.stringify(Array.from({ length: 30 }, (_, i) =>
    ({ id: `a1b2c3d4e5${i}`, status: "Up 2 hours" })));
  for (const text of [few, exitedOnly, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).dockerFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).dockerFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { dockerMinSavedTokens: 999999 }).dockerFactored || 0, 0,
    "opt-out floor");
  // Varied registries/commands/ports/statuses expand byte-exact
  // (uniform rows are template 0g's win; docker yields there).
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export"];
  const mixed = Array.from({ length: 30 }, (_, i) => {
    const img = i % 3 ? `ghcr.io/example/${words[i % 10]}-worker:v2.${i}`
      : `ghcr.io/example/${words[i % 10]}:latest`;
    const cmd = ['"/bin/sh -c run.sh"', '"nginx -g daemon…"',
      '"/entrypoint.sh serve"'][i % 3];
    const created = i % 4 ? `${i % 9 + 2} hours ago`
      : `${i % 5 + 2} days ago`;
    const status = i % 5 ? `Up ${i % 9 + 2} hours`
      : `Up ${i % 9 + 2} hours (healthy)`;
    const ports = i % 4 ? `${9000 + i * 7}/tcp`
      : `0.0.0.0:${9000 + i}->9000/tcp`;
    return pad(`b1c2d3e4f5${String(i).padStart(2, "0")}`, 15)
      + pad(img, 42) + pad(cmd, 26) + pad(created, 15)
      + pad(status, 24) + pad(ports, 24) + `${words[i % 10]}-${i}`;
  }).join("\n");
  const mReq = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: mixed }] }] };
  const mOut = sliceRequestToolResults(mReq, {});
  assert.ok(mOut.dockerFactored > 0, "mixed fixture factors");
  const block = mOut.req.messages[0].content[0];
  const lines = block.text.split("\n");
  const legend = {};
  let bodyAt = 0;
  while (lines[bodyAt]?.startsWith("[pillar2 ")) {
    for (const m of lines[bodyAt]
      .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
      legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    bodyAt++;
  }
  assert.ok(bodyAt >= 1, "legend header(s) present");
  let expanded = lines.slice(bodyAt).join("\n");
  for (let pass = 0; pass < 4; pass++)
    expanded = expanded
      .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
  assert.equal(expanded, mixed, "mixed expand = exact bytes");
});

test("systemd unit factoring: type/load/active/sub -> legend (0v)", () => {
  // Measured 2026-12-23: systemctl list-units 40 rows + 1 failed
  // = 1,115 tok; steps 0a-0u saved only 283 (ws-collapse), the
  // ".service loaded active running " infix repeats per row.
  // journal60 1,445/0 and git-log50 740/0 probed larger/smaller
  // but journal spans end digit-adjacent (ref ambiguity) and
  // git subjects vary; systemd is the clean honest win.
  // Failed/inactive rows are failure state: verbatim.
  const pad = (s, n) => s.padEnd(n);
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export", "gateway",
    "worker", "api", "web", "db", "redis", "metrics", "audit",
    "cron", "proxy"];
  const head = pad("UNIT", 42) + pad("LOAD", 9) + pad("ACTIVE", 10)
    + pad("SUB", 10) + "DESCRIPTION";
  const row = (i) => {
    const type = ["service", "service", "service", "timer",
      "socket", "mount"][i % 6];
    const sub = type === "service" ? "running"
      : type === "timer" ? "waiting"
      : type === "socket" ? "listening" : "mounted";
    return pad(`${words[i % 20]}-${i}.${type}`, 42) + pad("loaded", 9)
      + pad("active", 10) + pad(sub, 10)
      + `${words[i % 20]} daemon for ${words[(i + 7) % 20]} workloads ${i}`;
  };
  const rows = Array.from({ length: 40 }, (_, i) => row(i));
  const failed = pad("broken-thing.service", 42) + pad("loaded", 9)
    + pad("failed", 10) + pad("failed", 10) + "Broken thing daemon";
  const units = head + "\n" + rows.join("\n") + "\n" + failed;
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: units }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.systemdFactored >= 35,
    `systemd occurrences ${out.systemdFactored}`);
  assert.ok(out.savedTokens > 400, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 systemd factored:"),
    "header names systemd legend");
  const lines = block.text.split("\n");
  const legend = {};
  let bodyAt = 0;
  while (lines[bodyAt]?.startsWith("[pillar2 ")) {
    for (const m of lines[bodyAt]
      .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
      legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    bodyAt++;
  }
  assert.ok(Object.keys(legend).length >= 3, "legend entries");
  let expanded = lines.slice(bodyAt).join("\n");
  for (let pass = 0; pass < 4; pass++)
    expanded = expanded
      .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
  // ws-collapse (earlier step) already single-spaced alignment;
  // systemd factoring expands byte-exact to that post-ws text.
  // Failed row is protected, so ws-collapse leaves it padded.
  const collapsed = [head, ...rows]
    .map((l) => l.replace(/ {2,}/g, " ")).join("\n") + "\n" + failed;
  assert.equal(expanded, collapsed, "expand = post-ws exact bytes");
  assert.ok(expanded.includes(failed), "failed row byte-verbatim");
  assert.equal(req.messages[0].content[0].text, units,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).systemdFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw padded table factors and
  // expands byte-exact to the original, failed row included.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.systemdFactored >= 35, "raw padded rows factor");
  const rLines = raw.req.messages[0].content[0].text.split("\n");
  const rLegend = {};
  let rBody = 0;
  while (rLines[rBody]?.startsWith("[pillar2 ")) {
    for (const m of rLines[rBody]
      .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
      rLegend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
    rBody++;
  }
  let rExpanded = rLines.slice(rBody).join("\n");
  for (let pass = 0; pass < 4; pass++)
    rExpanded = rExpanded
      .replace(/\$[a-z]?\d+/g, (ref) => rLegend[ref] ?? ref);
  assert.equal(rExpanded, units, "raw expand = exact bytes");
});

test("systemd safeguards: few/fenced/$u/prose/JSON/failed-only verbatim (0v)", () => {
  const pad = (s, n) => s.padEnd(n);
  const names = ["auth", "billing", "cache", "queue", "search",
    "profile", "notify", "upload", "export", "gateway"];
  const row = (i, active = "active", sub = "running") =>
    pad(`${names[i % 10]}-${i}.service`, 42) + pad("loaded", 9)
    + pad(active, 10) + pad(sub, 10)
    + `${names[i % 10]} daemon for ${names[(i + 3) % 10]} workloads ${i}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const failedOnly = Array.from({ length: 40 },
    (_, i) => row(i, "failed", "failed")).join("\n");
  const inactiveOnly = Array.from({ length: 40 },
    (_, i) => row(i, "inactive", "dead")).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $u1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the service number ${i} is active and running fine`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ unit: `svc-${i}.service`, active: "active", sub: "running" })));
  for (const text of [few, failedOnly, inactiveOnly, fenced,
      collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).systemdFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).systemdFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { systemdMinSavedTokens: 999999 }).systemdFactored || 0, 0,
    "opt-out floor");
});

test("ls factoring: perms/links/owner/group + date -> legend (0w)", () => {
  // Measured 2026-12-23: ls -la 40 rows = 660 tok resent verbatim
  // every turn; steps 0a-0v saved 0 (varied sizes/dates/names
  // defeat template 0g, perms/owner infix is line-initial but
  // not a shared prefix once perms vary, date is an infix).
  // go-test40 555/0 and kubectl40 499/0 probed; ls is the most
  // common agent listing and the clean honest win.
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export", "gateway",
    "worker", "api", "web", "db", "redis", "metrics", "audit",
    "cron", "proxy"];
  const row = (i) => {
    const kind = i % 10 === 9 ? "drwxr-xr-x 2"
      : i % 10 === 8 ? "-rwxr-xr-x 1"
      : i % 10 === 7 ? "lrwxr-xr-x 1" : "-rw-r--r-- 1";
    const size = String(1200 + i * 137).padStart(7);
    const when = i % 8 === 7 ? "Nov 30  2025"
      : `Dec 23 14:${String(i % 60).padStart(2, "0")}`;
    const name = `${words[i % 20]}-${i}-handler.mjs`
      + (i % 10 === 7 ? ` -> ../shared/${words[i % 20]}.mjs` : "");
    return `${kind} yaeger staff ${size} ${when} ${name}`;
  };
  const rows = Array.from({ length: 40 }, (_, i) => row(i));
  rows[3] = rows[3].replace(/\S+$/, "error-handler.mjs");
  const listing = "total 184\n" + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.lsFactored >= 35, `ls occurrences ${out.lsFactored}`);
  assert.ok(out.savedTokens > 150, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 ls factored:"),
    "header names ls legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 3, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space size alignment;
  // ls factoring expands byte-exact to that post-ws text.
  const collapsed = listing.split("\n")
    .map((l) => l.replace(/ {2,}/g, " ")).join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes("error-handler.mjs"),
    "error-named file verbatim (lossless, diff-prefix exempt)");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).lsFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw aligned listing factors and
  // expands byte-exact to the original.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.lsFactored >= 35, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("ls safeguards: few/fenced/$l/prose/JSON verbatim (0w)", () => {
  const row = (i) => `-rw-r--r-- 1 yaeger staff ${1200 + i * 137} `
    + `Dec 23 14:${String(i % 60).padStart(2, "0")} module-${i}.mjs`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $l1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the file number ${i} is readable and writable today`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ name: `module-${i}.mjs`, mode: "-rw-r--r--", owner: "yaeger" })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).lsFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).lsFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { lsMinSavedTokens: 999999 }).lsFactored || 0, 0,
    "opt-out floor");
});

test("ps factoring: user + tty/stat/start + cmd head -> legend (0x)", () => {
  // Measured 2026-12-23: ps aux 40 rows = 1,342 tok resent
  // verbatim every turn; steps 0a-0w saved 0 on the homogeneous
  // fixture (128 ws-collapse only on varied commands; git-log
  // 588/0, jest 531/0, npm-outdated 654/0 probed). Varied
  // pid/cpu/vsz/rss/time defeat template 0g; user, tty/stat/
  // start and the command head repeat as infixes.
  const words = ["auth", "billing", "session", "cache", "queue",
    "search", "profile", "notify", "upload", "export", "gateway",
    "worker", "api", "web", "db", "redis", "metrics", "audit",
    "cron", "proxy"];
  const users = ["yaeger", "root", "www-data", "postgres", "redis"];
  const cmd = (i) => [
    `/usr/bin/node /home/yaeger/services/${words[i % 20]}/server.mjs --port ${3000 + i}`,
    `/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/data-${i % 4}`,
    `nginx: worker process ${i % 8}`,
    `/usr/bin/python3 /opt/${words[i % 20]}/agent.py --config /etc/${words[i % 20]}.yaml`,
    `sshd: yaeger@pts/${i % 6}`,
  ][i % 5];
  const rows = Array.from({ length: 40 }, (_, i) =>
    `${users[i % 5].padEnd(10)} ${String(1000 + i * 37).padStart(6)} `
    + `${(i % 7) * 0.3 + 0.1}  ${(i % 9) * 0.2 + 0.4} `
    + `${200000 + i * 9137} ${18000 + i * 731} `
    + `${(i % 4 ? "?" : "pts/0").padEnd(8)} `
    + `${["Ssl", "Sl", "S", "Rl"][i % 4].padEnd(5)} `
    + `${i % 3 ? "Dec23" : "Nov30"}   ${i % 9}:`
    + `${String(i % 60).padStart(2, "0")} ${cmd(i)}`);
  rows[2] = rows[2].replace(/nginx:.*$/,
    "/usr/bin/node error-handler.mjs --fatal");
  const listing = "USER       PID %CPU %MEM    VSZ   RSS TTY      "
    + "STAT START   TIME COMMAND\n" + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.psFactored >= 50, `ps occurrences ${out.psFactored}`);
  assert.ok(out.savedTokens > 220, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 ps factored:"),
    "header names ps legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment;
  // ps factoring expands byte-exact to that post-ws text.
  const collapsed = listing.split("\n")
    .map((l) => isProtectedLine(l) ? l : l.replace(/ {2,}/g, " "))
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[2]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).psFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw aligned listing factors and
  // expands byte-exact to the original.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.psFactored >= 50, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("ps safeguards: few/fenced/$x/prose/JSON verbatim (0x)", () => {
  // Varied user/cpu/stat/cmd-head so template 0g does not win
  // first (homogeneous rows are its territory, saved more).
  const row = (i) => `${["yaeger", "root", "www-data"][i % 3].padEnd(10)} `
    + `${1000 + i * 37} ${(i % 7) * 0.3 + 0.1}  ${(i % 9) * 0.2 + 0.4} `
    + `${200000 + i * 9137} ${18000 + i * 731} `
    + `${(i % 4 ? "?" : "pts/0").padEnd(8)} `
    + `${["Ssl", "Sl", "S"][i % 3].padEnd(5)} Dec23   `
    + `${i % 9}:${String(i % 60).padStart(2, "0")} `
    + `${["/usr/bin/node", "/usr/bin/python3"][i % 2]} `
    + `/home/yaeger/services/svc-${i}/server.mjs --port ${3000 + i}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $x1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the process number ${i} is running and healthy today`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ user: "yaeger", pid: 1000 + i, cmd: "/usr/bin/node" })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).psFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).psFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { psMinSavedTokens: 999999 }).psFactored || 0, 0,
    "opt-out floor");
});

test("top factoring: user+PR+NI + command -> legend (0y)", () => {
  // Measured 2026-12-23: top -b 40 rows = 756 tok resent
  // verbatim every turn; steps 0a-0x saved 0 (varied pid/virt/
  // res/cpu/mem/time defeat template 0g, user+PR+NI and the
  // command repeat as infixes; tsc-varied 933/0 and
  // eslint-varied 897/0 probed but protected error evidence,
  // ls-R 775/0, git-log 563/0, mount 493/0).
  const users = ["root", "yaeger", "www-data", "postgres"];
  const cmds = ["node", "postgres", "nginx", "redis-server",
    "dockerd", "systemd"];
  const rows = Array.from({ length: 40 }, (_, i) =>
    `${String(1000 + i * 137).padStart(5)} `
    + `${users[i % 4].padEnd(9)} ${i % 4 === 3 ? 0 : 20}   0 `
    + `${180000 + i * 7311} ${42000 + i * 1739}  ${6000 + i * 317} `
    + `${"SRD"[i % 3]}  ${(i * 7 % 97) / 10}   ${(i * 3 % 41) / 10}   `
    + `${i % 17}:${String(i * 11 % 60).padStart(2, "0")}.`
    + `${String(i * 7 % 100).padStart(2, "0")} ${cmds[i % 6]}`);
  rows[2] = rows[2].replace(/nginx$/, "error-handler");
  const listing = "  PID USER      PR  NI    VIRT    RES    SHR S  "
    + "%CPU  %MEM     TIME+ COMMAND\n" + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.topFactored >= 60, `top occurrences ${out.topFactored}`);
  assert.ok(out.savedTokens > 64, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 top factored:"),
    "header names top legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment;
  // top factoring expands byte-exact to that post-ws text.
  const collapsed = listing.split("\n")
    .map((l) => isProtectedLine(l) ? l : l.replace(/ {2,}/g, " "))
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[2]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).topFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw aligned listing factors and
  // expands byte-exact to the original.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.topFactored >= 60, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("top safeguards: few/fenced/$y/prose/JSON verbatim (0y)", () => {
  const row = (i) => `${String(1000 + i * 137).padStart(5)} `
    + `${["root", "yaeger", "www-data"][i % 3].padEnd(9)} 20   0 `
    + `${180000 + i * 7311} ${42000 + i * 1739}  ${6000 + i * 317} `
    + `S  ${(i * 7 % 97) / 10}   ${(i * 3 % 41) / 10}   `
    + `${i % 17}:${String(i * 11 % 60).padStart(2, "0")}.`
    + `${String(i * 7 % 100).padStart(2, "0")} `
    + `${["node", "postgres", "nginx"][i % 3]}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $y1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the process number ${i} is running and healthy today`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ user: "yaeger", pid: 1000 + i, cmd: "node" })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).topFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).topFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { topMinSavedTokens: 999999 }).topFactored || 0, 0,
    "opt-out floor");
});

test("netstat factoring: proto/queues+hosts+state+/program -> legend (0z)", () => {
  // Measured 2026-12-23: netstat -anp 40 varied rows = 979 tok
  // resent every turn; steps 0a-0y saved 118 (ws-collapse only;
  // proto/queues, local IP, foreign addr, state and /program
  // repeat as infixes; mount 698/0, aws-table 850/0 generic,
  // git-log-oneline 468/0, go-test 555/0 protected PASS).
  const states = ["ESTABLISHED", "TIME_WAIT", "LISTEN", "CLOSE_WAIT",
    "ESTABLISHED", "ESTABLISHED"];
  const progs = ["node", "nginx", "postgres", "redis-server",
    "sshd", "dockerd"];
  const rows = Array.from({ length: 40 }, (_, i) => {
    const st = states[i % 6], listen = st === "LISTEN";
    const proto = i % 7 === 6 ? "udp" : "tcp";
    const local = listen ? `0.0.0.0:${8000 + i * 3}`
      : `192.168.1.10:${40000 + i * 137}`;
    const foreign = listen ? "0.0.0.0:*"
      : `${["93.184.216.34", "140.82.112.3", "151.101.1.69",
        "172.217.14.206"][i % 4]}:${i % 3 ? 443 : 80}`;
    return `${proto}        ${i % 5 ? 0 : 128}      0 `
      + `${local.padEnd(23)} ${foreign.padEnd(23)} `
      + `${st.padEnd(12)} ${1000 + i * 137}/${progs[i % 6]}`;
  });
  rows[1] = rows[1].replace(/\/nginx$/, "/error-handler");
  const listing = "Active Internet connections "
    + "(servers and established)\n"
    + "Proto Recv-Q Send-Q Local Address           "
    + "Foreign Address         State       PID/Program name\n"
    + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.netstatFactored >= 60,
    `netstat occurrences ${out.netstatFactored}`);
  assert.ok(out.savedTokens > 64, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 netstat factored:"),
    "header names netstat legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment;
  // netstat factoring expands byte-exact to that post-ws text.
  // ESTABLISHED rows are protected only via the errno pattern,
  // so ws-collapse keeps them aligned; the error row too.
  const collapsed = listing.split("\n")
    .map((l) => isProtectedLine(l) ? l : l.replace(/ {2,}/g, " "))
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[1]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).netstatFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw aligned listing factors and
  // expands byte-exact to the original.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.netstatFactored >= 60, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("netstat safeguards: few/fenced/$z/prose/JSON verbatim (0z)", () => {
  const row = (i) => `tcp        0      0 `
    + `192.168.1.10:${40000 + i * 137}      `
    + `93.184.216.34:443        ESTABLISHED `
    + `${1000 + i * 137}/${["node", "nginx", "sshd"][i % 3]}`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $z1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the connection number ${i} is established and healthy`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ proto: "tcp", state: "ESTABLISHED", pid: 1000 + i })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).netstatFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).netstatFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { netstatMinSavedTokens: 999999 }).netstatFactored || 0, 0,
    "opt-out floor");
});

test("lsof factoring: command/user/type+tcp-host+foreign -> legend (0aa)", () => {
  // Measured 2026-12-23: lsof -i 40 varied rows = 1,190 tok
  // resent verbatim every turn; steps 0a-0z saved 0
  // (ESTABLISHED rows protected via the errno pattern, so
  // ws-collapse skips them; command/user/type, the
  // size-off/TCP/local-host span and the foreign/state tail
  // repeat as infixes; apt-list 875/0, git-branch-avv 641/0,
  // gradle-deps 620/0, git-diff-stat 544/0 probed).
  const cmds = ["node", "nginx", "postgres", "redis-server",
    "sshd", "dockerd"];
  const users = ["yaeger", "root", "www-data", "postgres"];
  const rows = Array.from({ length: 40 }, (_, i) => {
    const listen = i % 6 === 5;
    const name = listen
      ? `TCP *:${8000 + i * 3} (LISTEN)`
      : `TCP 192.168.1.10:${40000 + i * 137}`
        + `->${["93.184.216.34", "140.82.112.3", "151.101.1.69",
          "172.217.14.206"][i % 4]}:${i % 3 ? 443 : 80} `
        + `(${i % 5 === 4 ? "CLOSE_WAIT" : "ESTABLISHED"})`;
    return `${cmds[i % 6].padEnd(13)} `
      + `${String(1000 + i * 137).padStart(6)} `
      + `${users[i % 4].padEnd(9)} ${String(10 + i % 60).padStart(3)}u  `
      + `${i % 7 === 6 ? "IPv6" : "IPv4"} `
      + `${String(100000 + i * 7919).padStart(9)}      0t0  ${name}`;
  });
  rows[1] = rows[1].replace(/^nginx/, "error-handler");
  const listing = "COMMAND    PID     USER   FD   TYPE   DEVICE "
    + "SIZE/OFF NODE NAME\n" + rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.lsofFactored >= 60,
    `lsof occurrences ${out.lsofFactored}`);
  assert.ok(out.savedTokens > 64, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 lsof factored:"),
    "header names lsof legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment on
  // unprotected (LISTEN/CLOSE_WAIT) rows; lsof factoring
  // expands byte-exact to that post-ws text. ESTABLISHED rows
  // are protected only via the errno pattern, so ws-collapse
  // keeps them aligned; the error row too.
  const collapsed = listing.split("\n")
    .map((l) => isProtectedLine(l) ? l : l.replace(/ {2,}/g, " "))
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[1]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).lsofFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  // With ws-collapse floored off, raw aligned listing factors and
  // expands byte-exact to the original.
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.lsofFactored >= 60, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("lsof safeguards: few/fenced/$a/prose/JSON verbatim (0aa)", () => {
  const row = (i) => `${["node", "nginx", "sshd"][i % 3].padEnd(13)} `
    + `${String(1000 + i * 137).padStart(6)} yaeger     `
    + `${String(10 + i % 60).padStart(3)}u  IPv4 `
    + `${String(100000 + i * 7919).padStart(9)}      0t0  `
    + `TCP 192.168.1.10:${40000 + i * 137}`
    + `->93.184.216.34:443 (ESTABLISHED)`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $a1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the connection number ${i} is established and healthy`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ command: "node", pid: 1000 + i, state: "ESTABLISHED" })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).lsofFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).lsofFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { lsofMinSavedTokens: 999999 }).lsofFactored || 0, 0,
    "opt-out floor");
});

test("list-timers factoring: date+tz+unit stem/suffix -> legend (0ab)", () => {
  // Measured 2026-12-23: systemctl list-timers 40 varied rows
  // = 1,158 tok resent verbatim every turn; steps 0a-0aa
  // saved 0 (apt-list 688/0, gh-issue-list 684/0,
  // git-log-oneline 458/0 probed; dpkg-l saved ws-only).
  // NEXT/LAST date prefixes, the :SS TZ span and the unit
  // stem + .timer/.service suffixes repeat as infixes.
  const units = ["winkit-backup", "apt-daily", "apt-daily-upgrade",
    "logrotate", "certbot", "man-db", "dpkg-db-backup", "fstrim",
    "e2scrub_all", "motd-news", "update-notifier-download",
    "fwupd-refresh"];
  const rows = Array.from({ length: 40 }, (_, i) => {
    const unit = units[i % 12];
    const next = `${i % 3 ? "Wed 2026-12-23" : "Thu 2026-12-24"} `
      + `${String(i % 24).padStart(2, "0")}:`
      + `${String(i % 60).padStart(2, "0")}:00 CST`;
    const last = `${i % 4 ? "Wed 2026-12-23" : "Tue 2026-12-22"} `
      + `${String((i + 7) % 24).padStart(2, "0")}:`
      + `${String(i % 60).padStart(2, "0")}:00 CST`;
    return `${next.padEnd(28)} ${i % 12 + 1}h left `
      + `${last.padEnd(28)} ${i % 12 + 1}h ago `
      + `${unit}.timer ${unit}.service`;
  });
  rows[1] = rows[1].replace("apt-daily.timer", "error-watch.timer")
    .replace("apt-daily.service", "error-watch.service");
  const listing = "NEXT                        LEFT     LAST"
    + "                        PASSED UNIT"
    + "                          ACTIVATES\n"
    + rows.join("\n") + "\n\n40 timers listed.";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.timersFactored >= 100,
    `timers occurrences ${out.timersFactored}`);
  assert.ok(out.savedTokens > 150, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 timers factored:"),
    "header names timers legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment;
  // timers factoring expands byte-exact to that post-ws text.
  const collapsed = listing.split("\n")
    .map((l) => isProtectedLine(l) ? l : l.replace(/ {2,}/g, " "))
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[1]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).timersFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.timersFactored >= 100, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("list-timers safeguards: few/fenced/$r/prose/JSON verbatim (0ab)", () => {
  const row = (i) => `Wed 2026-12-23 ${String(i % 24).padStart(2, "0")}`
    + `:${String(i % 60).padStart(2, "0")}:00 CST  ${i % 12 + 1}h left `
    + `Wed 2026-12-23 ${String((i + 7) % 24).padStart(2, "0")}`
    + `:${String(i % 60).padStart(2, "0")}:00 CST  ${i % 12 + 1}h ago `
    + `${["apt-daily", "logrotate", "certbot"][i % 3]}.timer `
    + `${["apt-daily", "logrotate", "certbot"][i % 3]}.service`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $r1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the timer number ${i} fires on Wednesday and is healthy`).join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ unit: "apt-daily.timer", next: "2026-12-23", i })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).timersFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).timersFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { timersMinSavedTokens: 999999 }).timersFactored || 0, 0,
    "opt-out floor");
});

test("iptables factoring: target/prot/iface/cidr/tail -> legend (0ac)", () => {
  // Measured 2026-12-23: iptables -L -n -v 40 varied rows
  // = 1,310 tok resent verbatim every turn; steps 0a-0ab
  // saved 0 (tar-tvf 908/0, apt-list 870/0, npm-outdated
  // 586/0, ip-neigh 550/0 probed; ESTABLISHED rows are
  // protected via the errno pattern, so ws-collapse skips
  // them). Target+pad, prot+opt, in/out, source/destination
  // CIDR+pad and tail phrases repeat as infixes.
  const targets = ["ACCEPT", "DROP", "REJECT", "LOG", "DOCKER-USER"];
  const prots = ["tcp", "udp", "icmp", "all"];
  const ifaces = ["eth0", "eth1", "lo", "docker0", "*"];
  const srcs = ["0.0.0.0/0", "192.168.1.0/24", "172.17.0.0/16"];
  const tails = ["tcp dpt:22", "tcp dpt:443", "udp dpt:53",
    "state RELATED,ESTABLISHED", "state NEW,ESTABLISHED",
    "tcp dpt:8080 state NEW", "multiport dports 80,443",
    "icmp type 8", "ctstate ESTABLISHED", "udp dpt:123"];
  const rows = Array.from({ length: 40 }, (_, i) =>
    `${String(i * 137 % 9999).padStart(6)} `
    + `${String(i * 7919 % 999999).padStart(7)} `
    + `${targets[i % 5].padEnd(11)}${prots[i % 4].padEnd(5)}--  `
    + `${ifaces[i % 5].padEnd(8)}${"*".padEnd(8)}`
    + `${srcs[i % 3].padEnd(21)}${"0.0.0.0/0".padEnd(21)}`
    + `${tails[i % 10]}`);
  rows[1] = rows[1].replace("DROP", "error-drop".padEnd(11).trimEnd());
  const listing = "Chain INPUT (policy DROP 123 packets, 4567 bytes)\n"
    + " pkts bytes target     prot opt in     out     source"
    + "               destination\n"
    + rows.join("\n") + "\n\nChain FORWARD (policy DROP 0 packets, 0 bytes)";
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.iptablesFactored >= 100,
    `iptables occurrences ${out.iptablesFactored}`);
  assert.ok(out.savedTokens > 150, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 iptables factored:"),
    "header names iptables legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  // ws-collapse (earlier step) may single-space alignment on
  // unprotected rows; iptables factoring expands byte-exact
  // to that post-ws text.
  const collapsed = listing.split("\n")
    .map((l) => {
      if (isProtectedLine(l)) return l;
      const lead = /^[ \t]*/.exec(l)[0];
      return lead + l.slice(lead.length).replace(/ {2,}/g, " ");
    })
    .join("\n");
  assert.ok([listing, collapsed].includes(expand(block.text)),
    "expand = raw or post-ws exact bytes");
  assert.ok(block.text.includes(rows[1]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).iptablesFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
  const raw = sliceRequestToolResults(req,
    { wsCollapseMinSavedTokens: 999999 });
  assert.ok(raw.iptablesFactored >= 100, "raw aligned rows factor");
  assert.equal(expand(raw.req.messages[0].content[0].text), listing,
    "raw expand = exact bytes");
});

test("iptables safeguards: few/fenced/$i/prose/JSON verbatim (0ac)", () => {
  const row = (i) => `${String(i * 137).padStart(6)} `
    + `${String(i * 7919).padStart(7)} `
    + `${"ACCEPT".padEnd(11)}${"tcp".padEnd(5)}--  `
    + `${"eth0".padEnd(8)}${"*".padEnd(8)}`
    + `${"192.168.1.0/24".padEnd(21)}${"0.0.0.0/0".padEnd(21)}`
    + `tcp dpt:${[22, 80, 443][i % 3]} state NEW,ESTABLISHED`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 40 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $i1 already here";
  const prose = Array.from({ length: 40 }, (_, i) =>
    `the firewall rule number ${i} accepts tcp traffic and is healthy`)
    .join("\n");
  const json = JSON.stringify(Array.from({ length: 40 }, (_, i) =>
    ({ target: "ACCEPT", prot: "tcp", source: "0.0.0.0/0", i })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).iptablesFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).iptablesFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { iptablesMinSavedTokens: 999999 }).iptablesFactored || 0, 0,
    "opt-out floor");
});

test("tar factoring: mode/owner/date/dir -> legend (0ad)", () => {
  // Measured 2026-12-23: tar -tvf 50 varied rows = 1,031 tok
  // resent verbatim every turn; steps 0a-0ac saved 0 (largest
  // saved-0 probe: ss-tan 899/141, apt-list 832/627 already
  // factored, mount 680/0, env 641/0, md5sum 723/0). Mode,
  // owner/group, date and directory prefix repeat as infixes;
  // the diff-prefix protected rule (^[-+]) marks every
  // regular-file row, so ws-collapse skips them too.
  const modes = ["-rw-r--r--", "drwxr-xr-x", "-rwxr-xr-x", "-rw-------"];
  const owners = ["user/group", "root/root", "james/staff"];
  const dates = ["2026-12-20", "2026-12-19", "2026-11-30"];
  const dirs = ["project/src", "project/tests", "project/docs",
    "project/assets"];
  const exts = ["mjs", "md", "json", "css"];
  const rows = Array.from({ length: 50 }, (_, i) =>
    `${modes[i % 4]} ${owners[i % 3].padEnd(12)}`
    + `${String(1000 + i * 137).padStart(8)} `
    + `${dates[i % 3]} ${String(i % 24).padStart(2, "0")}:`
    + `${String(i % 60).padStart(2, "0")} `
    + `${dirs[i % 4]}/module${i % 8}/file-${i}.${exts[i % 4]}`);
  rows[1] = rows[1].replace(/file-1\.\w+$/, "error-handler-1.mjs");
  const listing = rows.join("\n");
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: listing }] }] };
  const out = sliceRequestToolResults(req, {});
  assert.ok(out.tarFactored >= 100,
    `tar occurrences ${out.tarFactored}`);
  assert.ok(out.savedTokens > 100, `saved ${out.savedTokens} tok/turn`);
  const block = out.req.messages[0].content[0];
  assert.ok(block.text.includes("[pillar2 tar factored:"),
    "header names tar legend");
  const expand = (text) => {
    const lines = text.split("\n");
    const legend = {};
    let bodyAt = 0;
    while (lines[bodyAt]?.startsWith("[pillar2 ")) {
      for (const m of lines[bodyAt]
        .matchAll(/(\$[a-z]?\d+)=("(?:[^"\\]|\\.)*?"|\S+?)(?=[ \]])/g))
        legend[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
      bodyAt++;
    }
    assert.ok(Object.keys(legend).length >= 5, "legend entries");
    let expanded = lines.slice(bodyAt).join("\n");
    for (let pass = 0; pass < 4; pass++)
      expanded = expanded
        .replace(/\$[a-z]?\d+/g, (ref) => legend[ref] ?? ref);
    return expanded;
  };
  assert.equal(expand(block.text), listing,
    "expand = exact bytes");
  assert.ok(block.text.includes(rows[1]),
    "protected error row verbatim");
  assert.equal(req.messages[0].content[0].text, listing,
    "caller not mutated");
  assert.equal(sliceRequestToolResults(out.req, {}).tarFactored || 0,
    0, "idempotent");
  assert.equal(sliceRequestToolResults(req, {}).req.messages[0]
    .content[0].text, block.text, "byte-stable");
});

test("tar safeguards: few/fenced/$v/prose/JSON verbatim (0ad)", () => {
  const row = (i) => `-rw-r--r-- user/group `
    + `${String(1000 + i * 137).padStart(8)} 2026-12-20 `
    + `10:${String(i % 60).padStart(2, "0")} `
    + `project/src/module${i % 8}/file-${i}.mjs`;
  const few = Array.from({ length: 3 }, (_, i) => row(i)).join("\n");
  const good = Array.from({ length: 50 }, (_, i) => row(i)).join("\n");
  const fenced = "```text\n" + good + "\n```";
  const collision = good + "\nnote $v1 already here";
  const prose = Array.from({ length: 50 }, (_, i) =>
    `the archive entry number ${i} is a regular file and is healthy`)
    .join("\n");
  const json = JSON.stringify(Array.from({ length: 50 }, (_, i) =>
    ({ mode: "-rw-r--r--", owner: "user/group", i })));
  for (const text of [few, fenced, collision, prose, json]) {
    const req = { messages: [{ role: "user", content: [
      { type: "tool_result", toolUseId: "t1", text }] }] };
    assert.equal(sliceRequestToolResults(req, {}).tarFactored || 0, 0,
      text.slice(0, 50));
  }
  const req = { messages: [{ role: "user", content: [
    { type: "tool_result", toolUseId: "t1", text: good }] }] };
  assert.ok(sliceRequestToolResults(req, {}).tarFactored > 0,
    "good fixture factors");
  assert.equal(sliceRequestToolResults(req,
    { tarMinSavedTokens: 999999 }).tarFactored || 0, 0,
    "opt-out floor");
});
