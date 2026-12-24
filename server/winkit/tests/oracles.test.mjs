import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DIAGNOSTIC_CAP,
  ORACLE_TYPES,
  runOracle,
  runOracles,
  truncateDiagnostic,
  validateJsonSchemaLite,
} from "../daemon/core/oracles.mjs";

const subject = {
  text: "build ok\nall 42 tests passed\n",
  json: { name: "winkit", version: 2, tags: ["a", "b"], nested: { ok: true } },
  exitCode: 0,
  files: ["dist/app.mjs", "./README.md", "data/out.json"],
};

test("contains / not-contains pass and fail", () => {
  const out = runOracles([
    { type: "contains", value: "42 tests" },
    { type: "contains", value: "nope" },
    { type: "not-contains", value: "FAIL" },
    { type: "not-contains", value: "build ok" },
  ], subject);
  assert.equal(out.verdict, "fail");
  assert.deepEqual(out.counts, { total: 4, passed: 2, failed: 2, errors: 0 });
  assert.deepEqual(out.results.map((r) => r.status), ["pass", "fail", "pass", "fail"]);
  assert.deepEqual(out.results.map((r) => r.pass), [true, false, true, false]);
  assert.match(out.results[1].diagnostic, /does not contain/);
  assert.match(out.results[3].diagnostic, /contains/);
});

test("regex: match, flags, miss, and invalid pattern is an error", () => {
  const out = runOracles([
    { type: "regex", pattern: "all \\d+ tests passed" },
    { type: "regex", pattern: "BUILD OK", flags: "i" },
    { type: "regex", pattern: "^missing$" },
    { type: "regex", pattern: "(" },
  ], subject);
  assert.deepEqual(out.results.map((r) => r.status), ["pass", "pass", "fail", "error"]);
  assert.deepEqual(out.counts, { total: 4, passed: 2, failed: 1, errors: 1 });
  assert.equal(out.verdict, "fail");
  assert.match(out.results[3].diagnostic, /invalid pattern/);
  // RegExp instances are accepted too.
  assert.equal(runOracle({ type: "regex", pattern: /42/ }, subject).status, "pass");
});

test("exit-code: exact, range, missing subject code, bad spec", () => {
  const out = runOracles([
    { type: "exit-code", expected: 0 },
    { type: "exit-code", expected: 1 },
    { type: "exit-code", min: 0, max: 1 },
    { type: "exit-code", min: 2 },
  ], subject);
  assert.deepEqual(out.results.map((r) => r.status), ["pass", "fail", "pass", "fail"]);
  assert.deepEqual(out.results[1].expected, 1);
  assert.deepEqual(out.results[1].actual, 0);

  assert.equal(runOracle({ type: "exit-code", expected: 0 }, { text: "x" }).status, "fail");
  assert.equal(runOracle({ type: "exit-code", expected: "0" }, subject).status, "error");
  assert.equal(runOracle({ type: "exit-code" }, subject).status, "error");
  assert.equal(runOracle({ type: "exit-code", expected: 3 }, { exit_code: 3 }).status, "pass");
});

test("file-exists is judged against the subject file list only", () => {
  const out = runOracles([
    { type: "file-exists", path: "dist/app.mjs" },
    { type: "file-exists", path: "README.md" }, // subject lists ./README.md
    { type: "file-exists", path: "dist/missing.mjs" },
  ], subject);
  assert.deepEqual(out.results.map((r) => r.status), ["pass", "pass", "fail"]);

  // Set, plain-object keys, and Map keys all work as the snapshot.
  assert.equal(runOracle({ type: "file-exists", path: "a.txt" }, { files: new Set(["a.txt"]) }).pass, true);
  assert.equal(runOracle({ type: "file-exists", path: "a.txt" }, { files: { "a.txt": { size: 3 } } }).pass, true);
  assert.equal(runOracle({ type: "file-exists", path: "a.txt" }, { files: new Map([["a.txt", 1]]) }).pass, true);
  // No file list in the snapshot cannot prove existence.
  assert.equal(runOracle({ type: "file-exists", path: "a.txt" }, { text: "a.txt" }).status, "fail");
  assert.equal(runOracle({ type: "file-exists", path: "" }, subject).status, "error");
});

