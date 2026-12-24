import test from "node:test";
import assert from "node:assert/strict";
import {
  CHILD_CONTRACT_FIELDS,
  CHILD_CONTRACT_LIMITS,
  CHILD_CONTRACT_STATUSES,
  isValidChildContract,
  parseChildContract,
  repairHints,
  validateChildContract,
} from "../daemon/core/child-contract.mjs";

const good = (overrides = {}) => ({
  status: "done",
  summary: "Shipped the thing",
  artifacts: ["server/winkit/daemon/core/child-contract.mjs"],
  evidence: ["node --test server/winkit/tests/child-contract.test.mjs"],
  blockers: [],
  ...overrides,
});

// Compact projection for order-sensitive assertions.
const shape = (errors) => errors.map((e) => `${e.code}:${e.field}:${e.index}`);

test("exports the frozen contract vocabulary and caps", () => {
  assert.deepEqual([...CHILD_CONTRACT_STATUSES], ["done", "blocked", "failed"]);
  assert.deepEqual(
    [...CHILD_CONTRACT_FIELDS],
    ["status", "summary", "artifacts", "evidence", "blockers"],
  );
  assert.deepEqual({ ...CHILD_CONTRACT_LIMITS }, {
    maxSummaryChars: 2000,
    maxArtifacts: 50,
    maxEvidence: 50,
    maxBlockers: 20,
    maxItemChars: 512,
    maxTotalChars: 16384,
    maxTextChars: 65536,
    maxParseCandidates: 8,
  });
  assert.ok(Object.isFrozen(CHILD_CONTRACT_STATUSES));
  assert.ok(Object.isFrozen(CHILD_CONTRACT_FIELDS));
  assert.ok(Object.isFrozen(CHILD_CONTRACT_LIMITS));
});

test("accepts a valid done report and returns a normalized, unshared copy", () => {
  const input = good({
    summary: "  Shipped the thing  ",
    artifacts: ["  a.mjs  ", "b.mjs"],
  });
  const before = JSON.parse(JSON.stringify(input));
  const result = validateChildContract(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.value, {
    status: "done",
    summary: "Shipped the thing",
    artifacts: ["a.mjs", "b.mjs"],
    evidence: ["node --test server/winkit/tests/child-contract.test.mjs"],
    blockers: [],
  });
  assert.deepEqual(Object.keys(result.value), [...CHILD_CONTRACT_FIELDS]);
  // Input untouched; returned arrays are fresh copies.
  assert.deepEqual(input, before);
  assert.notStrictEqual(result.value.artifacts, input.artifacts);
  assert.notStrictEqual(result.value.evidence, input.evidence);
  result.value.artifacts.push("evil.mjs");
  assert.deepEqual(input.artifacts, ["  a.mjs  ", "b.mjs"]);
});

test("accepts blocked and failed reports that carry a blocker", () => {
  for (const status of ["blocked", "failed"]) {
    const result = validateChildContract(good({
      status,
      artifacts: [],
      evidence: [],
      blockers: ["waiting on the VPS"],
    }));
    assert.equal(result.ok, true, status);
    assert.equal(result.value.status, status);
  }
  assert.equal(isValidChildContract(good()), true);
  assert.equal(isValidChildContract(good({ status: "nope" })), false);
  assert.equal(isValidChildContract(null), false);
});

test("rejects non-objects with a single not_object error", () => {
  for (const input of [null, undefined, [], "done", 42, true]) {
    const result = validateChildContract(input);
    assert.equal(result.ok, false);
    assert.equal(result.value, null);
    assert.deepEqual(shape(result.errors), ["not_object:null:null"]);
  }
});

test("rejects unknown fields, including __proto__ and symbol keys", () => {
  const extra = validateChildContract(good({ extra: 1, another: 2 }));
  assert.equal(extra.ok, false);
  assert.deepEqual(shape(extra.errors), [
    "unknown_field:extra:null",
    "unknown_field:another:null",
  ]);

  const proto = JSON.parse(
    '{"status":"done","summary":"x","artifacts":[],"evidence":[],"blockers":[],"__proto__":{"polluted":true}}',
  );
  const protoResult = validateChildContract(proto);
  assert.deepEqual(shape(protoResult.errors), ["unknown_field:__proto__:null"]);
  assert.equal({}.polluted, undefined);

  const sym = validateChildContract({ ...good(), [Symbol("s")]: 1 });
  assert.deepEqual(shape(sym.errors), ["unknown_field:null:null"]);
  assert.match(repairHints(sym.errors)[0], /symbol-keyed/);
});

