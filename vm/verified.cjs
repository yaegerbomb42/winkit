#!/usr/bin/env node
// Verified computer-use execution core (Astra Worker 04, docs/notes/10).
//
// Pure, dependency-free logic shared by the VM MCP shim and the host desktop
// broker: validate a VerifiedStep envelope, resolve its target against a
// SceneV1 observation, translate it to legacy controller actions, and judge
// postconditions against a fresh observation. This module never touches the
// desktop; capture/input live in winkit_daemon.py, orchestration in
// computer-mcp.cjs (in-VM / runner shim) and daemon/computer/broker.mjs (host).
//
// Rules that matter:
// - Frame differences never prove semantic success. Only independently
//   observed postconditions verify; pixel change is settling evidence only.
// - A mutation whose effect is unknown must never be blindly repeated.
// - Entered text is never echoed into summaries, journals or evidence.
"use strict";

const ACTION_KINDS = ["activate", "focus", "fill", "key", "scroll", "drag", "wait"];
const EXPECT_KINDS = ["appears", "disappears", "focused", "checked", "window", "valueMatchesInput", "regionChanged"];
const FAILURE_CODES = [
  "STALE_SCENE", "TARGET_MISSING", "AMBIGUOUS_TARGET", "FOCUS_LOST",
  "NOT_SETTLED", "NO_EFFECT", "POSTCONDITION_FAILED", "EFFECT_UNKNOWN",
  "HUMAN_CONTROL", "APPROVAL_REQUIRED", "PERCEPTION_UNAVAILABLE",
  "BUDGET_EXHAUSTED", "INVALID_STEP", "TRANSPORT_LOST", "DESKTOP_BUSY",
];
const MAX_EXPECT = 8;
const MAX_TEXT = 10000;
const MAX_KEY = 64;
const MAX_WAIT_MS = 10000;
const MAX_SCROLL = 30;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000);
const isRef = (v) => typeof v === "string" && /^e[1-9][0-9]{0,5}$/.test(v);
const isBounds = (v) => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) && v[2] > 0 && v[3] > 0 && v[0] + v[2] <= 1000 && v[1] + v[3] <= 1000;

function validTarget(t) {
  if (!isObj(t)) return false;
  const hasRef = t.ref !== undefined;
  const hasPoint = t.point !== undefined;
  if (hasRef === hasPoint) return false; // exactly one of ref / point
  if (hasRef && !isRef(t.ref)) return false;
  if (hasPoint && !isPoint(t.point)) return false;
  return Object.keys(t).every((k) => k === "ref" || k === "point");
}

function validExpect(e) {
  if (!isObj(e) || !EXPECT_KINDS.includes(e.kind)) return false;
  if (e.kind === "appears" || e.kind === "disappears") {
    if (typeof e.label !== "string" || !e.label.trim() || e.label.length > 200) return false;
    if (e.role !== undefined && (typeof e.role !== "string" || e.role.length > 40)) return false;
  }
  if (e.kind === "focused" || e.kind === "valueMatchesInput") return isRef(e.ref);
  if (e.kind === "checked") return isRef(e.ref) && typeof e.value === "boolean";
  if (e.kind === "window") return typeof e.titleContains === "string" && !!e.titleContains.trim() && e.titleContains.length <= 200;
  if (e.kind === "regionChanged") return isBounds(e.bounds);
  return true;
}

/**
 * Validate a VerifiedStep {version:1, sceneId, desktopEpoch, action, expect[]}
 * completely, before any input is dispatched. Returns {ok, errors[]}.
 */
