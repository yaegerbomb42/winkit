/**
 * Winkit custom tool stack — typed tool registry (single contract for every tool).
 *
 * Design rule (Astra/ChatGPT math): every action passes the controller.
 * A tool is not a bare function; it is a contract declaring category,
 * permissions, input/output schema, expected cost/latency, reliability prior,
 * verification method and sandbox scope. The registry enforces permissions
 * before dispatch, journals every invocation for the visible trajectory,
 * settles actual cost/latency, and updates a Beta reliability posterior so
 * routing can pick the cheapest tool satisfying a reliability floor.
 *
 * Honest status: contracts carry status implemented|adapter|planned.
 * Planned tools are listed for planning but refuse invocation — never fake.
 */
import { classifyToolRisk } from "../../shared/tool-risk.mjs";
import { withSignature, validateCapability } from "../../shared/capability-store.mjs";
import { budgetToolResult, TOOL_RESULT_BUDGET_BYTES } from "./result-budget.mjs";
export { TOOL_RESULT_BUDGET_BYTES };

export const TOOL_CATEGORIES = [
  "coding", "computer", "search", "browser", "files", "docs", "data",
  "terminal", "media", "comms", "calendar", "scheduling", "monitoring",
  "memory", "verification",
];
export const PERMISSIONS = [
  "fs:read", "fs:write", "net:read", "net:write", "exec", "computer",
  "credentials", "external-send", "schedule", "memory:read", "memory:write",
];
export const TOOL_STATUS = ["implemented", "adapter", "planned"];
const ID_RE = /^[a-z][a-z0-9_.-]{1,63}$/;

/** Step 65 tool-runtime sandbox bounds: every dispatch is size-, depth-,
 * time- and concurrency-bounded before a handler runs. Egress is deny-default:
 * net tools declare an explicit hostname allowlist, never IPs or bare *. */