test("reports every missing field, in contract order", () => {
  const result = validateChildContract({});
  assert.deepEqual(shape(result.errors), [
    "missing_field:status:null",
    "missing_field:summary:null",
    "missing_field:artifacts:null",
    "missing_field:evidence:null",
    "missing_field:blockers:null",
  ]);
});

test("status must be exactly done, blocked, or failed (lowercase)", () => {
  for (const status of ["DONE", "Done", " done", "done ", "", "completed", "success"]) {
    const result = validateChildContract(good({ status }));
    assert.deepEqual(shape(result.errors), ["invalid_status:status:null"], JSON.stringify(status));
  }
  for (const status of [1, null, ["done"], {}]) {
    const result = validateChildContract(good({ status }));
    assert.deepEqual(shape(result.errors), ["invalid_type:status:null"]);
  }
  // An invalid status must not cascade a bogus blockers-mismatch error.
  const cascaded = validateChildContract(good({ status: "DONE", blockers: [] }));
  assert.ok(!cascaded.errors.some((e) => e.code === "status_blockers_mismatch"));
});

test("summary must be a non-empty, control-free string within its cap", () => {
  assert.deepEqual(
    shape(validateChildContract(good({ summary: 42 })).errors),
    ["invalid_type:summary:null"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ summary: "   " })).errors),
    ["empty_string:summary:null"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ summary: "a\u0001b" })).errors),
    ["invalid_characters:summary:null"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ summary: "a\u007fb" })).errors),
    ["invalid_characters:summary:null"],
  );
  const tooLong = validateChildContract(good({ summary: "s".repeat(2001) }));
  assert.deepEqual(shape(tooLong.errors), ["too_long:summary:null"]);
  assert.match(tooLong.errors[0].message, /2000/);
  // Exactly at the cap is fine.
  assert.equal(
    validateChildContract(good({ summary: "s".repeat(2000), artifacts: [], evidence: [] })).ok,
    true,
  );
});

test("array fields must be arrays of strings, with indexes on per-item errors", () => {
  assert.deepEqual(
    shape(validateChildContract(good({ artifacts: "a.mjs" })).errors),
    ["invalid_type:artifacts:null"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ evidence: null })).errors),
    ["invalid_type:evidence:null"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ artifacts: ["ok", 7, null] })).errors),
    ["invalid_type:artifacts:1", "invalid_type:artifacts:2"],
  );
  // Sparse holes are errors at their index, never silently dropped.
  const sparse = validateChildContract(good({ artifacts: [, "a.mjs"] }));
  assert.equal(sparse.ok, false);
  assert.deepEqual(shape(sparse.errors), ["invalid_type:artifacts:0"]);
});

test("items must be non-empty, single-line where required, and within the item cap", () => {
  assert.deepEqual(
    shape(validateChildContract(good({ evidence: ["ok", "  "] })).errors),
    ["empty_string:evidence:1"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ artifacts: ["a\nb.mjs"] })).errors),
    ["invalid_characters:artifacts:0"],
  );
  assert.deepEqual(
    shape(validateChildContract(good({ evidence: ["a\u0007b"] })).errors),
    ["invalid_characters:evidence:0"],
  );
  // Newlines are fine in free-text evidence (only artifacts are single-line).
  assert.equal(validateChildContract(good({ evidence: ["line one\nline two"] })).ok, true);

  const tooLong = validateChildContract(good({ artifacts: ["a".repeat(513)] }));
  assert.deepEqual(shape(tooLong.errors), ["too_long:artifacts:0"]);
  assert.match(tooLong.errors[0].message, /512/);
  assert.equal(validateChildContract(good({ artifacts: ["a".repeat(512)] })).ok, true);
});