function validateVerifiedStep(step) {
  const errors = [];
  if (!isObj(step)) return { ok: false, errors: ["step must be an object"] };
  if (step.version !== 1) errors.push("version must be 1");
  if (typeof step.sceneId !== "string" || !step.sceneId || step.sceneId.length > 128) errors.push("sceneId required");
  if (typeof step.desktopEpoch !== "string" || !step.desktopEpoch || step.desktopEpoch.length > 128) errors.push("desktopEpoch required");
  const a = step.action;
  if (!isObj(a) || !ACTION_KINDS.includes(a.kind)) {
    errors.push("action.kind must be one of " + ACTION_KINDS.join("/"));
  } else {
    if (["activate", "focus"].includes(a.kind) && !validTarget(a.target)) errors.push(a.kind + " needs target {ref} xor {point}");
    if (a.kind === "fill") {
      if (!validTarget(a.target)) errors.push("fill needs target {ref} xor {point}");
      if (typeof a.text !== "string" || a.text.length > MAX_TEXT) errors.push("fill.text must be a string <= " + MAX_TEXT + " chars");
    }
    if (a.kind === "key" && (typeof a.combo !== "string" || !a.combo.trim() || a.combo.length > MAX_KEY || /[\u0000-\u001f]/.test(a.combo))) {
      errors.push("key.combo must be a short key combo like ctrl+l");
    }
    if (a.kind === "scroll") {
      if (a.target !== undefined && !validTarget(a.target)) errors.push("scroll.target must be {ref} xor {point}");
      if (!["up", "down", "left", "right"].includes(a.direction)) errors.push("scroll.direction invalid");
      if (a.amount !== undefined && !(Number.isFinite(a.amount) && a.amount >= 1 && a.amount <= MAX_SCROLL)) errors.push("scroll.amount 1.." + MAX_SCROLL);
    }
    if (a.kind === "drag" && (!validTarget(a.from) || !validTarget(a.to))) errors.push("drag needs from/to targets {ref} xor {point}");
    if (a.kind === "wait" && !(Number.isFinite(a.ms) && a.ms >= 0 && a.ms <= MAX_WAIT_MS)) errors.push("wait.ms 0.." + MAX_WAIT_MS);
  }
  if (step.expect !== undefined) {
    if (!Array.isArray(step.expect) || step.expect.length > MAX_EXPECT) errors.push("expect must be an array of <= " + MAX_EXPECT);
    else step.expect.forEach((e, i) => { if (!validExpect(e)) errors.push("expect[" + i + "] invalid"); });
  }
  return { ok: errors.length === 0, errors };
}

const center = (bounds) => [Math.round(bounds[0] + bounds[2] / 2), Math.round(bounds[1] + bounds[3] / 2)];

/**
 * Resolve a target against the scene it was issued from.
 * Returns {ok:true, point, element|null} or {ok:false, code, alternatives?}.
 * A ref from another scene/epoch is STALE_SCENE, never silently re-grounded.
 */
function resolveTarget(scene, step, target) {
  if (!scene) return { ok: false, code: "PERCEPTION_UNAVAILABLE", message: "no scene observation available" };
  if (step && (scene.sceneId !== step.sceneId || scene.desktopEpoch !== step.desktopEpoch)) {
    return { ok: false, code: "STALE_SCENE", message: "scene/epoch no longer current; re-observe", sceneId: scene.sceneId, desktopEpoch: scene.desktopEpoch };
  }
  if (target.point) return { ok: true, point: [Math.round(target.point[0]), Math.round(target.point[1])], element: null };
  const els = Array.isArray(scene.elements) ? scene.elements : [];
  const matches = els.filter((e) => e && e.ref === target.ref);
  if (matches.length === 0) return { ok: false, code: "TARGET_MISSING", message: "ref " + target.ref + " not in scene " + scene.sceneId };
  if (matches.length > 1) {
    return { ok: false, code: "AMBIGUOUS_TARGET", message: "ref " + target.ref + " matches " + matches.length + " elements", alternatives: matches.map(summarizeElement) };
  }
  const el = matches[0];
  if (el.enabled === false) return { ok: false, code: "TARGET_MISSING", message: "target " + target.ref + " is disabled", alternatives: [summarizeElement(el)] };
  return { ok: true, point: center(el.bounds), element: el };
}

function summarizeElement(el) {
  if (!el) return null;
  return { ref: el.ref, role: el.role, label: el.sensitive ? "[sensitive]" : String(el.label || "").slice(0, 80), bounds: el.bounds };
}

