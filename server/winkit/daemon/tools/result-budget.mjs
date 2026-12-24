/**
 * Tool-result budget: what a tool result may cost in model context.
 *
 * Before this, the only bound was the registry's 8 MiB hard cap — a 1 MiB
 * terminal stream (~262k tokens at ~4 chars/token) entered context whole,
 * and terminal capture was head-only, so the tail (errors, test summary —
 * the part that decides the next step) was the part lost.
 *
 * Now: a per-result byte budget (default 32 KiB ≈ 8k tokens) enforced at
 * the registry choke point by eliding the longest strings head+tail with
 * an honest marker (bytes elided + how to re-read narrower). Structure,
 * keys, and non-string values are preserved; under-budget results pass
 * through identical. Programmatic callers that need a full read raise or
 * disable the budget per invoke (opts.resultBudgetBytes; null = off) —
 * the 8 MiB memory-safety hard cap still applies either way.
 *
 * Lane H compressor: long strings are first cleaned (ANSI escapes, CR
 * progress residue, duplicate-line and blank-run collapse) and, when the
 * cap still bites, elision preserves error-context windows from the
 * middle — not just head+tail — so the failing assertion survives.
 * Cleaning is disclosed through elidedBytes; null budget = raw read.
 */

export const TOOL_RESULT_BUDGET_BYTES = 32 * 1024;
const MIN_BUDGET_BYTES = 1024;
// Strings at/below this are never elided: eliding them saves nothing
// against the marker cost and only destroys small structured fields.
const MIN_ELIDE_CHARS = 512;

const marker = (elided, total) =>
  `\n…[winkit elided ${elided} bytes of ${total}; re-run narrower (head/tail, grep, limit/offset) to see the middle]…\n`;

/** Head+tail elision to at most maxChars (60% head / 40% tail: setup and
 * first error up front, summary/verdict at the end). Marker included in
 * the cap. Input at/under cap returned unchanged. */
export function elideMiddle(text, maxChars) {
  const s = String(text ?? "");
  const cap = Math.floor(maxChars);
  if (!Number.isFinite(cap) || cap <= 0 || s.length <= cap) return s;
  // Marker length depends on the elided count; iterate once to fixpoint.
  let keep = cap - marker(s.length, s.length).length;
  if (keep < 2) keep = 2;
  let elided = s.length - keep;
  keep = cap - marker(elided, s.length).length;
  if (keep < 2) keep = 2;
  elided = s.length - keep;
  const head = Math.ceil(keep * 0.6), tail = keep - head;
  return s.slice(0, head) + marker(elided, s.length) + (tail ? s.slice(-tail) : "");
}

/** Streaming output capture that keeps the true head+tail within capBytes
 * instead of head-only truncation. Counts every byte seen so the marker
 * and `truncated` stay honest. Memory bounded by capBytes + one chunk. */
export function createOutputCollector(capBytes) {
  const cap = Math.max(1024, Math.floor(capBytes) || 1024);
  const headCap = Math.ceil(cap * 0.6), tailCap = cap - headCap;
  let head = Buffer.alloc(0), tail = Buffer.alloc(0), totalBytes = 0;
  return {
    push(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ""), "utf8");
      if (!buf.length) return;
      totalBytes += buf.length;
      let rest = buf;
      if (head.length < headCap) {
        const take = Math.min(headCap - head.length, rest.length);
        head = Buffer.concat([head, rest.subarray(0, take)]);
        rest = rest.subarray(take);
      }
      if (rest.length) {
        tail = Buffer.concat([tail, rest]);
        if (tail.length > tailCap) tail = tail.subarray(tail.length - tailCap);
      }
    },
    get totalBytes() { return totalBytes; },
    get truncated() { return totalBytes > head.length + tail.length; },
    text() {
      if (!this.truncated) return Buffer.concat([head, tail]).toString("utf8");
      const elided = totalBytes - head.length - tail.length;
      return head.toString("utf8") + marker(elided, totalBytes) + tail.toString("utf8");
    },
  };
}


