// Pure oracle checks over a caller-supplied subject snapshot.
//
// An oracle is a small, declarative pass/fail predicate. This module
// never performs I/O and never runs commands: every fact it judges
// (text, parsed JSON, exit code, file list) comes from the `subject`
// argument supplied by the caller. Snapshot in, verdict out.
//
// Supported oracle types:
//   json-schema-lite  validate subject JSON (subject.json, or subject
//                     text parsed as JSON) against a small JSON Schema
//                     subset; optional spec.path selects a sub-value.
//   regex             subject text matches spec.pattern (spec.flags)
//   contains          subject text contains spec.value
//   not-contains      subject text does not contain spec.value
//   exit-code         subject exit code equals spec.expected
//                     (or falls within spec.min..spec.max)
//   file-exists       spec.path is present in subject.files
//
// Result statuses: "pass" (predicate held), "fail" (predicate was
// evaluated and did not hold, including needed subject data being
// absent), and "error" (the oracle spec itself is malformed, so it
// could not be evaluated). Every diagnostic string is capped at
// DIAGNOSTIC_CAP characters (500 by default).

export const DIAGNOSTIC_CAP = 500;

export const ORACLE_TYPES = Object.freeze([
  "json-schema-lite",
  "regex",
  "contains",
  "not-contains",
  "exit-code",
  "file-exists",
]);

const TYPE_ALIASES = new Map([
  ["json-schema-lite", "json-schema-lite"],
  ["json-schema", "json-schema-lite"],
  ["schema", "json-schema-lite"],
  ["regex", "regex"],
  ["regexp", "regex"],
  ["matches", "regex"],
  ["contains", "contains"],
  ["include", "contains"],
  ["includes", "contains"],
  ["not-contains", "not-contains"],
  ["not_contains", "not-contains"],
  ["excludes", "not-contains"],
  ["exit-code", "exit-code"],
  ["exit_code", "exit-code"],
  ["file-exists", "file-exists"],
  ["file_exists", "file-exists"],
  ["exists", "file-exists"],
]);

function normalizeType(raw) {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase().replace(/\s+/g, "-");
  return TYPE_ALIASES.get(key) ?? TYPE_ALIASES.get(key.replace(/_/g, "-")) ?? null;
}

function resolveCap(options) {
  const cap = options?.diagnosticCap ?? options?.diagnosticLimit;
  if (Number.isSafeInteger(cap) && cap > 0) return cap;
  return DIAGNOSTIC_CAP;
}

/** Truncate a diagnostic/preview string to at most `cap` chars. */
export function truncateDiagnostic(value, cap = DIAGNOSTIC_CAP) {
  const limit = Number.isSafeInteger(cap) && cap > 0 ? cap : DIAGNOSTIC_CAP;
  const text = typeof value === "string" ? value : safePreview(value);
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return text.slice(0, limit - 3) + "...";
}

