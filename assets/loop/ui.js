// Path picker, live HUD and receipt sheet shared by /start/ (sample) and /stream/ (real).
// All text goes through textContent: prompts and tool output are never parsed as HTML.
import { customizeCard } from "./preflight.js";
import { formatClock } from "./rails.js";

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export const usd = (n) => (n == null ? "not measured" : n === 0 ? "$0" : n < 0.01 ? "<$0.01" : "$" + n.toFixed(2));
const range = ([a, b]) => (b === 0 ? "$0" : `$${a.toFixed(2)}–${b.toFixed(2)}`);
const mins = (s) => (s < 120 ? `${s}s` : `${Math.round(s / 60)} min`);

function fact(label, value) {
  return h("div", { class: "wk-fact" }, h("dt", {}, label), h("dd", {}, value));
}

function customizer(card, onApply) {
  const id = "wk-" + card.lane;
  const cap = h("input", { id: id + "-cap", type: "number", min: "0", max: "100", step: "0.05", value: card.capUsd, inputmode: "decimal" });
  const time = h("input", { id: id + "-time", type: "number", min: "10", max: "43200", step: "10", value: card.deadlineSec, inputmode: "numeric" });
  const auto = h("select", { id: id + "-auto" },
    [["read-only", "Read-only"], ["local-edits", "Local edits"], ["external-ask", "External ask"]]
      .map(([v, l]) => h("option", { value: v, selected: v === card.autonomy }, l)));
  const timeout = h("select", { id: id + "-timeout" },
    h("option", { value: "best", selected: card.onTimeout === "best" }, "Return best"),
    h("option", { value: "pause", selected: card.onTimeout === "pause" }, "Pause & ask"));
  const read = () => customizeCard(card, { capUsd: cap.value, deadlineSec: time.value, autonomy: auto.value, onTimeout: timeout.value });
  for (const el of [cap, time, auto, timeout]) el.addEventListener("change", () => onApply(read()));
  return h("details", { class: "wk-custom" }, h("summary", {}, "Customize"),
    h("div", { class: "wk-grid2" },
      h("label", { for: id + "-cap" }, "Spend cap ($)", cap),
      h("label", { for: id + "-time" }, "Deadline (s)", time),
      h("label", { for: id + "-auto" }, "Autonomy", auto),
      h("label", { for: id + "-timeout" }, "On timeout", timeout)));
}

export function pathPicker({ classification, cards, ms, onChoose, onDismiss }) {
  const tiles = cards.map((original) => {
    let card = original;
    const capEl = h("dd", {}, usd(card.capUsd));
    const timeEl = h("dd", {}, mins(card.deadlineSec));
    const autoEl = h("span", { class: "wk-pill" }, card.autonomyLabel);
    const tile = h("article", { class: "wk-tile" + (card.recommended ? " wk-rec" : ""), "data-lane": card.lane },
      h("header", {}, h("h3", {}, card.name), h("span", { class: "wk-tag" }, card.tag)),
      h("p", { class: "wk-blurb" }, card.blurb),
      h("dl", { class: "wk-facts" },
        fact("Cost est.", range(card.costRange)),
        h("div", { class: "wk-fact" }, h("dt", {}, "Hard cap"), capEl),
        fact("Time", card.eta),
        h("div", { class: "wk-fact" }, h("dt", {}, "Deadline"), timeEl)),
      h("div", { class: "wk-conf" }, h("strong", {}, card.confidence + "%"), h("span", {}, card.confidenceLabel)),
      h("div", { class: "wk-pills" }, autoEl, h("span", { class: "wk-pill" }, card.proofLabel)),
      h("p", { class: "wk-esc" }, card.escalation),
      customizer(original, (next) => {
        card = next;
        capEl.textContent = usd(next.capUsd);
        timeEl.textContent = mins(next.deadlineSec);
        autoEl.textContent = next.autonomyLabel;
      }),
      h("button", { type: "button", class: "wk-go", onclick: () => onChoose(card) }, "Choose " + card.name));
    return tile;
  });
  return h("section", { class: "wk-picker", "aria-label": "Choose your path" },
    h("div", { class: "wk-picker-head" },
      h("h2", {}, "Choose your path"),
      h("p", {}, `${classification.taskType} · ${classification.kind} · classified ${ms != null ? "in " + Math.max(1, Math.round(ms)) + " ms " : ""}before any model tokens`),
      onDismiss && h("button", { type: "button", class: "wk-ghost", onclick: onDismiss }, "Cancel")),
    h("div", { class: "wk-tiles" }, tiles));
}