const ESC_CHAR = String.fromCharCode(27), BEL_CHAR = String.fromCharCode(7);
const ANSI_RE = new RegExp(ESC_CHAR + "(?:\\[[0-?]*[ -/]*[@-~]|\\][^" + BEL_CHAR + ESC_CHAR + "]*(?:" + BEL_CHAR + "|" + ESC_CHAR + "\\\\)|[@-Z\\\\-_])", "g");
const COMPRESS_MIN_CHARS = 1024;

/**
 * Clean one long tool-output string: strip ANSI CSI/OSC escapes, keep
 * only the final CR-progress segment per line, collapse runs of >=3
 * identical lines and >=3 blank lines (with an honest count marker).
 * Short strings pass through unchanged — exact small output is data.
 * Returns { text, savedBytes }.
 */
export function compressToolOutputText(text) {
  const s = String(text ?? "");
  if (s.length < COMPRESS_MIN_CHARS) return { text: s, savedBytes: 0 };
  const noAnsi = s.replace(ANSI_RE, "");
  const lines = noAnsi.split("\n").map((line) => {
    const parts = line.split("\r");
    return parts.at(-1);
  });
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let j = i + 1;
    while (j < lines.length && lines[j] === lines[i]) j++;
    const run = j - i;
    if (run >= 3 && lines[i].trim() === "") {
      out.push("");
    } else if (run >= 3) {
      out.push(lines[i], `…[winkit: previous line repeated ${run}× total]…`);
    } else {
      for (let k = i; k < j; k++) out.push(lines[k]);
    }
    i = j;
  }
  const cleaned = out.join("\n");
  return { text: cleaned, savedBytes: Math.max(0, s.length - cleaned.length) };
}

const ERROR_LINE_RE = /\b(error|exception|fail(?:ed|ure|s)?|fatal|panic|assertionerror|traceback|denied|timeout)\b/i;

/**
 * Head+tail elision that also preserves error-context windows (±2 lines
 * around error-looking lines in the elided middle). Falls back to plain
 * elideMiddle when no middle error context exists. Result <= maxChars.
 */
export function elideWithErrorContext(text, maxChars) {
  const s = String(text ?? "");
  const cap = Math.floor(maxChars);
  if (!Number.isFinite(cap) || cap <= 0 || s.length <= cap) return s;
  const headLen = Math.ceil(cap * 0.35), tailLen = Math.ceil(cap * 0.25);
  const middle = s.slice(headLen, s.length - tailLen);
  const lines = middle.split("\n");
  const keep = new Set();
  lines.forEach((line, idx) => {
    if (ERROR_LINE_RE.test(line))
      for (let k = Math.max(0, idx - 2); k <= Math.min(lines.length - 1, idx + 2); k++) keep.add(k);
  });
  if (!keep.size) return elideMiddle(s, cap);
  let ctx = [...keep].sort((a, b) => a - b).map((idx) => lines[idx]).join("\n");
  const ctxCap = Math.max(256, cap - headLen - tailLen - 320);
  if (ctx.length > ctxCap) ctx = elideMiddle(ctx, ctxCap);
  const elided = s.length - headLen - tailLen - ctx.length;
  const body = s.slice(0, headLen) + marker(elided, s.length) +
    "[error context]\n" + ctx + "\n[/error context]\n…[tail follows]…\n" +
    s.slice(-tailLen);
  return body.length <= cap ? body : elideMiddle(body, cap);
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Byte estimate matching registry measureToolValue (string lengths +
 * key lengths + 8 per scalar), so budget and hard cap agree. */
export function estimateResultBytes(value) {
  let bytes = 0;
  const seen = new Set(), stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "string") bytes += v.length;
    else if (typeof v === "number" || typeof v === "boolean" || v == null) bytes += 8;
    else if (Array.isArray(v) || isObj(v)) {
      if (seen.has(v)) continue;
      seen.add(v);
      if (Array.isArray(v)) for (const item of v) stack.push(item);
      else for (const k of Object.keys(v)) { bytes += k.length; stack.push(v[k]); }
    } else bytes += 16;
  }
  return bytes;
}