test("json-schema-lite: types, required, properties, enum, nested items", () => {
  const schema = {
    type: "object",
    required: ["name", "version"],
    properties: {
      name: { type: "string", minLength: 1 },
      version: { type: "integer", minimum: 1 },
      tags: { type: "array", items: { type: "string" }, minItems: 1 },
      nested: { type: "object", properties: { ok: { type: "boolean" } } },
    },
  };
  assert.equal(runOracle({ type: "json-schema-lite", schema }, subject).status, "pass");

  const bad = runOracle(
    { type: "json-schema-lite", schema },
    { json: { name: 7, version: 0, tags: ["a", 3], nested: { ok: "yes" }, extra: 1 } },
  );
  assert.equal(bad.status, "fail");
  assert.match(bad.diagnostic, /\$\.name/);
  assert.match(bad.diagnostic, /\$\.version/);
  assert.match(bad.diagnostic, /\$\.tags\[1\]/);

  assert.equal(validateJsonSchemaLite({ a: 1 }, {
    type: "object", required: ["a", "b"],
  }).ok, false);
  assert.match(
    validateJsonSchemaLite({ a: 1 }, { type: "object", required: ["a", "b"] }).errors.join(" "),
    /required property missing/,
  );
  assert.equal(validateJsonSchemaLite("x", { enum: ["a", "b"] }).ok, false);
  assert.equal(validateJsonSchemaLite("a", { enum: ["a", "b"] }).ok, true);
  assert.equal(validateJsonSchemaLite(1.5, { type: "integer" }).ok, false);
  assert.equal(validateJsonSchemaLite(2, { type: "integer" }).ok, true);
  assert.equal(validateJsonSchemaLite("abc", { type: "string", pattern: "^a" }).ok, true);
  assert.equal(validateJsonSchemaLite("abc", { type: "string", pattern: "^z" }).ok, false);
});

test("json-schema-lite: additionalProperties, combinators, ranges", () => {
  const closed = { type: "object", properties: { a: { type: "number" } }, additionalProperties: false };
  assert.equal(validateJsonSchemaLite({ a: 1 }, closed).ok, true);
  assert.equal(validateJsonSchemaLite({ a: 1, b: 2 }, closed).ok, false);
  assert.equal(validateJsonSchemaLite(5, { anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }] }).ok, true);
  assert.equal(validateJsonSchemaLite(0, { anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }] }).ok, false);
  assert.equal(validateJsonSchemaLite(5, { oneOf: [{ type: "integer" }, { type: "number" }] }).ok, false);
  assert.equal(validateJsonSchemaLite(5, { not: { type: "string" } }).ok, true);
  assert.equal(validateJsonSchemaLite(11, { type: "number", maximum: 10 }).ok, false);
  assert.equal(validateJsonSchemaLite([1, 1], { type: "array", uniqueItems: true }).ok, false);
  // Malformed schema is an error result, not a silent pass.
  assert.equal(runOracle({ type: "json-schema-lite", schema: { type: "wat" } }, subject).status, "error");
  assert.equal(runOracle({ type: "json-schema-lite", schema: "nope" }, subject).status, "error");
});

test("json-schema-lite: parses subject text, rejects bad JSON, honors path", () => {
  const schema = { type: "object", properties: { a: { type: "number" } } };
  assert.equal(runOracle({ type: "json-schema-lite", schema }, { text: '{"a": 1}' }).status, "pass");
  const badJson = runOracle({ type: "json-schema-lite", schema }, { text: "not json" });
  assert.equal(badJson.status, "fail");
  assert.match(badJson.diagnostic, /not valid JSON/);
  assert.equal(runOracle({ type: "json-schema-lite", schema }, { text: "   " }).status, "fail");

  const byPath = runOracle(
    { type: "json-schema-lite", schema: { type: "boolean" }, path: "nested.ok" },
    subject,
  );
  assert.equal(byPath.status, "pass");
  assert.equal(runOracle(
    { type: "json-schema-lite", schema: { type: "boolean" }, path: "nested.missing" },
    subject,
  ).status, "fail");
  assert.equal(runOracle(
    { type: "json-schema-lite", schema: { type: "string" }, path: "tags[1]" },
    subject,
  ).status, "pass");
});