export const TOOL_RUNTIME_LIMITS = Object.freeze({
  defaultTimeoutMs: 30_000, minTimeoutMs: 10, maxTimeoutMs: 600_000,
  maxInputBytes: 4 * 1024 * 1024, maxResultBytes: 8 * 1024 * 1024,
  maxInputNodes: 10_000, maxDepth: 32, maxConcurrent: 32, maxEgressHosts: 32,
});
const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Caller timeouts are untrusted: non-finite/non-number falls back to the
 * default (never Node's 1ms setTimeout-overflow clamp), finite values are
 * clamped into [min, max] so no invocation can hang unbounded. */
export function clampToolTimeoutMs(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return TOOL_RUNTIME_LIMITS.defaultTimeoutMs;
  return Math.min(TOOL_RUNTIME_LIMITS.maxTimeoutMs, Math.max(TOOL_RUNTIME_LIMITS.minTimeoutMs, Math.floor(v)));
}

/** Iterative size/depth/node measurement; cycles and forbidden keys are
 * errors, getters that throw propagate to the caller's envelope catch.
 * Byte counts are estimated from string lengths (early-exit past budget). */
export function measureToolValue(value, { maxBytes, maxNodes = TOOL_RUNTIME_LIMITS.maxInputNodes, maxDepth = TOOL_RUNTIME_LIMITS.maxDepth } = {}) {
  let bytes = 0, nodes = 0;
  const seen = new Set(), stack = [[value, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop();
    if (++nodes > maxNodes) return { error: `node budget ${maxNodes} exceeded`, bytes, nodes };
    if (depth > maxDepth) return { error: `depth budget ${maxDepth} exceeded`, bytes, nodes };
    if (typeof v === "string") bytes += v.length;
    else if (typeof v === "number" || typeof v === "boolean" || v == null) bytes += 8;
    else if (Array.isArray(v) || isObj(v)) {
      if (seen.has(v)) return { error: "cyclic value", bytes, nodes };
      seen.add(v);
      if (Array.isArray(v)) { for (const item of v) stack.push([item, depth + 1]); }
      else for (const k of Object.keys(v)) {
        if (FORBIDDEN_KEYS.has(k)) return { error: `forbidden key ${k}`, bytes, nodes };
        bytes += k.length; stack.push([v[k], depth + 1]);
      }
    } else bytes += 16;
    if (bytes > maxBytes) return { error: `byte budget ${maxBytes} exceeded`, bytes, nodes };
  }
  return { error: null, bytes, nodes };
}
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** JSON-schema-lite validation: type/required/properties/items/enum/min/max. */
export function validateAgainstSchema(value, schema, path = "$", budget = { depth: 0, nodes: 0 }) {
  if (!isObj(schema)) return null;
  if (budget.depth > TOOL_RUNTIME_LIMITS.maxDepth || ++budget.nodes > TOOL_RUNTIME_LIMITS.maxInputNodes)
    return `${path} exceeds schema validation budget`;
  if (schema.enum && !schema.enum.includes(value)) return `${path} not in enum`;
  const t = schema.type;
  if (t) {
    const ok = t === "array" ? Array.isArray(value)
      : t === "object" ? isObj(value)
      : t === "integer" ? Number.isInteger(value)
      : t === "number" ? typeof value === "number" && Number.isFinite(value)
      : typeof value === t;
    if (!ok) return `${path} expected ${t}`;
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) return `${path} too short`;
    if (schema.maxLength != null && value.length > schema.maxLength) return `${path} too long`;
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) return `${path} below minimum`;
    if (schema.maximum != null && value > schema.maximum) return `${path} above maximum`;
  }
  if (isObj(value) && isObj(schema.properties)) {
    for (const k of schema.required || []) if (!(k in value)) return `${path}.${k} required`;
    if (schema.additionalProperties === false)
      for (const k of Object.keys(value)) if (!(k in schema.properties)) return `${path}.${k} not allowed`;
    for (const [k, sub] of Object.entries(schema.properties))
      if (k in value) { budget.depth++; const e = validateAgainstSchema(value[k], sub, `${path}.${k}`, budget); budget.depth--; if (e) return e; }
  }
  if (Array.isArray(value) && schema.items)
    for (let i = 0; i < value.length; i++) { budget.depth++; const e = validateAgainstSchema(value[i], schema.items, `${path}[${i}]`, budget); budget.depth--; if (e) return e; }
  return null;
}

/** Validate a tool contract. Error string or null (fail-closed). */
export function validateToolContract(c) {
  if (!isObj(c)) return "contract must be object";
  if (!ID_RE.test(c.id || "")) return "invalid tool id";
  if (!TOOL_CATEGORIES.includes(c.category)) return "unknown category " + c.category;
  if (typeof c.description !== "string" || c.description.length < 10 || c.description.length > 400) return "description 10..400 chars";
  if (!TOOL_STATUS.includes(c.status)) return "unknown status";
  if (!Array.isArray(c.permissions) || c.permissions.some((p) => !PERMISSIONS.includes(p))) return "invalid permissions";
  if (new Set(c.permissions).size !== c.permissions.length) return "duplicate permissions";
  if (c.verify != null && typeof c.verify !== "function") return "verify must be function";
  if (c.egressHosts != null) {
    if (!Array.isArray(c.egressHosts) || c.egressHosts.length > TOOL_RUNTIME_LIMITS.maxEgressHosts
      || c.egressHosts.some((h) => typeof h !== "string" || !HOST_RE.test(h) || /\.\d+$/.test(h)))
      return "invalid egressHosts (hostname allowlist only, no IPs or bare *)";
    if (!c.permissions.some((p) => p.startsWith("net:"))) return "egressHosts requires a net permission";
  }
  if (!isObj(c.input) || c.input.type !== "object") return "input schema must be object schema";
  if (!isObj(c.output)) return "output schema required";
  for (const k of ["costCredits", "latencyP50Ms", "latencyP95Ms"])
    if (!(typeof c[k] === "number" && Number.isFinite(c[k]) && c[k] >= 0)) return k + " must be >=0 number";
  if (c.latencyP95Ms < c.latencyP50Ms) return "latencyP95 < p50";
  if (!(c.reliability > 0 && c.reliability <= 1)) return "reliability in (0,1]";
  if (typeof c.verification !== "string" || !c.verification) return "verification method required";
  if (c.status !== "planned" && typeof c.handler !== "function" && !c.adapter) return "implemented/adapter tool needs handler or adapter name";
  return null;
}


