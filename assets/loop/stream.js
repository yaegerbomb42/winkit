// Core loop on the real stream surface: Predict → Choose → Execute → Receipt.
// The daemon enforces the rails; this file only asks, shows and reports.
import { preflight } from "./preflight.js";
import { higherLane } from "./receipt.js";
import { pathPicker, hud, receiptSheet, h } from "./ui.js";

const $ = (id) => document.getElementById(id);
document.body.classList.add("wk-stream");
const dock = h("div", { id: "wkDock" });
$("bar").before(dock);

let chosen = null; // { text, card } waiting to be sent
let lastRun = null; // { text, card }
let goal = "";
let autonomousSec = 0;
let poll = null;
let preferLane = null;

function note(text) {
  dock.prepend(h("p", { class: "wk-pill", role: "status" }, text));
}

async function predict(text) {
  const t0 = performance.now();
  try {
    const r = await fetch("/winkit/loop/preflight", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: text }), signal: AbortSignal.timeout(280) });
    if (r.ok) { const j = await r.json(); return { ...j, ms: performance.now() - t0 }; }
  } catch {}
  const t1 = performance.now();
  return { ...preflight(text), ms: performance.now() - t1 };
}

async function offer(text, send) {
  const result = await predict(text);
  if ($("input").value.trim() !== text) return; // the person kept typing
  if (autonomousSec) result.cards = result.cards.map((c) => ({ ...c, deadlineSec: autonomousSec }));
  dock.textContent = "";
  dock.append(pathPicker({
    ...result,
    onChoose: (card) => {
      chosen = { text, card };
      dock.textContent = "";
      $("input").value = text;
      send();
    },
    onDismiss: () => { dock.textContent = ""; $("input").focus(); },
  }));
  const target = dock.querySelector(`[data-lane="${preferLane || "balanced"}"] .wk-go`);
  preferLane = null;
  target?.focus({ preventScroll: true });
}

function watch(runId, card) {
  clearInterval(poll);
  const view = hud(card);
  dock.textContent = "";
  dock.append(view.el);
  view.update({ remainingMs: card.deadlineSec * 1000 });
  let misses = 0;
  const tick = async () => {
    try {
      const r = await fetch("/winkit/loop/status?runId=" + encodeURIComponent(runId));
      // An older daemon has no rails endpoints: say so once and stop asking.
      if (!r.ok) {
        clearInterval(poll);
        view.update({ message: r.status === 404
          ? "This daemon does not support paths: your cap and deadline are NOT enforced. Press Stop to end the run."
          : `Rail status unavailable (HTTP ${r.status}).` });
        return;
      }
      const s = await r.json();
      if (s.live) {
        misses = 0;
        view.update({ ...s, message: s.stop ? `${s.stop} rail hit — stopping` : "" });
        return;
      }
      const done = await fetch("/winkit/loop/receipt?runId=" + encodeURIComponent(runId));
      const receipt = done.ok ? (await done.json()).receipt : null;
      if (receipt) {
        clearInterval(poll);
        dock.textContent = "";
        dock.append(receiptSheet(receipt, act));
      } else if (++misses > 15) {
        clearInterval(poll);
        view.update({ message: "No receipt from the daemon for this run." });
      }
    } catch {
      view.update({ message: "Daemon unreachable — rails are still enforced there; retrying." });
    }
  };
  poll = setInterval(tick, 1000);
  tick();
}

function act(action, receipt) {
  if (!lastRun) return;
  const input = $("input");
  if (action === "next") { dock.textContent = ""; input.value = ""; }
  else {
    const brief = receipt.brief ? "\n" + receipt.brief.join("\n") : "";
    input.value = action === "retry-higher" ? (lastRun.text + brief).replace(/\n/g, " ") : action === "fork" ? lastRun.text : "";
    if (action === "retry-higher") preferLane = higherLane(receipt.lane);
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  if (action === "retry-higher" || action === "fork") $("send").click();
}

window.winkitPath = {
  /** Returns true when this Send was consumed (local command or path picker). */
  intercept(text, send) {
    const [head, ...rest] = text.split(/\s+/);
    const arg = rest.join(" ").trim();
    if (head === "/goal") {
      if (arg) goal = arg.slice(0, 300);
      $("input").value = "";
      note(goal ? "Goal: " + goal + " — added to the next path run from this tab" : "No goal set. /goal <text>");
      return true;
    }
    if (head === "/autonomous") {
      const m = /^(\d+)\s*(m|min|h|hr|hours?)?$/i.exec(arg);
      autonomousSec = m ? Math.min(43200, Number(m[1]) * (/^h/i.test(m[2] || "") ? 3600 : 60)) : 0;
      $("input").value = "";
      note(autonomousSec ? `Path deadline set to ${autonomousSec / 60} min for this tab; spend caps still apply` : "Usage: /autonomous 30m or 2h — deadline override cleared");
      return true;
    }
    if (head === "/start") {
      $("input").value = arg;
      if (!arg) { note("/start <task> opens the path picker"); return true; }
      offer(arg, send);
      return true;
    }
    if (text.startsWith("/")) return false;
    if (chosen && chosen.text === text) return false;
    offer(text, send);
    return true;
  },
  decorate(body) {
    if (!chosen) return;
    const { card } = chosen;
    body.path = { lane: card.lane, capUsd: card.capUsd, deadlineSec: card.deadlineSec, autonomy: card.autonomy, onTimeout: card.onTimeout };
    if (goal) body.prompt += "\nGoal: " + goal;
    lastRun = chosen;
    chosen = null;
  },
  started(runId) { if (lastRun) watch(runId, lastRun.card); },
};