test("verdict counts cover pass/fail/error and empty input passes", () => {
  const out = runOracles([
    { id: "has-text", type: "contains", value: "build" },
    { type: "contains", value: "absent" },
    { type: "regex", pattern: "[" },
    { type: "mystery" },
    null,
    { value: "no type here" },
  ], subject);
  assert.equal(out.verdict, "fail");
  assert.deepEqual(out.counts, { total: 6, passed: 1, failed: 1, errors: 4 });
  assert.equal(out.results[0].id, "has-text");
  assert.equal(out.results[2].type, "regex");
  assert.equal(out.results[3].type, "mystery");
  assert.match(out.results[3].diagnostic, /unknown oracle type/);
  assert.equal(out.diagnostics.length, 5);
  assert.ok(out.diagnostics.every((d) => typeof d === "string" && d.length > 0));

  const empty = runOracles([], subject);
  assert.equal(empty.verdict, "pass");
  assert.deepEqual(empty.counts, { total: 0, passed: 0, failed: 0, errors: 0 });
  assert.deepEqual(empty.diagnostics, []);

  const allPass = runOracles([{ type: "exit-code", expected: 0 }], subject);
  assert.equal(allPass.verdict, "pass");
  assert.deepEqual(allPass.diagnostics, []);
});

test("diagnostics are capped at 500 chars by default", () => {
  const longNeedle = "x".repeat(2000);
  const out = runOracles([
    { type: "contains", value: longNeedle },
    { type: "regex", pattern: `(${longNeedle})` },
    { type: "contains", value: "present" },
  ], { text: "present" + "y".repeat(5000) });
  assert.equal(DIAGNOSTIC_CAP, 500);
  for (const result of out.results) {
    assert.ok(result.diagnostic.length <= 500, `diagnostic too long: ${result.diagnostic.length}`);
    assert.ok(typeof result.expected !== "string" || result.expected.length <= 500);
    assert.ok(typeof result.actual !== "string" || result.actual.length <= 500);
  }
  assert.ok(out.results[0].diagnostic.endsWith("..."));
  assert.equal(truncateDiagnostic("a".repeat(600)).length, 500);
  assert.equal(truncateDiagnostic("short"), "short");
  assert.equal(truncateDiagnostic("a".repeat(100), 10), "a".repeat(7) + "...");
});

test("type aliases, ids, and input validation", () => {
  assert.deepEqual([...ORACLE_TYPES], [
    "json-schema-lite", "regex", "contains", "not-contains", "exit-code", "file-exists",
  ]);
  assert.equal(runOracle({ type: "exit_code", expected: 0 }, subject).status, "pass");
  assert.equal(runOracle({ kind: "file_exists", path: "README.md" }, subject).status, "pass");

  const out = runOracles([{ type: "contains", value: "build" }], subject);
  assert.equal(out.results[0].id, "contains-0");

  assert.throws(() => runOracles("not-an-array", subject), TypeError);
  assert.throws(() => runOracles(null, subject), TypeError);
});

test("subject shorthands and stdout fallback", () => {
  assert.equal(runOracle({ type: "contains", value: "hi" }, "say hi there").pass, true);
  assert.equal(runOracle({ type: "contains", value: "hi" }, { stdout: "hi" }).pass, true);
  assert.equal(runOracle({ type: "contains", value: "" }, subject).status, "error");
  assert.equal(runOracle({ type: "not-contains", value: "" }, subject).status, "error");
  assert.equal(runOracle({ type: "regex" }, subject).status, "error");
});

test("inputs are not mutated", () => {
  const frozenSubject = Object.freeze({
    text: "hello",
    json: Object.freeze({ a: 1 }),
    exitCode: 0,
    files: Object.freeze(["a.txt"]),
  });
  const specs = Object.freeze([
    Object.freeze({ type: "contains", value: "hell" }),
    Object.freeze({ type: "json-schema-lite", schema: Object.freeze({ type: "object" }) }),
    Object.freeze({ type: "file-exists", path: "a.txt" }),
  ]);
  const out = runOracles(specs, frozenSubject);
  assert.equal(out.verdict, "pass");
});

test("module is pure: no shell, fs, network, or process imports", () => {
  const source = readFileSync(new URL("../daemon/core/oracles.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /child_process|node:fs|from\s+["']fs["']|require\s*\(/);
  assert.doesNotMatch(source, /\b(execSync|spawnSync|execFileSync|spawn|execFile)\s*\(/);
  assert.doesNotMatch(source, /import\s*\(|fetch\s*\(|process\./);
  assert.doesNotMatch(source, /^\s*import\s/m);
});
