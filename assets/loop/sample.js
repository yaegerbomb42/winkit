// Zero-signup sample. The events are SCRIPTED (no model is called) and the clock
// is sped up, but the rails, compressor, loop breaker and receipt are the same
// modules the daemon runs.
import { preflight } from "./preflight.js";
import { createRails } from "./rails.js";
import { compress, createLoopBreaker } from "./harness.js";
import { buildReceipt, higherLane } from "./receipt.js";
import { pathPicker, hud, receiptSheet, h } from "./ui.js";

const form = document.getElementById("sampleForm");
const input = document.getElementById("sampleTask");
const stage = document.getElementById("sampleStage");
const breakIt = document.getElementById("sampleLoop");
let generation = 0;
let lastCards = [];

const NOISY_LOG = "\u001b[32m✓\u001b[0m fixture loaded\n".repeat(120) + "downloading 10%\rdownloading 100%\n" + "1 failing: expected 200, got 401\n";

/** Seconds are virtual. */
function script(lane, loop) {
  const quick = lane === "scout" || lane === "fast";
  const k = { scout: 0.3, fast: 0.6, balanced: 1, thorough: 3, max: 6 }[lane];
  const steps = [
    { verb: "thinking", text: "Reading the task and the failing area", sec: 8, usd: 0.008 },
    { verb: "tooling", text: "Edit src/auth/session.ts", sec: 14, usd: 0.014 },
    { verb: "verifying", text: "typecheck passed", sec: 12, usd: 0.006, green: "typecheck" },
  ];
  if (lane === "scout") return [steps[0], { verb: "working", text: "Draft written (read-only, unverified)", sec: 10, usd: 0 }];
  if (loop) {
    const fail = { verb: "error", text: "npm test failed", sec: 15, usd: 0.012, call: { tool: "Bash", input: "npm test", ok: false, error: "Expected 200, got 401" } };
    return [...steps, fail, fail, { verb: "working", text: "would have continued", sec: 30, usd: 0.02 }];
  }
  steps.push({ verb: "tooling", text: "npm test", sec: 25, usd: 0.012, log: true });
  if (!quick) steps.push({ verb: "tooling", text: "Fix the cookie expiry check", sec: 30, usd: 0.03 }, { verb: "verifying", text: "tests passed", sec: 25, usd: 0.01, green: "npm test" });
  if (lane === "thorough" || lane === "max") steps.push({ verb: "verifying", text: "lint and build passed", sec: 40, usd: 0.05, green: "lint + build" });
  return steps.map((s) => ({ ...s, sec: Math.round(s.sec * k), usd: s.usd * k }));
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function execute(card, classification) {
  const mine = ++generation;
  let virtual = 0;
  const rails = createRails({ capUsd: card.capUsd, deadlineMs: card.deadlineSec * 1000, onTimeout: card.onTimeout, now: () => virtual });
  const breaker = createLoopBreaker();
  const view = hud(card);
  const log = h("ol", { class: "lp-stream glass", "aria-live": "polite", "aria-label": "sample telemetry" });
  stage.textContent = "";
  stage.append(h("p", { class: "wk-pill" }, "Sample replay · scripted events · clock sped up · no model called"), view.el, log);
  view.el.scrollIntoView({ block: "nearest" });
  const say = (verb, text) => log.append(h("li", { "data-verb": verb }, h("b", {}, verb), h("span", {}, text)));
  const paint = () => view.update({ remainingMs: rails.remainingMs(), spentUsd: rails.spent(), spendBasis: "scripted", bestAtMs: rails.best()?.atMs ?? null });

  const checks = { passed: 0, failed: 0, lastPassed: false };
  let saved = null;
  let stop = null;
  let brief = null;
  let rollbacks = 0;
  let ttsMs = null;
  say("connecting", `${card.name} lane · cap $${card.capUsd.toFixed(2)} · ${card.deadlineSec}s`);
  paint();
  for (const step of script(card.lane, breakIt.checked)) {
    await pause(420);
    if (mine !== generation) return;
    if (!rails.canSpend(step.usd)) { stop = rails.stopped().reason; break; }
    if (virtual + step.sec * 1000 > rails.deadlineMs) { virtual = rails.deadlineMs; rails.check(); stop = "deadline"; break; }
    virtual += step.sec * 1000;
    rails.charge(step.usd);
    say(step.verb, step.text);
    if (step.log) {
      const out = compress(NOISY_LOG);
      saved = (saved || 0) + out.savedTokens;
      checks.failed++;
      say("working", `tool output compressed ${out.rawChars.toLocaleString()} → ${out.sentChars.toLocaleString()} chars (~${out.savedTokens} tokens)`);
    }
    if (step.green) {
      checks.passed++;
      checks.lastPassed = true;
      ttsMs ??= virtual;
      rails.checkpoint({ green: true, label: step.green });
      say("checkpointing", `green checkpoint: ${step.green}`);
    }
    if (step.call) {
      checks.failed++;
      checks.lastPassed = false;
      const r = breaker.record(step.call);
      if (r.tripped) {
        stop = "loop";
        brief = r.brief;
        rollbacks = rails.best() ? 1 : 0;
        say("error", "loop breaker: identical failure twice — rolling back to last green");
        break;
      }
    }
    paint();
  }
  paint();
  if (stop && stop !== "loop") say("error", `${stop === "budget" ? "spend cap" : "deadline"} reached — hard stop`);
  const receipt = buildReceipt({
    runId: "sample", sample: true, card, classification, stop, onTimeout: card.onTimeout, checks,
    costUsd: rails.spent(), costBasis: "scripted", durationMs: virtual, best: rails.best(), rollbacks,
    savedTokens: saved, brief, ttsMs,
  });
  stage.append(receiptSheet(receipt, (action) => {
    if (action === "next") { stage.textContent = ""; input.value = ""; input.focus(); return; }
    if (action === "answer") { input.focus(); return; }
    if (action === "fork") { predict(); return; }
    const up = lastCards.find((c) => c.lane === higherLane(card.lane));
    breakIt.checked = false;
    if (up) execute(up, classification);
  }));
  stage.querySelector(".wk-receipt").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function predict() {
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  generation++;
  const t0 = performance.now();
  const { classification, cards } = preflight(text);
  lastCards = cards;
  stage.textContent = "";
  stage.append(pathPicker({ classification, cards, ms: performance.now() - t0, onChoose: (card) => execute(card, classification) }));
}

form.addEventListener("submit", (e) => { e.preventDefault(); predict(); });
for (const b of document.querySelectorAll("[data-example]")) b.addEventListener("click", () => { input.value = b.dataset.example; predict(); });
predict();
