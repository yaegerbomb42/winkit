/**
 * The governor watches one daemon run's event stream and enforces the chosen
 * path: deadline, spend cap, loop breaker, action gate, green checkpoints, and
 * the closing receipt. It observes the agent engine; it does not sit inside the
 * model call, so mid-run spend is an estimate until the provider reports totals,
 * and a gated command is stopped on sight rather than intercepted beforehand.
 */
import { createRails } from "./rails.mjs";
import { classify, buildPathCards, customizeCard, LANES } from "./preflight.mjs";
import { createLoopBreaker, gate, isCheckCommand, redactSecrets } from "./harness.mjs";
import { buildReceipt } from "./receipt.mjs";

/** Conservative fallback price (USD per million tokens) used only for the live estimate. */
export const ESTIMATE_PRICE = Object.freeze({ input: 3, output: 15, cacheRead: 0.3 });
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Rebuild the card server-side; the client can only pick a lane and narrow the rails. */
export function resolvePath(prompt, choice, { calibration = {} } = {}) {
  if (!choice || !LANES.some((l) => l.id === choice.lane)) return null;
  const classification = classify(prompt);
  const card = buildPathCards(classification, { calibration }).find((c) => c.lane === choice.lane);
  return { classification, card: customizeCard(card, choice) };
}

/** Map a card onto the daemon's existing run-config knobs. */
export function runConfigFor(card) {
  const lane = {
    scout: { effort: "fast", verification: "basic" },
    fast: { effort: "fast", verification: "basic" },
    balanced: { effort: "balanced", verification: "tests" },
    thorough: { effort: "max", verification: "tests" },
    max: { effort: "max", verification: "adversarial" },
  }[card.lane];
  const autonomy = card.autonomy === "read-only" ? { autonomy: "supervised", tools: "approve-each" }
    : card.autonomy === "external-ask" ? { autonomy: "supervised" }
    : card.autonomy === "full" ? { autonomy: "autonomous" } : {};
  return { ...lane, ...autonomy };
}

/** Frozen per lane/autonomy so repeat runs share identical bytes (prompt cache). */
export function pathBrief(card, classification) {
  const lines = [
    `[winkit path: ${card.name}] Hard limits enforced by the daemon: $${card.capUsd} and ${card.deadlineSec}s.`,
    `Autonomy: ${card.autonomyLabel}. Never force-push, git clean, or delete outside the workspace.`,
    "Save working progress early: run the project's test/lint/typecheck command whenever a step works.",
    "Never repeat a failing command unchanged.",
  ];
  if (classification.kind === "opinionated") lines.push("This is a matter of taste: once constraints are met, offer 2-3 crisp choices and stop polishing.");
  return lines.join("\n");
}

/**
 * Claude Code prices its own model alias, not the model that answered, so on a
 * free route its total is money nobody spent. The screen and history read it.
 */
export function zeroFreeCost(ev, isFree) {
  if (ev?.type === "result" && ev.total_cost_usd > 0 && isFree()) ev.total_cost_usd = 0;
  return ev;
}