function safePreview(value) {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length
    && keysA.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

function matchesType(value, type) {
  switch (type) {
    case "null": return value === null;
    case "array": return Array.isArray(value);
    case "object": return isPlainObject(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "number": return typeof value === "number" && !Number.isNaN(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    default: return null; // unknown type name
  }
}

const KNOWN_TYPES = new Set(["null", "array", "object", "string", "boolean", "number", "integer"]);
const MAX_SCHEMA_ERRORS = 20;
const MAX_SCHEMA_DEPTH = 100;

function pushError(errors, message) {
  if (errors.length < MAX_SCHEMA_ERRORS) errors.push(message);
}

function validateAgainst(value, schema, path, errors, depth) {
  if (depth > MAX_SCHEMA_DEPTH) {
    pushError(errors, `${path}: schema nested too deeply`);
    return;
  }
  if (!isPlainObject(schema)) {
    pushError(errors, `${path}: invalid schema (expected an object)`);
    return;
  }

  if (Object.hasOwn(schema, "const") && !deepEqual(value, schema.const)) {
    pushError(errors, `${path}: expected ${safePreview(schema.const)}, got ${safePreview(value)}`);
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum)) {
      pushError(errors, `${path}: invalid schema (enum must be an array)`);
    } else if (!schema.enum.some((option) => deepEqual(value, option))) {
      pushError(errors, `${path}: ${safePreview(value)} is not one of ${safePreview(schema.enum)}`);
    }
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    let unknown = null;
    let matched = false;
    for (const type of types) {
      if (!KNOWN_TYPES.has(type)) { unknown = type; break; }
      if (matchesType(value, type)) matched = true;
    }
    if (unknown !== null) {
      pushError(errors, `${path}: invalid schema (unknown type ${safePreview(unknown)})`);
    } else if (!matched) {
      pushError(errors, `${path}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return; // further keyword checks would only add noise
    }
  }

  if (typeof value === "number" && !Number.isNaN(value)) {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      pushError(errors, `${path}: ${value} is below minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      pushError(errors, `${path}: ${value} exceeds maximum ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      pushError(errors, `${path}: ${value} is not above exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      pushError(errors, `${path}: ${value} is not below exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  if (typeof value === "string") {
    if (Number.isSafeInteger(schema.minLength) && value.length < schema.minLength) {
      pushError(errors, `${path}: string shorter than minLength ${schema.minLength}`);
    }
    if (Number.isSafeInteger(schema.maxLength) && value.length > schema.maxLength) {
      pushError(errors, `${path}: string longer than maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      let re = null;
      try { re = new RegExp(schema.pattern); } catch {
        pushError(errors, `${path}: invalid schema (bad pattern ${safePreview(schema.pattern)})`);
      }
      if (re && !re.test(value)) {
        pushError(errors, `${path}: ${safePreview(value)} does not match pattern ${safePreview(String(schema.pattern))}`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (Number.isSafeInteger(schema.minItems) && value.length < schema.minItems) {
      pushError(errors, `${path}: fewer items than minItems ${schema.minItems}`);
    }
    if (Number.isSafeInteger(schema.maxItems) && value.length > schema.maxItems) {
      pushError(errors, `${path}: more items than maxItems ${schema.maxItems}`);
    }
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (deepEqual(value[i], value[j])) {
            pushError(errors, `${path}: duplicate items at ${i} and ${j} (uniqueItems)`);
            i = value.length;
            break;
          }
        }
      }
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => validateAgainst(item, schema.items, `${path}[${i}]`, errors, depth + 1));
    }
  }

  if (isPlainObject(value)) {
    if (Number.isSafeInteger(schema.minProperties) && Object.keys(value).length < schema.minProperties) {
      pushError(errors, `${path}: fewer properties than minProperties ${schema.minProperties}`);
    }
    if (Number.isSafeInteger(schema.maxProperties) && Object.keys(value).length > schema.maxProperties) {
      pushError(errors, `${path}: more properties than maxProperties ${schema.maxProperties}`);
    }
    if (schema.required !== undefined) {
      if (!Array.isArray(schema.required) || schema.required.some((k) => typeof k !== "string")) {
        pushError(errors, `${path}: invalid schema (required must be an array of strings)`);
      } else {
        for (const key of schema.required) {
          if (!Object.hasOwn(value, key)) pushError(errors, `${path}.${key}: required property missing`);
        }
      }
    }
    const properties = isPlainObject(schema.properties) ? schema.properties : null;
    if (properties) {
      for (const [key, sub] of Object.entries(properties)) {
        if (Object.hasOwn(value, key)) validateAgainst(value[key], sub, `${path}.${key}`, errors, depth + 1);
      }
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      const declared = properties ? new Set(Object.keys(properties)) : new Set();
      for (const key of Object.keys(value)) {
        if (declared.has(key)) continue;
        if (schema.additionalProperties === false) {
          pushError(errors, `${path}.${key}: additional property not allowed`);
        } else if (isPlainObject(schema.additionalProperties)) {
          validateAgainst(value[key], schema.additionalProperties, `${path}.${key}`, errors, depth + 1);
        } else {
          pushError(errors, `${path}: invalid schema (additionalProperties must be a boolean or schema)`);
        }
      }
    }
  }

  if (schema.allOf !== undefined) {
    if (!Array.isArray(schema.allOf)) {
      pushError(errors, `${path}: invalid schema (allOf must be an array)`);
    } else {
      schema.allOf.forEach((sub, i) => validateAgainst(value, sub, `${path} (allOf[${i}])`, errors, depth + 1));
    }
  }
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) {
      pushError(errors, `${path}: invalid schema (anyOf must be a non-empty array)`);
    } else if (!schema.anyOf.some((sub) => validateJsonSchemaLite(value, sub).ok)) {
      pushError(errors, `${path}: matches none of anyOf`);
    }
  }
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length === 0) {
      pushError(errors, `${path}: invalid schema (oneOf must be a non-empty array)`);
    } else {
      const matches = schema.oneOf.filter((sub) => validateJsonSchemaLite(value, sub).ok).length;
      if (matches !== 1) pushError(errors, `${path}: matches ${matches} of oneOf (expected exactly 1)`);
    }
  }
  if (schema.not !== undefined && validateJsonSchemaLite(value, schema.not).ok) {
    pushError(errors, `${path}: must not match the "not" schema`);
  }
}