export function hud(card) {
  const time = h("strong", {}, formatClock(card.deadlineSec * 1000));
  const spend = h("strong", {}, "—");
  const best = h("strong", {}, "none yet");
  const note = h("span", { class: "wk-hud-note" }, "");
  const el = h("div", { class: "wk-hud glass", role: "group", "aria-label": "live run rails" },
    h("div", {}, h("span", {}, "Lane"), h("strong", {}, card.name)),
    h("div", {}, h("span", {}, "Time left"), time),
    h("div", {}, h("span", {}, "Spend / cap"), spend),
    h("div", {}, h("span", {}, "Best green"), best),
    note);
  return {
    el,
    update({ remainingMs, spentUsd, bestAtMs, spendBasis, message }) {
      if (remainingMs != null) time.textContent = formatClock(remainingMs);
      spend.textContent = `${spentUsd == null ? "—" : "$" + spentUsd.toFixed(3)} / $${card.capUsd.toFixed(2)}${spendBasis ? " " + spendBasis : ""}`;
      best.textContent = bestAtMs == null ? "none yet" : formatClock(bestAtMs);
      if (message != null) note.textContent = message;
    },
  };
}

const NEXT_LABEL = { "retry-higher": "Retry higher", fork: "Fork", next: "Next task", answer: "Answer & continue" };

export function receiptSheet(r, onAction) {
  const a = r.actual;
  const p = r.predicted;
  const sheet = h("section", { class: "wk-receipt glass", "data-status": r.status, "aria-label": "receipt" },
    h("header", {},
      h("span", { class: "wk-status" }, r.statusLabel),
      r.sample && h("span", { class: "wk-pill" }, "Sample · scripted, no model called"),
      !r.sample && h("button", { type: "button", class: "wk-ghost wk-close", onclick: () => sheet.remove() }, "Close")),
    h("p", { class: "wk-reason" }, r.reason),
    h("div", { class: "wk-table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, ""), h("th", { scope: "col" }, "Predicted"), h("th", { scope: "col" }, "Actual"))),
      h("tbody", {},
        h("tr", {}, h("th", { scope: "row" }, "Cost"), h("td", {}, `${range(p.costRange)} · cap ${usd(p.capUsd)}`), h("td", {}, a.costUsd == null ? "not measured" : `${usd(a.costUsd)} (${a.costBasis})`)),
        h("tr", {}, h("th", { scope: "row" }, "Time"), h("td", {}, "≤ " + formatClock(p.seconds * 1000)), h("td", {}, formatClock(a.durationMs))),
        h("tr", {}, h("th", { scope: "row" }, "Confidence"), h("td", {}, `${p.confidence}% ${p.basis}`), h("td", {}, `${a.checksPassed} checks passed · ${a.checksFailed} failed`))))),
    h("dl", { class: "wk-facts" },
      fact("Tokens saved", r.savedTokens == null ? "not measured" : "~" + r.savedTokens.toLocaleString()),
      fact("Cache hits", r.cachePct == null ? "not measured" : r.cachePct + "%"),
      fact("Rollbacks", String(r.rollbacks)),
      fact("Best checkpoint", r.best ? `${formatClock(r.best.atMs)} · ${r.best.label}` : "none")),
    r.brief && h("ol", { class: "wk-brief", "aria-label": "retry brief" }, r.brief.map((l) => h("li", {}, l))),
    h("div", { class: "wk-actions" }, r.next.map((n, i) =>
      h("button", { type: "button", class: i === 0 ? "wk-go" : "wk-ghost", onclick: () => onAction(n, r) }, NEXT_LABEL[n]))));
  return sheet;
}