test("duplicate entries within one array are rejected; across arrays they are fine", () => {
  const dup = validateChildContract(good({ artifacts: ["a.mjs", " b.mjs ", "a.mjs", "b.mjs"] }));
  assert.deepEqual(shape(dup.errors), [
    "duplicate_item:artifacts:2",
    "duplicate_item:artifacts:3",
  ]);
  assert.equal(
    validateChildContract(good({ artifacts: ["same"], evidence: ["same"] })).ok,
    true,
  );
});

test("per-array count caps are inclusive at the limit and exclusive above it", () => {
  const items = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

  assert.equal(validateChildContract(good({ artifacts: items("a", 50) })).ok, true);
  assert.deepEqual(
    shape(validateChildContract(good({ artifacts: items("a", 51) })).errors),
    ["too_many_items:artifacts:null"],
  );

  assert.equal(validateChildContract(good({ evidence: items("e", 50) })).ok, true);
  assert.deepEqual(
    shape(validateChildContract(good({ evidence: items("e", 51) })).errors),
    ["too_many_items:evidence:null"],
  );

  const blockers20 = good({ status: "blocked", artifacts: [], evidence: [], blockers: items("b", 20) });
  assert.equal(validateChildContract(blockers20).ok, true);
  const blockers21 = good({ status: "blocked", artifacts: [], evidence: [], blockers: items("b", 21) });
  assert.deepEqual(shape(validateChildContract(blockers21).errors), ["too_many_items:blockers:null"]);
});

test("the total-size cap covers summary plus every array entry", () => {
  const bigItems = (n) =>
    Array.from({ length: n }, (_, i) => `${String(i).padStart(3, "0")}${"a".repeat(509)}`);
  // 2000 + 28*512 + 48 = 16384 exactly: allowed.
  const atCap = good({
    summary: "s".repeat(2000),
    artifacts: bigItems(28),
    evidence: ["e".repeat(48)],
  });
  assert.equal(validateChildContract(atCap).ok, true, JSON.stringify(validateChildContract(atCap).errors));
  // One more character anywhere tips it over, with no other error.
  const overCap = good({
    summary: "s".repeat(2000),
    artifacts: bigItems(28),
    evidence: ["e".repeat(49)],
  });
  const result = validateChildContract(overCap);
  assert.deepEqual(shape(result.errors), ["total_too_large:null:null"]);
  assert.match(result.errors[0].message, /16384/);
});

test("status/blockers consistency: done needs [], blocked/failed need >= 1", () => {
  assert.deepEqual(
    shape(validateChildContract(good({ blockers: ["busy"] })).errors),
    ["status_blockers_mismatch:blockers:null"],
  );
  for (const status of ["blocked", "failed"]) {
    assert.deepEqual(
      shape(validateChildContract(good({ status, blockers: [] })).errors),
      ["status_blockers_mismatch:blockers:null"],
      status,
    );
  }
  // No cascading mismatch when blockers are not even strings.
  assert.deepEqual(
    shape(validateChildContract(good({ status: "blocked", blockers: [1] })).errors),
    ["invalid_type:blockers:0"],
  );
});