/**
 * Validate `value` against the json-schema-lite subset.
 * Returns { ok, errors } with at most MAX_SCHEMA_ERRORS messages.
 */
export function validateJsonSchemaLite(value, schema) {
  const errors = [];
  validateAgainst(value, schema, "$", errors, 0);
  return { ok: errors.length === 0, errors };
}

function subjectText(subject) {
  if (typeof subject === "string") return subject;
  if (!isPlainObject(subject)) return "";
  for (const key of ["text", "stdout", "output", "content"]) {
    if (typeof subject[key] === "string") return subject[key];
  }
  if (typeof subject.json === "string") return subject.json;
  for (const key of ["text", "stdout", "output", "content"]) {
    if (subject[key] != null) return String(subject[key]);
  }
  return "";
}

function subjectExitCode(subject) {
  if (!isPlainObject(subject)) return null;
  for (const key of ["exitCode", "exit_code", "exitcode", "code"]) {
    if (subject[key] !== undefined && subject[key] !== null) return subject[key];
  }
  return null;
}

function normalizePath(raw) {
  let path = String(raw).trim();
  while (path.startsWith("./")) path = path.slice(2);
  return path;
}

function subjectFileSet(subject) {
  if (!isPlainObject(subject)) return null;
  let raw = subject.files ?? subject.fileList ?? null;
  if (raw == null && (subject.fileExists instanceof Set || Array.isArray(subject.fileExists))) {
    raw = subject.fileExists;
  }
  if (raw == null) return null;
  const out = new Set();
  const add = (key) => { if (key != null) out.add(normalizePath(key)); };
  if (typeof raw === "string") { add(raw); return out; }
  if (raw instanceof Map) { for (const key of raw.keys()) add(key); return out; }
  if (Array.isArray(raw) || raw instanceof Set) { for (const item of raw) add(item); return out; }
  if (isPlainObject(raw)) { for (const key of Object.keys(raw)) add(key); return out; }
  if (typeof raw[Symbol.iterator] === "function") { for (const item of raw) add(item); return out; }
  return null;
}

function extractPath(value, pathSpec) {
  if (typeof pathSpec !== "string" || pathSpec.trim() === "" || pathSpec.trim() === "$") {
    return { found: true, value };
  }
  const tokens = [];
  for (const part of pathSpec.trim().replace(/^\$\.?/, "").split(".")) {
    if (part === "") continue;
    const match = part.match(/^([^[\]]*)((?:\[\d+\])*)$/);
    if (!match) return { found: false, value: undefined };
    if (match[1] !== "") tokens.push(match[1]);
    for (const idx of match[2].match(/\d+/g) ?? []) tokens.push(Number(idx));
  }
  let current = value;
  for (const token of tokens) {
    if (current === null || typeof current !== "object") return { found: false, value: undefined };
    if (typeof token === "number") {
      if (!Array.isArray(current) || token < 0 || token >= current.length) return { found: false, value: undefined };
      current = current[token];
    } else {
      if (!Object.hasOwn(current, token)) return { found: false, value: undefined };
      current = current[token];
    }
  }
  return { found: true, value: current };
}

