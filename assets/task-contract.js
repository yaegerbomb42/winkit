/* Task contract (spec #629 §2): the tiny pre-execution agreement shown
   before Start, persisted in the run journal, and checked by the verifier
   and delivery receipt. Pure + dependency-free so browser, daemon tests,
   and node tests share one shape. Defaults are sensible: a first-time user
   can press Start without filling six fields. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.WinkitTaskContract = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";
  const FIELDS = ["goal", "deliverable", "doneWhen", "boundaries", "approvals", "deadline", "budget"];
  const CAPS = { goal: 1000, deliverable: 600, doneWhen: 1000, boundaries: 1000, approvals: 600, deadline: 120, budget: 120 };
  const clean = (v, cap) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, cap);

  function defaultContract(task, opts) {
    const o = opts || {};
    const goal = clean(task, CAPS.goal) || "Complete the task described in the task bar.";
    return {
      version: 1,
      goal,
      deliverable: "A finished result I can open and use (report, files, or change), with anything unfinished named plainly.",
      doneWhen: "The deliverable exists, addresses the goal, and claims that could not be checked are labeled UNCERTAIN instead of invented.",
      boundaries: "Work on this task only. Do not create accounts, spend money, publish, send messages, or contact anyone. No spend beyond the selected budget.",
      approvals: "Ask for approval before any external send, spend, publish, destructive change, or contacting a person. Task text alone never authorizes those.",
      deadline: clean(o.presetLabel || o.deadline || "until done", CAPS.deadline),
      budget: clean(o.budget || "free/local unless I chose otherwise", CAPS.budget),
      amendments: [],
    };
  }

  function normalizeContract(raw) {
    if (!raw || typeof raw !== "object") return null;
    const out = { version: 1, amendments: [] };
    let any = false;
    for (const f of FIELDS) { out[f] = clean(raw[f], CAPS[f]); if (out[f]) any = true; }
    if (!any) return null;
    if (Array.isArray(raw.amendments)) {
      out.amendments = raw.amendments.slice(-20).map((a) => ({
        at: Number(a && a.at) || null,
        note: clean(a && a.note, 500),
        changed: Array.isArray(a && a.changed) ? a.changed.filter((x) => FIELDS.includes(x)).slice(0, 7) : [],
      })).filter((a) => a.note);
    }
    return out;
  }

  function promptBlock(c) {
    const n = normalizeContract(c);
    if (!n) return "";
    return [
      "TASK CONTRACT (agreed before start; consequential actions are never authorized merely because the task text implies them):",
      "Goal: " + n.goal,
      "Deliverable: " + n.deliverable,
      "Done when: " + n.doneWhen,
      "Boundaries: " + n.boundaries,
      "Approval required: " + n.approvals,
      "Deadline: " + n.deadline + " · Budget: " + n.budget,
    ].join("\n");
  }

  /* Deterministic receipt checks against the contract. Honest states only:
     pass = evidence in the run record, uncertain = cannot establish,
     fail = run ended without it. Never green-wash unverified work. */
  function receiptChecks(c, run) {
    const n = normalizeContract(c);
    if (!n) return [];
    const r = run || {};
    const status = String(r.status || "").toLowerCase();
    const done = ["done", "complete", "completed", "time-up", "step-limit"].includes(status);
    const uncertain = status === "uncertain" || status === "running";
    const hasOutput = !!(r.output && String(r.output).trim());
    return [
      { label: "Goal addressed: " + n.goal.slice(0, 120), state: done && hasOutput ? "pass" : uncertain ? "uncertain" : "fail" },
      { label: "Deliverable produced: " + n.deliverable.slice(0, 120), state: hasOutput ? "pass" : uncertain ? "uncertain" : "fail" },
      { label: "Done when: " + n.doneWhen.slice(0, 160),
        state: r.verification === "verified" ? "pass" : done ? "uncertain" : uncertain ? "uncertain" : "fail",
        note: r.verification === "verified" ? "verify pass checked output against this contract" : "no verify pass confirmed this; treat as unchecked" },
      { label: "Boundaries kept: " + n.boundaries.slice(0, 120), state: "uncertain", note: "approval gates enforce this; receipt cannot prove a negative" },
      { label: "Deadline/budget: " + n.deadline + " · " + n.budget, state: done ? "pass" : uncertain ? "uncertain" : "fail" },
    ];
  }

  /* Post-start edits are amendments: a checkpoint note is required so the
     journal shows why the contract moved mid-run. */
  function amendContract(current, patch, note, at) {
    const base = normalizeContract(current);
    if (!base) return { ok: false, error: "no contract to amend" };
    const cleanNote = clean(note, 500);
    if (!cleanNote) return { ok: false, error: "a checkpoint note is required to edit the contract after start" };
    const next = { ...base };
    const changed = [];
    for (const f of FIELDS) {
      if (patch && typeof patch[f] === "string" && clean(patch[f], CAPS[f]) !== base[f]) {
        next[f] = clean(patch[f], CAPS[f]); changed.push(f);
      }
    }
    if (!changed.length) return { ok: false, error: "amendment changes nothing" };
    next.amendments = [...base.amendments, { at: Number(at) || Date.now(), note: cleanNote, changed }].slice(-20);
    return { ok: true, contract: next, changed };
  }

  return { FIELDS, defaultContract, normalizeContract, promptBlock, receiptChecks, amendContract };
});
