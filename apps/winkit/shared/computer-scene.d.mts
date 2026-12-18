export type SceneSource = "ax" | "dom" | "ocr";
export type SourceStatus = "ok" | "unavailable" | "timeout";

export interface SceneElement {
  ref: string;
  role: string;
  label: string;
  /** [x, y, width, height], full-desktop normalized 0..1000. */
  bounds: [number, number, number, number];
  sources: SceneSource[];
  confidence: number;
  enabled: boolean | null;
  focused: boolean;
  sensitive: boolean;
  actions: string[];
  /** Present when DOM geometry could not be calibrated to the desktop. */
  domOnly?: boolean;
}

export interface SceneChange {
  kind: "appeared" | "disappeared" | "focus" | "window";
  role?: string;
  label?: string;
  ref?: string;
}

export interface SceneV1 {
  version: 1;
  sceneId: string;
  desktopEpoch: string;
  capturedAt: number;
  display: { width: number; height: number; coordinateSpace: "normalized-1000" };
  foreground: { app: string; title: string; windowId: string; modal: boolean } | null;
  focus: string | null;
  elements: SceneElement[];
  changes: SceneChange[];
  sources: Record<SceneSource, SourceStatus>;
  frame: { dhash: string };
  truncated: boolean;
}

export interface SceneCandidate {
  role?: string;
  tag?: string;
  label?: string;
  name?: string;
  text?: string;
  bounds?: [number, number, number, number];
  x?: number; y?: number; w?: number; h?: number;
  roi?: { x: number; y: number; w: number; h: number } | null;
  confidence?: number;
  enabled?: boolean;
  focused?: boolean;
  sensitive?: boolean;
  inputType?: string;
  actions?: string[];
  windowId?: string | null;
  domOnly?: boolean;
}

export interface BuildSceneInput {
  display: { width: number; height: number };
  foreground?: SceneV1["foreground"];
  sources?: Partial<Record<SceneSource, SceneCandidate[]>>;
  sourceStatus?: Partial<Record<SceneSource, SourceStatus>>;
  frame?: { dhash?: string };
  desktopEpoch?: string;
  previous?: SceneV1 | null;
  sceneId?: string;
  capturedAt?: number;
}

export declare const MAX_ELEMENTS: number;
export declare const MAX_SCENE_BYTES: number;
export declare const AX_MAX_NODES: number;
export declare const DOM_MAX_CANDIDATES: number;
export declare const OCR_TIMEOUT_MS: number;
export declare const TEXT_TOKEN_TARGET: number;
export declare const TEXT_TOKEN_MAX: number;

export declare function normalizeRole(raw: unknown, source?: SceneSource): string;
export declare function isSensitive(el: Record<string, unknown> | null | undefined): boolean;
export declare function normalizeBounds(
  px: { x?: number; y?: number; w?: number; h?: number },
  display: { width: number; height: number },
): [number, number, number, number];
export declare function roiToDesktop(
  bounds: [number, number, number, number],
  roi: { x: number; y: number; w: number; h: number } | null,
): [number, number, number, number];
export declare function boundsIou(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number;
export declare function mergeElements(
  sources: Partial<Record<SceneSource, SceneCandidate[]>>,
  display: { width: number; height: number },
  foregroundWindowId?: string | null,
): { elements: SceneElement[]; truncated: boolean };
export declare function diffScenes(prev: SceneV1 | null, next: SceneV1): SceneChange[];
export declare function buildScene(input: BuildSceneInput): SceneV1;
export declare function renderSceneText(scene: SceneV1, opts?: { maxTokens?: number }): string;
export declare function estimateTokens(text: string): number;
export declare function needsOcr(
  sources: Partial<Record<SceneSource, SceneCandidate[]>>,
  requested?: boolean,
): boolean;
export declare function createOcrCache(max?: number): {
  key(frameId: string, roi: { x: number; y: number; w: number; h: number } | null, language?: string, geometry?: string): string;
  get(k: string): unknown;
  set(k: string, v: unknown): void;
  readonly size: number;
};
export declare function calibrateDom(
  viewport: Record<string, number> | null | undefined,
  display: { width: number; height: number },
): { originX: number; originY: number; scale: number } | null;
export declare function domCandidates(
  rawElements: Array<Record<string, unknown>>,
  viewport: Record<string, number> | null | undefined,
  display: { width: number; height: number },
  windowId?: string | null,
): SceneCandidate[];
export declare function validateScene(scene: SceneV1): { ok: boolean; errors: string[] };

/* Verified execution (Astra W04) — vm/verified.cjs re-exported. */
export type VerifiedTarget = { ref: string } | { point: [number, number] };
export type VerifiedAction =
  | { kind: "activate" | "focus"; target: VerifiedTarget }
  | { kind: "fill"; target: VerifiedTarget; text: string }
  | { kind: "key"; combo: string }
  | { kind: "scroll"; target?: VerifiedTarget; direction: string; amount?: number }
  | { kind: "drag"; from: VerifiedTarget; to: VerifiedTarget }
  | { kind: "wait"; ms: number };
export type VerifiedExpect =
  | { kind: "appears" | "disappears"; label: string; role?: string }
  | { kind: "focused" | "valueMatchesInput"; ref: string }
  | { kind: "checked"; ref: string; value: boolean }
  | { kind: "window"; titleContains: string }
  | { kind: "regionChanged"; bounds: [number, number, number, number] };
export interface VerifiedStep {
  version: 1; sceneId: string; desktopEpoch: string;
  action: VerifiedAction; expect?: VerifiedExpect[];
}
export declare const ACTION_KINDS: string[];
export declare const EXPECT_KINDS: string[];
export declare const FAILURE_CODES: string[];
export declare function validateVerifiedStep(step: unknown): { ok: boolean; errors: string[] };
export declare function resolveTarget(scene: SceneV1, step: { sceneId: string; desktopEpoch: string }, target: VerifiedTarget):
  { ok: true; point: [number, number]; element: SceneElement | null } |
  { ok: false; code: string; message: string; alternatives?: unknown[] };
export declare function summarizeAction(action: VerifiedAction): string;
export declare function summarizeElement(el: SceneElement | null): unknown;
export declare function toLegacyActions(action: VerifiedAction, points?: Record<string, [number, number]>): Record<string, unknown>[];
export declare function evaluateExpectations(input: {
  before?: SceneV1 | null; after?: SceneV1 | null; action?: VerifiedAction;
  expect?: VerifiedExpect[]; frameDiffPct?: number | null;
}): { status: "verified" | "unverified" | "failed"; code?: string; evidence: unknown[] };
export declare function recoveryPlan(code: string, opts?: { observationsUsed?: number; alternativesUsed?: number; idempotent?: boolean }):
  { action: string; retryMutation: boolean; reason?: string };
export declare function isIdempotent(action: VerifiedAction): boolean;