function firstStringField(spec, fields) {
  for (const field of fields) {
    if (typeof spec[field] === "string") return spec[field];
  }
  return undefined;
}

function makeResult(base, status, diagnostic, cap, extra = {}) {
  return {
    id: base.id,
    type: base.type,
    status,
    pass: status === "pass",
    diagnostic: truncateDiagnostic(diagnostic, cap),
    ...extra,
  };
}

function evaluateJsonSchemaLite(spec, subject, cap) {
  const schema = spec.schema ?? spec.jsonSchema;
  if (schema === undefined || schema === null) {
    return { status: "error", diagnostic: "json-schema-lite requires a schema", extra: {} };
  }

  let value;
  let hasValue = false;
  if (isPlainObject(subject) && Object.hasOwn(subject, "json") && subject.json !== undefined) {
    value = subject.json;
    hasValue = true;
  } else {
    const text = subjectText(subject);
    if (text.trim() === "") {
      return {
        status: "fail",
        diagnostic: "json-schema-lite failed: subject has no JSON value and no JSON text",
        extra: { expected: truncateDiagnostic(safePreview(schema), cap), actual: null },
      };
    }
    try {
      value = JSON.parse(text);
      hasValue = true;
    } catch (err) {
      return {
        status: "fail",
        diagnostic: `json-schema-lite failed: subject text is not valid JSON: ${err?.message ?? err}`,
        extra: { expected: truncateDiagnostic(safePreview(schema), cap), actual: truncateDiagnostic(text, cap) },
      };
    }
  }
  if (!hasValue) {
    return { status: "fail", diagnostic: "json-schema-lite failed: no subject JSON", extra: {} };
  }

  if (spec.path !== undefined) {
    const extracted = extractPath(value, spec.path);
    if (!extracted.found) {
      return {
        status: "fail",
        diagnostic: `json-schema-lite failed: path ${safePreview(String(spec.path))} not present in subject JSON`,
        extra: { expected: truncateDiagnostic(safePreview(schema), cap), actual: null },
      };
    }
    value = extracted.value;
  }

  const { ok, errors } = validateJsonSchemaLite(value, schema);
  if (ok) {
    return {
      status: "pass",
      diagnostic: "json-schema-lite passed",
      extra: { expected: truncateDiagnostic(safePreview(schema), cap), actual: truncateDiagnostic(safePreview(value), cap) },
    };
  }
  const schemaInvalid = errors.some((e) => e.includes("invalid schema") || e.includes("nested too deeply"));
  return {
    status: schemaInvalid ? "error" : "fail",
    diagnostic: `json-schema-lite ${schemaInvalid ? "error" : "failed"}: ${errors.join("; ")}`,
    extra: { expected: truncateDiagnostic(safePreview(schema), cap), actual: truncateDiagnostic(safePreview(value), cap), errors: errors.map((e) => truncateDiagnostic(e, cap)) },
  };
}

function evaluateRegex(spec, subject, cap) {
  const pattern = spec.pattern ?? spec.regex ?? spec.value;
  if (pattern === undefined || pattern === null || pattern === "") {
    return { status: "error", diagnostic: "regex requires a non-empty pattern", extra: {} };
  }
  let re;
  try {
    if (pattern instanceof RegExp) {
      re = spec.flags !== undefined ? new RegExp(pattern.source, spec.flags) : new RegExp(pattern.source, pattern.flags);
    } else {
      re = new RegExp(String(pattern), spec.flags ?? "");
    }
  } catch (err) {
    return { status: "error", diagnostic: `regex error: invalid pattern ${safePreview(String(pattern instanceof RegExp ? pattern : pattern))}: ${err?.message ?? err}`, extra: {} };
  }
  const text = subjectText(subject);
  const expected = truncateDiagnostic(`/${re.source}/${re.flags}`, cap);
  if (re.test(text)) {
    return { status: "pass", diagnostic: `regex matched /${re.source}/${re.flags}`, extra: { expected, actual: truncateDiagnostic(text, cap) } };
  }
  return { status: "fail", diagnostic: `regex /${re.source}/${re.flags} did not match subject text (${text.length} chars)`, extra: { expected, actual: truncateDiagnostic(text, cap) } };
}

