/**
 * 2D attribute plane ("topographic field") math.
 *
 * Forward: a plane position (x, y) in [0,1]^2 produces all 12 attribute values via smooth
 * radial-basis (Gaussian) interpolation through the calibrated preset anchors, the original
 * TopographicField design.
 *   x = 0 -> Deep / Thorough,  x = 1 -> Fast / Direct
 *   y = 0 -> Strict / Precision, y = 1 -> Creative / Exploratory
 *
 * Inverse: given attribute values (for example after a manual slider edit) find the plane
 * position whose interpolated attributes are closest in weighted least squares. Solved by a
 * coarse grid search followed by coordinate-descent refinement, so manual edits move the
 * cursor without ever fighting a drag (the UI only re-projects when the change was manual).
 *
 * Zero-dependency and isomorphic: safe in the browser, Node and tests.
 */

import { ATTRIBUTE_NAMES, DEFAULT_ATTRIBUTES, type AttributeName } from "./agentConfigCompiler";

export type PlanePoint = { x: number; y: number };
export type AttributeVector = Record<AttributeName, number>;

export type PlaneAnchor = {
  id: string;
  label: string;
  x: number;
  y: number;
  values: readonly number[];
};

/** Preset order matches ATTRIBUTE_NAMES. */
export const PLANE_ANCHORS: readonly PlaneAnchor[] = [
  { id: "balanced", label: "Balanced", x: 0.5, y: 0.5, values: [78, 66, 64, 62, 54, 72, 62, 62, 64, 70, 68, 72] },
  { id: "architect", label: "Architect", x: 0.08, y: 0.42, values: [96, 25, 22, 95, 48, 94, 30, 72, 82, 74, 92, 95] },
  { id: "spark", label: "Spark", x: 0.45, y: 0.94, values: [82, 50, 48, 72, 98, 35, 38, 88, 62, 18, 86, 40] },
  { id: "agentic", label: "Agentic", x: 0.3, y: 0.74, values: [86, 46, 44, 88, 65, 76, 42, 96, 98, 52, 84, 86] },
  { id: "precision", label: "Precision", x: 0.3, y: 0.06, values: [94, 42, 40, 82, 16, 98, 58, 34, 60, 96, 68, 96] },
  { id: "flash", label: "Flash", x: 0.95, y: 0.2, values: [52, 98, 98, 12, 26, 46, 94, 24, 15, 86, 28, 22] },
  { id: "stream", label: "Stream", x: 0.9, y: 0.55, values: [60, 95, 92, 24, 44, 48, 88, 42, 28, 72, 34, 30] },
  { id: "lean", label: "Lean", x: 0.72, y: 0.38, values: [76, 78, 76, 46, 48, 72, 80, 52, 48, 80, 56, 66] },
];

/** Gaussian kernel width; tuned so anchors are reproduced closely while the field stays smooth. */
export const PLANE_SIGMA = 0.24;

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
const clampAttr = (v: number) => Math.min(100, Math.max(0, v));

function kernel(ax: number, ay: number, bx: number, by: number): number {
  const d2 = (ax - bx) ** 2 + (ay - by) ** 2;
  return Math.exp(-d2 / (2 * PLANE_SIGMA * PLANE_SIGMA));
}

/** Solve A x = b with partial pivoting. Returns null when singular. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * RBF interpolation weights per attribute: solves (K + lambda I) w = values so each anchor is
 * reproduced (near) exactly. Falls back to normalized kernel weighting if the system is singular.
 */
const ANCHOR_RANGE: [number, number][] = ATTRIBUTE_NAMES.map((_, ai) => {
  const vs = PLANE_ANCHORS.map((a) => a.values[ai]);
  return [Math.min(...vs), Math.max(...vs)];
});

