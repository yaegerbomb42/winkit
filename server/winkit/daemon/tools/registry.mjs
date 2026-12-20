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
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** JSON-schema-lite validation: type/required/properties/items/enum/min/max. */
export function validateAgainstSchema(value, schema, path = "$") {
  if (!isObj(schema)) return null;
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
      if (k in value) { const e = validateAgainstSchema(value[k], sub, `${path}.${k}`); if (e) return e; }
  }
  if (Array.isArray(value) && schema.items)
    for (let i = 0; i < value.length; i++) { const e = validateAgainstSchema(value[i], schema.items, `${path}[${i}]`); if (e) return e; }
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

export class ToolRegistry {
  constructor({ journal = null, now = () => Date.now() } = {}) {
    this.tools = new Map(); this.journal = journal; this.now = now; this.seq = 0;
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
  /**
   * Invoke with permission gate, schema validation, timeout, journaling,
   * settlement. Returns envelope; never throws for tool-level failure.
   * Destructive/external risk requires explicit approval=true.
   */
  async invoke(id, input = {}, { granted = [], approval = false, timeoutMs = 30000, runId = null } = {}) {
    const started = this.now(), invocationId = `tool-${++this.seq}`;
    const tool = this.get(id);
    const settle = (outcome, extra = {}) => {
      const latencyMs = Math.max(0, this.now() - started);
      if (tool) {
        tool.stats.calls++;
        if (outcome === "ok") { tool.stats.ok++; tool.stats.alpha++; } else { tool.stats.fail++; tool.stats.beta++; }
        tool.stats.latencyEmaMs = tool.stats.calls === 1 ? latencyMs : 0.8 * tool.stats.latencyEmaMs + 0.2 * latencyMs;
        tool.stats.costCreditsTotal += extra.costCredits ?? tool.costCredits;
      }
      const env = { invocationId, toolId: id, runId, outcome, latencyMs, costCredits: extra.costCredits ?? tool?.costCredits ?? 0, verification: tool?.verification ?? null, ...extra };
      this.emit({ type: "tool.invoked", ...env, inputKeys: Object.keys(input || {}) });
      return env;
    };
    if (!tool) return settle("error", { error: "unknown tool " + id });
    if (tool.status === "planned") return settle("error", { error: "planned tool not implemented: " + id, honest: true });
    const missing = tool.permissions.filter((p) => !granted.includes(p));
    if (missing.length) return settle("denied", { error: "missing permissions: " + missing.join(",") });
    const risk = classifyToolRisk(id, input);
    if (risk === "destructive_or_external" && !approval) return settle("denied", { error: "destructive/external requires approval", risk });
    const schemaErr = validateAgainstSchema(input, tool.input);
    if (schemaErr) return settle("error", { error: "input schema: " + schemaErr });
    if (typeof tool.handler !== "function") return settle("error", { error: "adapter tool dispatched by host: " + tool.adapter, adapter: tool.adapter });
    try {
      let timer;
      const result = await Promise.race([
        Promise.resolve().then(() => tool.handler(input, { runId, invocationId })),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("tool timeout")), timeoutMs); }),
      ]).finally(() => clearTimeout(timer));
      const outErr = validateAgainstSchema(result, tool.output);
      if (outErr) return settle("error", { error: "output schema: " + outErr, result });
      const verified = typeof tool.verify === "function" ? !!(await tool.verify(result, input)) : null;
      return settle("ok", { result, verified, risk });
    } catch (e) {
      return settle("error", { error: String(e?.message || e), risk });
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