function evaluateContains(spec, subject, cap, negate) {
  const needle = firstStringField(spec, ["value", "contains", "substring", "needle", "text"]);
  const label = negate ? "not-contains" : "contains";
  if (needle === undefined || needle === "") {
    return { status: "error", diagnostic: `${label} requires a non-empty value`, extra: {} };
  }
  const text = subjectText(subject);
  const present = text.includes(needle);
  const held = negate ? !present : present;
  if (held) {
    return { status: "pass", diagnostic: `${label} ${negate ? "passed" : "matched"}: ${safePreview(needle)}`, extra: { expected: truncateDiagnostic(needle, cap), actual: truncateDiagnostic(text, cap) } };
  }
  return {
    status: "fail",
    diagnostic: negate
      ? `not-contains failed: subject text contains ${safePreview(needle)}`
      : `contains failed: subject text does not contain ${safePreview(needle)} (${text.length} chars)`,
    extra: { expected: truncateDiagnostic(needle, cap), actual: truncateDiagnostic(text, cap) },
  };
}

function evaluateExitCode(spec, subject, cap) {
  const hasExpected = spec.expected !== undefined || spec.equals !== undefined || spec.value !== undefined || spec.code !== undefined;
  const expected = spec.expected ?? spec.equals ?? spec.value ?? spec.code;
  const hasRange = spec.min !== undefined || spec.max !== undefined;
  if (!hasExpected && !hasRange) {
    return { status: "error", diagnostic: "exit-code requires expected (or min/max)", extra: {} };
  }
  if (hasExpected && !Number.isSafeInteger(expected)) {
    return { status: "error", diagnostic: `exit-code error: expected must be an integer, got ${safePreview(expected)}`, extra: {} };
  }
  if (spec.min !== undefined && !Number.isSafeInteger(spec.min)) {
    return { status: "error", diagnostic: `exit-code error: min must be an integer, got ${safePreview(spec.min)}`, extra: {} };
  }
  if (spec.max !== undefined && !Number.isSafeInteger(spec.max)) {
    return { status: "error", diagnostic: `exit-code error: max must be an integer, got ${safePreview(spec.max)}`, extra: {} };
  }
  const actual = subjectExitCode(subject);
  if (actual === null) {
    return { status: "fail", diagnostic: "exit-code failed: subject has no exit code", extra: { expected: hasExpected ? expected : { min: spec.min ?? null, max: spec.max ?? null }, actual: null } };
  }
  if (!Number.isSafeInteger(actual)) {
    return { status: "fail", diagnostic: `exit-code failed: subject exit code is not an integer (${safePreview(actual)})`, extra: { expected: hasExpected ? expected : { min: spec.min ?? null, max: spec.max ?? null }, actual: truncateDiagnostic(safePreview(actual), cap) } };
  }
  let held;
  let expectation;
  if (hasExpected) {
    held = actual === expected;
    expectation = expected;
  } else {
    held = (spec.min === undefined || actual >= spec.min) && (spec.max === undefined || actual <= spec.max);
    expectation = { min: spec.min ?? null, max: spec.max ?? null };
  }
  if (held) return { status: "pass", diagnostic: `exit-code passed: ${actual}`, extra: { expected: expectation, actual } };
  return {
    status: "fail",
    diagnostic: hasExpected ? `exit-code failed: expected ${expected}, got ${actual}` : `exit-code failed: ${actual} outside ${safePreview(expectation)}`,
    extra: { expected: expectation, actual },
  };
}