test("validation is fail-collecting with a deterministic error order", () => {
  const result = validateChildContract({
    status: "DONE",
    summary: "",
    artifacts: "nope",
    evidence: [42, "dup", "dup"],
    blockers: [""],
    extra: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.value, null);
  assert.deepEqual(shape(result.errors), [
    "unknown_field:extra:null",
    "invalid_status:status:null",
    "empty_string:summary:null",
    "invalid_type:artifacts:null",
    "invalid_type:evidence:0",
    "duplicate_item:evidence:2",
    "empty_string:blockers:0",
  ]);
});

test("repairHints turns errors into deduped, actionable guidance", () => {
  assert.deepEqual(repairHints([]), []);
  assert.deepEqual(repairHints(null), []);
  assert.deepEqual(repairHints(undefined), []);
  assert.deepEqual(repairHints("nope"), []);
  assert.deepEqual(repairHints([null, 42, {}, { code: 7 }]), []);

  const unknown = repairHints(validateChildContract(good({ extra: 1 })).errors);
  assert.equal(unknown.length, 1);
  assert.match(unknown[0], /Remove unknown field "extra"/);
  assert.match(unknown[0], /status, summary, artifacts, evidence, blockers/);

  const missing = repairHints(validateChildContract({}).errors);
  assert.equal(missing.length, 5);
  assert.match(missing[0], /"status" must be exactly one of "done", "blocked", or "failed"/);
  assert.match(missing[3], /"evidence" must be an array/);

  const badStatus = repairHints(validateChildContract(good({ status: "DONE" })).errors);
  assert.match(badStatus[0], /exactly one of "done", "blocked", or "failed"/);

  // Deduped per (code, field): two duplicate items -> one hint.
  const dups = repairHints(
    validateChildContract(good({ artifacts: ["a", "a", "a"] })).errors,
  );
  assert.equal(dups.length, 1);
  assert.match(dups[0], /duplicate/i);

  const longSummary = repairHints(
    validateChildContract(good({ summary: "s".repeat(2001) })).errors,
  );
  assert.match(longSummary[0], /2000/);

  const many = repairHints(
    validateChildContract(good({ artifacts: Array.from({ length: 51 }, (_, i) => `a${i}`) })).errors,
  );
  assert.match(many[0], /at most 50 entries/);

  const doneBlocked = repairHints(validateChildContract(good({ blockers: ["x"] })).errors);
  assert.match(doneBlocked[0], /Set "blockers" to \[\]/);
  const blockedEmpty = repairHints(
    validateChildContract(good({ status: "blocked", blockers: [] })).errors,
  );
  assert.match(blockedEmpty[0], /at least one entry to "blockers"/);

  const total = repairHints(validateChildContract(good({
    summary: "s".repeat(2000),
    artifacts: Array.from({ length: 50 }, (_, i) => `${String(i).padStart(3, "0")}${"a".repeat(509)}`),
    evidence: [],
  })).errors);
  assert.match(total[0], /16384/);
});

test("every validation error code yields a non-empty repair hint", () => {
  const errorSets = [
    validateChildContract(null).errors,
    validateChildContract(good({ extra: 1 })).errors,
    validateChildContract({}).errors,
    validateChildContract(good({ status: "DONE" })).errors,
    validateChildContract(good({ status: 1, summary: 2, artifacts: 3 })).errors,
    validateChildContract(good({ summary: "", artifacts: ["", "a\u0007b", "x".repeat(513), "a", "a"] })).errors,
    validateChildContract(good({ artifacts: Array.from({ length: 51 }, (_, i) => `a${i}`) })).errors,
    validateChildContract(good({ blockers: ["x"] })).errors,
  ];
  for (const errors of errorSets) {
    const hints = repairHints(errors);
    assert.ok(hints.length >= 1);
    for (const hint of hints) {
      assert.equal(typeof hint, "string");
      assert.ok(hint.length > 0);
    }
  }
});

test("parseChildContract accepts plain JSON text", () => {
  const text = JSON.stringify(good());
  const plain = parseChildContract(text);
  assert.equal(plain.ok, true);
  assert.equal(plain.source, "plain");
  assert.deepEqual(plain.errors, []);
  assert.equal(plain.value.status, "done");

  const padded = parseChildContract(` \n\t${text}\n `);
  assert.equal(padded.ok, true);
  assert.equal(padded.source, "plain");
});

test("parseChildContract extracts fenced blocks (with or without a language tag)", () => {
  const body = JSON.stringify(good(), null, 2);
  for (const fence of ["```json", "```", "```JSON"]) {
    const text = `Here is the result:\n${fence}\n${body}\n\`\`\`\nAll done.`;
    const result = parseChildContract(text);
    assert.equal(result.ok, true, fence);
    assert.equal(result.source, "fenced", fence);
    assert.equal(result.value.summary, "Shipped the thing");
  }
  const crlf = parseChildContract("```json\r\n" + body.replaceAll("\n", "\r\n") + "\r\n```");
  assert.equal(crlf.ok, true);
  assert.equal(crlf.source, "fenced");
});

test("parseChildContract finds JSON embedded in prose, braces in strings included", () => {
  const tricky = good({ summary: 'used } and { and "quotes" fine', blockers: [] });
  const text = `Result below — not a contract: {"example":1}\nThen:\n${JSON.stringify(tricky)}\n-- end`;
  const result = parseChildContract(text);
  assert.equal(result.ok, true);
  assert.equal(result.source, "prose");
  assert.equal(result.value.summary, 'used } and { and "quotes" fine');
});

test("prose extraction rescues tilde-fenced, unclosed, and one-line fences", () => {
  const json = JSON.stringify(good());
  for (const text of [
    `~~~json\n${json}\n~~~`,
    "```json\n" + json,
    "```json " + json + " ```",
  ]) {
    const result = parseChildContract(text);
    assert.equal(result.ok, true, text.slice(0, 24));
    assert.equal(result.source, "prose", text.slice(0, 24));
  }
});

test("the first valid candidate wins; an invalid earlier one does not block it", () => {
  const validFence = "```json\n{}\n```\n```json\n" + JSON.stringify(good()) + "\n```";
  const fenced = parseChildContract(validFence);
  assert.equal(fenced.ok, true);
  assert.equal(fenced.source, "fenced");

  const wrapped = parseChildContract(JSON.stringify({ result: good() }));
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.value.status, "done");
});