const WEIGHTS: number[][] = (() => {
  const n = PLANE_ANCHORS.length;
  const lambda = 1e-6;
  const K = PLANE_ANCHORS.map((a, i) => PLANE_ANCHORS.map((b, j) => kernel(a.x, a.y, b.x, b.y) + (i === j ? lambda : 0)));
  const weights: number[][] = ATTRIBUTE_NAMES.map(() => []);
  ATTRIBUTE_NAMES.forEach((_, ai) => {
    const rhs = PLANE_ANCHORS.map((a) => a.values[ai]);
    const w = solve(K, rhs);
    weights[ai] = w ?? rhs;
  });
  return weights;
})();

/** Forward mapping: plane position -> attribute values (0..100, unrounded). */
export function planeToAttributes(point: PlanePoint): AttributeVector {
  const x = clamp01(point.x);
  const y = clamp01(point.y);
  const phi = PLANE_ANCHORS.map((a) => kernel(x, y, a.x, a.y));
  const out = {} as AttributeVector;
  ATTRIBUTE_NAMES.forEach((name, ai) => {
    let v = 0;
    for (let i = 0; i < phi.length; i++) v += WEIGHTS[ai][i] * phi[i];
    // RBF extrapolation outside the anchor hull can overshoot; keep each attribute inside the
    // range spanned by the calibrated presets so corners stay meaningful.
    const [lo, hi] = ANCHOR_RANGE[ai];
    out[name] = Math.round(clampAttr(Math.min(hi, Math.max(lo, v))) * 100) / 100;
  });
  return out;
}

/** Integer attribute values as the sliders store them. */
export function planeToSliderValues(point: PlanePoint): number[] {
  const a = planeToAttributes(point);
  return ATTRIBUTE_NAMES.map((name) => Math.round(a[name]));
}

function toVector(input: Partial<Record<AttributeName, number>> | readonly number[] | null | undefined): AttributeVector {
  const out = { ...DEFAULT_ATTRIBUTES } as AttributeVector;
  if (Array.isArray(input)) {
    ATTRIBUTE_NAMES.forEach((name, i) => {
      const v = (input as readonly number[])[i];
      if (typeof v === "number" && Number.isFinite(v)) out[name] = clampAttr(v);
    });
  } else if (input && typeof input === "object") {
    for (const name of ATTRIBUTE_NAMES) {
      const v = (input as Record<string, unknown>)[name];
      if (typeof v === "number" && Number.isFinite(v)) out[name] = clampAttr(v);
    }
  }
  return out;
}

function loss(point: PlanePoint, target: AttributeVector): number {
  const a = planeToAttributes(point);
  let s = 0;
  for (const name of ATTRIBUTE_NAMES) s += (a[name] - target[name]) ** 2;
  return s;
}

export type InverseResult = PlanePoint & { error: number };

const idxOf = (n: AttributeName) => ATTRIBUTE_NAMES.indexOf(n);

/** Semantic axis scores: pace (deep <-> fast) and style (strict <-> creative). */
function semanticScores(v: readonly number[]): { px: number; py: number } {
  const g = (n: AttributeName) => v[idxOf(n)];
  return {
    px: 0.4 * g("Speed") + 0.3 * g("Throughput") + 0.3 * g("Conciseness") + 0.2 * g("Autonomy") - 0.2 * g("Quality") - 0.25 * g("Effort") - 0.15 * g("Verification"),
    py: 0.5 * g("Creativity") - 0.25 * g("Determinism") - 0.25 * g("Rigor") + 0.2 * g("Autonomy") - 0.1 * g("Verification"),
  };
}

/** Least-squares fit of plane coordinates from the anchors' semantic scores. */
function fitPlaneFromSemantic(): { cx: number[]; cy: number[] } {
  const rows = PLANE_ANCHORS.map((a) => {
    const s = semanticScores(a.values);
    return [1, s.px, s.py];
  });
  const solveFor = (t: number[]) => {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const b = [0, 0, 0];
    rows.forEach((r, k) => {
      for (let i = 0; i < 3; i++) {
        b[i] += r[i] * t[k];
        for (let j = 0; j < 3; j++) M[i][j] += r[i] * r[j];
      }
    });
    return solve(M, b) ?? [0.5, 0, 0];
  };
  return { cx: solveFor(PLANE_ANCHORS.map((a) => a.x)), cy: solveFor(PLANE_ANCHORS.map((a) => a.y)) };
}
const SEMANTIC_FIT = fitPlaneFromSemantic();

