// Pillar wiring (2026-12-19): live call-site glue for pillars 1-3.
// Pure helpers; the daemon monolith owns when they run. Every hook is
// flag-gated by the caller (WINKIT_PILLAR1/2/3=off => legacy behavior).
import crypto from "node:crypto";
import { sliceToolResult, compileContext, estimateTokens, isProtectedLine,
  SliceMemo, sliceMemoKey, PILLAR2_CONSTANTS } from "./pillar2.mjs";
import { ContextOS, ContextSession, SwapStore, contextOsEnabled } from "./context-os.mjs";
export { ContextOS, ContextSession, contextOsEnabled } from "./context-os.mjs";
export { CONTEXT_OS_TOOLS, dispatchContextTool, joinContextChild }
  from "./context-os-tools.mjs";
export { MultiContextManager, benchmarkMultiContext, resolveTurnCap,
  TURN_CAP } from "./multi-context.mjs";
import { MultiContextManager, compactSummary } from "./multi-context.mjs";
/** Plug/play multi-context manager under one hard per-turn cap (32k
 *  default, 64k ceiling). WINKIT_CONTEXT_OS=off => null (legacy). */
export function createMultiContext({ turnCapTokens = 32_000, env = process.env } = {}) {
  if (!contextOsEnabled(env)) return null;
  return new MultiContextManager({ turnCapTokens });
}

// ---------- 0. Real plugs + stale elision + stable prefix (lane B) ----------
// Clean-room patterns: Claude Code orders requests stable-first
// (system/tools/project, then volatile conversation) because prompt
// caching matches exact prefixes, and clears re-fetchable tool results;
// OpenCode compaction summarizes older history while keeping ~15k recent
// tokens verbatim, and prunes tool output only when the reclaimable bulk
// is large. Winkit's own code below; no competitor code/text copied.

const sha256Hex = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

const RUN_PLUGS = Object.freeze([
  // [id, kind, priority, budgetTokens, default page kind]
  ["task", "task", 10, 8_000, "goal"],
  ["tools", "tools", 9, 8_000, "system"],
  ["memory", "memory", 9, 16_000, "fact"],
  ["repo", "repo", 8, 32_000, "code"],
  ["chat", "chat", 7, 16_000, "journal"],
  ["docs", "docs", 6, 16_000, "file"],
]);

/**
 * Really plug the run's context sources into the manager (the manager
 * previously existed with zero plug() calls outside tests, so the view
 * was always honestly empty). Idempotent per workspace: re-plugging an
 * existing id ingests into it (global dedupe makes repeats free).
 * Sources: string | string[] | [{kind,text,key}] per plug id. Returns
 * the manager view (no bodies), or null when the manager is off.
 */
export function plugRunContexts(manager, sources = {}) {
  if (!manager) return null;
  for (const [id, kind, priority, budgetTokens, pageKind] of RUN_PLUGS) {
    const raw = sources?.[id];
    if (raw == null || raw === "") continue;
    try {
      manager.plug({ id, kind, priority, budgetTokens });
    } catch (e) {
      if (e?.code !== "EXISTS") throw e;
    }
    const items = (Array.isArray(raw) ? raw : [raw])
      .map((item) => typeof item === "string"
        ? { kind: pageKind, text: item, key: id }
        : { kind: item?.kind ?? pageKind, text: item?.text ?? item?.content ?? "",
            key: item?.key ?? id, pinned: item?.pinned ?? null,
            source: item?.source ?? id })
      .filter((item) => String(item.text).trim());
    if (items.length) manager.ingest(id, items);
  }
  return manager.view();
}

/** Deterministic summary stub for one stale tool result. Protected
 *  lines (errors/exit codes/test totals) survive verbatim; the rest is
 *  an extractive compactSummary under a hard budget. Same bytes in =>
 *  same stub out, every later turn (cache-stable after the batch). */
export function staleToolResultStub(text, { maxTokens = 160 } = {}) {
  const raw = String(text ?? "");
  const protectedLines = [...new Set(raw.split("\n").filter(isProtectedLine))]
    .slice(0, 6);
  const summary = compactSummary(raw, Math.max(32, maxTokens - 48));
  const stub = `[pillar2 stale tool result elided: ~${estimateTokens(raw)} tokens, `
    + `sha256:${sha256Hex(raw).slice(0, 12)}; older than the recent tail — `
    + `re-run/re-read for exact bytes]\n${summary}`
    + (protectedLines.length ? "\n" + protectedLines.join("\n") : "");
  return stub;
}

/**
 * Batch elision of stale tool results (history-level, above the
 * per-result slicer): results older than the recent tail
 * (keepRecentTokens of history, OpenCode's ~15k) collapse to summary
 * stubs, but ONLY when the reclaimable bulk clears minSavedTokens —
 * eliding one result per turn would churn the cached prefix every
 * turn; a rare batch pays one cache rebuild for a large saving.
 * Recent tail, small results, and already-elided stubs ride verbatim.
 * Provider-bound copy only; identity return when nothing elides.
 */
export function elideStaleToolResults(req, {
  keepRecentTokens = Number(process.env.WINKIT_STALE_KEEP_RECENT_TOKENS) > 0
    ? Number(process.env.WINKIT_STALE_KEEP_RECENT_TOKENS) : 15_000,
  minResultTokens = 512,
  minSavedTokens = Number(process.env.WINKIT_STALE_MIN_SAVED_TOKENS) > 0
    ? Number(process.env.WINKIT_STALE_MIN_SAVED_TOKENS) : 8_192,
} = {}) {
  const none = { req, staleElided: 0, savedTokens: 0 };
  if (!req || !Array.isArray(req.messages)) return none;
  // Walk backwards: everything inside the recent-token tail is hot.
  let tail = 0;
  const hot = new Set();
  for (let i = req.messages.length - 1; i >= 0 && tail < keepRecentTokens; i--) {
    hot.add(i);
    for (const b of req.messages[i].content || [])
      tail += estimateTokens(b.text || JSON.stringify(b.input || ""));
  }
  const candidates = [];
  let reclaimable = 0;
  req.messages.forEach((m, i) => {
    if (hot.has(i)) return;
    (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.includes("[pillar2 stale tool result elided:")) return;
      const rawTokens = estimateTokens(b.text);
      if (rawTokens <= minResultTokens) return;
      const stub = staleToolResultStub(b.text);
      const saved = rawTokens - estimateTokens(stub);
      if (saved <= 0 || estimateTokens(stub) >= rawTokens / 2) return;
      candidates.push({ i, j, stub, saved });
      reclaimable += saved;
    });
  });
  if (!candidates.length || reclaimable < minSavedTokens) return none;
  const messages = req.messages.slice();
  for (const c of candidates) {
    if (messages[c.i] === req.messages[c.i])
      messages[c.i] = { ...req.messages[c.i],
        content: req.messages[c.i].content.slice() };
    messages[c.i].content[c.j] = { ...messages[c.i].content[c.j], text: c.stub };
  }
  return { req: { ...req, messages }, staleElided: candidates.length,
    savedTokens: reclaimable };
}

const canonicalKeys = (value, depth = 0) => {
  if (!value || typeof value !== "object" || depth > 24) return value;
  if (Array.isArray(value)) return value.map((v) => canonicalKeys(v, depth + 1));
  return Object.fromEntries(Object.keys(value).sort()
    .map((k) => [k, canonicalKeys(value[k], depth + 1)]));
};

/**
 * Prompt-cache-friendly stable prefix: deterministic tool order (by
 * name) + canonical schema key order, and volatile system blocks
 * (per-turn brain context, run-correlation tag) moved after every
 * stable layer. Returns the prefix hash/tokens over tools + stable
 * system so callers/tests can prove two turns share a cache prefix
 * even when the volatile tail differs. Identity when already stable.
 */
export function stablePrefixRequest(req) {
  if (!req || typeof req !== "object")
    return { req, toolsReordered: 0, systemReordered: 0, prefixHash: null, prefixTokens: 0 };
  let tools = Array.isArray(req.tools) ? req.tools : null;
  let toolsReordered = 0;
  if (tools && tools.length) {
    const sorted = tools.map((t) => t && typeof t === "object"
      ? { ...t, ...(t.inputSchema ? { inputSchema: canonicalKeys(t.inputSchema) } : {}) }
      : t).sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? "")));
    if (JSON.stringify(sorted) !== JSON.stringify(tools)) {
      tools = sorted;
      toolsReordered = 1;
    } else tools = req.tools;
  }
  let system = typeof req.system === "string" ? req.system : null;
  let systemReordered = 0;
  let stableSystem = system ?? "";
  if (system) {
    const volatile = [];
    let rest = system.replace(
      /\n*<winkit_brain_context>[\s\S]*?<\/winkit_brain_context>/g,
      (m) => { volatile.push(m.trim()); return ""; });
    rest = rest.replace(/\n*<winkit_run:[^>\s]+>/g,
      (m) => { volatile.push(m.trim()); return ""; });
    rest = rest.replace(/\n{3,}/g, "\n\n").trimEnd();
    stableSystem = rest;
    const next = volatile.length ? rest + "\n\n" + volatile.join("\n\n") : system;
    if (next !== system) { system = next; systemReordered = 1; }
  }
  const prefixText = JSON.stringify(tools ?? []) + "\n" + stableSystem;
  const changed = toolsReordered || systemReordered;
  return {
    req: changed ? { ...req, ...(tools ? { tools } : {}),
      ...(system != null ? { system } : {}) } : req,
    toolsReordered, systemReordered,
    prefixHash: sha256Hex(prefixText),
    prefixTokens: estimateTokens(prefixText),
  };
}

export const pillarEnabled = (n, env = process.env) =>
  env[`WINKIT_PILLAR${n}`] !== "off";

// ---------- 1. HonestyLedger <-> connector mutations ----------
// Receipts carry only ids/status, never bodies or secrets. verifyReceipt
// is the natural check: a claimed success without a matching receipt
// shape stays UNCERTAIN instead of COMMITTED.
export function connectorReceipt(service, action, result) {
  const r = result && typeof result === "object" ? result : {};
  const id = r.id ?? r.number ?? r.html_url ?? r.sha ?? r.messageId ?? null;
  const receipt = { service, action, id: id == null ? null : String(id).slice(0, 200) };
  if (r.merged === true) receipt.merged = true;
  if (r.deleted === true) receipt.deleted = true;
  if (typeof r.state === "string") receipt.state = r.state;
  return receipt;
}
export const connectorVerifyReceipt = (service, action) => (receipt, _key, outcome) => {
  if (!receipt || receipt.service !== service || receipt.action !== action) return false;
  if (outcome === "negative") return receipt.rejected === true;
  return receipt.id != null || receipt.merged === true || receipt.deleted === true ||
    receipt.state != null;
};
/** Errors that prove the effect never happened vs ambiguous failures. */
export function classifyConnectorError(e) {
  const m = String(e?.message ?? e);
  if (/^(unauthorized|forbidden|payment_required|validation_failed|not_found|rate_limited)\b/.test(m) ||
      /needs |is not connected|unknown connector|unknown connector action|not available on/.test(m) ||
      /\(HTTP (400|401|403|404|409|422|429)\)/.test(m)) return "rejected";
  return "unknown"; // network loss / 5xx: effect may or may not have landed
}
/**
 * Run one external mutation through the ledger. invoke() performs the
 * real call and returns its result. Duplicate stepId+payload returns the
 * prior record without re-invoking; ambiguous failure throws an
 * UNCERTAIN error (never silently retryable success/failure).
 */
export async function executeViaLedger({ ledger, service, action, args = {},
  runId = "connector", stepId, invoke }) {
  if (!ledger) return invoke();
  let result = null, failure = null;
  const rec = await ledger.execute({
    runId, stepId, payload: { service, action }, args,
    invoke: async () => {
      try {
        result = await invoke();
        return { confirmedSuccess: true, receipt: connectorReceipt(service, action, result) };
      } catch (e) {
        failure = e;
        if (classifyConnectorError(e) === "rejected")
          return { confirmedRejectedBeforeEffect: true,
            receipt: { service, action, rejected: true } };
        throw e; // ledger records UNCERTAIN
      }
    },
  });
  if (rec.state === "COMMITTED") {
    // Fresh commit returns the live result; a deduped repeat has none.
    return result ?? { deduped: true, ledgerState: rec.state, key: rec.key };
  }
  if (rec.state === "ABORTED" && failure) throw failure;
  const err = new Error(
    `${service} ${action} outcome is ${rec.state}: the external effect may or may not ` +
    `have happened. Do not retry blindly; reconcile ledger key ${rec.key} first.`);
  err.code = "LEDGER_UNCERTAIN"; err.ledgerState = rec.state; err.ledgerKey = rec.key;
  throw err;
}

// ---------- 2. Pillar 2 slicer / context compiler in the chain path ----------
// Per-tool-result economy before the request reaches the provider:
// lossless duplicate elision, then deterministic slicing of oversized
// results. Slice results are memoized by content hash, so the same
// history reslices to identical bytes even as the user query changes —
// the cached prefix stays byte-stable across turns. Protected
// constraint lines (errors, exit codes, test totals) survive verbatim.
// Stateless-path memo (no workspace economy): same byte-stability
// guarantee as ToolEconomy.slice — first query wins per content hash.
const statelessMemo = new SliceMemo();
const sha256 = (t) => crypto.createHash("sha256").update(t).digest("hex");