/** Safe one-line summary of an action for journals/logs. Never includes text. */
function summarizeAction(action) {
  if (!isObj(action)) return "unknown";
  const t = (target) => (target && target.ref ? target.ref : target && target.point ? "@" + target.point.join(",") : "?");
  switch (action.kind) {
    case "activate": return "activate " + t(action.target);
    case "focus": return "focus " + t(action.target);
    case "fill": return "fill " + t(action.target) + " (" + String(action.text || "").length + " chars)";
    case "key": return "key " + String(action.combo || "").slice(0, MAX_KEY);
    case "scroll": return "scroll " + action.direction + " x" + (action.amount || 5) + (action.target ? " at " + t(action.target) : "");
    case "drag": return "drag " + t(action.from) + " -> " + t(action.to);
    case "wait": return "wait " + action.ms + "ms";
    default: return String(action.kind || "unknown");
  }
}

/**
 * Translate a resolved verified action into legacy controller actions.
 * points: {target?, from?, to?} resolved [x,y] pairs. Fill verifies focus by
 * clicking first, then select-all + paste (controller paste path).
 */
function toLegacyActions(action, points = {}) {
  const xy = (p) => ({ x: p[0], y: p[1] });
  switch (action.kind) {
    case "activate": return [{ action: "click", ...xy(points.target) }];
    case "focus": return [{ action: "click", ...xy(points.target) }];
    case "fill": return [
      { action: "click", ...xy(points.target) },
      { action: "key", text: "ctrl+a" },
      { action: "paste", text: action.text },
    ];
    case "key": return [{ action: "key", text: action.combo }];
    case "scroll": return [{ action: "scroll", direction: action.direction, amount: action.amount || 5, ...(points.target ? xy(points.target) : {}) }];
    case "drag": return [{ action: "drag", ...xy(points.from), to_x: points.to[0], to_y: points.to[1] }];
    case "wait": return [{ action: "wait", ms: action.ms }];
    default: return [];
  }
}