function semanticPlane(values: readonly number[]): PlanePoint {
  const s = semanticScores(values);
  const { cx, cy } = SEMANTIC_FIT;
  return { x: cx[0] + cx[1] * s.px + cx[2] * s.py, y: cy[0] + cy[1] * s.px + cy[2] * s.py };
}

const vecToArray = (v: AttributeVector) => ATTRIBUTE_NAMES.map((n) => v[n]);

/**
 * Inverse projection: attributes -> plane position.
 *
 * 1. Weighted least squares: find the plane point whose interpolated attributes are closest to
 *    the target (grid search + coordinate-descent refinement). Exact for attribute sets that lie
 *    on the plane (presets, positions produced by dragging).
 * 2. Off-plane correction: a single manual slider edit moves the attributes off the plane surface,
 *    and plain least squares then barely moves (the other eleven attributes hold the cursor back).
 *    The residual is projected onto the semantic axes (pace, style) and added, so manual edits
 *    visibly move the cursor. For on-plane attributes the residual is ~0, so drag round-trips
 *    stay exact and the cursor never fights a drag.
 *
 * `hint` biases ties toward the current cursor so tiny manual edits move it smoothly.
 */
export function attributesToPlane(input: Partial<Record<AttributeName, number>> | readonly number[] | null | undefined, hint?: PlanePoint | null): InverseResult {
  const target = toVector(input);
  const GRID = 40;
  let best: PlanePoint = { x: 0.5, y: 0.5 };
  let bestScore = Infinity;
  const tie = (p: PlanePoint) => (hint ? 1e-4 * ((p.x - hint.x) ** 2 + (p.y - hint.y) ** 2) : 0);
  for (let i = 0; i <= GRID; i++) {
    for (let j = 0; j <= GRID; j++) {
      const p = { x: i / GRID, y: j / GRID };
      const s = loss(p, target) + tie(p);
      if (s < bestScore) {
        bestScore = s;
        best = p;
      }
    }
  }
  let step = 1 / GRID;
  for (let iter = 0; iter < 60 && step > 1e-5; iter++) {
    let improved = false;
    for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step], [step, step], [step, -step], [-step, step], [-step, -step]]) {
      const p = { x: clamp01(best.x + dx), y: clamp01(best.y + dy) };
      const s = loss(p, target) + tie(p);
      if (s < bestScore - 1e-12) {
        bestScore = s;
        best = p;
        improved = true;
      }
    }
    if (!improved) step /= 2;
  }
  const fitted = semanticPlane(planeToSliderValues(best));
  const wanted = semanticPlane(vecToArray(target));
  const x = clamp01(best.x + (wanted.x - fitted.x));
  const y = clamp01(best.y + (wanted.y - fitted.y));
  return { x: Math.round(x * 1e4) / 1e4, y: Math.round(y * 1e4) / 1e4, error: Math.sqrt(loss(best, target) / ATTRIBUTE_NAMES.length) };
}