test("parseChildContract returns the first parseable candidate's validation errors", () => {
  const plain = parseChildContract("{}");
  assert.equal(plain.ok, false);
  assert.equal(plain.value, null);
  assert.equal(plain.source, "plain");
  assert.deepEqual(
    plain.errors.map((e) => e.code),
    ["missing_field", "missing_field", "missing_field", "missing_field", "missing_field"],
  );
  assert.equal(repairHints(plain.errors).length, 5);

  const fencedInvalid = parseChildContract("```json\n{\"status\":\"done\"}\n```");
  assert.equal(fencedInvalid.ok, false);
  assert.equal(fencedInvalid.source, "fenced");
  assert.ok(fencedInvalid.errors.some((e) => e.code === "missing_field" && e.field === "summary"));
});

test("parseChildContract rejects empty, non-string, oversized, and JSON-less text", () => {
  assert.deepEqual(shape(parseChildContract("").errors), ["empty_text:null:null"]);
  assert.equal(parseChildContract("").source, null);
  assert.deepEqual(shape(parseChildContract("   \n ").errors), ["empty_text:null:null"]);

  for (const input of [null, undefined, 42, {}, []]) {
    const result = parseChildContract(input);
    assert.equal(result.ok, false);
    assert.equal(result.source, null);
    assert.deepEqual(shape(result.errors), ["invalid_type:null:null"]);
  }

  const oversized = "x".repeat(CHILD_CONTRACT_LIMITS.maxTextChars + 1);
  const tooBig = parseChildContract(oversized);
  assert.deepEqual(shape(tooBig.errors), ["text_too_large:null:null"]);
  assert.match(repairHints(tooBig.errors)[0], /65536/);

  assert.deepEqual(
    shape(parseChildContract("no json object here at all").errors),
    ["no_json_object:null:null"],
  );
  assert.deepEqual(
    shape(parseChildContract("{not valid json}").errors),
    ["no_json_object:null:null"],
  );
  // Single-quoted pseudo-JSON is never eval'd into an object.
  assert.deepEqual(
    shape(parseChildContract("{'status':'done'}").errors),
    ["no_json_object:null:null"],
  );

  const hint = repairHints(parseChildContract("hello").errors);
  assert.match(hint[0], /single JSON object/);
});

test("parseChildContract accepts text exactly at the size cap", () => {
  const json = JSON.stringify(good());
  const atCap = json + " ".repeat(CHILD_CONTRACT_LIMITS.maxTextChars - json.length);
  assert.equal(atCap.length, CHILD_CONTRACT_LIMITS.maxTextChars);
  const result = parseChildContract(atCap);
  assert.equal(result.ok, true);
  assert.equal(result.source, "plain");
});

test("parseChildContract caps how many prose candidates it examines", () => {
  const junk = Array.from({ length: CHILD_CONTRACT_LIMITS.maxParseCandidates }, () => "{}").join(" ");
  const result = parseChildContract(`${junk} ${JSON.stringify(good())}`);
  assert.equal(result.ok, false);
  assert.equal(result.source, "prose");
  assert.ok(result.errors.every((e) => e.code === "missing_field"));
});
