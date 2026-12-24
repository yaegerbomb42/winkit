// Strict contract for child-agent completion reports.
//
// A child agent finishing work reports exactly one JSON object:
//
//   {
//     "status": "done" | "blocked" | "failed",
//     "summary": "one-or-two sentence outcome",
//     "artifacts": ["path/or/url produced", ...],
//     "evidence": ["test output, PR link, log line", ...],
//     "blockers": ["what stopped a blocked/failed child", ...]
//   }
//
// The parent daemon validates the report with validateChildContract()
// before trusting it. Validation is strict and fail-collecting (never
// fail-fast): every detectable problem is reported in a deterministic
// order so the caller can feed repairHints(errors) back to the child for
// a single repair pass. Unknown fields, wrong types, oversized values,
// duplicate entries, and status/blockers contradictions are all errors.
//
// parseChildContract() extracts the report from raw child text (plain
// JSON, a fenced code block, or JSON embedded in prose) using JSON.parse
// only -- never eval -- with size and candidate caps.
//
// Error shape: { code, field, index, message }
//   field: contract field name, null when the error is not field-specific
//          (for unknown_field it is the offending key name)
//   index: array index for per-item errors, otherwise null
//   code:  stable machine-readable string (see validateChildContract)

export const CHILD_CONTRACT_STATUSES = Object.freeze(["done", "blocked", "failed"]);

export const CHILD_CONTRACT_FIELDS = Object.freeze([
  "status",
  "summary",
  "artifacts",
  "evidence",
  "blockers",
]);

export const CHILD_CONTRACT_LIMITS = Object.freeze({
  maxSummaryChars: 2000,
  maxArtifacts: 50,
  maxEvidence: 50,
  maxBlockers: 20,
  maxItemChars: 512,
  // Sum of trimmed summary + every item across all three arrays.
  maxTotalChars: 16384,
  // Raw text handed to parseChildContract().
  maxTextChars: 65536,
  // Fenced blocks / prose brace candidates examined per source kind.
  maxParseCandidates: 8,
});

const ARRAY_LIMITS = Object.freeze({
  artifacts: CHILD_CONTRACT_LIMITS.maxArtifacts,
  evidence: CHILD_CONTRACT_LIMITS.maxEvidence,
  blockers: CHILD_CONTRACT_LIMITS.maxBlockers,
});
const ARRAY_FIELDS = Object.freeze(["artifacts", "evidence", "blockers"]);
const MAX_BRACE_DEPTH = 64;

// C0 controls other than tab / LF / CR are never legitimate in a report.
const BAD_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function err(code, field, index, message) {
  return { code, field, index, message };
}