const norm = (s) => String(s || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
function findByLabel(scene, label, role) {
  const want = norm(label);
  return (scene && Array.isArray(scene.elements) ? scene.elements : []).filter((e) =>
    e && !e.sensitive && norm(e.label) === want && (!role || norm(e.role) === norm(role)));
}
function elementValue(el) {
  if (!el) return null;
  for (const k of ["value", "text", "label"]) if (typeof el[k] === "string") return el[k];
  return null;
}

/**
 * Judge postconditions: before/after scenes + the action taken.
 * Returns {status: verified|unverified|failed, code?, evidence:[...]}.
 * - No expectations: unverified (dispatched, effect unproven) — never verified.
 * - regionChanged is pixel evidence: it can support, never alone verify a
 *   semantic expectation; alone it yields unverified with evidence noted.
 * - valueMatchesInput compares the after-scene field value to the filled text
 *   without echoing either into evidence.
 */
function evaluateExpectations({ before, after, action, expect = [], frameDiffPct = null } = {}) {
  const evidence = [];
  if (!after) return { status: "unverified", code: "PERCEPTION_UNAVAILABLE", evidence: [{ kind: "observation", ok: false, detail: "no post-action scene" }] };
  if (!expect.length) {
    return { status: "unverified", code: "NO_EFFECT", evidence: [{ kind: "none", ok: false, detail: "no postconditions supplied; effect unproven", frameDiffPct }] };
  }
  let semantic = 0;
  let failed = 0;
  for (const e of expect) {
    let ok = false;
    let detail = "";
    if (e.kind === "appears") {
      semantic++;
      const found = findByLabel(after, e.label, e.role);
      ok = found.length > 0;
      detail = ok ? "found " + found[0].ref : "not present";
    } else if (e.kind === "disappears") {
      semantic++;
      const found = findByLabel(after, e.label, e.role);
      ok = found.length === 0;
      detail = ok ? "absent" : "still present as " + found[0].ref;
    } else if (e.kind === "focused") {
      semantic++;
      ok = after.focus === e.ref || (after.elements || []).some((el) => el.ref === e.ref && el.focused);
      detail = ok ? "focused" : "focus is " + (after.focus || "unknown");
    } else if (e.kind === "checked") {
      semantic++;
      const el = (after.elements || []).find((x) => x.ref === e.ref);
      const val = el ? (typeof el.checked === "boolean" ? el.checked : typeof el.value === "boolean" ? el.value : null) : null;
      ok = val === e.value;
      detail = val === null ? "checked state unobservable" : "checked=" + val;
    } else if (e.kind === "window") {
      semantic++;
      const title = after.foreground && after.foreground.title || "";
      ok = norm(title).includes(norm(e.titleContains));
      detail = ok ? "foreground window matches" : "foreground is " + JSON.stringify(String(title).slice(0, 80));
    } else if (e.kind === "valueMatchesInput") {
      semantic++;
      const el = (after.elements || []).find((x) => x.ref === e.ref);
      const val = el && !el.sensitive ? elementValue(el) : null;
      const want = action && action.kind === "fill" ? String(action.text || "") : null;
      ok = val !== null && want !== null && val === want;
      detail = val === null ? "field value unobservable" : ok ? "value matches input" : "value differs from input";
    } else if (e.kind === "regionChanged") {
      // Pixel evidence only; recorded, never counted as semantic proof.
      ok = typeof frameDiffPct === "number" && frameDiffPct > 0;
      detail = "frameDiffPct=" + frameDiffPct;
      evidence.push({ kind: e.kind, ok, detail, semantic: false });
      continue;
    }
    if (!ok) failed++;
    evidence.push({ kind: e.kind, ok, detail, semantic: true });
  }
  if (failed > 0) return { status: "failed", code: "POSTCONDITION_FAILED", evidence };
  if (semantic === 0) return { status: "unverified", code: "NO_EFFECT", evidence };
  return { status: "verified", evidence };
}

/**
 * Bounded recovery decision for a failure code. Budget: at most two recovery
 * observations and one demonstrably safe alternative, then handoff. A mutation
 * with unknown effect is reconciled by observation, never repeated.
 */
function recoveryPlan(code, { observationsUsed = 0, alternativesUsed = 0, idempotent = false } = {}) {
  const observe = observationsUsed < 2 ? "reobserve" : "handoff";
  switch (code) {
    case "STALE_SCENE":
    case "TARGET_MISSING":
    case "FOCUS_LOST":
    case "NOT_SETTLED":
      return { action: observe, retryMutation: false };
    case "AMBIGUOUS_TARGET":
      return { action: "handoff", retryMutation: false, reason: "ambiguous target needs a human or a fresh decision" };
    case "NO_EFFECT":
      return idempotent && alternativesUsed < 1
        ? { action: "safe_alternative", retryMutation: true }
        : { action: observe, retryMutation: false };
    case "EFFECT_UNKNOWN":
    case "TRANSPORT_LOST":
      return { action: observe, retryMutation: false, reason: "reconcile state; never blindly repeat an uncertain mutation" };
    case "POSTCONDITION_FAILED":
      return { action: "replan", retryMutation: false };
    case "HUMAN_CONTROL":
    case "APPROVAL_REQUIRED":
    case "BUDGET_EXHAUSTED":
    case "DESKTOP_BUSY":
      return { action: "handoff", retryMutation: false };
    case "PERCEPTION_UNAVAILABLE":
      return { action: observationsUsed < 2 ? "degrade" : "handoff", retryMutation: false };
    default:
      return { action: "handoff", retryMutation: false };
  }
}

/** Actions that are safe to retry once after NO_EFFECT (no external effect). */
function isIdempotent(action) {
  return !!action && ["focus", "wait", "scroll"].includes(action.kind);
}

module.exports = {
  ACTION_KINDS, EXPECT_KINDS, FAILURE_CODES,
  validateVerifiedStep, resolveTarget, summarizeAction, summarizeElement,
  toLegacyActions, evaluateExpectations, recoveryPlan, isIdempotent, center,
};