export function createRunGovernor({
  runId, classification, card, shadow = null, stopRun = () => {}, emit = () => {},
  store = null, namespace = "local", isFree = () => false, price = null, trustReported = true, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const rails = createRails({ capUsd: card.capUsd, deadlineMs: card.deadlineSec * 1000, onTimeout: card.onTimeout, now });
  const breaker = createLoopBreaker({ limit: 2 });
  const calls = new Map();
  const checks = { passed: 0, failed: 0, lastPassed: false };
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const seenUsage = new Set();
  let reportedCost = null;
  let sawUsage = false;
  let metered = false;
  let stopCause = null;
  let brief = null;
  let rollbacks = 0;
  let pendingApprovals = 0;
  let savedChars = null;
  let ttsMs = null;
  let initial = null;
  let done = false;
  let work = shadow ? shadow.snapshot("run start").then((s) => { initial = s; }).catch(() => {}) : Promise.resolve();

  const say = (event, data) => emit({ type: "winkit", event, runId, ...data });

  function halt(cause) {
    if (stopCause || done) return;
    stopCause = cause;
    say("path:stop", { cause, atMs: rails.elapsed(), line: `${cause} rail hit — stopping the run` });
    stopRun(cause);
  }
  rails.onStop(({ reason }) => halt(reason));
  const timer = setTimer(() => rails.check(), card.deadlineSec * 1000 + 5);
  timer?.unref?.();

  function onToolResult(block) {
    const call = calls.get(block.tool_use_id);
    if (!call) return;
    calls.delete(block.tool_use_id);
    const ok = block.is_error !== true;
    const text = Array.isArray(block.content) ? block.content.map((c) => c?.text || "").join("\n") : String(block.content ?? "");
    const command = String(call.input?.command ?? "");
    if (isCheckCommand(command)) {
      checks.lastPassed = ok;
      if (ok) {
        checks.passed++;
        if (ttsMs == null) ttsMs = rails.elapsed();
        const label = redactSecrets(command).text.slice(0, 80);
        const mark = rails.checkpoint({ green: true, label });
        if (shadow) {
          work = work.then(() => shadow.snapshot("green: " + label)).then((s) => {
            mark.ref = s.ref;
            say("path:checkpoint", { ref: s.ref, atMs: mark.atMs, label });
          }).catch((e) => say("checkpoint-error", { message: String(e?.message || e) }));
        }
      } else checks.failed++;
    }
    const loop = breaker.record({ tool: call.name, input: call.input, ok, error: text });
    if (loop.tripped && !stopCause) {
      brief = loop.brief;
      say("path:loop-breaker", { count: loop.count, fingerprint: loop.fingerprint, brief });
      halt("loop");
    }
  }

  /** Per-request usage straight from the gateway; replaces the harness's own (zero) figures. */
  function meter({ inputTokens = 0, outputTokens = 0, cacheReadTokens = 0 }) {
    if (done) return;
    metered = true;
    count({ input_tokens: Math.max(0, inputTokens - cacheReadTokens), output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens });
    rails.check();
  }

  function addUsage(u, id) {
    if (!u || metered) return;
    if (id) { if (seenUsage.has(id)) return; seenUsage.add(id); }
    count(u);
  }

  function count(u) {
    sawUsage = true;
    const delta = { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) };
    for (const k of Object.keys(delta)) usage[k] += delta[k];
    // Free and local models cost nothing: charging them list price would trip a real cap on imaginary money.
    if (isFree()) { rails.check(); return; }
    const p = price ? { ...price, cacheRead: price.cacheRead ?? price.input } : ESTIMATE_PRICE;
    rails.charge(((delta.input + delta.cacheWrite) * p.input + delta.output * p.output + delta.cacheRead * p.cacheRead) / 1e6);
  }

  function observe(ev) {
    if (done || !ev || typeof ev !== "object") return;
    const content = Array.isArray(ev.message?.content) ? ev.message.content : [];
    if (ev.type === "assistant") {
      addUsage(ev.message?.usage, ev.message?.id);
      for (const b of content) {
        if (b?.type !== "tool_use") continue;
        calls.set(b.id, { name: b.name, input: b.input });
        const verdict = gate({ tool: b.name, input: b.input }, { autonomy: card.autonomy });
        if (verdict.verdict === "deny" || (verdict.verdict === "ask" && card.askVia !== "approvals")) {
          pendingApprovals++;
          say("path:gate", { verdict: verdict.verdict, tool: String(b.name).slice(0, 60), reason: verdict.reason });
          halt("gate");
        }
      }
    } else if (ev.type === "user") {
      for (const b of content) if (b?.type === "tool_result") onToolResult(b);
    } else if (ev.type === "result") {
      // Through the gateway Claude Code prices its own alias, not the model that answered.
      if (isFree()) { reportedCost = 0; rails.settle(0); }
      else if (trustReported && Number.isFinite(ev.total_cost_usd)) { reportedCost = ev.total_cost_usd; rails.settle(reportedCost); }
    } else if (Number.isFinite(ev.savedBytes)) {
      // Only compression that was actually applied before the model saw it.
      savedChars = (savedChars || 0) + ev.savedBytes;
    }
    rails.check();
  }

  async function finalize(exit, { userStopped = false } = {}) {
    if (done) return null;
    rails.check();
    done = true;
    clearTimer(timer);
    await work;
    const cause = stopCause || (userStopped ? "user" : null);
    if (cause === "loop" && shadow) {
      const target = rails.best()?.ref || initial?.ref;
      if (target) {
        try { await shadow.rollback(target); rollbacks++; say("path:rollback", { ref: target }); }
        catch (e) { say("checkpoint-error", { message: "rollback failed: " + String(e?.message || e) }); }
      }
    }
    const inputTotal = usage.input + usage.cacheRead + usage.cacheWrite;
    const receipt = buildReceipt({
      runId, card, classification, exit, stop: cause, onTimeout: card.onTimeout, checks,
      pendingApprovals,
      costUsd: reportedCost ?? (sawUsage ? rails.spent() : null),
      costBasis: reportedCost != null ? "provider reported" : sawUsage ? (price ? "tokens at list price" : "estimated from tokens") : "not measured",
      tokens: sawUsage ? inputTotal + usage.output : null,
      durationMs: rails.elapsed(),
      best: rails.best(),
      rollbacks,
      savedTokens: savedChars == null ? null : Math.ceil(savedChars / 4),
      cachePct: inputTotal ? Math.round((usage.cacheRead / inputTotal) * 100) : null,
      brief,
      ttsMs,
    });
    try { store?.save(receipt, { namespace }); } catch (e) { say("path:store-error", { message: String(e?.message || e) }); }
    say("path:receipt", { receipt });
    return receipt;
  }

  say("path:armed", { lane: card.lane, capUsd: card.capUsd, deadlineSec: card.deadlineSec, autonomy: card.autonomy, onTimeout: card.onTimeout });
  return { observe, meter, finalize, rails, ready: work, stoppedBy: () => stopCause, dispose() { done = true; clearTimer(timer); } };
}