/** Lane H loop-breaker: repeated identical errors (same run+tool+input+
 * normalized error) trip after LOOP_BREAKER_THRESHOLD; further identical
 * attempts are approval-gated instead of burning tokens/compute in a
 * retry loop. Fingerprints are hashes — journal/envelope carry metadata
 * only, never input values. Approval permits one retry; success clears. */
export const LOOP_BREAKER_THRESHOLD = 3;
const LOOP_BREAKER_WINDOW_MS = 10 * 60 * 1000;
const LOOP_BREAKER_MAX_ENTRIES = 512;

function canonicalForFingerprint(value, depth = 0) {
  if (depth > 6) return "…";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.slice(0, 32).map((v) => canonicalForFingerprint(v, depth + 1)).join(",") + "]";
  return "{" + Object.keys(value).sort((a, b) => a.localeCompare(b)).slice(0, 64)
    .map((k) => JSON.stringify(k) + ":" + canonicalForFingerprint(value[k], depth + 1)).join(",") + "}";
}
function fingerprintHash(text) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.codePointAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
export function toolErrorFingerprint(toolId, input, errorText) {
  const normalized = String(errorText ?? "")
    .replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 300);
  return fingerprintHash(toolId + "\n" + canonicalForFingerprint(input) + "\n" + normalized);
}
function inputFingerprint(toolId, input) {
  return fingerprintHash(toolId + "\n" + canonicalForFingerprint(input));
}