/** Nearest preset anchor id when the cursor sits on one (within tolerance), else null. */
export function anchorAt(point: PlanePoint, tolerance = 0.025): PlaneAnchor | null {
  let best: PlaneAnchor | null = null;
  let bestD = tolerance;
  for (const a of PLANE_ANCHORS) {
    const d = Math.hypot(a.x - point.x, a.y - point.y);
    if (d <= bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

/** Human label for a plane region, used by the UI badge. */
export function describePlaneRegion(point: PlanePoint): string {
  const anchor = anchorAt(point, 0.06);
  if (anchor) return anchor.label;
  const pace = point.x > 0.62 ? "Fast" : point.x < 0.38 ? "Deep" : "Balanced pace";
  const style = point.y > 0.62 ? "Exploratory" : point.y < 0.38 ? "Precise" : "Balanced style";
  return pace + " · " + style;
}

/* ───────────── minimalist attributes pane ───────────── */

/**
 * The Attributes pane is intentionally small: four named controls, each with a
 * handful of presets. Every option overrides real compiler attributes, so each
 * choice measurably changes the compiled runtime plan (see attributes tests).
 */
export type AttributeControlOption = {
  id: string;
  label: string;
  /** Overrides applied on top of the current attribute vector. */
  attrs?: Partial<Record<AttributeName, number>>;
  /** Full-vector preset taken from the calibrated plane anchors (Mode). */
  anchorId?: string;
};

export type AttributeControl = { id: string; label: string; options: readonly AttributeControlOption[] };

export const ATTRIBUTE_CONTROLS: readonly AttributeControl[] = [
  {
    id: "mode",
    label: "Mode",
    options: [
      { id: "balanced", label: "Balanced", anchorId: "balanced" },
      { id: "architect", label: "Architect", anchorId: "architect" },
      { id: "spark", label: "Spark", anchorId: "spark" },
      { id: "flash", label: "Flash", anchorId: "flash" },
    ],
  },
  {
    id: "autonomy",
    label: "Autonomy",
    options: [
      { id: "guided", label: "Guided", attrs: { Autonomy: 32, Rigor: 78 } },
      { id: "standard", label: "Standard", attrs: { Autonomy: 62 } },
      { id: "autonomous", label: "Autonomous", attrs: { Autonomy: 90 } },
    ],
  },
  {
    id: "reasoning",
    label: "Reasoning Depth",
    options: [
      { id: "light", label: "Light", attrs: { Effort: 24, Speed: 74 } },
      { id: "balanced", label: "Balanced", attrs: { Effort: 62, Speed: 64 } },
      { id: "deep", label: "Deep", attrs: { Effort: 92, Speed: 30, Verification: 84 } },
    ],
  },
  {
    id: "verification",
    label: "Verification",
    options: [
      { id: "light", label: "Light", attrs: { Verification: 34 } },
      { id: "standard", label: "Standard", attrs: { Verification: 72 } },
      { id: "strict", label: "Strict", attrs: { Verification: 96, Rigor: 88 } },
    ],
  },
];

const defaultValues = (): number[] => ATTRIBUTE_NAMES.map((name) => DEFAULT_ATTRIBUTES[name]);

/**
 * The 12 attribute values for one control option: anchor presets replace the
 * vector, attribute presets overlay it. Returns null for unknown ids.
 */
export function controlOptionValues(base: readonly number[] | null | undefined, controlId: string, optionId: string): number[] | null {
  const control = ATTRIBUTE_CONTROLS.find((c) => c.id === controlId);
  const option = control?.options.find((o) => o.id === optionId);
  if (!control || !option) return null;
  let values: number[];
  if (option.anchorId) {
    const anchor = PLANE_ANCHORS.find((a) => a.id === option.anchorId);
    values = anchor ? [...anchor.values] : defaultValues();
  } else {
    values = ATTRIBUTE_NAMES.map((name, i) => {
      const v = Array.isArray(base) ? (base as readonly number[])[i] : undefined;
      return typeof v === "number" && Number.isFinite(v) ? clampAttr(v) : DEFAULT_ATTRIBUTES[name];
    });
    for (const [name, v] of Object.entries(option.attrs ?? {})) {
      const index = ATTRIBUTE_NAMES.indexOf(name as AttributeName);
      if (index >= 0 && typeof v === "number" && Number.isFinite(v)) values[index] = clampAttr(v);
    }
  }
  return values.map((v) => Math.round(v));
}