function describeType(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/**
 * Validate a parsed child-contract value.
 *
 * Returns { ok, value, errors }:
 * - ok=true: `value` is a normalized copy (strings trimmed, arrays
 *   freshly copied, input never mutated) holding exactly the five
 *   contract fields.
 * - ok=false: `value` is null and `errors` lists every problem found,
 *   in deterministic order: unknown fields, missing fields, status,
 *   summary, artifacts, evidence, blockers, total size, then the
 *   status/blockers consistency check.
 *
 * Cross-field invariant: status "done" requires blockers=[], and
 * "blocked"/"failed" require at least one blocker entry. The check is
 * only applied when status and blockers are otherwise well-typed, so a
 * malformed payload does not collect cascading mismatch noise.
 */
export function validateChildContract(input) {
  const errors = [];

  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    errors.push(err(
      "not_object", null, null,
      `child contract must be a single JSON object, got ${describeType(input)}`,
    ));
    return { ok: false, value: null, errors };
  }

  const keys = Object.keys(input);
  for (const key of keys) {
    if (!CHILD_CONTRACT_FIELDS.includes(key)) {
      errors.push(err(
        "unknown_field", key, null,
        `unknown field "${key}"; allowed fields are ${CHILD_CONTRACT_FIELDS.join(", ")}`,
      ));
    }
  }
  if (Object.getOwnPropertySymbols(input).length > 0) {
    errors.push(err(
      "unknown_field", null, null,
      `symbol-keyed fields are not allowed; allowed fields are ${CHILD_CONTRACT_FIELDS.join(", ")}`,
    ));
  }

  for (const field of CHILD_CONTRACT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) {
      errors.push(err(
        "missing_field", field, null,
        `missing required field "${field}"`,
      ));
    }
  }

  // status
  let statusOk = false;
  if (Object.prototype.hasOwnProperty.call(input, "status")) {
    const s = input.status;
    if (typeof s !== "string") {
      errors.push(err(
        "invalid_type", "status", null,
        `"status" must be a string, got ${describeType(s)}`,
      ));
    } else if (!CHILD_CONTRACT_STATUSES.includes(s)) {
      errors.push(err(
        "invalid_status", "status", null,
        `"status" must be exactly one of ${CHILD_CONTRACT_STATUSES.map((x) => `"${x}"`).join(", ")}, got ${JSON.stringify(s)}`,
      ));
    } else {
      statusOk = true;
    }
  }

  // summary
  let summary = null;
  if (Object.prototype.hasOwnProperty.call(input, "summary")) {
    const v = input.summary;
    if (typeof v !== "string") {
      errors.push(err(
        "invalid_type", "summary", null,
        `"summary" must be a string, got ${describeType(v)}`,
      ));
    } else {
      const trimmed = v.trim();
      summary = trimmed;
      if (trimmed.length === 0) {
        errors.push(err(
          "empty_string", "summary", null,
          `"summary" must be a non-empty string`,
        ));
      }
      if (BAD_CONTROL_RE.test(v)) {
        errors.push(err(
          "invalid_characters", "summary", null,
          `"summary" contains control characters; remove them`,
        ));
      }
      if (trimmed.length > CHILD_CONTRACT_LIMITS.maxSummaryChars) {
        errors.push(err(
          "too_long", "summary", null,
          `"summary" is ${trimmed.length} characters; maximum is ${CHILD_CONTRACT_LIMITS.maxSummaryChars}`,
        ));
      }
    }
  }

  // string arrays
  const arrays = {};
  let totalChars = summary !== null ? summary.length : 0;
  for (const field of ARRAY_FIELDS) {
    arrays[field] = null;
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    const v = input[field];
    if (!Array.isArray(v)) {
      errors.push(err(
        "invalid_type", field, null,
        `"${field}" must be an array of strings, got ${describeType(v)}`,
      ));
      continue;
    }
    const limit = ARRAY_LIMITS[field];
    if (v.length > limit) {
      errors.push(err(
        "too_many_items", field, null,
        `"${field}" has ${v.length} entries; maximum is ${limit}`,
      ));
    }
    const seen = new Map(); // trimmed string -> first index
    const items = [];
    let allStrings = true;
    // Indexed loop (not forEach) so sparse-array holes surface as
    // invalid_type at their index instead of being silently dropped.
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      if (typeof item !== "string") {
        allStrings = false;
        errors.push(err(
          "invalid_type", field, i,
          `"${field}[${i}]" must be a string, got ${describeType(item)}`,
        ));
        continue;
      }
      const trimmed = item.trim();
      items.push(trimmed);
      totalChars += trimmed.length;
      if (trimmed.length === 0) {
        errors.push(err(
          "empty_string", field, i,
          `"${field}[${i}]" must be a non-empty string`,
        ));
      }
      if (BAD_CONTROL_RE.test(item) || (field === "artifacts" && /[\r\n]/.test(item))) {
        errors.push(err(
          "invalid_characters", field, i,
          field === "artifacts"
            ? `"${field}[${i}]" contains control or newline characters; artifacts must be single-line strings`
            : `"${field}[${i}]" contains control characters; remove them`,
        ));
      }
      if (trimmed.length > CHILD_CONTRACT_LIMITS.maxItemChars) {
        errors.push(err(
          "too_long", field, i,
          `"${field}[${i}]" is ${trimmed.length} characters; maximum is ${CHILD_CONTRACT_LIMITS.maxItemChars}`,
        ));
      }
      if (trimmed.length > 0 && seen.has(trimmed)) {
        errors.push(err(
          "duplicate_item", field, i,
          `"${field}[${i}]" duplicates "${field}[${seen.get(trimmed)}]"; remove duplicate entries`,
        ));
      } else if (trimmed.length > 0) {
        seen.set(trimmed, i);
      }
    }
    arrays[field] = { items, allStrings };
  }

  if (totalChars > CHILD_CONTRACT_LIMITS.maxTotalChars) {
    errors.push(err(
      "total_too_large", null, null,
      `total size of "summary" plus all array entries is ${totalChars} characters; maximum is ${CHILD_CONTRACT_LIMITS.maxTotalChars}`,
    ));
  }

  // status/blockers consistency (only when both sides are well-typed)
  const blockersInfo = arrays.blockers;
  if (statusOk && blockersInfo && blockersInfo.allStrings) {
    const status = input.status;
    if (status === "done" && blockersInfo.items.length > 0) {
      errors.push(err(
        "status_blockers_mismatch", "blockers", null,
        `"blockers" must be [] when status is "done", got ${blockersInfo.items.length} entr${blockersInfo.items.length === 1 ? "y" : "ies"}`,
      ));
    } else if (status !== "done" && blockersInfo.items.length === 0) {
      errors.push(err(
        "status_blockers_mismatch", "blockers", null,
        `"blockers" must contain at least one entry when status is "${status}"`,
      ));
    }
  }

  if (errors.length > 0) return { ok: false, value: null, errors };

  return {
    ok: true,
    value: {
      status: input.status,
      summary,
      artifacts: arrays.artifacts.items,
      evidence: arrays.evidence.items,
      blockers: arrays.blockers.items,
    },
    errors,
  };
}