export function sliceRequestToolResults(req, { economy = null, query = "",
  thresholdTokens = Number(process.env.WINKIT_SLICE_THRESHOLD_TOKENS) > 0
    ? Number(process.env.WINKIT_SLICE_THRESHOLD_TOKENS) : 4000,
  dedupeMinTokens = 256,
  inputThresholdTokens = Number(process.env.WINKIT_INPUT_ELIDE_THRESHOLD_TOKENS) > 0
    ? Number(process.env.WINKIT_INPUT_ELIDE_THRESHOLD_TOKENS) : 1500,
  jsonMinifyMinTokens = Number(process.env.WINKIT_JSON_MINIFY_MIN_TOKENS) > 0
    ? Number(process.env.WINKIT_JSON_MINIFY_MIN_TOKENS) : 256,
  ansiStripMinSavedTokens = Number(process.env.WINKIT_ANSI_STRIP_MIN_SAVED_TOKENS) > 0
    ? Number(process.env.WINKIT_ANSI_STRIP_MIN_SAVED_TOKENS) : 16,
  base64ElideMinSavedTokens =
    Number(process.env.WINKIT_BASE64_ELIDE_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_BASE64_ELIDE_MIN_SAVED_TOKENS) : 64,
  repeatCollapseMinSavedTokens =
    Number(process.env.WINKIT_REPEAT_COLLAPSE_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_REPEAT_COLLAPSE_MIN_SAVED_TOKENS) : 64,
  pathPrefixMinSavedTokens =
    Number(process.env.WINKIT_PATH_PREFIX_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_PATH_PREFIX_MIN_SAVED_TOKENS) : 64,
  linePrefixMinSavedTokens =
    Number(process.env.WINKIT_LINE_PREFIX_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_LINE_PREFIX_MIN_SAVED_TOKENS) : 64,
  dictMinSavedTokens =
    Number(process.env.WINKIT_DICT_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_DICT_MIN_SAVED_TOKENS) : 64,
  templateMinSavedTokens =
    Number(process.env.WINKIT_TEMPLATE_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_TEMPLATE_MIN_SAVED_TOKENS) : 64,
  wsCollapseMinSavedTokens =
    Number(process.env.WINKIT_WS_COLLAPSE_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_WS_COLLAPSE_MIN_SAVED_TOKENS) : 64,
  jsonKeyMinSavedTokens =
    Number(process.env.WINKIT_JSON_KEY_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_JSON_KEY_MIN_SAVED_TOKENS) : 64,
  jsonValueMinSavedTokens =
    Number(process.env.WINKIT_JSON_VALUE_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_JSON_VALUE_MIN_SAVED_TOKENS) : 64,
  hexdumpMinSavedTokens =
    Number(process.env.WINKIT_HEXDUMP_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_HEXDUMP_MIN_SAVED_TOKENS) : 64,
  lineNumberMinSavedTokens =
    Number(process.env.WINKIT_LINE_NUMBER_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_LINE_NUMBER_MIN_SAVED_TOKENS) : 64,
  csvMinSavedTokens =
    Number(process.env.WINKIT_CSV_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_CSV_MIN_SAVED_TOKENS) : 64,
  markupMinSavedTokens =
    Number(process.env.WINKIT_MARKUP_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_MARKUP_MIN_SAVED_TOKENS) : 64,
  formMinSavedTokens =
    Number(process.env.WINKIT_FORM_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_FORM_MIN_SAVED_TOKENS) : 64,
  sqlMinSavedTokens =
    Number(process.env.WINKIT_SQL_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_SQL_MIN_SAVED_TOKENS) : 64,
  pyReprMinSavedTokens =
    Number(process.env.WINKIT_PY_REPR_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_PY_REPR_MIN_SAVED_TOKENS) : 64,
  cargoMinSavedTokens =
    Number(process.env.WINKIT_CARGO_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_CARGO_MIN_SAVED_TOKENS) : 64,
  pytestMinSavedTokens =
    Number(process.env.WINKIT_PYTEST_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_PYTEST_MIN_SAVED_TOKENS) : 64,
  dockerMinSavedTokens =
    Number(process.env.WINKIT_DOCKER_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_DOCKER_MIN_SAVED_TOKENS) : 64,
  systemdMinSavedTokens =
    Number(process.env.WINKIT_SYSTEMD_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_SYSTEMD_MIN_SAVED_TOKENS) : 64,
  lsMinSavedTokens =
    Number(process.env.WINKIT_LS_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_LS_MIN_SAVED_TOKENS) : 64,
  psMinSavedTokens =
    Number(process.env.WINKIT_PS_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_PS_MIN_SAVED_TOKENS) : 64,
  topMinSavedTokens =
    Number(process.env.WINKIT_TOP_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_TOP_MIN_SAVED_TOKENS) : 64,
  netstatMinSavedTokens =
    Number(process.env.WINKIT_NETSTAT_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_NETSTAT_MIN_SAVED_TOKENS) : 64,
  lsofMinSavedTokens =
    Number(process.env.WINKIT_LSOF_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_LSOF_MIN_SAVED_TOKENS) : 64,
  timersMinSavedTokens =
    Number(process.env.WINKIT_TIMERS_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_TIMERS_MIN_SAVED_TOKENS) : 64,
  iptablesMinSavedTokens =
    Number(process.env.WINKIT_IPTABLES_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_IPTABLES_MIN_SAVED_TOKENS) : 64,
  tarMinSavedTokens =
    Number(process.env.WINKIT_TAR_MIN_SAVED_TOKENS) > 0
      ? Number(process.env.WINKIT_TAR_MIN_SAVED_TOKENS) : 64,
  imageKeepRecent = Number.isFinite(Number(process.env.WINKIT_IMAGE_KEEP_RECENT))
    && process.env.WINKIT_IMAGE_KEEP_RECENT !== undefined
    && Number(process.env.WINKIT_IMAGE_KEEP_RECENT) >= 0
    ? Math.floor(Number(process.env.WINKIT_IMAGE_KEEP_RECENT)) : 3 } = {}) {
  if (!req || !Array.isArray(req.messages))
    return { req, sliced: 0, deduped: 0, inputElided: 0, imagesElided: 0,
      jsonMinified: 0, ansiStripped: 0, base64Elided: 0, repeatCollapsed: 0,
      pathPrefixFactored: 0, linePrefixFactored: 0, dictFactored: 0,
      templateFactored: 0, wsCollapsed: 0, jsonKeysFactored: 0,
      jsonValuesFactored: 0, hexdumpFactored: 0, lineNumbersFactored: 0,
      ndjsonFactored: 0, csvFactored: 0, markupFactored: 0, formFactored: 0,
      sqlFactored: 0, pyReprFactored: 0, cargoFactored: 0,
      pytestFactored: 0, dockerFactored: 0, systemdFactored: 0,
      lsFactored: 0, psFactored: 0, topFactored: 0, netstatFactored: 0,
      lsofFactored: 0, timersFactored: 0, iptablesFactored: 0,
      tarFactored: 0, staleElided: 0, prefixStable: 0,
      prefixHash: null, prefixTokens: 0,
      savedTokens: 0 };
  let sliced = 0, deduped = 0, inputElided = 0, imagesElided = 0,
    jsonMinified = 0, ansiStripped = 0, base64Elided = 0, repeatCollapsed = 0,
    pathPrefixFactored = 0, linePrefixFactored = 0, dictFactored = 0,
    templateFactored = 0, wsCollapsed = 0, jsonKeysFactored = 0,
    jsonValuesFactored = 0, hexdumpFactored = 0, lineNumbersFactored = 0,
    ndjsonFactored = 0, csvFactored = 0, markupFactored = 0, formFactored = 0,
    sqlFactored = 0, pyReprFactored = 0, cargoFactored = 0,
    pytestFactored = 0, dockerFactored = 0, systemdFactored = 0,
    lsFactored = 0, psFactored = 0, topFactored = 0, netstatFactored = 0,
    lsofFactored = 0, timersFactored = 0, iptablesFactored = 0,
    tarFactored = 0, staleElided = 0, prefixStable = 0,
    prefixHash = null, prefixTokens = 0,
    savedTokens = 0, messages = null;
  const replaceBlock = (i, j, text) => {
    if (!messages) messages = req.messages.slice();
    if (messages[i] === req.messages[i])
      messages[i] = { ...req.messages[i], content: req.messages[i].content.slice() };
    messages[i].content[j] = { ...req.messages[i].content[j], text };
  };
  // 0a. ANSI/control-sequence strip. Measured 2026-12-23: a colored
  // test-runner/build tool result = 13,304 B / ~3,326 tok with 1,177
  // ESC sequences (CSI color/cursor, OSC hyperlink/title) + 176 CR
  // progress redraws resent verbatim every turn; steps 0-4 saved 0.
  // Terminals render only the visible text, so strip CSI/OSC/DCS/APC
  // and other ESC sequences + stray C0 controls, normalize CRLF, and
  // collapse bare-CR overwrites with terminal overlay semantics (a
  // short overwrite keeps the visible tail). Visible text — protected
  // lines included — survives verbatim; only the final progress frame
  // is kept, which is what the user saw. Runs before JSON minify and
  // dedupe so a colored copy dedupes against its plain copy and
  // colored pretty-JSON can still minify. Deterministic (cache-stable
  // prefix), provider-bound copy only. Under the min-savings floor the
  // result rides verbatim, so small raw-code debugging output (where
  // the codes ARE the evidence) is never destroyed for pennies.
  const stripAnsi = (text) => {
    if (!text.includes("\x1b") && !text.includes("\r")) return null;
    let out = text
      .replace(/\x1b[\]PX^_][\s\S]*?(?:\x07|\x1b\\|$)/g, "") // OSC/DCS/APC/PM/SOS
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") // CSI
      .replace(/\x1b[ -/]*[0-~]/g, "") // other ESC (charset, RIS, ...)
      .replace(/\x1b/g, "") // lone trailing ESC
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "") // stray C0/DEL
      .replace(/\r\n/g, "\n");
    if (out.includes("\r"))
      out = out.split("\n").map((line) => {
        if (!line.includes("\r")) return line;
        const canvas = [];
        for (const seg of line.split("\r"))
          [...seg].forEach((ch, k) => { canvas[k] = ch; });
        return canvas.join("");
      }).join("\n");
    return out !== text ? out : null;
  };
  {
    let stripped = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      const clean = stripAnsi(b.text);
      if (!clean) return;
      const saved = estimateTokens(b.text) - estimateTokens(clean);
      if (saved < ansiStripMinSavedTokens) return; // must pay for itself
      if (!stripped) stripped = req.messages.slice();
      if (stripped[i] === req.messages[i])
        stripped[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      stripped[i].content[j] = { ...stripped[i].content[j], text: clean };
      ansiStripped++; savedTokens += saved;
    }));
    if (stripped) req = { ...req, messages: stripped };
  }
  // 0b. Base64/data-URI blob elision. Measured 2026-12-23: gh-api
  // contents JSON, HTML with a data: URI, and `base64 file` output each
  // ~8.1-8.4 KB / ~2,030-2,108 tok resent verbatim every turn, blob
  // ~95% of payload; steps 0a/0-4 saved 0 (under the 4,000-tok slice
  // threshold, not JSON-whitespace, not a duplicate). The model cannot
  // usefully read 8k chars of base64 inline — it needs the shape, size,
  // and hash, and can re-run/re-read for exact bytes. Elide runs of
  // >=512 base64 chars, including uniform-width wrapped forms (60-char
  // gh-api lines with literal \\n separators inside JSON strings,
  // 76-char coreutils, 64-char PEM) and data: URI payloads (scheme/mime
  // kept). Short ids stay verbatim: git shas (40), sha256 (64), UUIDs,
  // JWT segments, and small icons are all under the floor. Wrapped
  // candidates must be uniform width (40-80, last line may be short) so
  // a listing of long paths never joins into a fake blob. Marker is
  // quote/backslash-free, so elision inside a JSON string keeps the
  // document parseable for step 0; deterministic (cache-stable prefix),
  // provider-bound copy only. Under the min-savings floor the result
  // rides verbatim, so small payloads the user is debugging survive.
  const BLOB_RE =
    /[A-Za-z0-9+/]{40,}={0,2}(?:(?:\\n|\r?\n)[A-Za-z0-9+/]{40,}={0,2})*/g;
  const elideBlobs = (text) => {
    let count = 0;
    const out = text.replace(BLOB_RE, (m) => {
      const chunks = m.split(/\\n|\r?\n/);
      const payload = chunks.join("");
      if (payload.length < 512) return m;
      if (chunks.length > 1) {
        const width = chunks[0].length;
        if (width < 40 || width > 80) return m;
        if (!chunks.slice(0, -1).every((c) => c.length === width))
          return m; // not uniform wrapping: not a blob
        if (chunks.at(-1).length > width) return m;
      }
      count++;
      return `[pillar2 base64 elided: ~${estimateTokens(payload)} tokens, `
        + `${payload.length} chars, sha256:${sha256(payload).slice(0, 12)}; `
        + `re-run/re-read for exact bytes]`;
    });
    return count ? { out, count } : null;
  };
  {
    let elidedBlobs = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = elideBlobs(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < base64ElideMinSavedTokens) return; // must pay for itself
      if (!elidedBlobs) elidedBlobs = req.messages.slice();
      if (elidedBlobs[i] === req.messages[i])
        elidedBlobs[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      elidedBlobs[i].content[j] = { ...elidedBlobs[i].content[j], text: r.out };
      base64Elided += r.count; savedTokens += saved;
    }));
    if (elidedBlobs) req = { ...req, messages: elidedBlobs };
  }
  // 0k. Hexdump gutter factoring. Measured 2026-12-23: hexdump -C
  // (1,264 tok), xxd (1,088 tok), and od -tx1z (1,200 tok) tool
  // results resent verbatim every turn; steps 0a-0j saved 0 (hex
  // tokens too short/varied for dict/template, no repeats). The
  // offset column is sequential-predictable and the ASCII gutter
  // is derived from the hex bytes (0x20-0x7e else '.'), so both
  // factor to one header carrying start/stride/width/separators/
  // wrapper; hex bytes stay verbatim and expansion reproduces the
  // exact bytes (short final line pad + trailing end-offset line
  // included). A gutter that is NOT derived from the hex (hand-
  // edited evidence), non-sequential offsets (sparse dump),
  // fenced code, protected lines, and pure JSON ride verbatim.
  // Runs after ANSI strip + base64 elision, before JSON minify
  // and the text factoring steps, so no earlier/later step mangles
  // hex spacing. Deterministic (cache-stable prefix), provider-
  // bound copy only; under the min-savings floor verbatim.
  const parseHexLine = (line) => {
    const m = /^([0-9a-f]{6,16})(: | {1,2})(.+)$/.exec(line);
    if (!m) return null;
    const [, off, sep1, rest] = m;
    let hexArea, trail, gutter, wrap;
    let g = /^(.*?)( +)\|(.*)\|$/.exec(rest); // gutter may hold |
    if (g) { [, hexArea, trail, gutter] = g; wrap = ["|", "|"]; }
    else if ((g = /^(.*?)( +)>(.*)<$/.exec(rest))) {
      [, hexArea, trail, gutter] = g; wrap = [">", "<"];
    } else if ((g = /^([0-9a-fA-F]+(?: [0-9a-fA-F]+)*)( {2,})(.*)$/
        .exec(rest))) {
      [, hexArea, trail, gutter] = g; wrap = ["", ""];
    } else return null;
    const tokens = hexArea.split(/ +/);
    if (tokens.some((t) => !/^[0-9a-fA-F]+$/.test(t)
        || t.length % 2 || t.length > 8)) return null;
    if (tokens.slice(0, -1).some((t) => t.length !== tokens[0].length))
      return null;
    const hex = tokens.join("");
    if (gutter.length !== hex.length / 2) return null;
    const derived = hex.match(/../g).map((h) => {
      const b = parseInt(h, 16);
      return b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
    }).join("");
    if (derived !== gutter) return null; // gutter is evidence, keep
    return { offset: parseInt(off, 16), width: off.length, sep1,
      hexArea, trail: trail.length, wrap, tokenLen: tokens[0].length,
      bytes: hex.length / 2 };
  };
  const factorHexdump = (text) => {
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") return null; // JSON structure
    if (text.includes("[pillar2 hexdump factored:")) return null;
    const lines = text.split("\n"), out = [];
    let factored = 0, inFence = false, i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^(```|~~~)/.test(line.trim())) {
        inFence = !inFence; out.push(line); i++; continue;
      }
      const first = inFence || isProtectedLine(line)
        ? null : parseHexLine(line);
      if (!first || first.bytes < 8) { out.push(line); i++; continue; }
      const run = [first];
      let j = i + 1;
      while (j < lines.length) {
        const p = isProtectedLine(lines[j]) ? null
          : parseHexLine(lines[j]);
        if (!p || p.width !== first.width || p.sep1 !== first.sep1
            || p.wrap[0] !== first.wrap[0]
            || p.tokenLen !== first.tokenLen
            || p.offset !== first.offset + run.length * first.bytes)
          break;
        if (p.bytes === first.bytes) {
          if (p.hexArea.length !== first.hexArea.length
              || p.trail !== first.trail) break;
        } else if (p.bytes < first.bytes) {
          // Short final line: pad must fill hex area to full width.
          if (p.trail !== first.hexArea.length - p.hexArea.length
              + first.trail) break;
          run.push(p); j++; break;
        } else break;
        run.push(p); j++;
      }
      if (run.length < 8) { out.push(line); i++; continue; }
      const totalBytes = run.reduce((n, p) => n + p.bytes, 0);
      let endOffset = null;
      if (j < lines.length
          && new RegExp(`^[0-9a-f]{${first.width}}$`).test(lines[j])
          && parseInt(lines[j], 16) === first.offset + totalBytes) {
        endOffset = first.offset + totalBytes; j++;
      }
      const meta = { start: first.offset, stride: first.bytes,
        width: first.width, sep1: first.sep1,
        sep2: " ".repeat(first.trail), wrap: first.wrap,
        hexWidth: first.hexArea.length, endOffset };
      out.push(`[pillar2 hexdump factored: ${run.length} lines, `
        + `offset+gutter derived from hex; expand with `
        + `${JSON.stringify(meta)}]`);
      for (const p of run) out.push(p.hexArea);
      factored += run.length; i = j;
    }
    return factored ? { out: out.join("\n"), factored } : null;
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorHexdump(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < hexdumpMinSavedTokens) return; // must pay for itself
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      hexdumpFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }
  // 0. Lossless pretty-JSON minification. Measured 2026-12-23: a
  // 200-record pretty-printed JSON tool result (gh api / curl|jq shape)
  // = 50,982 B / ~12,746 tok resent every turn, of which 3,350 tok
  // (26.3%) is indentation/newline whitespace; steps 1-4 saved 0 of it
  // (under slice threshold, not a duplicate, not input/image). Scanner
  // strips only whitespace OUTSIDE strings; JSON.parse validates but
  // never re-serializes, so string contents, >2^53 integer literals,
  // duplicate keys, and number spellings survive verbatim — the output
  // is the same JSON tokens, deterministically (cache-stable prefix).
  // Runs first so pretty vs compact copies of one payload then dedupe
  // in step 1 and slicing sees the smaller text. Pure-JSON tool
  // results only (JSON+prose untouched); provider-bound copy only.
  const stripJsonWs = (t) => {
    let out = "", inStr = false, esc = false;
    for (const ch of t) {
      if (inStr) {
        out += ch;
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') { inStr = true; out += ch; }
      else if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r")
        out += ch;
    }
    return out;
  };
  // NDJSON (step 0m): >=8 non-empty lines, every one a JSON
  // object/array root. Any prose/fence/scalar line disqualifies
  // the whole result -- mixed logs ride verbatim.
  const ndjsonLines = (t) => {
    const lines = t.split("\n").filter((l) => l.trim());
    if (lines.length < 8) return null;
    for (const line of lines) {
      const lt = line.trim();
      if (lt[0] !== "{" && lt[0] !== "[") return null;
      try { JSON.parse(lt); } catch { return null; }
    }
    return lines;
  };
  const minifyJson = (text) => {
    const t = text.trim();
    if (t[0] !== "{" && t[0] !== "[") return null;
    try { JSON.parse(t); } catch {
      // Spaced NDJSON: minify each record line, keep line breaks
      // (record boundaries are structure, step 0m factors next).
      if (!ndjsonLines(t)) return null;
      const out = t.split("\n")
        .map((l) => l.trim() ? stripJsonWs(l.trim()) : "").join("\n");
      return out.length < t.length ? out : null;
    }
    const out = stripJsonWs(t);
    return out.length < t.length ? out : null;
  };
  {
    let minified = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      const rawTokens = estimateTokens(b.text);
      if (rawTokens < jsonMinifyMinTokens) return;
      const compact = minifyJson(b.text);
      if (!compact) return;
      const saved = rawTokens - estimateTokens(compact);
      if (saved < 16) return; // must pay for itself
      if (!minified) minified = req.messages.slice();
      if (minified[i] === req.messages[i])
        minified[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      minified[i].content[j] = { ...minified[i].content[j], text: compact };
      jsonMinified++; savedTokens += saved;
    }));
    if (minified) req = { ...req, messages: minified };
  }
  // 0i. JSON record-key legend factoring. Measured 2026-12-23:
  // compact 30-record JSON (gh api shape) = 2,081 tok and nested
  // {items:[...]} = 2,094 tok resent verbatim every turn; steps
  // 0a-0h saved 0 (already compact; pure JSON excluded from
  // 0c-0h; pretty form minifies only its whitespace). The same
  // long keys repeat per record (~1/3 of payload): rename keys
  // occurring >=4x to $1..$n under one legend header, saving
  // ~634 tok/turn (30%) per fixture. Span replacement only --
  // string values (incl. alias-shaped "$1"), >2^53 integers,
  // duplicate keys, and number spellings survive verbatim, never
  // re-serialized; the body under the header stays parseable
  // JSON and expanding $n keys via the legend recovers the exact
  // field names. Aliases skip any $n key already in the document
  // (no collisions); short/rare keys ride verbatim. Runs after
  // JSON minify (pretty input factors on its compact form),
  // before dedupe. Deterministic (gain order, key tie-break;
  // cache-stable prefix), provider-bound copy only; under the
  // min-savings floor the result rides verbatim.
  // 0j. JSON repeated string-value legend factoring, same pass
  // (a second pass could not re-parse past the 0i header).
  // Measured 2026-12-23: 40-record JSON, short keys, repeated
  // status/region/type/source/env values = 1,068 tok resent
  // verbatim every turn; steps 0a-0i saved 0. Repeated string
  // values rename to $v1..$vn under the same legend header,
  // saving 327 tok/turn on that fixture. Alias-shaped values
  // ($n/$vn) are never renamed and alias allocation skips any
  // $vn already present as a key or value, so expansion is
  // unambiguous; keys/numbers/dup keys stay span-verbatim.
  // 0m. NDJSON legend factoring, same pass: measured 2026-12-23
  // NDJSON 30 records = ~2,160 tok saved 133 (dict) / 0 (varied)
  // vs ~897 for the same records as one JSON array -- the
  // whole-text parse gate excluded multi-root streams (docker
  // logs, jq -c, API events). Per-line-validated NDJSON joins
  // this pass: one joint legend, span replacement only, every
  // line stays parseable, expanding the legend per line is exact.
  const factorJsonKeys = (text) => {
    const t = text.trim();
    if (t[0] !== "{" && t[0] !== "[") return null;
    let ndjson = 0;
    try { JSON.parse(t); } catch {
      const lines = ndjsonLines(t);
      if (!lines) return null;
      ndjson = lines.length;
    }
    const spans = []; // {start, end, key} object-key string tokens
    const valueSpans = []; // string-value tokens (step 0j)
    let i = 0;
    const ws = () => { while (i < t.length && " \t\n\r".includes(t[i])) i++; };
    const stringToken = () => {
      const start = i; i++; // opening quote
      while (i < t.length) {
        if (t[i] === "\\") i += 2;
        else if (t[i] === '"') { i++; break; }
        else i++;
      }
      return { start, end: i, key: JSON.parse(t.slice(start, i)) };
    };
    const value = (depth) => {
      if (depth > 512) throw new Error("too deep");
      ws();
      if (t[i] === "{") {
        i++; ws();
        if (t[i] === "}") { i++; return; }
        for (;;) {
          ws(); spans.push(stringToken()); ws(); i++; // colon
          value(depth + 1); ws();
          if (t[i] === ",") { i++; continue; }
          i++; return; // }
        }
      }
      if (t[i] === "[") {
        i++; ws();
        if (t[i] === "]") { i++; return; }
        for (;;) {
          value(depth + 1); ws();
          if (t[i] === ",") { i++; continue; }
          i++; return; // ]
        }
      }
      if (t[i] === '"') { valueSpans.push(stringToken()); return; }
      while (i < t.length && !",}] \t\n\r".includes(t[i])) i++;
    };
    try { ws(); while (i < t.length) { value(0); ws(); } }
    catch { return null; }
    const tally = (list) => {
      const m = new Map();
      for (const sp of list) {
        const c = m.get(sp.key) || { n: 0, raw: 0 };
        c.n++; c.raw += sp.end - sp.start;
        m.set(sp.key, c);
      }
      return m;
    };
    const counts = tally(spans);
    const valueCounts = tally(valueSpans);
    const pick = (map, minLen, aliasLen, floorTok, skip) => {
      const entries = [...map]
        .filter(([key, c]) => c.n >= 4 && key.length >= minLen
          && !(skip && skip(key)))
        .map(([key, c]) => ({ key, n: c.n,
          gain: c.raw - c.n * aliasLen - key.length - 12 }))
        .filter((e) => e.gain > 0)
        .sort((a, b) => b.gain - a.gain
          || (a.key < b.key ? -1 : 1))
        .slice(0, 32);
      // Each side must clear its own min-savings floor (gain is
      // net chars incl. legend cost; ~4 chars/token).
      const gainTok = entries.reduce((a, e) => a + e.gain, 0) / 4;
      return gainTok >= floorTok ? entries : [];
    };
    const entries = pick(counts, 4, 5, jsonKeyMinSavedTokens, null);
    const valueEntries = pick(valueCounts, 6, 6,
      jsonValueMinSavedTokens, (k) => /^\$v?\d+$/.test(k));
    if (!entries.length && !valueEntries.length) return null;
    let aliasN = 0;
    for (const e of entries) {
      do { aliasN++; } while (counts.has(`$${aliasN}`)
        || valueCounts.has(`$${aliasN}`));
      e.alias = `$${aliasN}`;
    }
    let valueAliasN = 0;
    for (const e of valueEntries) {
      do { valueAliasN++; } while (counts.has(`$v${valueAliasN}`)
        || valueCounts.has(`$v${valueAliasN}`));
      e.alias = `$v${valueAliasN}`;
    }
    const replacements = [
      ...spans.map((sp) => ({ ...sp, kind: "key" })),
      ...valueSpans.map((sp) => ({ ...sp, kind: "value" })),
    ].sort((a, b) => a.start - b.start);
    const byKey = new Map(entries.map((e) => [e.key, e.alias]));
    const byValue = new Map(valueEntries.map((e) => [e.key, e.alias]));
    let factored = 0, valuesFactored = 0, out = "", last = 0;
    for (const sp of replacements) {
      const alias = sp.kind === "key" ? byKey.get(sp.key)
        : byValue.get(sp.key);
      if (!alias) continue;
      out += t.slice(last, sp.start) + JSON.stringify(alias);
      last = sp.end;
      if (sp.kind === "key") factored++; else valuesFactored++;
    }
    out += t.slice(last);
    const parts = [];
    if (factored) parts.push(`${factored} key occurrence(s) renamed `
      + `via legend `
      + entries.map((e) => `${e.alias}=${JSON.stringify(e.key)}`)
        .join(" "));
    if (valuesFactored) parts.push(`${valuesFactored} value `
      + `occurrence(s) renamed via legend `
      + valueEntries.map((e) => `${e.alias}=${JSON.stringify(e.key)}`)
        .join(" "));
    const header = `[pillar2 ${ndjson ? "ndjson" : "json"} `
      + `${factored ? "keys" : "values"} factored: ${parts.join("; ")} `
      + `\u2014 ${ndjson ? "each line below stays parseable JSON"
        : "JSON body below stays parseable"}; expand $n keys / `
      + `$vn values via the legend for exact field names and `
      + `values, rest verbatim]`;
    return { out: header + "\n" + out, factored, valuesFactored,
      ndjson };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorJsonKeys(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < 16) return; // each side cleared its own floor
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j], text: r.out };
      jsonKeysFactored += r.factored;
      jsonValuesFactored += r.valuesFactored;
      ndjsonFactored += r.ndjson || 0; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }
  // 0c. Repeated-line / blank-run collapse. Measured 2026-12-23:
  // under-threshold build (3,672 tok, same 2 deprecation warnings x60
  // interleaved), eslint (1,801 tok, same 2 warnings x40), and poll
  // (3,153 tok, identical waiting line x140 + 60 blank lines) tool
  // results resent verbatim every turn; steps 0a/0b/0-4 saved 0 (the
  // slicer's duplicate collapse only runs past the 4,000-tok slice
  // threshold, and then lossily). Collapse exact-duplicate lines
  // (>=16 trimmed chars, slicer parity) to their first occurrence and
  // blank runs to one blank line, with one honest marker carrying
  // counts. Safeguards: protected lines (errors/exit/test totals/diff)
  // keep every occurrence verbatim; fenced code blocks are verbatim
  // and never seed the seen-set; pure-JSON results are structure and
  // untouched; short lines keep structure. Runs after JSON minify,
  // before dedupe, so copies differing only in repeat count keep
  // distinct markers and never false-dedupe. Deterministic
  // (cache-stable prefix), provider-bound copy only; under the
  // min-savings floor (or <3 omitted lines) the result rides verbatim.
  const collapseRepeats = (text) => {
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") return null; // JSON structure
    const counts = new Map(); // trimmed line -> occurrences
    const out = [];
    let dup = 0, blanks = 0, blankRun = 0, inFence = false;
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (/^(```|~~~)/.test(trimmed)) {
        inFence = !inFence; blankRun = 0; out.push(line); continue;
      }
      if (inFence) { blankRun = 0; out.push(line); continue; }
      if (trimmed === "") {
        if (++blankRun > 1) { blanks++; continue; }
        out.push(line); continue;
      }
      blankRun = 0;
      if (trimmed.length >= 16 && !isProtectedLine(line)) {
        const n = (counts.get(trimmed) || 0) + 1;
        counts.set(trimmed, n);
        if (n > 1) { dup++; continue; }
      }
      out.push(line);
    }
    if (dup + blanks < 3) return null;
    const distinct = [...counts.values()].filter((n) => n > 1);
    const marker = `[pillar2 repeated lines collapsed: ${dup} duplicate `
      + `line(s) (${distinct.length} distinct, max x${Math.max(0, ...distinct)})`
      + (blanks ? ` and ${blanks} blank line(s)` : "")
      + ` omitted; first occurrences + protected lines kept verbatim `
      + `\u2014 re-run/re-read for exact output]`;
    const joined = out.join("\n");
    return { out: joined + (joined.endsWith("\n") || !joined ? "" : "\n")
      + marker, omitted: dup + blanks };
  };
  {
    let collapsed = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = collapseRepeats(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < repeatCollapseMinSavedTokens) return; // must pay
      if (!collapsed) collapsed = req.messages.slice();
      if (collapsed[i] === req.messages[i])
        collapsed[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      collapsed[i].content[j] = { ...collapsed[i].content[j], text: r.out };
      repeatCollapsed += r.omitted; savedTokens += saved;
    }));
    if (collapsed) req = { ...req, messages: collapsed };
  }
  // 0g. Near-duplicate template factoring. Measured 2026-12-23:
  // request-log (2,389 tok; step 0e prefix factoring saves only
  // 292), HTML rows (1,748 tok), progress (1,901 tok), timestamp
  // heartbeat (2,091 tok), shared-suffix (2,638 tok), compact-JSON
  // keys (3,421 tok), aligned-whitespace (1,658 tok) tool results
  // resent verbatim every turn; the biggest safe win is lines
  // identical except for numbers (request logs, progress, HTML
  // rows, heartbeats) — factor the best such group (>=8 lines,
  // chosen by exact byte gain) to one header template plus a
  // values-only row per line. Lossless: substitute each row's
  // values into {1}..{k} to recover the exact bytes; numbers
  // constant across the group stay inline in the template, only
  // varying slots are listed. Protected lines (errors/exit/test
  // totals/diff), fenced code, pure JSON, code lines (ending
  // ; { }), pillar2 markers, dict $n refs, and any result already
  // containing the section-sign row marker ride verbatim. One
  // group per result (parity with 0d/0e); bounded line/slot/shape
  // caps keep hostile input linear. Runs after repeat-collapse,
  // before path/line-prefix/dict factoring: for numeric-varying
  // lines the template subsumes those (prefix-only saved 292 of
  // the request-log fixture vs 1,798 here), and results already
  // carrying a pillar2 marker keep that single earlier layer.
  // Static boilerplate must be >=36 chars so short scannable
  // lines (test-runner rows) are never reduced to bare values.
  // Deterministic (gain order, shape tie-break; cache-stable
  // prefix), provider-bound copy only; under the min-savings
  // floor the result rides verbatim.
  const factorTemplate = (text) => {
    if (text.includes("\u00a7") || text.includes("[pillar2 "))
      return null; // row-marker collision / earlier layer claimed it
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const groups = new Map(); // shape -> [{idx, vals}]
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.length < 24 || line.length > 512
        || isProtectedLine(line) || line.startsWith("[pillar2 ")
        || /\$\d+(?![\d.])/.test(line) || /[;{}]\s*$/.test(line)
        || /^\s*"[^"]+"\s*:/.test(line)) return; // JSON-key fragment
      const vals = [];
      const shape = line.replace(/\d+(?:\.\d+)?/g, (m) => {
        vals.push(m); return "\u0000";
      });
      if (!vals.length || vals.length > 12
        || shape.length - vals.length < 36
        || /\{\d+\}/.test(shape)) return;
      let g = groups.get(shape);
      if (!g) {
        if (groups.size >= 4096) return; // hostile-input bound
        g = []; groups.set(shape, g);
      }
      g.push({ idx, vals });
    });
    let best = null;
    for (const [shape, rows] of groups) {
      if (rows.length < 8) continue;
      const slots = rows[0].vals.length;
      const varying = [];
      for (let k = 0; k < slots; k++)
        if (rows.some((r) => r.vals[k] !== rows[0].vals[k]))
          varying.push(k);
      if (!varying.length) continue; // exact dupes: step 0c owns them
      let n = 0;
      const parts = shape.split("\u0000");
      const template = parts.map((part, k) => part + (k < slots
        ? (varying.includes(k) ? `{${++n}}` : rows[0].vals[k]) : ""))
        .join("");
      const header = `[pillar2 template factored: ${rows.length} `
        + `line(s) match \u00a7 = ${JSON.stringify(template)}; each `
        + `\u00a7 row lists ${varying.map((_, k) => `{${k + 1}}`).join(" ")} `
        + `values in order \u2014 protected/fenced lines verbatim, `
        + `substitute values for exact text]`;
      const orig = rows.reduce((a, r) => a + lines[r.idx].length, 0);
      const compact = header.length + 1 + rows.reduce((a, r) => a + 2
        + varying.map((k) => r.vals[k]).join(" ").length, 0);
      const gain = orig - compact;
      if (gain <= 0) continue;
      if (!best || gain > best.gain
        || (gain === best.gain && shape < best.shape))
        best = { shape, rows, varying, header, gain };
    }
    if (!best) return null;
    const out = lines.slice();
    for (const r of best.rows)
      out[r.idx] = "\u00a7 "
        + best.varying.map((k) => r.vals[k]).join(" ");
    return { out: best.header + "\n" + out.join("\n"),
      factored: best.rows.length };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorTemplate(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < templateMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j], text: r.out };
      templateFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }
  // 0d. Shared absolute path-prefix factoring. Measured 2026-12-23:
  // grep -rn (3,068 tok), find (2,138 tok), and stack-trace tool
  // results resent verbatim every turn, steps 0a-4 saved 0; the one
  // shared directory prefix alone is ~1,170-1,250 tok of each (beat
  // log-prefix ~1,050 and under-threshold HTML ~793, both lossy).
  // Factor the best shared absolute directory prefix (>=8 eligible
  // lines, chosen by count x length over every ancestor directory)
  // to "./" under one header naming the prefix — lossless: drop the
  // header and expand ./ to recover the exact bytes. Only line-start
  // paths and stack-frame "(path" qualify; protected lines, fenced
  // code, pure JSON, relative paths, and URLs ride verbatim. Runs
  // after repeat-collapse, before dedupe, so factored copies of one
  // result still dedupe. Deterministic (cache-stable prefix),
  // provider-bound copy only; under the min-savings floor the result
  // rides verbatim.
  const factorPathPrefix = (text) => {
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") return null; // JSON structure
    const lines = text.split("\n");
    const eligible = new Array(lines.length).fill(null);
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)) return;
      const m = /^(\s*(?:at\s+[^(]*\()?)(\/[\w.@%+=,~-]+(?:\/[\w.@%+=,~-]+)*)(?=$|[\s:)])/
        .exec(line);
      if (m) eligible[idx] = { lead: m[1], path: m[2] };
    });
    const counts = new Map(); // ancestor dir prefix -> eligible lines
    for (const e of eligible) {
      if (!e) continue;
      for (let at = e.path.indexOf("/", 1); at !== -1;
        at = e.path.indexOf("/", at + 1)) {
        const prefix = e.path.slice(0, at + 1);
        if (prefix.length >= 16)
          counts.set(prefix, (counts.get(prefix) || 0) + 1);
      }
    }
    let best = null;
    for (const [prefix, count] of counts) {
      if (count < 8) continue;
      const gain = count * (prefix.length - 2); // "./" replaces prefix
      if (!best || gain > best.gain
        || (gain === best.gain && (prefix.length > best.prefix.length
          || (prefix.length === best.prefix.length
            && prefix < best.prefix))))
        best = { prefix, count, gain };
    }
    if (!best) return null;
    let factored = 0;
    const out = lines.map((line, idx) => {
      const e = eligible[idx];
      if (!e || !e.path.startsWith(best.prefix)) return line;
      factored++;
      return e.lead + "./" + line.slice(e.lead.length + best.prefix.length);
    });
    if (factored < 8) return null;
    const header = `[pillar2 path prefix factored: ${factored} line(s) `
      + `shown relative to ${best.prefix} (./ = that prefix); `
      + `protected/fenced lines verbatim \u2014 prepend the prefix `
      + `for exact paths]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorPathPrefix(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < pathPrefixMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j], text: r.out };
      pathPrefixFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }
  // 0e. Shared line-prefix factoring. Measured 2026-12-23:
  // relative-path grep (8,677 B / ~2,170 tok), docker-compose log
  // (6,210 B / ~1,553 tok), pytest --collect-only (5,030 B / ~1,258
  // tok), and bracket-timestamp log (8,370 B / ~2,093 tok) tool
  // results resent verbatim every turn, steps 0a-4 saved 0; step 0d
  // factors absolute paths only, so relative paths, log/service
  // prefixes, test node-ids, and URL hosts still repeat on every
  // line (factoring saves 588/632/893/232 tok of each fixture). Factor the best shared line prefix (>=8 eligible lines,
  // 12-96 chars, ending at a boundary char, chosen by count x length)
  // to an ellipsis marker under one header naming the prefix —
  // lossless: drop the header and expand the marker to recover the
  // exact bytes. Protected lines (errors/exit/test totals/diff),
  // fenced code, pure JSON, and indent-led lines ride verbatim (diff
  // signs and indentation are structure, never factored away). Runs
  // after path-prefix, before dedupe, so factored copies of one
  // result still dedupe. Deterministic (cache-stable prefix),
  // provider-bound copy only; under the min-savings floor the result
  // rides verbatim.
  const factorLinePrefix = (text) => {
    if (/^\[pillar2 (json|ndjson) /.test(text)) return null;
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      // JSON structure is never factored — but bracket-led log lines
      // ("[2026-12-23 03:..] [INFO] ..") are not JSON; parse decides.
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const eligible = new Array(lines.length).fill(false);
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.length < 16 || isProtectedLine(line)) return;
      if (!/[\w[./]/.test(line[0])) return; // no indent/diff/marker-led
      eligible[idx] = true;
    });
    const counts = new Map(); // boundary-ended prefix -> eligible lines
    lines.forEach((line, idx) => {
      if (!eligible[idx]) return;
      const cap = Math.min(line.length - 4, 96);
      for (let i = 11; i < cap; i++) {
        if (!"/ :]\\|>-".includes(line[i])) continue;
        const prefix = line.slice(0, i + 1);
        if ((prefix.match(/[A-Za-z0-9]/g) || []).length < 4) continue;
        // Path/log/node-id shape only: a bare code/prose prefix
        // ("export const ", "compiling module-") is never factored.
        if (!/[/:|]/.test(prefix)) continue;
        counts.set(prefix, (counts.get(prefix) || 0) + 1);
      }
    });
    let best = null;
    for (const [prefix, count] of counts) {
      if (count < 8) continue;
      const gain = count * (prefix.length - 1) - prefix.length - 120;
      if (!best || gain > best.gain
        || (gain === best.gain && (prefix.length > best.prefix.length
          || (prefix.length === best.prefix.length
            && prefix < best.prefix))))
        best = { prefix, count, gain };
    }
    if (!best || best.gain <= 0) return null;
    let factored = 0;
    const out = lines.map((line, idx) => {
      if (!eligible[idx] || !line.startsWith(best.prefix)) return line;
      factored++;
      return "\u2026" + line.slice(best.prefix.length);
    });
    if (factored < 8) return null;
    const header = `[pillar2 shared prefix factored: ${factored} line(s) `
      + `begin \u2026 = ${JSON.stringify(best.prefix)}; `
      + `protected/fenced lines verbatim \u2014 expand \u2026 to that `
      + `prefix for exact text]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorLinePrefix(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < linePrefixMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j], text: r.out };
      linePrefixFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0f. Repeated long-token dictionary factoring. Measured
  // 2026-12-23: candidates dict (3,958 tok, same UUID + sha256 on
  // 80 log lines), shared line-suffix (2,488 tok), HTML tag soup
  // (2,920 tok), trailing-whitespace/indent (1,455 tok) resent
  // verbatim every turn, steps 0a-4 saved 0 on all; dictionary
  // factoring is the biggest honest saving (~1,880 tok/turn on the
  // dict fixture). Factor long tokens (>=24 chars, >=4 occurrences
  // in eligible lines, positive gain after the legend) to $1..$n
  // under one legend header naming each token — lossless: drop the
  // header and expand $n to recover the exact bytes. Maximal-run
  // tokens only (never a substring of a longer distinct token);
  // protected lines, fenced code, pure JSON, pillar2 markers, and
  // any result already containing $n refs ride verbatim (no ref
  // collisions). Runs after line-prefix, before dedupe, so factored
  // copies of one result still dedupe. Deterministic (gain order,
  // token tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides verbatim.
  const factorDict = (text) => {
    if (/\$\d/.test(text)) return null; // $n refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const eligible = new Array(lines.length).fill(false);
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
        || line.startsWith("[pillar2 ")) return;
      eligible[idx] = true;
    });
    const TOKEN_RE = /[A-Za-z0-9/][A-Za-z0-9._~:\/?#@%+,;-]{23,}/g;
    const counts = new Map();
    lines.forEach((line, idx) => {
      if (!eligible[idx]) return;
      for (const m of line.matchAll(TOKEN_RE)) {
        const t = m[0].replace(/[.,;:]+$/, "");
        if (t.length < 24 || !/[A-Za-z]/.test(t)
          || !/[0-9/._-]/.test(t)) continue;
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    });
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([token, n]) => ({ token, n,
        gain: n * (token.length - 3) - token.length - 8 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.token < b.token ? -1 : 1))
      .slice(0, 16);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$${k + 1}`; });
    const byToken = new Map(entries.map((e) => [e.token, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      if (!eligible[idx]) return line;
      return line.replace(TOKEN_RE, (m) => {
        const trail = /[.,;:]+$/.exec(m)?.[0] || "";
        const core = trail ? m.slice(0, -trail.length) : m;
        const ref = byToken.get(core);
        if (!ref) return m;
        factored++;
        return ref + trail;
      });
    });
    if (!factored) return null;
    const header = `[pillar2 dict factored: ${factored} occurrence(s) of `
      + `${entries.length} repeated token(s); `
      + entries.map((e) => `${e.ref}=${e.token}`).join(" ")
      + ` \u2014 protected/fenced lines verbatim, expand $n for exact text]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorDict(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < dictMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j], text: r.out };
      dictFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0h. Alignment-whitespace collapse. Measured 2026-12-23: kubectl
  // table (1,813 tok, collapse saves 761 net of header), ls -l
  // (1,589 tok, saves ~85 net), trailing-whitespace code (1,343
  // tok, saves 106 net) tool
  // results resent verbatim every turn; steps 0a-0g saved 0 on all
  // three (distinct words defeat template/dict, no shared prefix,
  // under the slice threshold). Column padding is presentation, not
  // data: collapse interior runs of 2+ spaces/tabs to one space and
  // strip trailing runs (>=3, so a markdown two-space hard break
  // survives) under one honest header. Field order/values and
  // leading indent (Python/Makefile structure) stay verbatim.
  // Protected lines, fenced code, pure JSON, quoted lines (string
  // literals may carry meaningful spaces), diff-led lines (exact
  // patch text; ls -l permission rows excepted), pipe-led/table
  // lines (markdown/box layout), and pillar2 markers ride verbatim.
  // Runs after dict factoring, before dedupe, so padded vs plain
  // copies of one result then dedupe. Deterministic (cache-stable
  // prefix), provider-bound copy only; under the min-savings floor
  // (or <8 changed lines) the result rides verbatim.
  const collapseWhitespace = (text) => {
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    let changed = 0, inFence = false;
    const out = text.split("\n").map((line) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return line; }
      // ls -l rows are "protected" only via the diff-led pattern;
      // their padding is presentation, fields stay verbatim.
      const lsRow = /^[-d][rwx-]{9}\s/.test(line);
      if (inFence || (isProtectedLine(line) && !lsRow)
        || line.startsWith("[pillar2 ") || line.includes("|")
        || /["'`]/.test(line)
        || (/^[+-]/.test(line) && !lsRow))
        return line;
      const lead = /^[ \t]*/.exec(line)[0];
      const rest = line.slice(lead.length)
        .replace(/[ \t]{2,}(?=\S)/g, " ")
        .replace(/(?:[ \t]{3,}|\t[ \t]*)$/, "");
      const next = lead + rest;
      if (next !== line) changed++;
      return next;
    });
    if (changed < 8) return null;
    const header = `[pillar2 whitespace collapsed: ${changed} line(s) `
      + `had alignment/trailing whitespace collapsed to single spaces; `
      + `field order/values, leading indent, protected/fenced/quoted `
      + `lines verbatim \u2014 re-run/re-read for exact layout]`;
    return { out: header + "\n" + out.join("\n"), changed };
  };
  {
    let collapsedReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = collapseWhitespace(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < wsCollapseMinSavedTokens) return; // must pay
      if (!collapsedReq) collapsedReq = req.messages.slice();
      if (collapsedReq[i] === req.messages[i])
        collapsedReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      collapsedReq[i].content[j] = { ...collapsedReq[i].content[j], text: r.out };
      wsCollapsed += r.changed; savedTokens += saved;
    }));
    if (collapsedReq) req = { ...req, messages: collapsedReq };
  }

  // 0l. Line-number gutter factoring. Measured 2026-12-23: cat -n
  // (2,825 tok), read-tool pipe gutter (2,633 tok), nl spaces
  // (2,880 tok) tool results resent verbatim every turn; steps
  // 0a-0k saved 0 (code lines defeat template, the varying
  // numbers defeat repeat/dict/prefix factoring). The gutter is
  // sequential-predictable, so each contiguous run (>=16 lines,
  // +1 sequence, identical pad/width/separator) factors to one
  // header carrying start/count/width/pad/sep; content bytes
  // stay verbatim and prefixing String(start+k).padStart(width,
  // pad)+sep to each following line reproduces the exact bytes.
  // Separators are tab, pipe, arrow, or 2+ spaces only: numbered
  // prose ("1. item") and grep -n colon gutters are ambiguous
  // and ride verbatim. Protected lines break runs and keep their
  // gutter; fenced code and pure JSON ride verbatim. Runs after
  // whitespace collapse, before dedupe, so guttered vs plain
  // copies of one file then dedupe. Deterministic (cache-stable
  // prefix), provider-bound copy only; under the min-savings
  // floor the result rides verbatim.
  const parseGutterLine = (line) => {
    const m = /^([ ]*|0*)(\d{1,7})(\t| ?\| ?|\u2192| {2,})(.*)$/
      .exec(line);
    if (!m) return null;
    const [, pad, digits, sep, content] = m;
    // A lone leading zero run is padding only if digits follow it
    // as part of the number; padStart(width, pad) must reproduce
    // the exact prefix, verified per line in the run scan.
    return { num: Number(pad + digits), width: pad.length + digits.length,
      pad: pad && pad[0] === "0" ? "0" : " ", sep, content,
      prefix: pad + digits + sep };
  };
  const factorLineNumbers = (text) => {
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    if (text.includes("[pillar2 line numbers factored:")) return null;
    const lines = text.split("\n"), out = [];
    let factored = 0, inFence = false, i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^(```|~~~)/.test(line.trim())) {
        inFence = !inFence; out.push(line); i++; continue;
      }
      const first = inFence || isProtectedLine(line)
        ? null : parseGutterLine(line);
      if (!first || first.prefix !== String(first.num)
          .padStart(first.width, first.pad) + first.sep) {
        out.push(line); i++; continue;
      }
      const run = [first];
      let j = i + 1;
      while (j < lines.length) {
        const p = isProtectedLine(lines[j]) ? null
          : parseGutterLine(lines[j]);
        if (!p || p.pad !== first.pad
            || p.sep !== first.sep
            || p.num !== first.num + run.length
            || p.prefix !== String(p.num)
              .padStart(first.width, first.pad) + p.sep) break;
        run.push(p); j++;
      }
      if (run.length < 16
          || run.every((r) => r.content === "")) {
        out.push(line); i++; continue;
      }
      const meta = { start: first.num, count: run.length,
        width: first.width, pad: first.pad, sep: first.sep };
      out.push(`[pillar2 line numbers factored: ${run.length} lines, `
        + `gutter derived from sequence; expand with `
        + `${JSON.stringify(meta)}]`);
      for (const r of run) out.push(r.content);
      factored += run.length; i = j;
    }
    return factored ? { out: out.join("\n"), factored } : null;
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorLineNumbers(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < lineNumberMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      lineNumbersFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0n. CSV/TSV repeated cell-value legend factoring. Measured
  // 2026-12-23: 60-row CSV export = 995 tok resent verbatim every
  // turn; steps 0a-0m saved 0 (varied word cells defeat template
  // 0g, values <24 chars defeat dict 0f, no shared prefix, not
  // JSON). Categorical columns (city/plan/status/source) repeat
  // the same short values per row: rename whole cells occurring
  // >=4x to $c1..$cn under one legend header above the run --
  // lossless: expand $cn cells via the legend for exact bytes,
  // header row and all other cells verbatim. A run is >=8 data
  // rows of consistent field count (>=3) under a header-like
  // first row (comma) or any tab-delimited block; quote-aware
  // splitting, quoted cells never factored, numeric cells and
  // protected/fenced/pure-JSON/pillar2-marked results verbatim,
  // existing $cn refs refuse (no collisions). Runs last of the
  // 0x steps so template/dict keep their bigger wins, before
  // dedupe. Deterministic (gain order, value tie-break;
  // cache-stable prefix), provider-bound copy only; under the
  // min-savings floor the result rides verbatim.
  const splitCsvLine = (line, delim) => {
    const cells = [];
    let cur = "", quoted = false, inQ = false;
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];
      if (inQ) {
        cur += ch;
        if (ch === '"') {
          if (line[k + 1] === '"') { cur += line[++k]; }
          else inQ = false;
        }
      } else if (ch === '"' && cur === "") {
        quoted = true; inQ = true; cur += ch;
      } else if (ch === delim) {
        cells.push({ raw: cur, quoted }); cur = ""; quoted = false;
      } else cur += ch;
    }
    if (inQ) return null; // unbalanced quote: not a clean row
    cells.push({ raw: cur, quoted });
    return cells;
  };
  const factorCsv = (text) => {
    if (text.includes("[pillar2 ") || /\$c\d/.test(text)) return null;
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const fenced = new Array(lines.length).fill(false);
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence; fenced[idx] = true;
      } else fenced[idx] = inFence;
    });
    let best = null;
    for (const delim of [",", "\t"]) {
      let i = 0;
      while (i < lines.length) {
        const first = !fenced[i] && lines[i] && !/^\s/.test(lines[i])
          && !isProtectedLine(lines[i])
          ? splitCsvLine(lines[i], delim) : null;
        if (!first || first.length < 3) { i++; continue; }
        const rows = [first];
        let j = i + 1;
        while (j < lines.length && !fenced[j] && lines[j]
            && !/^\s/.test(lines[j]) && !isProtectedLine(lines[j])) {
          const cells = splitCsvLine(lines[j], delim);
          if (!cells || cells.length !== first.length) break;
          rows.push(cells); j++;
        }
        const headerLike = first.every((c) =>
          /^[A-Za-z_][\w ]*$/.test(c.raw));
        const dataStart = headerLike ? 1 : 0;
        if ((headerLike || delim === "\t")
            && rows.length - dataStart >= 8) {
          const counts = new Map();
          for (const row of rows.slice(dataStart))
            for (const c of row) {
              if (c.quoted || c.raw.length < 4
                  || c.raw.trim() !== c.raw
                  || /^[-+]?[\d.,%]+$/.test(c.raw)) continue;
              counts.set(c.raw, (counts.get(c.raw) || 0) + 1);
            }
          const entries = [...counts]
            .filter(([, n]) => n >= 4)
            .map(([value, n]) => ({ value, n,
              gain: n * (value.length - 3) - value.length - 10 }))
            .filter((e) => e.gain > 0)
            .sort((a, b) => b.gain - a.gain
              || (a.value < b.value ? -1 : 1))
            .slice(0, 32);
          const gain = entries.reduce((a, e) => a + e.gain, 0);
          if (entries.length && (!best || gain > best.gain))
            best = { delim, start: i, end: j, rows, dataStart,
              entries, gain };
        }
        i = Math.max(j, i + 1);
      }
    }
    if (!best) return null;
    best.entries.forEach((e, k) => { e.ref = `$c${k + 1}`; });
    const byValue = new Map(best.entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const outRows = best.rows.map((row, r) => r < best.dataStart
      ? lines[best.start + r]
      : row.map((c) => {
          const ref = c.quoted ? null : byValue.get(c.raw);
          if (!ref) return c.raw;
          factored++;
          return ref;
        }).join(best.delim));
    if (!factored) return null;
    const header = `[pillar2 csv factored: ${factored} cell `
      + `occurrence(s) renamed via legend `
      + best.entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 delimiter ${JSON.stringify(best.delim)}, header row `
      + `and other cells verbatim; expand $cn cells via the legend `
      + `for exact values]`;
    const out = [...lines.slice(0, best.start), header, ...outRows,
      ...lines.slice(best.end)].join("\n");
    return { out, factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorCsv(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < csvMinSavedTokens) return; // must pay for itself
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      csvFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0o. Markup (XML/HTML/SVG) tag/attribute legend factoring.
  // Measured 2026-12-23: 40-row HTML = ~1,682 tok and 40-record
  // XML = ~1,550 tok resent verbatim every turn; steps 0a-0n
  // saved 0 on both (varied ids/names defeat template 0g,
  // fragments <24 chars defeat dict 0f, not JSON/CSV). The
  // structure repeats even when the data does not: rename
  // repeated tag names (in tag position only) and whole quoted
  // attribute assignments (status="active") to $m1..$mn under one
  // legend header -- lossless: expand $mn via the legend for
  // exact bytes; text content, varied attribute values, and all
  // other bytes verbatim. Only inside parsed tag spans (never
  // prose, comments, CDATA, or attribute values), >=16 tags,
  // protected/fenced/pure-JSON lines verbatim, existing $mn refs
  // refuse (no collisions). Runs last of the 0x steps so
  // template/dict keep their bigger wins, before dedupe.
  // Deterministic (gain order, value tie-break; cache-stable
  // prefix), provider-bound copy only; under the min-savings
  // floor the result rides verbatim. Measured after: XML
  // saves 427 tok/result, HTML 852 tok/result.
  const parseTagSpan = (span) => {
    const head = /^(<\/?)([A-Za-z][\w:.-]*)/.exec(span);
    if (!head) return null;
    const pieces = [{ type: "tag", lead: head[1], value: head[2] }];
    let rest = span.slice(head[0].length);
    while (rest) {
      const m = /^(\s+)([A-Za-z_:][\w:.-]*)(\s*=\s*("[^"]*"|'[^']*'))?/
        .exec(rest);
      if (!m) break;
      if (m[3]) pieces.push({ type: "attr", lead: m[1],
        value: m[2] + m[3] });
      else pieces.push({ type: "raw", value: m[0] });
      rest = rest.slice(m[0].length);
    }
    if (rest) pieces.push({ type: "raw", value: rest });
    return pieces;
  };
  const factorMarkup = (text) => {
    if (/\$m\d/.test(text)) return null; // $mn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const TAG_RE = /<\/?[A-Za-z][\w:.-]*(?:\s[^<>]*?)?\/?>/g;
    const lines = text.split("\n");
    const eligible = new Array(lines.length).fill(false);
    let inFence = false;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
        || line.startsWith("[pillar2 ")
        || line.includes("<!--") || line.includes("<![CDATA["))
        return;
      eligible[idx] = true;
    });
    const counts = new Map();
    let tags = 0;
    lines.forEach((line, idx) => {
      if (!eligible[idx]) return;
      for (const span of line.match(TAG_RE) || []) {
        tags++;
        for (const piece of parseTagSpan(span) || []) {
          if (piece.type === "tag" && piece.value.length < 4) continue;
          if (piece.type === "attr" && piece.value.length < 10) continue;
          if (piece.type === "raw") continue;
          const key = piece.type + ":" + piece.value;
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
    });
    if (tags < 16) return null;
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([key, n]) => {
        const value = key.slice(key.indexOf(":") + 1);
        return { key, value, n,
          gain: n * (value.length - 4)
            - JSON.stringify(value).length - 6 };
      })
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$m${k + 1}`; });
    const byKey = new Map(entries.map((e) => [e.key, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      if (!eligible[idx]) return line;
      return line.replace(TAG_RE, (span) => {
        const pieces = parseTagSpan(span);
        if (!pieces) return span;
        return pieces.map((piece) => {
          if (piece.type === "raw") return piece.value;
          const ref = byKey.get(piece.type + ":" + piece.value);
          if (!ref) return piece.lead + piece.value;
          factored++;
          return piece.lead + ref;
        }).join("");
      });
    });
    if (!factored) return null;
    const header = `[pillar2 markup factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 expand $mn via the legend for exact markup; text `
      + `content and other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorMarkup(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < markupMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      markupFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0p. Form-encoded / query-string pair+key legend factoring.
  // Measured 2026-12-23: 40 form lines = 1,579 tok resent verbatim
  // every turn; steps 0a-0o saved 0 (varied ids defeat template 0g,
  // fragments <24 chars defeat dict 0f, not JSON/CSV/markup).
  // Constant/categorical pairs (format=json, timezone=...) repeat
  // whole, and keys (user_id=, session_id=) repeat even when values
  // vary: rename whole pairs to $f1..$fn and repeated keys to
  // $fn=value under one legend header -- lossless: a bare $fn
  // segment expands to its pair, $fn=value expands the key, exact
  // bytes; varied values and all other lines verbatim. A form line
  // is >=3 &-separated key=value segments and nothing else (no
  // spaces/quotes, so prose and URLs with paths never qualify);
  // >=8 form lines, protected/fenced/pure-JSON lines verbatim,
  // existing $fn refs refuse (no collisions). Runs last of the 0x
  // steps so template/dict keep their bigger wins, before dedupe.
  // Deterministic (gain order, value tie-break; cache-stable
  // prefix), provider-bound copy only; under the min-savings floor
  // the result rides verbatim. Measured after: saves 832
  // tok/result on the 40-line fixture (1,579 -> 747).
  const parseFormLine = (line) => {
    if (!line.includes("&") || /[\s"'<>`]/.test(line)) return null;
    const segs = line.split("&");
    if (segs.length < 3) return null;
    const parsed = [];
    for (const seg of segs) {
      const eq = seg.indexOf("=");
      if (eq < 1) return null;
      const key = seg.slice(0, eq);
      if (!/^[A-Za-z0-9_.\-[\]%]+$/.test(key)
          || !/[A-Za-z]/.test(key)) return null;
      parsed.push({ seg, key });
    }
    return parsed;
  };
  const factorForm = (text) => {
    if (/\$f\d/.test(text)) return null; // $fn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, formLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseFormLine(line);
      if (parsed[idx]) formLines++;
    });
    if (formLines < 8) return null;
    const pairCounts = new Map();
    for (const segs of parsed) if (segs)
      for (const { seg } of segs)
        if (seg.length >= 10)
          pairCounts.set(seg, (pairCounts.get(seg) || 0) + 1);
    const pairEntries = [...pairCounts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ kind: "pair", value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0);
    const chosenPairs = new Set(pairEntries.map((e) => e.value));
    const keyCounts = new Map();
    for (const segs of parsed) if (segs)
      for (const { seg, key } of segs)
        if (!chosenPairs.has(seg) && key.length >= 5)
          keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
    const keyEntries = [...keyCounts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ kind: "key", value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0);
    const entries = [...pairEntries, ...keyEntries]
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$f${k + 1}`; });
    const byPair = new Map(entries.filter((e) => e.kind === "pair")
      .map((e) => [e.value, e.ref]));
    const byKey = new Map(entries.filter((e) => e.kind === "key")
      .map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const segs = parsed[idx];
      if (!segs) return line;
      return segs.map(({ seg, key }) => {
        const pairRef = byPair.get(seg);
        if (pairRef) { factored++; return pairRef; }
        const keyRef = byKey.get(key);
        if (keyRef) {
          factored++;
          return keyRef + seg.slice(key.length); // $fn=value
        }
        return seg;
      }).join("&");
    });
    if (!factored) return null;
    const header = `[pillar2 form factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 a bare $fn segment expands to its key=value pair, `
      + `$fn=value expands the key; other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorForm(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < formMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      formFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0q. SQL INSERT prefix/literal legend factoring. Measured
  // 2026-12-23: 60 INSERT lines = 2,470 tok resent verbatim every
  // turn; steps 0a-0p saved 0 (varied ids/emails defeat template
  // 0g, fragments defeat dict 0f, not JSON/CSV/markup/form). The
  // INSERT INTO ...(cols) VALUES ( prefix and categorical quoted
  // literals ('active', 'pro') repeat per line even when row
  // values vary: rename both to $s1..$sn under one legend header
  // -- lossless, each $sn expands to its exact bytes; varied
  // values and all other lines verbatim. >=8 INSERT lines,
  // protected/fenced/pure-JSON lines verbatim, existing $sn refs
  // refuse (no collisions). Runs last of the 0x steps so earlier
  // steps keep their wins, before dedupe. Deterministic (gain
  // order, value tie-break; cache-stable prefix), provider-bound
  // copy only; under the min-savings floor the result rides
  // verbatim.
  const parseSqlLine = (line) => {
    const m = /^INSERT INTO\s+.+?\bVALUES\s*\(/i.exec(line);
    if (!m || m[0].length < 20) return null;
    return { prefix: m[0], rest: line.slice(m[0].length) };
  };
  const factorSql = (text) => {
    if (/\$s\d/.test(text)) return null; // $sn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, sqlLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseSqlLine(line);
      if (parsed[idx]) sqlLines++;
    });
    if (sqlLines < 8) return null;
    const counts = new Map();
    for (const p of parsed) if (p) {
      counts.set(p.prefix, (counts.get(p.prefix) || 0) + 1);
      for (const lit of p.rest.match(/'(?:[^'\\]|''|\\.)*'/g) || [])
        if (lit.length >= 5)
          counts.set(lit, (counts.get(lit) || 0) + 1);
    }
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$s${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const p = parsed[idx];
      if (!p) return line;
      let head2 = p.prefix;
      const prefixRef = byValue.get(p.prefix);
      if (prefixRef) { factored++; head2 = prefixRef + " "; }
      const rest = p.rest.replace(/'(?:[^'\\]|''|\\.)*'/g,
        (lit) => {
          const ref = byValue.get(lit);
          if (!ref) return lit;
          factored++;
          return ref;
        });
      return head2 + rest;
    });
    if (!factored) return null;
    const header = `[pillar2 sql factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $sn expands to its exact bytes (a space after a `
      + `line-leading $sn is the separator, not part of the row); `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorSql(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < sqlMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      sqlFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0r. Python dict-repr key/literal legend factoring. Measured
  // 2026-12-23: 40 dict-repr lines (print/log of records) = 1,443
  // tok resent verbatim every turn; steps 0a-0q saved 0 (varied
  // ids/emails defeat template 0g, fragments defeat dict 0f,
  // single-quoted keys are not JSON/CSV/markup/form/SQL; CSS and
  // list-of-dicts already factor in earlier steps). The 'key':
  // tokens and categorical literals ('active', False, None)
  // repeat per line even when row values vary: rename both to
  // $p1..$pn under one legend header -- lossless, each $pn
  // expands to its exact bytes; varied values and all other
  // lines verbatim. The scanner consumes whole string literals,
  // so key-shaped text inside a value is never factored. >=8
  // repr lines, protected/fenced/pure-JSON lines verbatim,
  // existing $pn refs refuse (no collisions). Runs last of the
  // 0x steps so earlier steps keep their wins, before dedupe.
  // Deterministic (gain order, value tie-break; cache-stable
  // prefix), provider-bound copy only; under the min-savings
  // floor the result rides verbatim.
  const parsePyLine = (line) => {
    const tokens = [];
    let keys = 0, i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === "'" || ch === '"') {
        let j = i + 1;
        while (j < line.length && line[j] !== ch)
          j += line[j] === "\\" ? 2 : 1;
        if (j >= line.length) break; // unterminated: stop scanning
        const literal = line.slice(i, j + 1);
        const after = line.slice(j + 1);
        const prev = line.slice(0, i).trimEnd().at(-1) || "";
        if (ch === "'" && literal.length <= 42
            && after.startsWith(": ")
            && (prev === "{" || prev === "," || prev === "")) {
          tokens.push({ start: i, end: j + 2, value: literal + ":" });
          keys++;
        } else if (literal.length >= 5
            && (prev === ":" || prev === "[" || prev === ","
              || prev === "(" || prev === "{")
            && (after === "" || /^[,\]}):]/.test(after))) {
          tokens.push({ start: i, end: j + 1, value: literal });
        }
        i = j + 1;
        continue;
      }
      const bare = /^(?:True|False|None)(?=[,\]}):]|$)/.exec(line.slice(i));
      if (bare) {
        const prev = line.slice(0, i).trimEnd().at(-1) || "";
        if (prev === ":" || prev === "[" || prev === ","
            || prev === "(" || prev === "{")
          tokens.push({ start: i, end: i + bare[0].length,
            value: bare[0] });
        i += bare[0].length;
        continue;
      }
      i++;
    }
    return { tokens, keys };
  };
  const factorPyRepr = (text) => {
    if (/\$p\d/.test(text)) return null; // $pn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, reprLines = 0, keyTokens = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      const p = parsePyLine(line);
      if (!p.keys) return;
      parsed[idx] = p; reprLines++; keyTokens += p.keys;
    });
    if (reprLines < 8 || keyTokens < 16) return null;
    const counts = new Map();
    for (const p of parsed) if (p)
      for (const t of p.tokens)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$p${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const p = parsed[idx];
      if (!p) return line;
      let result = line;
      for (const t of [...p.tokens].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 py-repr factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $pn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorPyRepr(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < pyReprMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      pyReprFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0s. Cargo build-log verb-lead / registry-path legend factoring.
  // Measured 2026-12-23: 40 Compiling lines = 1,253 tok resent
  // verbatim every turn; steps 0a-0r saved 0 (varied crate
  // names/versions defeat template 0g, the registry path is an
  // infix fragment so dict 0f maximal tokens differ per crate,
  // indent-led lines are excluded from line-prefix 0e, and it is
  // not JSON/CSV/markup/form/SQL/py-repr). The right-aligned verb
  // lead ("   Compiling ") and the parenthesized registry path
  // prefix (" (/home/.../.cargo/registry/src/index.crates.io-
  // <hash>/") repeat per line even when crate names vary: rename
  // both to $b1..$bn under one legend header -- lossless, each
  // $bn expands to its exact bytes; crate name/version, the path
  // tail, and all other lines (Finished/Running/warnings/errors)
  // verbatim. >=8 cargo lines, protected/fenced/pure-JSON lines
  // verbatim, existing $bn refs refuse (no collisions). Runs last
  // of the 0x steps so earlier steps keep their wins, before
  // dedupe. Deterministic (gain order, value tie-break;
  // cache-stable prefix), provider-bound copy only; under the
  // min-savings floor the result rides verbatim.
  const parseCargoLine = (line) => {
    const m = /^(\s*(?:Compiling|Checking|Documenting|Downloading|Downloaded|Fresh) )\S+ v\S+/.exec(line);
    if (!m) return null;
    const spans = [{ start: 0, end: m[1].length, value: m[1] }];
    const tail = / \(([^()]*)\)$/.exec(line);
    if (tail) {
      const path = tail[1];
      const cut = Math.max(path.lastIndexOf("/"),
        path.lastIndexOf("\\"));
      if (cut >= 8) {
        const start = line.length - tail[0].length;
        spans.push({ start, end: start + 2 + cut + 1,
          value: line.slice(start, start + 2 + cut + 1) });
      }
    }
    return spans;
  };
  const factorCargo = (text) => {
    if (/\$b\d/.test(text)) return null; // $bn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, cargoLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseCargoLine(line);
      if (parsed[idx]) cargoLines++;
    });
    if (cargoLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$b${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 cargo factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $bn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorCargo(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < cargoMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      cargoFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }


  // 0t. Pytest -v nodeid/status legend factoring. Measured
  // 2026-12-23: realistic pytest -v 60 items = 1,522 tok resent
  // verbatim every turn; steps 0a-0s saved 0 (varied test names
  // and percentages defeat template 0g, the file+class nodeid
  // head is an infix fragment so dict 0f maximal tokens differ
  // per test, and it is not JSON/CSV/markup/form/SQL/py-repr/
  // cargo; tsc/go-test/ls-la lines are protected-verbatim so
  // they cannot factor, grep already partly factors). The
  // nodeid head ("tests/.../test_x.py::TestClass::") and the
  // status lead (" PASSED [") repeat per line even when test
  // names vary: rename both to $t1..$tn under one legend header
  // -- lossless, each $tn expands to its exact bytes; test
  // name/params, percentage, and all other lines verbatim.
  // Only PASSED/SKIPPED/XFAIL/XPASS factor; FAILED/ERROR lines
  // never parse and stay protected-verbatim. >=8 pytest lines,
  // fenced/pure-JSON lines verbatim, existing $tn
  // refs refuse (no collisions). Runs last of the 0x steps so
  // earlier steps keep their wins, before dedupe. Deterministic
  // (gain order, value tie-break; cache-stable prefix),
  // provider-bound copy only; under the min-savings floor the
  // result rides verbatim.
  const parsePytestLine = (line) => {
    const m = /^(\S+\.py(?:::)[^\s]+?) (PASSED|SKIPPED|XFAIL|XPASS)( \[.*)?$/
      .exec(line);
    if (!m) return null;
    const nodeid = m[1];
    const cut = nodeid.lastIndexOf("::");
    if (cut < 4) return null;
    const spans = [{ start: 0, end: cut + 2,
      value: line.slice(0, cut + 2) }];
    const statusAt = nodeid.length;
    const lead = m[3] ? ` ${m[2]} [` : ` ${m[2]}`;
    if (line.startsWith(lead, statusAt))
      spans.push({ start: statusAt, end: statusAt + lead.length,
        value: lead });
    return spans;
  };
  const factorPytest = (text) => {
    if (/\$t\d/.test(text)) return null; // $tn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, pytestLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      // Narrow protected carve-out: "test_x_0 PASSED" matches the
      // protected /\d+ passed/ pattern, so nearly every real
      // pytest line is protected. Legend factoring is lossless
      // (test name/status/percent verbatim, head expands exact),
      // unlike slicing; FAILED/ERROR never parse here and stay
      // protected-verbatim.
      parsed[idx] = parsePytestLine(line);
      if (parsed[idx]) pytestLines++;
    });
    if (pytestLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$t${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 pytest factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $tn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorPytest(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < pytestMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      pytestFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }


  // 0u. Docker-ps table legend factoring. Measured 2026-12-23:
  // docker ps 30 rows = 1,141 tok resent verbatim every turn;
  // steps 0a-0t saved 0 (varied ids/images/ports/names defeat
  // template 0g, the registry prefix and quoted command are
  // infix fragments so dict 0f maximal tokens differ per row;
  // jest 40 = 506/0 smaller, ls -la/tsc protected-verbatim).
  // The image registry prefix ("registry.../team/"), the quoted
  // command, and the port-map suffix fragment repeat per row
  // even when ids/names
  // vary: rename them to $d1..$dn under one legend header --
  // lossless, each $dn expands to its exact bytes; id, image
  // tail, created, uptime, host port, and name verbatim. Only
  // Up rows parse; Exited/Created/Restarting (failure state)
  // and the header stay verbatim. >=8 docker rows, protected/
  // fenced/pure-JSON lines verbatim, existing $dn refs refuse
  // (no collisions). Runs last of the 0x steps so earlier steps
  // keep their wins, before dedupe. Deterministic (gain order,
  // value tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides verbatim.
  const parseDockerLine = (line) => {
    const m = /^([0-9a-f]{12})( {2,})(\S+)( {2,})("[^"]*")( {2,})(.*)$/
      .exec(line);
    if (!m) return null;
    const rest = m[7], restAt = line.length - rest.length;
    const up = / {2,}Up /.exec(rest);
    if (!up) return null; // non-Up state stays verbatim
    const spans = [];
    const imageAt = 12 + m[2].length;
    const cut = m[3].lastIndexOf("/");
    if (cut >= 7) spans.push({ start: imageAt,
      end: imageAt + cut + 1, value: m[3].slice(0, cut + 1) });
    const cmdAt = imageAt + m[3].length + m[4].length;
    spans.push({ start: cmdAt, end: cmdAt + m[5].length,
      value: m[5] });
    spans.push({ start: restAt + up.index,
      end: restAt + up.index + up[0].length, value: up[0] });
    for (const pm of rest.matchAll(
        /(\d{1,3}(?:\.\d{1,3}){3}:)?\d+->(\d+\/(?:tcp|udp))/g)) {
      const at = restAt + pm.index;
      if (pm[1]) spans.push({ start: at, end: at + pm[1].length,
        value: pm[1] });
      const suffix = "->" + pm[2];
      spans.push({ start: at + pm[0].length - suffix.length,
        end: at + pm[0].length, value: suffix });
    }
    // A span immediately followed by a digit would make the ref
    // ambiguous ($d7 + "2 hours" reads as $d72): the "Up " lead
    // and the "0.0.0.0:" host prefix are excluded on that rule,
    // keeping every $dn unambiguously parseable.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorDocker = (text) => {
    if (/\$d\d/.test(text)) return null; // $dn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, dockerLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseDockerLine(line);
      if (parsed[idx]) dockerLines++;
    });
    if (dockerLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$d${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 docker factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $dn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorDocker(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < dockerMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      dockerFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0v. Systemd unit-table legend factoring. Measured
  // 2026-12-23: systemctl list-units 40 rows + 1 failed =
  // 1,115 tok resent verbatim every turn; steps 0a-0u saved
  // only 283 (ws-collapse alignment), the unit-type/load/
  // active/sub infix (".service loaded active running ")
  // repeats per row even when unit names/descriptions vary
  // (journal60 1,445/0 spans end digit-adjacent so refs would
  // be ambiguous, git-log50 740/0 subjects vary, gh-pr40
  // 708/0, kubectl40 already 328 via ws). Rename the infix
  // to $u1..$un under one legend header -- lossless, each
  // $un expands to its exact bytes; unit name and
  // description verbatim. Only loaded+active rows parse;
  // failed/inactive/not-found (failure state) and the header
  // stay verbatim. >=8 unit rows, protected/fenced/pure-JSON
  // lines verbatim, existing $un refs refuse (no collisions),
  // digit-leading descriptions excluded (ref ambiguity).
  // Runs last of the 0x steps so earlier steps keep their
  // wins, before dedupe. Deterministic (gain order, value
  // tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides
  // verbatim.
  const parseSystemdLine = (line) => {
    // Two spans: the unit-type suffix and the load/active/sub
    // columns. Split because raw-table alignment padding sits
    // between them and varies with unit-name length, while
    // each span's own bytes repeat exactly (padded or
    // ws-collapsed alike).
    const m = /^\S+?(\.(?:service|timer|socket|mount|target|path|slice|scope|device|automount|swap))(\s+)(loaded\s+active\s+(?:running|waiting|listening|mounted|exited|plugged|active)\s+)\S/
      .exec(line);
    if (!m) return null;
    const typeAt = line.indexOf(m[1]);
    const colsAt = typeAt + m[1].length + m[2].length;
    const spans = [
      { start: typeAt, end: typeAt + m[1].length, value: m[1] },
      { start: colsAt, end: colsAt + m[3].length, value: m[3] },
    ];
    // A span immediately followed by a digit would make the
    // ref ambiguous ($u7 + "3proxy" reads as $u73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorSystemd = (text) => {
    if (/\$u\d/.test(text)) return null; // $un refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, systemdLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseSystemdLine(line);
      if (parsed[idx]) systemdLines++;
    });
    if (systemdLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$u${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 systemd factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $un expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorSystemd(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < systemdMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      systemdFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0w. ls -la legend factoring. Measured 2026-12-23: ls -la
  // 40 rows = 660 tok resent verbatim every turn; steps 0a-0v
  // saved 0 (varied sizes/times/names defeat template 0g, the
  // perms/links/owner/group head varies with file kind so it
  // is no shared prefix, the month/day is an infix; go-test40
  // 555/0, kubectl40 499/0 probed). Rename the head span and
  // the month/day span to $l1..$ln under one legend header --
  // lossless, each $ln expands to its exact bytes; size, time
  // and name verbatim. >=8 ls rows, fenced/pure-JSON lines
  // verbatim, existing $ln refs refuse (no collisions). No
  // isProtectedLine skip here: its diff-prefix rule (^[-+])
  // marks every regular-file row, and factoring is lossless
  // -- an error-named file keeps name/size/time verbatim and
  // expands byte-exact, unlike slicing.
  // Runs last of the 0x steps so earlier steps keep their
  // wins, before dedupe. Deterministic (gain order, value
  // tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides
  // verbatim.
  const parseLsLine = (line) => {
    const m = /^([bcdlps-][rwxstST-]{9}[@+.]?)(\s+)(\d+)(\s+)(\S+)(\s+)(\S+)(\s+)(\d+)(\s+)((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2})(\s+)(?:\d{2}:\d{2}|\d{4})(\s+)\S/
      .exec(line);
    if (!m) return null;
    const headEnd = m[1].length + m[2].length + m[3].length
      + m[4].length + m[5].length + m[6].length + m[7].length;
    const dateAt = headEnd + m[8].length + m[9].length
      + m[10].length;
    const spans = [
      { start: 0, end: headEnd, value: line.slice(0, headEnd) },
      { start: dateAt, end: dateAt + m[11].length, value: m[11] },
    ];
    // A span immediately followed by a digit would make the
    // ref ambiguous ($l7 + "3" reads as $l73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorLs = (text) => {
    if (/\$l\d/.test(text)) return null; // $ln refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, lsLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseLsLine(line);
      if (parsed[idx]) lsLines++;
    });
    if (lsLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$l${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 ls factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $ln expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorLs(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < lsMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      lsFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0x. ps aux legend factoring. Measured 2026-12-23: ps aux
  // 40 rows = 1,342 tok resent verbatim every turn; steps
  // 0a-0w saved 0 (varied pid/cpu/vsz/rss/time defeat template
  // 0g, user/tty/stat/start/command-head repeat as infixes, no
  // shared prefix; git-log 588/0, jest 531/0, npm-outdated
  // 654/0 probed). Rename the user span, the tty/stat/start
  // span and the command-head token to $x1..$xn under one
  // legend header -- lossless, each $xn expands to its exact
  // bytes; pid/cpu/mem/vsz/rss/time and the command tail
  // verbatim. >=8 ps rows, protected/fenced/pure-JSON lines
  // verbatim (an error command keeps its whole row), existing
  // $xn refs refuse (no collisions).
  // Runs last of the 0x steps so earlier steps keep their
  // wins, before dedupe. Deterministic (gain order, value
  // tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides
  // verbatim.
  const parsePsLine = (line) => {
    const m = /^(\S+)\s+\d+\s+[\d.]+\s+[\d.]+\s+\d+\s+\d+\s+(\S+\s+[A-Za-z+<NLsl]+\s+(?:[A-Z][a-z]{2}\d{1,2}|\d{1,2}:\d{2}))\s+\d+:\d{2}(?::\d{2})?\s+(\S+)/d
      .exec(line);
    if (!m) return null;
    const spans = [1, 2, 3].map((g) => ({
      start: m.indices[g][0], end: m.indices[g][1],
      value: m[g] }));
    // A span immediately followed by a digit would make the
    // ref ambiguous ($x7 + "3" reads as $x73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorPs = (text) => {
    if (/\$x\d/.test(text)) return null; // $xn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, psLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parsePsLine(line);
      if (parsed[idx]) psLines++;
    });
    if (psLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$x${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 ps factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $xn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorPs(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < psMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      psFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0y. top table legend factoring. Measured 2026-12-23:
  // top -b 40 rows = 756 tok resent verbatim every turn;
  // steps 0a-0x saved 0 (varied pid/virt/res/cpu/mem/time
  // defeat template 0g, user+PR+NI and the command repeat
  // as infixes; tsc-varied 933/0 and eslint-varied 897/0
  // probed but protected error evidence, ls-R 775/0,
  // git-log 563/0, mount 493/0). Rename the user+PR+NI
  // span and the command token to $y1..$yn under one legend
  // header -- lossless, each $yn expands to its exact
  // bytes; pid/virt/res/shr/state/cpu/mem/time and any
  // command tail verbatim. >=8 top rows, protected/fenced/
  // pure-JSON lines verbatim (an error command keeps its
  // whole row), existing $yn refs refuse (no collisions).
  // Runs last of the 0x steps so earlier steps keep their
  // wins, before dedupe. Deterministic (gain order, value
  // tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides
  // verbatim.
  const parseTopLine = (line) => {
    const m = /^\s*\d+\s+(\S+\s+(?:-?\d+|rt)\s+-?\d+)\s+\d+[kmgtp]?\s+\d+[kmgtp]?\s+\d+[kmgtp]?\s+[A-Za-z]\s+[\d.]+\s+[\d.]+\s+\d+:\d{2}\.\d{2}\s+(\S+)/d
      .exec(line);
    if (!m) return null;
    const spans = [1, 2].map((g) => ({
      start: m.indices[g][0], end: m.indices[g][1],
      value: m[g] }));
    // A span immediately followed by a digit would make the
    // ref ambiguous ($y7 + "3" reads as $y73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorTop = (text) => {
    if (/\$y\d/.test(text)) return null; // $yn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, topLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || isProtectedLine(line)
          || line.startsWith("[pillar2 ")) return;
      parsed[idx] = parseTopLine(line);
      if (parsed[idx]) topLines++;
    });
    if (topLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$y${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 top factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $yn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorTop(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < topMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      topFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }


  // 0z. netstat table legend factoring. Measured 2026-12-23:
  // netstat -anp 40 varied rows = 979 tok resent verbatim
  // every turn; steps 0a-0y saved 118 (ws-collapse only;
  // proto/queues, local IP, foreign addr, state and
  // /program repeat as infixes; mount 698/0, aws-table
  // 850/0 generic pipe-table skipped, git-log-oneline
  // 468/0, go-test 555/0 protected PASS evidence). Rename
  // the proto..send-q span, local host, foreign addr,
  // state and /program tail to $z1..$zn under one legend
  // header -- lossless, each $zn expands to its exact
  // bytes; ports/pids verbatim. >=8 netstat rows, fenced/
  // pure-JSON lines verbatim, existing $zn refs refuse
  // (no collisions). Narrow protected carve-out (pytest
  // precedent): ESTABLISHED matches the case-sensitive
  // errno pattern, so nearly every real row is protected;
  // a row whose ONLY protected marker is ESTABLISHED
  // factors (lossless), any other marker (error program,
  // exit code) keeps the whole row verbatim. Runs last of
  // the 0x steps so earlier steps keep their wins, before
  // dedupe. Deterministic (gain order, value tie-break;
  // cache-stable prefix), provider-bound copy only; under
  // the min-savings floor the result rides verbatim.
  const parseNetstatLine = (line) => {
    const m = /^(tcp6?|udp6?)\s+\d+\s+\d+\s+(\S+):(?:\d+|\*)\s+(\S+:\S+)(?:\s+([A-Z][A-Z_]+))?(?:\s+(?:\d+(\/\S+)|-))?\s*$/d
      .exec(line);
    if (!m) return null;
    let headEnd = m.indices[2][0];
    while (headEnd > 0 && line[headEnd - 1] === " ") headEnd--;
    const spans = [{ start: 0, end: headEnd,
      value: line.slice(0, headEnd) }];
    for (const g of [2, 3, 4, 5]) if (m[g] !== undefined)
      spans.push({ start: m.indices[g][0], end: m.indices[g][1],
        value: m[g] });
    // A span immediately followed by a digit would make the
    // ref ambiguous ($z7 + "3" reads as $z73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorNetstat = (text) => {
    if (/\$z\d/.test(text)) return null; // $zn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, netstatLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      if (isProtectedLine(line.replace(/\bESTABLISHED\b/g, "")))
        return; // protected for a reason beyond ESTABLISHED
      parsed[idx] = parseNetstatLine(line);
      if (parsed[idx]) netstatLines++;
    });
    if (netstatLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$z${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 netstat factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $zn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorNetstat(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < netstatMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      netstatFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }


  // 0aa. lsof table legend factoring. Measured 2026-12-23:
  // lsof -i 40 varied rows = 1,190 tok resent verbatim
  // every turn; steps 0a-0z saved 0 (ESTABLISHED rows are
  // protected via the errno pattern, so ws-collapse skips
  // them; command/user/type, the size-off/TCP/local-host
  // span and the foreign/state tail repeat as infixes;
  // apt-list 875/0, git-branch-avv 641/0, gradle-deps
  // 620/0, git-diff-stat 544/0 probed). Rename the command,
  // user and type tokens, the size-off/TCP-or-UDP/local-host
  // span and the foreign/state tail to $a1..$an under one
  // legend header -- lossless, each $an expands to its exact
  // bytes; pid/fd/device/local port verbatim. >=8 lsof rows
  // (strict COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE
  // NAME shape; non-TCP/UDP rows factor command/user/type
  // only), fenced/pure-JSON lines verbatim, existing $an
  // refs refuse (no collisions). Narrow protected carve-out
  // (netstat precedent): ESTABLISHED matches the
  // case-sensitive errno pattern, so nearly every connected
  // row is protected; a row whose ONLY protected marker is
  // ESTABLISHED factors (lossless), any other marker (error
  // command, exit code) keeps the whole row verbatim. Runs
  // last of the 0x steps so earlier steps keep their wins,
  // before dedupe. Deterministic (gain order, value
  // tie-break; cache-stable prefix), provider-bound copy
  // only; under the min-savings floor the result rides
  // verbatim.
  const LSOF_TYPE = "(?:IPv4|IPv6|unix|REG|DIR|CHR|BLK|FIFO"
    + "|PIPE|sock|KQUEUE|FSEVENT|unknown)";
  const parseLsofLine = (line) => {
    const tcp = new RegExp("^(\\S+)\\s+\\d+\\s+(\\S+)\\s+"
      + "\\d+[A-Za-z-]*\\s+(" + LSOF_TYPE + ")\\s+\\S+\\s+"
      + "(\\S+\\s+(?:TCP|UDP)\\s+(?:\\[[^\\]]+\\]|[^\\s:]+)):(?:\\d+|\\*)"
      + "(->\\S+ \\([^)]+\\)| \\([^)]+\\))?\\s*$", "d")
      .exec(line);
    const m = tcp || new RegExp("^(\\S+)\\s+\\d+\\s+(\\S+)\\s+"
      + "\\d+[A-Za-z-]*\\s+(" + LSOF_TYPE + ")\\s+\\S+\\s+"
      + "\\S+\\s+\\S+\\s+\\S", "d").exec(line);
    if (!m) return null;
    const groups = tcp ? [1, 2, 3, 4, 5] : [1, 2, 3];
    const spans = groups.filter((g) => m[g] !== undefined)
      .map((g) => ({ start: m.indices[g][0],
        end: m.indices[g][1], value: m[g] }));
    // A span immediately followed by a digit would make the
    // ref ambiguous ($a7 + "3" reads as $a73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorLsof = (text) => {
    if (/\$a\d/.test(text)) return null; // $an refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, lsofLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      if (isProtectedLine(line.replace(/\bESTABLISHED\b/g, "")))
        return; // protected for a reason beyond ESTABLISHED
      parsed[idx] = parseLsofLine(line);
      if (parsed[idx]) lsofLines++;
    });
    if (lsofLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$a${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 lsof factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $an expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorLsof(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < lsofMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      lsofFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }


  // 0ab. systemctl list-timers legend factoring. Measured
  // 2026-12-23: list-timers 40 varied rows = 1,158 tok
  // resent verbatim every turn; steps 0a-0aa saved 0
  // (apt-list 688/0, gh-issue-list 684/0, git-log-oneline
  // 458/0 probed; dpkg-l saved ws-collapse only). NEXT/LAST
  // date prefixes, the :SS TZ span and the unit stem +
  // .timer/.service suffixes repeat as infixes. Rename them
  // to $r1..$rn under one legend header -- lossless, each
  // $rn expands to its exact bytes; clock times, LEFT/PASSED
  // spans verbatim. >=8 timer rows (strict Day YYYY-MM-DD
  // HH:MM:SS TZ ... left ... ago unit.timer unit.service
  // shape), protected/fenced/pure-JSON lines verbatim,
  // existing $rn refs refuse (no collisions). Runs last of
  // the 0x steps so earlier steps keep their wins, before
  // dedupe. Deterministic (gain order, value tie-break;
  // cache-stable prefix), provider-bound copy only; under
  // the min-savings floor the result rides verbatim.
  const TIMER_ROW = new RegExp("^(\\w{3} \\d{4}-\\d{2}-\\d{2})"
    + " \\d{2}:\\d{2}(:\\d{2} \\S+)\\s+\\S+(?: \\S+)? left\\s+"
    + "(\\w{3} \\d{4}-\\d{2}-\\d{2})"
    + " \\d{2}:\\d{2}(:\\d{2} \\S+)\\s+\\S+(?: \\S+)? ago\\s+"
    + "(\\S+?)(\\.timer)\\s+(\\S+?)(\\.service)\\s*$", "d");
  const parseTimerLine = (line) => {
    const m = TIMER_ROW.exec(line);
    if (!m) return null;
    const spans = [1, 2, 3, 4, 5, 6, 7, 8]
      .map((g) => ({ start: m.indices[g][0],
        end: m.indices[g][1], value: m[g] }));
    // A span immediately followed by a digit would make the
    // ref ambiguous ($r7 + "3" reads as $r73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorTimers = (text) => {
    if (/\$r\d/.test(text)) return null; // $rn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, timerLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      if (isProtectedLine(line)) return;
      parsed[idx] = parseTimerLine(line);
      if (parsed[idx]) timerLines++;
    });
    if (timerLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$r${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 timers factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $rn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorTimers(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < timersMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      timersFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0ac. iptables -L legend factoring. Measured 2026-12-23:
  // iptables -L -n -v 40 varied rows = 1,310 tok resent
  // verbatim every turn; steps 0a-0ab saved 0 (tar-tvf
  // 908/0, apt-list 870/0, npm-outdated 586/0, ip-neigh
  // 550/0 probed). Target+pad, prot+opt, in/out,
  // source/destination CIDR+pad and tail phrases (tcp dpt:,
  // state/ctstate lists, multiport) repeat as infixes.
  // Rename them to $i1..$in under one legend header --
  // lossless, each $in expands to its exact bytes; pkts/
  // bytes counts, ports and chain headers verbatim. >=8
  // rule rows (strict [pkts bytes] target prot -- [in out]
  // src-cidr dst-cidr shape, ip6tables CIDRs included),
  // fenced/pure-JSON lines verbatim, existing $in refs
  // refuse (no collisions). Narrow protected carve-out
  // (netstat/lsof precedent): ESTABLISHED matches the
  // case-sensitive errno pattern, so state rows are
  // protected and ws-collapse skips them; a row whose ONLY
  // protected marker is ESTABLISHED factors (lossless), any
  // other marker (error target, exit code) keeps the whole
  // row verbatim. Quoted tails (LOG prefixes) factor
  // columns only. Runs last of the 0x steps so earlier
  // steps keep their wins, before dedupe. Deterministic
  // (gain order, value tie-break; cache-stable prefix),
  // provider-bound copy only; under the min-savings floor
  // the result rides verbatim.
  const IPT_CIDR = "(?:\\d{1,3}(?:\\.\\d{1,3}){3}/\\d{1,2}"
    + "|[0-9a-fA-F:]{2,}/\\d{1,3})";
  const IPT_TAIL = /(?:tcp|udp) [sd]pt:\d+|multiport [sd]ports [\d,]+|(?:ct)?state [A-Z][A-Z,]*/g;
  const parseIptablesLine = (line) => {
    const head = new RegExp("^(?:\\s*\\d+\\s+\\d+\\s+)?"
      + "([A-Za-z][\\w-]*\\s+)"
      + "((?:tcp|udp|icmp|icmpv6|all|\\d+)\\s+--\\s+)", "d")
      .exec(line);
    if (!head) return null;
    const rest = line.slice(head[0].length);
    const cols = new RegExp("^(?:(\\S+\\s+)(\\S+\\s+))?"
      + "(" + IPT_CIDR + "\\s+)(" + IPT_CIDR + "\\s*)(\\S.*)?$", "d")
      .exec(rest);
    if (!cols) return null;
    const base = head[0].length;
    const spans = [1, 2].map((g) => ({ start: head.indices[g][0],
      end: head.indices[g][1], value: head[g] }));
    for (const g of [1, 2, 3, 4]) {
      if (cols[g] === undefined) continue;
      // in/out present only when both precede the CIDRs; a
      // lone pair that is itself CIDR-shaped means no in/out
      // columns were printed (regex backtracks to that too).
      spans.push({ start: base + cols.indices[g][0],
        end: base + cols.indices[g][1], value: cols[g] });
    }
    const tail = cols[5];
    if (tail && !/["'`]/.test(tail)) {
      const tailAt = base + cols.indices[5][0];
      for (const m of tail.matchAll(IPT_TAIL))
        spans.push({ start: tailAt + m.index,
          end: tailAt + m.index + m[0].length, value: m[0] });
    }
    // A span immediately followed by a digit would make the
    // ref ambiguous ($i7 + "3" reads as $i73): drop it.
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorIptables = (text) => {
    if (/\$i\d/.test(text)) return null; // $in refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, ruleLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      if (isProtectedLine(line.replace(/\bESTABLISHED\b/g, "")))
        return; // protected for a reason beyond ESTABLISHED
      parsed[idx] = parseIptablesLine(line);
      if (parsed[idx]) ruleLines++;
    });
    if (ruleLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$i${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 iptables factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $in expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorIptables(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < iptablesMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      iptablesFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 0ad. tar -tvf legend factoring. Measured 2026-12-23:
  // tar -tvf 50 varied rows = 1,031 tok resent verbatim
  // every turn; steps 0a-0ac saved 0 (largest saved-0
  // probe: mount 680/0, md5sum 723/0, env 641/0; ss-tan
  // 899 saved only 141). Mode+pad, owner/group+pad,
  // date+pad and the path directory prefix repeat as
  // infixes. Rename them to $v1..$vn under one legend
  // header -- lossless, each $vn expands to its exact
  // bytes; size, time and file name verbatim. >=8 tar
  // rows (strict mode owner/group size ISO-date time
  // path shape), fenced/pure-JSON lines verbatim,
  // existing $vn refs refuse (no collisions). Narrow
  // protected carve-out (ls/iptables precedent): the
  // diff-prefix rule (^[-+]) marks every regular-file
  // row, so the mode char is neutralized for the
  // protected check; any other marker (error-named
  // file, exit code) keeps the whole row verbatim.
  // Runs last of the 0x steps so earlier steps keep
  // their wins, before dedupe. Deterministic (gain
  // order, value tie-break; cache-stable prefix),
  // provider-bound copy only; under the min-savings
  // floor the result rides verbatim.
  const parseTarLine = (line) => {
    const m = /^([bcdlps-][rwxStTs-]{9}[@+.]?\s+)(\S+\/\S+\s+)(\d+\s+)(\d{4}-\d{2}-\d{2}\s+)(\d{2}:\d{2}(?::\d{2})?\s+)(\S.*)$/d
      .exec(line);
    if (!m) return null;
    const spans = [1, 2, 4].map((g) => ({ start: m.indices[g][0],
      end: m.indices[g][1], value: m[g] }));
    const pathAt = m.indices[6][0];
    const dir = /^\/?(?:[^/\s]+\/){1,2}/.exec(m[6]);
    if (dir && dir[0].length < m[6].length)
      spans.push({ start: pathAt, end: pathAt + dir[0].length,
        value: dir[0] });
    for (const tail of [" -> ", " link to "]) {
      const at = m[6].indexOf(tail);
      if (at > 0) spans.push({ start: pathAt + at,
        end: pathAt + at + tail.length, value: tail });
    }
    // A span immediately followed by a digit would make the
    // ref ambiguous ($v7 + "3" reads as $v73): shed trailing
    // whitespace so the separator stays in the output, then
    // drop any span still digit-followed.
    for (const t of spans) {
      if (/\d/.test(line[t.end] || "") && /\s$/.test(t.value)) {
        t.value = t.value.replace(/\s+$/, "");
        t.end = t.start + t.value.length;
      }
    }
    return spans.filter((t) => !/\d/.test(line[t.end] || ""));
  };
  const factorTar = (text) => {
    if (/\$v\d/.test(text)) return null; // $vn refs would collide
    const head = text.trimStart()[0];
    if (head === "{" || head === "[") {
      try { JSON.parse(text.trim()); return null; } catch { /* not JSON */ }
    }
    const lines = text.split("\n");
    const parsed = new Array(lines.length).fill(null);
    let inFence = false, tarLines = 0;
    lines.forEach((line, idx) => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence || line.startsWith("[pillar2 ")) return;
      if (isProtectedLine(line.replace(/^[bcdlps-]/, "x")))
        return; // protected for a reason beyond the mode char
      parsed[idx] = parseTarLine(line);
      if (parsed[idx]) tarLines++;
    });
    if (tarLines < 8) return null;
    const counts = new Map();
    for (const spans of parsed) if (spans)
      for (const t of spans)
        counts.set(t.value, (counts.get(t.value) || 0) + 1);
    const entries = [...counts]
      .filter(([, n]) => n >= 4)
      .map(([value, n]) => ({ value, n,
        gain: n * (value.length - 4)
          - JSON.stringify(value).length - 6 }))
      .filter((e) => e.gain > 0)
      .sort((a, b) => b.gain - a.gain
        || (a.value < b.value ? -1 : 1))
      .slice(0, 32);
    if (!entries.length) return null;
    entries.forEach((e, k) => { e.ref = `$v${k + 1}`; });
    const byValue = new Map(entries.map((e) => [e.value, e.ref]));
    let factored = 0;
    const out = lines.map((line, idx) => {
      const spans = parsed[idx];
      if (!spans) return line;
      let result = line;
      for (const t of [...spans].reverse()) {
        const ref = byValue.get(t.value);
        if (!ref) continue;
        factored++;
        result = result.slice(0, t.start) + ref
          + result.slice(t.end);
      }
      return result;
    });
    if (!factored) return null;
    const header = `[pillar2 tar factored: ${factored} `
      + `occurrence(s) renamed via legend `
      + entries.map((e) => `${e.ref}=${JSON.stringify(e.value)}`)
        .join(" ")
      + ` \u2014 each $vn expands to its exact bytes; `
      + `other bytes verbatim]`;
    return { out: header + "\n" + out.join("\n"), factored };
  };
  {
    let factoredReq = null;
    req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (b.text.length < 512) return;
      const r = factorTar(b.text);
      if (!r) return;
      const saved = estimateTokens(b.text) - estimateTokens(r.out);
      if (saved < tarMinSavedTokens) return; // must pay
      if (!factoredReq) factoredReq = req.messages.slice();
      if (factoredReq[i] === req.messages[i])
        factoredReq[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      factoredReq[i].content[j] = { ...factoredReq[i].content[j],
        text: r.out };
      tarFactored += r.factored; savedTokens += saved;
    }));
    if (factoredReq) req = { ...req, messages: factoredReq };
  }

  // 1. Lossless duplicate elision: agents re-read the same file / re-run
  // the same command and history resends every copy every turn. Keep the
  // LATEST copy verbatim (compaction elides oldest-first and protects
  // recent turns, so the retained copy is the one compaction keeps);
  // earlier copies become a stub carrying their protected lines verbatim.
  const latestAt = new Map(); // hash -> {i, j}
  req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
    if (b.type === "tool_result" && typeof b.text === "string"
      && estimateTokens(b.text) >= dedupeMinTokens) latestAt.set(sha256(b.text), { i, j });
  }));
  const elided = new Set();
  req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
    if (b.type !== "tool_result" || typeof b.text !== "string") return;
    const rawTokens = estimateTokens(b.text);
    if (rawTokens < dedupeMinTokens) return;
    const hash = sha256(b.text), latest = latestAt.get(hash);
    if (!latest || (latest.i === i && latest.j === j)) return;
    const protectedLines = [...new Set(b.text.split("\n").filter(isProtectedLine))];
    const stub = `[pillar2 duplicate elided: identical tool result (~${rawTokens} tokens, `
      + `sha256:${hash.slice(0, 12)}) retained later in this request]`
      + (protectedLines.length ? "\n" + protectedLines.join("\n") : "");
    if (estimateTokens(stub) >= rawTokens / 2) return; // stub must pay for itself
    replaceBlock(i, j, stub);
    elided.add(`${i}:${j}`);
    deduped++; savedTokens += rawTokens - estimateTokens(stub);
  }));
  // 2. Slice oversized results. Threshold 4000 (was 8000): a 7.9k-token
  // result previously rode every turn unsliced forever; the slicer cap
  // (min(1500, 20%)) + protected lines + omission marker bound the loss,
  // and the tool can be re-run for the raw bytes.
  req.messages.forEach((m, i) => {
    (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (elided.has(`${i}:${j}`)) return;
      if (estimateTokens(b.text) <= thresholdTokens) return;
      let r;
      if (economy) r = economy.slice(b.text, { query });
      else {
        const key = sliceMemoKey(b.text, PILLAR2_CONSTANTS.toolGamma, false);
        r = statelessMemo.get(key)
          ?? statelessMemo.put(key, sliceToolResult(b.text, { query }));
      }
      if (!r || r.complete || r.saved <= 0) return;
      replaceBlock(i, j, r.text +
        `\n[pillar2 sliced: ${r.rawTokens} -> ${r.tokens} tokens, protected lines kept verbatim]`);
      sliced++; savedTokens += r.saved;
    });
  });
  // 3. Elide oversized string fields in EXECUTED tool_use inputs.
  // Measured 2026-12-23: a 12,718-token write_file content field resent
  // verbatim every turn (steps 1-2 touch tool_result text only;
  // compaction shrinks inputs only once over budget). The call already
  // ran — its result is in history — so the model needs the shape and
  // short fields (path, command head), not the payload; it can re-read
  // the file for exact bytes. Marker depends only on content hash +
  // size, so elided bytes are identical every later turn (cache-stable
  // prefix). Pending calls (no matching tool_result) are never touched:
  // approval/dispatch payloads stay exact. Provider-bound copy only —
  // the caller's request is not mutated.
  const executed = new Set();
  for (const m of req.messages) for (const b of m.content || [])
    if (b.type === "tool_result" && (b.toolUseId || b.tool_use_id))
      executed.add(String(b.toolUseId || b.tool_use_id));
  const elideValue = (value, depth) => {
    if (typeof value === "string") {
      const rawTokens = estimateTokens(value);
      if (rawTokens <= inputThresholdTokens) return value;
      const marker = `[pillar2 tool input elided: ~${rawTokens} tokens, `
        + `sha256:${sha256(value).slice(0, 12)}; executed call, payload `
        + `not resent — re-read the target for exact bytes] `
        + JSON.stringify(value.slice(0, 160));
      if (estimateTokens(marker) >= rawTokens / 2) return value;
      inputElided++; savedTokens += rawTokens - estimateTokens(marker);
      return marker;
    }
    if (depth >= 6 || !value || typeof value !== "object") return value;
    if (Array.isArray(value))
      return value.map((v) => elideValue(v, depth + 1));
    return Object.fromEntries(Object.entries(value)
      .map(([k, v]) => [k, elideValue(v, depth + 1)]));
  };
  req.messages.forEach((m, i) => {
    (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_use" || !b.id || !executed.has(String(b.id)))
        return;
      if (!b.input || typeof b.input !== "object") return;
      const before = inputElided;
      const input = elideValue(b.input, 0);
      if (inputElided === before) return;
      if (!messages) messages = req.messages.slice();
      if (messages[i] === req.messages[i])
        messages[i] = { ...req.messages[i], content: req.messages[i].content.slice() };
      messages[i].content[j] = { ...messages[i].content[j], input };
    });
  });
  // 4. Image-history budget: keep only the most recent images verbatim.
  // Measured 2026-12-23: 20 screenshots in history = ~32,000 tokens
  // (1,600/image, matching canonicalBlockTokens) + 4,002,774 request
  // bytes resent every turn; steps 1-3 saved 0 and compaction elides
  // images only past 80% of budget. Older frames were already acted on;
  // the latest frames are current state (hot), older ones go cold to a
  // deterministic hash+media+size marker — re-screenshot for pixels.
  // Marker depends only on the image bytes, so elided bytes are
  // identical every later turn (cache-stable prefix). Provider-bound
  // copy only — the caller's request is not mutated.
  const IMAGE_TOKEN_ESTIMATE = 1600;
  const imageUnits = []; // {i, j, k|null} in history order
  req.messages.forEach((m, i) => (m.content || []).forEach((b, j) => {
    if (b.type === "image" || b.type === "image_url")
      imageUnits.push({ i, j, k: null });
    else if (b.type === "tool_result" && Array.isArray(b.images))
      b.images.forEach((_, k) => imageUnits.push({ i, j, k }));
  }));
  const keepImages = Math.max(0, Math.floor(imageKeepRecent) || 0);
  const coldImages = imageUnits.slice(0,
    Math.max(0, imageUnits.length - keepImages));
  if (coldImages.length) {
    const markerFor = (img) => {
      const data = typeof img?.data === "string" ? img.data
        : typeof img?.url === "string" ? img.url : "";
      const media = img?.mediaType || img?.media_type
        || /^data:([^;,]+)/.exec(data)?.[1] || "image";
      const kb = data ? Math.round(data.length * 0.75 / 1024) : 0;
      return `[pillar2 image elided: older image ~${IMAGE_TOKEN_ESTIMATE} `
        + `tokens, ${media}${kb ? `, ~${kb} KB` : ""}, `
        + `sha256:${sha256(data).slice(0, 12)}; most recent `
        + `${keepImages} image(s) retained — re-screenshot/re-read `
        + `for current pixels]`;
    };
    const mutableContent = (i) => {
      if (!messages) messages = req.messages.slice();
      if (messages[i] === req.messages[i])
        messages[i] = { ...req.messages[i],
          content: req.messages[i].content.slice() };
      return messages[i].content;
    };
    // Group tool_result images per block so text appends once.
    const byBlock = new Map();
    for (const u of coldImages) {
      const key = `${u.i}:${u.j}`;
      if (!byBlock.has(key)) byBlock.set(key, []);
      byBlock.get(key).push(u);
    }
    for (const units of byBlock.values()) {
      const { i, j } = units[0];
      const block = req.messages[i].content[j];
      const content = mutableContent(i);
      if (units[0].k === null) {
        const marker = markerFor(block.image || block.source
          || block.image_url);
        content[j] = { type: "text", text: marker };
        imagesElided++;
        savedTokens += IMAGE_TOKEN_ESTIMATE - estimateTokens(marker);
      } else {
        const cold = new Set(units.map((u) => u.k));
        const markers = units.map((u) => markerFor(block.images[u.k]));
        content[j] = { ...block,
          images: block.images.filter((_, k) => !cold.has(k)),
          text: [block.text, ...markers].filter(Boolean).join("\n") };
        imagesElided += units.length;
        for (const marker of markers)
          savedTokens += IMAGE_TOKEN_ESTIMATE - estimateTokens(marker);
      }
    }
  }
  // 5. Stale tool-result batch elision + 6. stable prefix (lane B):
  // history-level summarization of results older than the recent tail
  // (batch-gated, see elideStaleToolResults), then deterministic tool
  // order / schema keys / volatile-tail placement so the provider
  // prompt-cache prefix is byte-stable across turns.
  let finalReq = messages ? { ...req, messages } : req;
  const stale = elideStaleToolResults(finalReq);
  if (stale.staleElided) {
    finalReq = stale.req;
    staleElided = stale.staleElided;
    savedTokens += stale.savedTokens;
  }
  const stable = stablePrefixRequest(finalReq);
  finalReq = stable.req;
  prefixStable = stable.toolsReordered + stable.systemReordered;
  prefixHash = stable.prefixHash;
  prefixTokens = stable.prefixTokens;
  return { req: finalReq, sliced, deduped,
    inputElided, imagesElided, jsonMinified, ansiStripped,
    base64Elided, repeatCollapsed, pathPrefixFactored, linePrefixFactored,
    dictFactored, templateFactored, wsCollapsed, jsonKeysFactored,
    jsonValuesFactored, hexdumpFactored, lineNumbersFactored,
    ndjsonFactored, csvFactored, markupFactored, formFactored, sqlFactored,
    pyReprFactored, cargoFactored, pytestFactored, dockerFactored,
    systemdFactored, lsFactored, psFactored, topFactored, netstatFactored,
    lsofFactored, timersFactored, iptablesFactored, tarFactored,
    staleElided, prefixStable, prefixHash, prefixTokens,
    savedTokens };
}
/** Session-state context selection via compileContext (pointer vs full). */
export function compileSessionContext({ goal = "", facts = [], budgetTokens = 2000 } = {}) {
  const pool = facts.map((f, i) => ({
    id: `fact-${i}`, text: String(f), recomputable: true, reuse: 1,
    rederiveCost: estimateTokens(String(f)), value: facts.length - i, risk: 0,
  }));
  return compileContext({ state: { goal }, turns: [], pool }, { budgetTokens });
}

// ---------- 5. QuotaPacer.rates() telemetry ----------
// Water-filling allocation across known providers for queued demand.
// Telemetry only: ordering/feasibility stay with pillar3 + ProviderHealth.
export function providerPacingRates(pacer, models, { queued = 0 } = {}) {
  if (!pacer || !models?.length) return null;
  try {
    const providers = models.map((m) => ({
      id: m.provider || m.id,
      capacityPerSec: Math.max(0, (m.limits?.RPM ?? 60) / 60),
      remaining: m.remaining ?? null, resetAtMs: m.resetAtMs ?? null,
    }));
    const dedup = [...new Map(providers.map((p) => [p.id, p])).values()];
    const rates = pacer.rates(dedup, { queued, horizonMs: 60_000 });
    return Object.fromEntries([...rates].map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
  } catch { return null; }
}

// ---------- 6. Context OS session factory ----------
// One address space per run. Frame budget defaults to a conservative
// slice of the smallest free-tier window; callers with a known model
// window pass budgetTokens. WINKIT_CONTEXT_OS=off => null (legacy
// transcript context), matching the pillar flag convention.
export function createContextSession({ runId = "run", budgetTokens = 32_000,
  swapPath = null, env = process.env } = {}) {
  if (!contextOsEnabled(env)) return null;
  return new ContextSession({ runId,
    os: new ContextOS({ frameBudgetTokens: budgetTokens, name: runId,
      swap: new SwapStore({ path: swapPath }) }) });
}