/**
 * Fit a tool result into maxBytes by repeatedly eliding its longest
 * string head+tail. Returns { result, bytes, originalBytes, elidedBytes }.
 * Under budget (or maxBytes null/non-finite): result returned identical.
 * Never mutates the input. If no string is elidable enough to fit (many
 * small fields), returns the smallest honest form and bytes > maxBytes —
 * caller discloses via elidedBytes; structure is never silently dropped.
 */
export function budgetToolResult(result, { maxBytes = TOOL_RESULT_BUDGET_BYTES } = {}) {
  const originalBytes = estimateResultBytes(result);
  if (maxBytes == null || !Number.isFinite(maxBytes))
    return { result, bytes: originalBytes, originalBytes, elidedBytes: 0 };
  const budget = Math.max(MIN_BUDGET_BYTES, Math.floor(maxBytes));
  // Fast path: under budget with no long string to clean -> identical
  // object (also keeps cyclic/odd values out of the clone below).
  if (originalBytes <= budget) {
    let hasLong = false;
    const seenScan = new Set(), stackScan = [result];
    while (stackScan.length && !hasLong) {
      const v = stackScan.pop();
      if (typeof v === "string") hasLong = v.length >= COMPRESS_MIN_CHARS;
      else if (Array.isArray(v) || isObj(v)) {
        if (seenScan.has(v)) continue;
        seenScan.add(v);
        if (Array.isArray(v)) for (const item of v) stackScan.push(item);
        else for (const k of Object.keys(v)) stackScan.push(v[k]);
      }
    }
    if (!hasLong) return { result, bytes: originalBytes, originalBytes, elidedBytes: 0 };
  }

  // Clone with string slots addressable for elision (input never mutated).
  const slots = []; // { parent, key, value }
  const clone = (v) => {
    if (Array.isArray(v)) {
      const out = v.map(clone);
      out.forEach((item, i) => { if (typeof item === "string") slots.push({ parent: out, key: i }); });
      return out;
    }
    if (isObj(v)) {
      const out = {};
      for (const k of Object.keys(v)) {
        out[k] = clone(v[k]);
        if (typeof out[k] === "string") slots.push({ parent: out, key: k });
      }
      return out;
    }
    return v;
  };
  let out = clone(result);
  if (typeof out === "string") slots.push({ parent: null, key: null });

  // Compressor pass: clean long strings (ANSI/noise) before any elision.
  let cleanedAny = false;
  for (const s of slots) {
    const v = s.parent ? s.parent[s.key] : out;
    if (typeof v !== "string") continue;
    const { text: cleaned, savedBytes } = compressToolOutputText(v);
    if (savedBytes > 0) {
      cleanedAny = true;
      if (s.parent) s.parent[s.key] = cleaned; else out = cleaned;
    }
  }
  let bytes = estimateResultBytes(out);
  if (bytes <= budget) {
    if (!cleanedAny)
      return { result, bytes: originalBytes, originalBytes, elidedBytes: 0 };
    return { result: out, bytes, originalBytes, elidedBytes: originalBytes - bytes };
  }
  while (bytes > budget) {
    let longest = null;
    for (const s of slots) {
      const v = s.parent ? s.parent[s.key] : out;
      if (typeof v === "string" && v.length > MIN_ELIDE_CHARS &&
          (!longest || v.length > longest.len)) longest = { slot: s, len: v.length };
    }
    if (!longest) break;
    const over = bytes - budget;
    // Cut the longest string by the overage (plus marker), floor at
    // MIN_ELIDE_CHARS so repeated passes converge instead of thrashing.
    const target = Math.max(MIN_ELIDE_CHARS, longest.len - over - 128);
    const v = longest.slot.parent ? longest.slot.parent[longest.slot.key] : out;
    const elided = elideWithErrorContext(v, target);
    if (elided.length >= v.length) break;
    if (longest.slot.parent) longest.slot.parent[longest.slot.key] = elided;
    else out = elided;
    bytes -= v.length - elided.length;
  }
  const finalBytes = estimateResultBytes(out);
  return { result: out, bytes: finalBytes, originalBytes, elidedBytes: originalBytes - finalBytes };
}