function evaluateFileExists(spec, subject, cap) {
  const path = firstStringField(spec, ["path", "file", "target"]);
  if (path === undefined || path.trim() === "") {
    return { status: "error", diagnostic: "file-exists requires a non-empty path", extra: {} };
  }
  const wanted = normalizePath(path);
  const files = subjectFileSet(subject);
  if (files === null) {
    return { status: "fail", diagnostic: `file-exists failed: subject lists no files, so ${safePreview(wanted)} cannot be present`, extra: { expected: truncateDiagnostic(wanted, cap), actual: null } };
  }
  if (files.has(wanted)) {
    return { status: "pass", diagnostic: `file-exists passed: ${wanted}`, extra: { expected: truncateDiagnostic(wanted, cap), actual: true } };
  }
  return {
    status: "fail",
    diagnostic: `file-exists failed: ${wanted} not in subject files (${files.size} listed)`,
    extra: { expected: truncateDiagnostic(wanted, cap), actual: false },
  };
}

function evaluate(spec, subject, cap) {
  if (!isPlainObject(spec)) {
    return { type: "unknown", status: "error", diagnostic: `invalid oracle (expected an object): ${safePreview(spec)}`, extra: {} };
  }
  const type = normalizeType(spec.type ?? spec.kind ?? spec.check);
  if (type === null) {
    const raw = spec.type ?? spec.kind ?? spec.check;
    return {
      type: typeof raw === "string" ? raw : "unknown",
      status: "error",
      diagnostic: raw === undefined ? "invalid oracle: type is required" : `unknown oracle type: ${safePreview(raw)}`,
      extra: {},
    };
  }
  const result = type === "json-schema-lite" ? evaluateJsonSchemaLite(spec, subject, cap)
    : type === "regex" ? evaluateRegex(spec, subject, cap)
    : type === "contains" ? evaluateContains(spec, subject, cap, false)
    : type === "not-contains" ? evaluateContains(spec, subject, cap, true)
    : type === "exit-code" ? evaluateExitCode(spec, subject, cap)
    : evaluateFileExists(spec, subject, cap);
  return { type, ...result };
}

function oracleId(spec, type, index) {
  if (isPlainObject(spec)) {
    if (typeof spec.id === "string" && spec.id !== "") return spec.id;
    if (typeof spec.name === "string" && spec.name !== "") return spec.name;
  }
  return `${type}-${index}`;
}

/** Evaluate a single oracle spec against a subject snapshot. */
export function runOracle(spec, subject = {}, options = {}) {
  const cap = resolveCap(options);
  const evaluated = evaluate(spec, subject ?? {}, cap);
  const index = 0;
  return makeResult(
    { id: oracleId(spec, evaluated.type, index), type: evaluated.type },
    evaluated.status,
    evaluated.diagnostic,
    cap,
    evaluated.extra,
  );
}

/**
 * Evaluate every oracle against `subject` (pure snapshot: text/stdout,
 * json, exitCode, files — all optional). Returns a verdict plus
 * per-result entries and counts; inputs are never mutated.
 *
 * @returns {{verdict: "pass"|"fail",
 *   counts: {total:number, passed:number, failed:number, errors:number},
 *   results: Array<object>, diagnostics: string[]}}
 */
export function runOracles(oracles, subject = {}, options = {}) {
  if (!Array.isArray(oracles)) {
    throw new TypeError("runOracles: oracles must be an array");
  }
  const cap = resolveCap(options);
  const snapshot = subject ?? {};
  const results = oracles.map((spec, index) => {
    const evaluated = evaluate(spec, snapshot, cap);
    return makeResult(
      { id: oracleId(spec, evaluated.type, index), type: evaluated.type },
      evaluated.status,
      evaluated.diagnostic,
      cap,
      evaluated.extra,
    );
  });

  let passed = 0;
  let failed = 0;
  let errors = 0;
  for (const result of results) {
    if (result.status === "pass") passed++;
    else if (result.status === "error") errors++;
    else failed++;
  }
  const counts = { total: results.length, passed, failed, errors };
  return {
    verdict: failed === 0 && errors === 0 ? "pass" : "fail",
    counts,
    results,
    diagnostics: results
      .filter((result) => result.status !== "pass")
      .map((result) => result.diagnostic),
  };
}