export class ToolRegistry {
  constructor({ journal = null, now = () => Date.now(), maxConcurrent = TOOL_RUNTIME_LIMITS.maxConcurrent } = {}) {
    this.tools = new Map(); this.journal = journal; this.now = now; this.seq = 0;
    this.maxConcurrent = Number.isInteger(maxConcurrent) && maxConcurrent > 0 ? maxConcurrent : TOOL_RUNTIME_LIMITS.maxConcurrent;
    this.inFlight = 0;
    this.loopBreaker = new Map(); // key -> { fingerprint, count, lastAt }
  }
  register(contract) {
    const err = validateToolContract(contract);
    if (err) throw new Error(`tool ${contract?.id}: ${err}`);
    if (this.tools.has(contract.id)) throw new Error("duplicate tool " + contract.id);
    const tool = { ...contract, stats: { calls: 0, ok: 0, fail: 0, alpha: 1 + contract.reliability * 9, beta: 1 + (1 - contract.reliability) * 9, latencyEmaMs: contract.latencyP50Ms, costCreditsTotal: 0 } };
    this.tools.set(contract.id, tool);
    return tool;
  }
  registerAll(list) { for (const c of list) this.register(c); return this; }
  get(id) { return this.tools.get(id) || null; }
  list({ category = null, status = null } = {}) {
    return [...this.tools.values()]
      .filter((t) => (!category || t.category === category) && (!status || t.status === status))
      .map(({ handler, ...rest }) => rest);
  }
  /** Posterior mean reliability (Beta), conservative LCB approx mean-1.64sd. */
  reliabilityOf(tool) {
    const { alpha, beta } = tool.stats, mean = alpha / (alpha + beta);
    const sd = Math.sqrt((alpha * beta) / ((alpha + beta) ** 2 * (alpha + beta + 1)));
    return { mean, lcb: Math.max(0, mean - 1.64 * sd), calls: tool.stats.calls };
  }
  /** Cheapest tool in category satisfying reliability LCB + permission subset. */
  select({ category, minReliability = 0, granted = [], maxLatencyP95Ms = Infinity }) {
    const grantedSet = new Set(granted);
    const cands = [...this.tools.values()].filter((t) =>
      t.category === category && t.status !== "planned" &&
      t.permissions.every((p) => grantedSet.has(p)) &&
      t.latencyP95Ms <= maxLatencyP95Ms &&
      this.reliabilityOf(t).lcb >= minReliability);
    cands.sort((a, b) => a.costCredits - b.costCredits || a.latencyP50Ms - b.latencyP50Ms || a.id.localeCompare(b.id));
    return cands[0] || null;
  }
  emit(event) { try { this.journal?.append?.(event); this.journal?.push?.(event); } catch { /* journal never blocks tool */ } }
  loopKey(runId, toolId, input) { return String(runId ?? "-") + "|" + inputFingerprint(toolId, input); }
  /** Record an error outcome; returns the entry (count after increment). */
  recordToolError(runId, toolId, input, errorText) {
    const key = this.loopKey(runId, toolId, input);
    const fingerprint = toolErrorFingerprint(toolId, input, errorText);
    const now = this.now();
    let entry = this.loopBreaker.get(key);
    if (entry?.fingerprint !== fingerprint || now - entry.lastAt > LOOP_BREAKER_WINDOW_MS)
      entry = { fingerprint, count: 0, lastAt: now };
    entry.count++; entry.lastAt = now;
    this.loopBreaker.delete(key); this.loopBreaker.set(key, entry);
    while (this.loopBreaker.size > LOOP_BREAKER_MAX_ENTRIES)
      this.loopBreaker.delete(this.loopBreaker.keys().next().value);
    if (entry.count === LOOP_BREAKER_THRESHOLD)
      this.emit({ type: "tool.loop_breaker_tripped", toolId, runId, fingerprint, count: entry.count });
    return entry;
  }
  clearToolErrors(runId, toolId, input) {
    try { this.loopBreaker.delete(this.loopKey(runId, toolId, input)); } catch { /* hostile input: nothing recorded */ }
  }
  /** Tripped entry for this exact run+tool+input, or null. */
  loopBreakerTripped(runId, toolId, input) {
    const entry = this.loopBreaker.get(this.loopKey(runId, toolId, input));
    if (!entry || entry.count < LOOP_BREAKER_THRESHOLD) return null;
    if (this.now() - entry.lastAt > LOOP_BREAKER_WINDOW_MS) {
      this.loopBreaker.delete(this.loopKey(runId, toolId, input));
      return null;
    }
    return entry;
  }
  /**
   * Invoke with permission gate, schema validation, timeout, journaling,
   * settlement. Returns envelope; never throws for tool-level failure.
   * Destructive/external risk requires explicit approval=true.
   */
  async invoke(id, input = {}, opts = {}) {
    const started = this.now(), invocationId = `tool-${++this.seq}`;
    const tool = this.get(id);
    const { granted = [], approval = false, runId = null } = isObj(opts) ? opts : {};
    const timeoutMs = clampToolTimeoutMs(isObj(opts) ? opts.timeoutMs : undefined);
    let resultBytes = null;
    const settle = (outcome, extra = {}) => {
      const latencyMs = Math.max(0, this.now() - started);
      if (tool) {
        tool.stats.calls++;
        if (outcome === "ok") { tool.stats.ok++; tool.stats.alpha++; } else { tool.stats.fail++; tool.stats.beta++; }
        tool.stats.latencyEmaMs = tool.stats.calls === 1 ? latencyMs : 0.8 * tool.stats.latencyEmaMs + 0.2 * latencyMs;
        tool.stats.costCreditsTotal += extra.costCredits ?? tool.costCredits;
      }
      const env = { invocationId, toolId: id, runId, outcome, latencyMs, timeoutMs, costCredits: extra.costCredits ?? tool?.costCredits ?? 0, verification: tool?.verification ?? null, ...extra };
      // Audit journal carries metadata only: never the (bounded but still
      // multi-MB) result blob or input values into trajectory storage.
      const audit = { ...env }; delete audit.result;
      let inputKeys = [];
      try { inputKeys = isObj(input) ? Object.keys(input).slice(0, 64) : []; } catch { /* hostile getter: audit keys unavailable, envelope still settles */ }
      this.emit({ type: "tool.invoked", ...audit, resultBytes, inputKeys });
      return env;
    };
    // Never-throws contract: hostile input/opts (throwing getters, cycles,
    // wrong types) settle as error envelopes, handler never runs.
    try {
      if (!tool) return settle("error", { error: "unknown tool " + id });
      if (tool.status === "planned") return settle("error", { error: "planned tool not implemented: " + id, honest: true });
      if (!Array.isArray(granted) || granted.some((g) => typeof g !== "string"))
        return settle("denied", { error: "granted permissions must be a string array" });
      const missing = tool.permissions.filter((p) => !granted.includes(p));
      if (missing.length) return settle("denied", { error: "missing permissions: " + missing.join(",") });
      if (!isObj(input)) return settle("error", { error: "input must be an object" });
      const measured = measureToolValue(input, { maxBytes: TOOL_RUNTIME_LIMITS.maxInputBytes });
      if (measured.error) return settle("error", { error: "input exceeds tool runtime budget: " + measured.error });
      const risk = classifyToolRisk(id, input);
      if (risk === "destructive_or_external" && approval !== true)
        return settle("denied", { error: "destructive/external requires approval", risk });
      const schemaErr = validateAgainstSchema(input, tool.input);
      if (schemaErr) return settle("error", { error: "input schema: " + schemaErr });
      // Loop-breaker gate: identical input already failed >=threshold times
      // with the same error fingerprint in this run. Re-running without a
      // human approval is the retry loop this exists to break.
      const loopOpt = isObj(opts) ? opts.loopBreaker : undefined;
      if (loopOpt !== false) {
        const tripped = this.loopBreakerTripped(runId, id, input);
        if (tripped && approval !== true && !(isObj(opts) && opts.loopApproval === true)) {
          this.emit({ type: "tool.loop_breaker", toolId: id, runId,
            fingerprint: tripped.fingerprint, count: tripped.count, requiresApproval: true });
          return settle("denied", {
            error: `loop-breaker: identical call already failed ${tripped.count}× with the same error; approval required to retry (change the input or approve)`,
            risk, loopBreaker: { fingerprint: tripped.fingerprint, count: tripped.count, requiresApproval: true },
          });
        }
        if (tripped) this.clearToolErrors(runId, id, input); // approved retry starts clean
      }
      if (typeof tool.handler !== "function") return settle("error", { error: "adapter tool dispatched by host: " + tool.adapter, adapter: tool.adapter });
      if (this.inFlight >= this.maxConcurrent)
        return settle("denied", { error: `tool concurrency limit ${this.maxConcurrent} reached`, risk });
      this.inFlight++;
      const controller = new AbortController();
      const deadline = started + timeoutMs;
      let timer;
      const timeoutError = () => Object.assign(new Error("tool timeout"), { code: "TOOL_TIMEOUT" });
      const timedOut = new Promise((_, rej) => {
        timer = setTimeout(() => { controller.abort(); rej(timeoutError()); }, timeoutMs);
      });
      // The slot is held until the handler promise actually settles, not
      // until the timeout race settles: abort is cooperative, and freeing
      // the slot early lets a retry re-act a destructive/external step
      // concurrently with the still-running original.
      const handlerPromise = Promise.resolve().then(() =>
        tool.handler(input, { runId, invocationId, signal: controller.signal, timeoutMs }));
      let slotHeld = true;
      const releaseSlot = () => { if (slotHeld) { slotHeld = false; this.inFlight--; } };
      handlerPromise.then(releaseSlot, releaseSlot);
      try {
        const result = await Promise.race([handlerPromise, timedOut]);
        const outMeasured = measureToolValue(result, { maxBytes: TOOL_RUNTIME_LIMITS.maxResultBytes });
        resultBytes = outMeasured.bytes;
        if (outMeasured.error)
          return settle("error", { error: "result exceeds tool runtime budget: " + outMeasured.error, risk });
        const outErr = validateAgainstSchema(result, tool.output);
        if (outErr) return settle("error", { error: "output schema: " + outErr, risk });
        let verified = null;
        if (typeof tool.verify === "function") {
          const remaining = deadline - this.now();
          if (remaining <= 0) return settle("uncertain", { error: "tool timeout during verification (handler already ran; outcome uncertain, do not auto-retry)", risk, honest: true });
          let vTimer;
          try {
            verified = !!(await Promise.race([
              Promise.resolve().then(() => tool.verify(result, input)),
              new Promise((_, rej) => { vTimer = setTimeout(() => { controller.abort(); rej(timeoutError()); }, remaining); }),
            ]));
          } finally { clearTimeout(vTimer); }
        }
        // Model-context budget: schema/verify saw the real result; what
        // enters context is head+tail elided to the per-result budget
        // (default 32 KiB) with disclosure. Callers needing a full
        // programmatic read pass resultBudgetBytes (null disables; the
        // 8 MiB hard cap above already applied).
        const budgetOpt = isObj(opts) && "resultBudgetBytes" in opts ? opts.resultBudgetBytes : undefined;
        // Loop-breaker accounting: error-field results count as failures;
        // a clean success clears this input's fingerprint.
        if (loopOpt !== false) {
          if (isObj(result) && typeof result.error === "string" && result.error)
            this.recordToolError(runId, id, input, result.error);
          else this.clearToolErrors(runId, id, input);
        }
        const budgeted = budgetToolResult(result, {
          maxBytes: budgetOpt === undefined ? TOOL_RESULT_BUDGET_BYTES : budgetOpt,
        });
        if (budgeted.elidedBytes > 0) {
          resultBytes = budgeted.bytes;
          return settle("ok", { result: budgeted.result, verified, risk,
            resultBudget: { budgetBytes: budgetOpt === undefined ? TOOL_RESULT_BUDGET_BYTES : budgetOpt,
              originalBytes: budgeted.originalBytes, bytes: budgeted.bytes,
              elidedBytes: budgeted.elidedBytes } });
        }
        return settle("ok", { result, verified, risk });
      } catch (e) {
        // Timeout after handler start: the handler may still land its side
        // effect. That is UNCERTAIN (never auto-re-act), not plain error.
        if (e?.code === "TOOL_TIMEOUT")
          return settle("uncertain", { error: "tool timeout (handler may still complete; outcome uncertain, do not auto-retry)", risk, honest: true });
        if (loopOpt !== false)
          this.recordToolError(runId, id, input, String(e?.message || e));
        return settle("error", { error: String(e?.message || e), risk });
      } finally {
        clearTimeout(timer);
        // inFlight released by handlerPromise settlement (see above).
      }
    } catch (e) {
      return settle("error", { error: String(e?.message || e) });
    }
  }
  /** Export a tool as a signed capability-store listing (agent-managed store). */
  toCapabilityListing(tool) {
    const riskTier = tool.permissions.some((p) => ["exec", "computer"].includes(p)) ? "execute"
      : tool.permissions.some((p) => p.endsWith(":write") || p === "external-send") ? "write" : "read";
    const listing = withSignature({
      manifestVersion: 1, id: tool.id.replaceAll("_", "-").slice(0, 64), kind: "tool",
      name: tool.id, description: tool.description.slice(0, 500), publisher: "Winkit",
      license: "MIT", version: tool.version || "1.0.0", riskTier,
      authScope: tool.permissions.includes("credentials") ? "user" : "workspace",
      sandbox: {
        network: { egress: tool.permissions.some((p) => p.startsWith("net:")) ? "allowlist" : "none", ...(tool.permissions.some((p) => p.startsWith("net:")) ? { hosts: tool.egressHosts || [] } : {}) },
        fs: { read: tool.permissions.includes("fs:read") ? ["workspace"] : [], write: tool.permissions.includes("fs:write") ? ["workspace"] : [] },
      },
      triggers: [tool.category], install: { type: "none", reason: "builtin tool shipped with daemon; no separate install" },
    });
    const err = validateCapability(listing);
    if (err) throw new Error("capability listing invalid: " + err);
    return listing;
  }
}