/** Convenience boolean wrapper around validateChildContract(). */
export function isValidChildContract(input) {
  return validateChildContract(input).ok;
}

const FIELD_GUIDANCE = Object.freeze({
  status: `"status" must be exactly one of "done", "blocked", or "failed" (lowercase)`,
  summary: `"summary" must be a non-empty string describing the outcome in at most ${CHILD_CONTRACT_LIMITS.maxSummaryChars} characters`,
  artifacts: `"artifacts" must be an array of strings (use [] when nothing was produced)`,
  evidence: `"evidence" must be an array of strings (use [] when there is none)`,
  blockers: `"blockers" must be an array of strings (use [] when status is "done")`,
});

function hintFor(error) {
  const { code, field, index, message } = error;
  const at = index === null || index === undefined ? "" : `[${index}]`;
  switch (code) {
    case "not_object":
      return `Return exactly one JSON object with fields ${CHILD_CONTRACT_FIELDS.join(", ")}; do not return an array, string, or null.`;
    case "unknown_field":
      return field
        ? `Remove unknown field "${field}"; allowed fields are ${CHILD_CONTRACT_FIELDS.join(", ")}.`
        : `Remove symbol-keyed fields; send only ${CHILD_CONTRACT_FIELDS.join(", ")}.`;
    case "missing_field":
      return `Add the missing field ${FIELD_GUIDANCE[field] ?? `"${field}"`}.`;
    case "invalid_status":
      return `Set "status" to exactly one of "done", "blocked", or "failed" (lowercase, no extra words).`;
    case "invalid_type":
      if (field === null) return `Fix the report type: ${message}`;
      if (index !== null && index !== undefined) {
        return `Replace "${field}${at}" with a string; every "${field}" entry must be a string.`;
      }
      return `Fix "${field}": ${FIELD_GUIDANCE[field] ?? message}`;
    case "empty_string":
      if (field === "summary") return `Write a non-empty "summary" describing what happened.`;
      return `Remove empty entries from "${field}"${at ? ` (entry ${at} is empty)` : ""}; every entry must be a non-empty string.`;
    case "invalid_characters":
      return field === "artifacts"
        ? `Remove control and newline characters from "${field}${at}" entries; each artifact must be a single-line string.`
        : `Remove control characters from "${field}${at ? at : ""}".`;
    case "too_long":
      if (field === "summary") {
        return `Shorten "summary" to at most ${CHILD_CONTRACT_LIMITS.maxSummaryChars} characters.`;
      }
      return `Shorten "${field}${at}" to at most ${CHILD_CONTRACT_LIMITS.maxItemChars} characters.`;
    case "too_many_items":
      return `Reduce "${field}" to at most ${ARRAY_LIMITS[field]} entries; keep the most important ones and drop the rest.`;
    case "duplicate_item":
      return `Remove duplicate entries from "${field}"; each entry must be unique.`;
    case "status_blockers_mismatch":
      return typeof message === "string" && message.includes("must be []")
        ? `Set "blockers" to [] when "status" is "done", or change "status" if work remains blocked.`
        : `Add at least one entry to "blockers" describing what stopped you, or change "status" to "done" if you finished.`;
    case "total_too_large":
      return `Shrink the report: "summary" plus all array entries together must be at most ${CHILD_CONTRACT_LIMITS.maxTotalChars} characters; shorten entries or drop low-value ones.`;
    case "empty_text":
      return `Return a completion report: one JSON object with fields ${CHILD_CONTRACT_FIELDS.join(", ")}, optionally inside a \`\`\`json fenced block.`;
    case "text_too_large":
      return `Send a shorter completion report (at most ${CHILD_CONTRACT_LIMITS.maxTextChars} characters of text), keeping only the JSON object.`;
    case "no_json_object":
      return `Return the completion report as a single JSON object with fields ${CHILD_CONTRACT_FIELDS.join(", ")}, optionally inside a \`\`\`json fenced block; brief prose before or after it is fine.`;
    default:
      return field ? `Fix "${field}": ${message}` : `Fix the report: ${message}`;
  }
}

