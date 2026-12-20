// Pillar wiring (2026-12-19): live call-site glue for pillars 1-3.
// Pure helpers; the daemon monolith owns when they run. Every hook is
// flag-gated by the caller (WINKIT_PILLAR1/2/3=off => legacy behavior).
import { sliceToolResult, compileContext, estimateTokens } from "./pillar2.mjs";
import { ContextOS, ContextSession, SwapStore, contextOsEnabled } from "./context-os.mjs";
export { ContextOS, ContextSession, contextOsEnabled } from "./context-os.mjs";
export { CONTEXT_OS_TOOLS, dispatchContextTool, joinContextChild }
  from "./context-os-tools.mjs";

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
// Deterministic per-tool-result slicing of oversized results before the
// request reaches the provider. Same input => same output, so the
// cached prefix stays byte-stable across turns. Protected constraint
// lines (errors, exit codes, test totals) survive verbatim.
export function sliceRequestToolResults(req, { economy = null, query = "",
  thresholdTokens = 8000 } = {}) {
  if (!req || !Array.isArray(req.messages)) return { req, sliced: 0, savedTokens: 0 };
  let sliced = 0, savedTokens = 0, messages = null;
  req.messages.forEach((m, i) => {
    (m.content || []).forEach((b, j) => {
      if (b.type !== "tool_result" || typeof b.text !== "string") return;
      if (estimateTokens(b.text) <= thresholdTokens) return;
      const r = economy ? economy.slice(b.text, { query })
        : sliceToolResult(b.text, { query });
      if (!r || r.complete || r.saved <= 0) return;
      if (!messages) messages = req.messages.slice();
      if (messages[i] === req.messages[i])
        messages[i] = { ...m, content: m.content.slice() };
      messages[i].content[j] = { ...b, text: r.text +
        `\n[pillar2 sliced: ${r.rawTokens} -> ${r.tokens} tokens, protected lines kept verbatim]` };
      sliced++; savedTokens += r.saved;
    });
  });
  return { req: messages ? { ...req, messages } : req, sliced, savedTokens };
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