/**
 * Turn validation/parse errors into one-pass repair guidance for the
 * child agent: one deduped, actionable string per distinct
 * (code, field) pair, in first-seen order.
 *
 * Accepts the `errors` array from validateChildContract() or
 * parseChildContract(). Non-arrays yield []; malformed entries are
 * skipped. Returns [] when there is nothing to repair.
 */
export function repairHints(errors) {
  if (!Array.isArray(errors)) return [];
  const hints = [];
  const seen = new Set();
  for (const error of errors) {
    if (!error || typeof error !== "object" || typeof error.code !== "string") continue;
    const key = `${error.code}|${error.field ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hints.push(hintFor(error));
  }
  return hints;
}

// --- Extraction -----------------------------------------------------------

// Balanced {...} slice starting at `start` (text[start] === "{"), aware
// of JSON strings and escapes. Returns the slice, or null when the
// braces never balance (or nesting exceeds MAX_BRACE_DEPTH).
function balancedObjectAt(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      depth += 1;
      if (depth > MAX_BRACE_DEPTH) return null;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

// Candidate JSON texts in priority order: whole text, fenced blocks,
// then balanced brace spans found in prose. Each candidate is deduped.
function collectCandidates(text) {
  const trimmed = text.trim();
  const candidates = [];
  const seen = new Set();
  const push = (raw, source) => {
    if (typeof raw !== "string") return;
    const candidate = raw.trim();
    if (!candidate.startsWith("{") || seen.has(candidate)) return;
    seen.add(candidate);
    candidates.push({ text: candidate, source });
  };

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) push(trimmed, "plain");

  const fenceRe = /```[^\n]*\n([\s\S]*?)```/g;
  let match;
  let fenced = 0;
  while ((match = fenceRe.exec(text)) !== null && fenced < CHILD_CONTRACT_LIMITS.maxParseCandidates) {
    fenced += 1;
    push(match[1], "fenced");
  }

  let prose = 0;
  for (let i = 0; i < text.length && prose < CHILD_CONTRACT_LIMITS.maxParseCandidates; i++) {
    if (text[i] !== "{") continue;
    const slice = balancedObjectAt(text, i);
    if (slice === null) continue;
    prose += 1;
    push(slice, "prose");
  }

  return candidates;
}

/**
 * Extract and validate a child contract from raw child-agent text.
 *
 * Extraction order: whole-text JSON, then fenced code blocks, then
 * balanced {...} spans embedded in prose. Each candidate is parsed
 * with JSON.parse only (never eval) and validated; the first candidate
 * that validates wins. If candidates parse but none validates, the
 * first parseable candidate's validation errors are returned (that is
 * the child's intended payload, and its errors drive repairHints()).
 *
 * Returns { ok, value, errors, source } where source is
 * "plain" | "fenced" | "prose" | null. Parse-level failures use codes
 * invalid_type (non-string input), text_too_large, empty_text, and
 * no_json_object (no candidate was parseable JSON).
 */
export function parseChildContract(text) {
  if (typeof text !== "string") {
    return {
      ok: false,
      value: null,
      source: null,
      errors: [err("invalid_type", null, null, `text must be a string, got ${describeType(text)}`)],
    };
  }
  if (text.length > CHILD_CONTRACT_LIMITS.maxTextChars) {
    return {
      ok: false,
      value: null,
      source: null,
      errors: [err(
        "text_too_large", null, null,
        `text is ${text.length} characters; maximum is ${CHILD_CONTRACT_LIMITS.maxTextChars}`,
      )],
    };
  }
  if (text.trim().length === 0) {
    return {
      ok: false,
      value: null,
      source: null,
      errors: [err("empty_text", null, null, "text is empty; no child contract found")],
    };
  }

  let firstInvalid = null;
  for (const candidate of collectCandidates(text)) {
    let parsed;
    try {
      parsed = JSON.parse(candidate.text);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const result = validateChildContract(parsed);
    if (result.ok) {
      return { ok: true, value: result.value, errors: [], source: candidate.source };
    }
    if (firstInvalid === null) {
      firstInvalid = { errors: result.errors, source: candidate.source };
    }
  }

  if (firstInvalid !== null) {
    return { ok: false, value: null, errors: firstInvalid.errors, source: firstInvalid.source };
  }
  return {
    ok: false,
    value: null,
    source: null,
    errors: [err(
      "no_json_object", null, null,
      "no parseable JSON object found in text",
    )],
  };
}
