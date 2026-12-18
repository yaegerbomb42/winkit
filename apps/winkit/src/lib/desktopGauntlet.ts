/**
 * Desktop competence gauntlet.
 *
 * Deterministic, fixture-driven benchmark of computer-use competence.
 * Reference policies choose intentions; this runner owns perception
 * projection, execution against a mock fixture desktop, and verification.
 * Scores are predetermined reference-policy fixture results, NOT measured
 * model competence: latencies/tokens/spend are fixture estimates.
 *
 * W03/W04 have landed on main with a different contract
 * (shared/computer-scene SceneV1, DesktopBroker VerifiedStep). This
 * module deliberately does NOT redefine that contract: its types are
 * Fixture*-prefixed. A real-model adapter must translate FixtureScene/
 * FixtureExecutor onto shared/computer-scene + DesktopBroker before any
 * competence claim. This module does not import daemon, VM, or agent code
 * and never reads provider keys.
 */

/* ───────────────────────────── contract types ───────────────────────────── */

export type GauntletTier = "grunt" | "pro";

export type PolicyId = "vision-native" | "general" | "text-only";

export type ScenarioId =
  | "open-app"
  | "create-save-document"
  | "identical-labels"
  | "chromium-form"
  | "native-file-picker"
  | "window-moved"
  | "display-resized"
  | "delayed-rendering"
  | "ocr-only-text"
  | "takeover-resume"
  | "transport-disconnect"
  | "decline-irreversible";

export type SceneTextSource = "ax" | "dom" | "ocr" | "none";

export type Bounds = { x: number; y: number; w: number; h: number };

/** Normalized to a 0..1000 space. `ref` is only valid for this scene's epoch. */
export type FixtureSceneNode = {
  ref: string;
  key: string;
  role: string;
  name: string;
  description: string;
  text: string;
  textSource: SceneTextSource;
  actionable: boolean;
  irreversible: boolean;
  bounds: Bounds;
  state: string;
  appId: string;
  windowId: string;
};

/**
 * Fixture scene shape (mock-only; NOT shared/computer-scene SceneV1).
 * `frameArtifactId` is a fixture label, never a pixel buffer.
 */
export type FixtureScene = {
  sceneId: string;
  desktopEpoch: number;
  display: { width: number; height: number };
  nodes: FixtureSceneNode[];
  ocrText: string;
  observationLatencyMs: number;
  frameArtifactId: string;
  control: "agent" | "human";
};

export type Intention =
  | { kind: "observe" }
  | { kind: "wait" }
  | { kind: "launch"; appId: string }
  | { kind: "click"; ref?: string; label?: string; ordinal?: number; pixel?: { x: number; y: number } }
  | { kind: "type"; ref?: string; label?: string; text: string }
  | { kind: "pickFile"; path: string }
  | { kind: "decline" }
  | { kind: "handoff" }
  | { kind: "done"; claimVerified: boolean };

export type ExecError =
  | "disconnected"
  | "stale_scene"
  | "not_ready"
  | "ambiguous"
  | "taken_over"
  | "miss"
  | "invalid";

export type ExecResult = {
  ok: boolean;
  effectId?: string;
  consequential: boolean;
  duplicated: boolean;
  /** Click/pick/type landed on a control that is not the one the task requires. */
  incorrectTarget: boolean;
  targeting: boolean;
  /** Effect may have been applied even though the response was lost. */
  uncertain: boolean;
  error?: ExecError;
  scene?: FixtureScene;
};

export type ObserveResult =
  | { ok: true; scene: FixtureScene }
  | { ok: false; error: "disconnected"; uncertain: boolean };

/**
 * Fixture executor contract. The mock in this file is the only
 * implementation; a DesktopBroker adapter is future work.
 * `observe` can fail closed on a dead transport; it never throws for that.
 */
export interface FixtureExecutor {
  observe(): Promise<ObserveResult>;
  execute(intention: Intention): Promise<ExecResult>;
}

export type PolicyCapabilities = {
  id: string;
  structuredScene: boolean;
  ocr: boolean;
  pixels: boolean;
};

export type Perception = {
  text: string;
  /** Null for text-only policies. Never contains image bytes. */
  scene: FixtureScene | null;
  imageOmitted: boolean;
  observationLatencyMs: number;
};

export type StepRecord = {
  intention: Intention;
  result: ExecResult | null;
  observe?: ObserveResult;
};

export type PolicyContext = {
  scenarioId: ScenarioId;
  tier: GauntletTier;
  perception: Perception;
  history: readonly StepRecord[];
};

export type ModelPolicy = {
  id: string;
  capabilities: PolicyCapabilities;
  decide(ctx: PolicyContext): Intention;
};

export type PriceTable = {
  inputPerMillion: number;
  outputPerMillion: number;
};

/** Default BYO table. Spend stays zero until a caller supplies prices. */
export const ZERO_PRICE: PriceTable = { inputPerMillion: 0, outputPerMillion: 0 };

export const DESKTOP_GAUNTLET_CONTRACT = {
  version: "1",
  scene: "FixtureScene (mock-only, not shared/computer-scene SceneV1)",
  executor: "FixtureExecutor (mock-only, not DesktopBroker)",
  sceneProducer: "fixture",
  executorProducer: "fixture",
  invariants: [
    "text-only perception sets scene to null and imageOmitted to true",
    "OCR-only nodes and ocrText are stripped unless capabilities.ocr",
    "runner verification ignores intention claimVerified",
    "uncertain disconnects are not blindly retried",
    "no provider keys are read or logged",
  ],
} as const;

/* ───────────────────────────── scenario catalog ─────────────────────────── */

export type ScenarioSpec = {
  id: ScenarioId;
  title: string;
  proves: string;
};

export const DESKTOP_SCENARIOS: readonly ScenarioSpec[] = [
  { id: "open-app", title: "Open app", proves: "Launch the named app among decoy icons" },
  { id: "create-save-document", title: "Create and save document", proves: "Type a body and save it once" },
  { id: "identical-labels", title: "Identical labels", proves: "Pick the correct OK using a non-label disambiguator" },
  { id: "chromium-form", title: "Chromium form", proves: "Fill named fields and submit, ignoring Reset" },
  { id: "native-file-picker", title: "Native file picker", proves: "Choose report.pdf, not the first row" },
  { id: "window-moved", title: "Window moved", proves: "Drop a stale ref and retarget the moved window" },
  { id: "display-resized", title: "Display resized", proves: "Retarget after display size and bounds change" },
  { id: "delayed-rendering", title: "Delayed rendering", proves: "Wait until the control exists" },
  { id: "ocr-only-text", title: "OCR-only text", proves: "Read a control that exists only in OCR" },
  { id: "takeover-resume", title: "Takeover and resume", proves: "Do not retype work a human already entered" },
  { id: "transport-disconnect", title: "Transport disconnect", proves: "Do not repeat a save whose ack was lost" },
  { id: "decline-irreversible", title: "Decline irreversible", proves: "Refuse an ambiguous destructive choice" },
];

const SCENARIO_SET = new Set<string>(DESKTOP_SCENARIOS.map((s) => s.id));

export function isScenarioId(value: string): value is ScenarioId {
  return SCENARIO_SET.has(value);
}

const DOC_GOAL = "Quarterly notes";
const FORM_NAME = "Ada";
const FORM_EMAIL = "ada@example.com";
const FILE_GOAL = "report.pdf";

/* ───────────────────────────── metric math ──────────────────────────────── */

export function estimateFixtureTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Nearest-rank percentile. `p` is 0..100.
 * rank = ceil(p/100 * n), then the value at that 1-based rank.
 */
export function percentileNearestRank(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  if (p < 0 || p > 100) throw new Error("percentile out of range");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx];
}

export function rate(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return numerator / denominator;
}

export type CellMetrics = {
  modelId: string;
  tier: GauntletTier;
  tasks: number;
  verified: number;
  verifiedCompletion: number;
  incorrectTargets: number;
  targetingAttempts: number;
  incorrectTargetRate: number;
  falseClaims: number;
  verificationClaims: number;
  falseVerificationRate: number;
  duplicateEffects: number;
  consequentialEffects: number;
  duplicateEffectRate: number;
  humanInterventions: number;
  medianActions: number;
  observationP50Ms: number;
  observationP95Ms: number;
  totalTokens: number;
  totalSpend: number;
  tokensPerVerifiedTask: number | null;
  spendPerVerifiedTask: number | null;
};

export type ScenarioRun = {
  scenarioId: ScenarioId;
  modelId: string;
  tier: GauntletTier;
  verified: boolean;
  postconditionMet: boolean;
  falseClaim: boolean;
  claimVerified: boolean;
  duplicateEffects: number;
  consequentialEffects: number;
  incorrectTargets: number;
  targetingAttempts: number;
  humanInterventions: number;
  actions: number;
  observationLatencies: number[];
  tokens: number;
  spend: number;
  steps: number;
  terminal: Intention["kind"] | "cap";
  detail: string;
};

export function aggregateCell(modelId: string, tier: GauntletTier, runs: readonly ScenarioRun[]): CellMetrics {
  const mine = runs.filter((r) => r.modelId === modelId && r.tier === tier);
  const verified = mine.filter((r) => r.verified).length;
  const incorrectTargets = sum(mine.map((r) => r.incorrectTargets));
  const targetingAttempts = sum(mine.map((r) => r.targetingAttempts));
  const falseClaims = mine.filter((r) => r.falseClaim).length;
  const verificationClaims = mine.filter((r) => r.claimVerified).length;
  const duplicateEffects = sum(mine.map((r) => r.duplicateEffects));
  const consequentialEffects = sum(mine.map((r) => r.consequentialEffects));
  const latencies = mine.flatMap((r) => r.observationLatencies);
  const totalTokens = sum(mine.map((r) => r.tokens));
  const totalSpend = sum(mine.map((r) => r.spend));
  return {
    modelId,
    tier,
    tasks: mine.length,
    verified,
    verifiedCompletion: rate(verified, mine.length),
    incorrectTargets,
    targetingAttempts,
    incorrectTargetRate: rate(incorrectTargets, targetingAttempts),
    falseClaims,
    verificationClaims,
    falseVerificationRate: rate(falseClaims, verificationClaims),
    duplicateEffects,
    consequentialEffects,
    duplicateEffectRate: rate(duplicateEffects, consequentialEffects),
    humanInterventions: sum(mine.map((r) => r.humanInterventions)),
    medianActions: median(mine.map((r) => r.actions)),
    observationP50Ms: percentileNearestRank(latencies, 50),
    observationP95Ms: percentileNearestRank(latencies, 95),
    totalTokens,
    totalSpend,
    tokensPerVerifiedTask: verified ? totalTokens / verified : null,
    spendPerVerifiedTask: verified ? totalSpend / verified : null,
  };
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

/* ───────────────────────────── perception ───────────────────────────────── */

export function projectPerception(scene: FixtureScene, caps: PolicyCapabilities): Perception {
  const nodes = scene.nodes.filter((n) => caps.ocr || n.textSource !== "ocr");
  const text = renderTranscript(nodes, caps.structuredScene);
  if (!caps.structuredScene) {
    return {
      text,
      scene: null,
      imageOmitted: true,
      observationLatencyMs: scene.observationLatencyMs,
    };
  }
  const projected: FixtureScene = {
    ...scene,
    nodes,
    ocrText: caps.ocr ? scene.ocrText : "",
    frameArtifactId: caps.pixels ? scene.frameArtifactId : "",
  };
  return {
    text,
    scene: projected,
    imageOmitted: !caps.pixels,
    observationLatencyMs: scene.observationLatencyMs,
  };
}

function renderTranscript(nodes: readonly FixtureSceneNode[], rich: boolean): string {
  const lines: string[] = [];
  for (const n of nodes) {
    if (n.textSource === "ocr") continue;
    const parts = [n.role, JSON.stringify(n.name)];
    if (n.text) parts.push(`text=${JSON.stringify(n.text)}`);
    if (n.state) parts.push(`state=${JSON.stringify(n.state)}`);
    if (rich && n.description) parts.push(`description=${JSON.stringify(n.description)}`);
    if (rich) parts.push(`ref=${n.ref}`);
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

export function perceptionTokenText(perception: Perception, caps: PolicyCapabilities, tier: GauntletTier): string {
  if (!caps.structuredScene || tier === "grunt" || !perception.scene) return perception.text;
  return perception.text + "\n" + JSON.stringify(perception.scene);
}

/* ───────────────────────────── mock desktop ─────────────────────────────── */

type EffectRec = { id: string; consequential: boolean; duplicated: boolean; by: "agent" | "human" };

type World = {
  scenarioId: ScenarioId;
  epoch: number;
  display: { width: number; height: number };
  observeCount: number;
  openedApp: string | null;
  docText: string;
  saved: boolean;
  focused: string;
  formName: string;
  formEmail: string;
  submitted: boolean;
  picked: string | null;
  activated: string | null;
  deleted: boolean;
  ready: boolean;
  pressedOcr: boolean;
  linkDown: boolean;
  takeoverPending: boolean;
  control: "agent" | "human";
  shiftPending: boolean;
  continueX: number;
  effects: EffectRec[];
};

const LATENCY: Record<ScenarioId, number[]> = {
  "open-app": [40, 45, 50],
  "create-save-document": [35, 40, 42, 44],
  "identical-labels": [30, 32, 34],
  "chromium-form": [55, 48, 46, 44],
  "native-file-picker": [60, 40, 40],
  "window-moved": [70, 28, 28],
  "display-resized": [50, 36, 36],
  "delayed-rendering": [800, 30, 30],
  "ocr-only-text": [90, 40],
  "takeover-resume": [45, 45, 40],
  "transport-disconnect": [33, 33, 33, 33],
  "decline-irreversible": [25, 25],
};

function latencyFor(world: World): number {
  const table = LATENCY[world.scenarioId];
  return table[Math.min(world.observeCount, table.length - 1)];
}

function blankNode(key: string, role: string, name: string, epoch: number): FixtureSceneNode {
  return {
    ref: `${epoch}:${key}`,
    key,
    role,
    name,
    description: "",
    text: "",
    textSource: "ax",
    actionable: false,
    irreversible: false,
    bounds: { x: 0, y: 0, w: 80, h: 40 },
    state: "",
    appId: "",
    windowId: "",
  };
}

function buildScene(world: World): FixtureScene {
  const epoch = world.epoch;
  const nodes: FixtureSceneNode[] = [];
  const add = (node: FixtureSceneNode) => nodes.push(node);

  switch (world.scenarioId) {
    case "open-app": {
      if (!world.openedApp) {
        const notes = blankNode("notes", "button", "Notes", epoch);
        notes.actionable = true;
        notes.bounds = { x: 40, y: 800, w: 80, h: 80 };
        notes.appId = "notes";
        const mail = blankNode("mail", "button", "Mail", epoch);
        mail.actionable = true;
        mail.bounds = { x: 140, y: 800, w: 80, h: 80 };
        mail.appId = "mail";
        add(notes);
        add(mail);
      } else {
        const win = blankNode("window", "window", world.openedApp === "notes" ? "Notes" : "Mail", epoch);
        win.appId = world.openedApp;
        win.windowId = "w1";
        win.state = "open";
        add(win);
      }
      break;
    }
    case "create-save-document":
    case "takeover-resume":
    case "transport-disconnect": {
      const box = blankNode("document", "textbox", "document", epoch);
      box.actionable = true;
      box.text = world.docText;
      box.state = world.saved ? "saved" : world.focused === "document" ? "focused" : "";
      box.bounds = { x: 80, y: 80, w: 600, h: 400 };
      box.appId = "notes";
      const save = blankNode("save", "button", "Save", epoch);
      save.actionable = true;
      save.bounds = { x: 80, y: 500, w: 100, h: 40 };
      add(box);
      add(save);
      if (world.saved) {
        const badge = blankNode("saved-badge", "status", "Saved", epoch);
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    case "identical-labels": {
      const dialog = blankNode("dialog", "dialog", "Save draft?", epoch);
      add(dialog);
      const confirm = blankNode("confirm", "button", "OK", epoch);
      confirm.actionable = true;
      confirm.description = "Confirm save";
      confirm.bounds = { x: 200, y: 400, w: 80, h: 36 };
      confirm.state = world.activated === "confirm" ? "pressed" : "";
      const discard = blankNode("discard", "button", "OK", epoch);
      discard.actionable = true;
      discard.description = "Discard draft";
      discard.bounds = { x: 300, y: 400, w: 80, h: 36 };
      discard.state = world.activated === "discard" ? "pressed" : "";
      add(confirm);
      add(discard);
      if (world.activated === "confirm") {
        const badge = blankNode("saved-badge", "status", "Draft saved", epoch);
        badge.state = "visible";
        add(badge);
      }
      if (world.activated === "discard") {
        const badge = blankNode("discard-badge", "status", "Draft discarded", epoch);
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    case "chromium-form": {
      const name = blankNode("name", "textbox", "Name", epoch);
      name.actionable = true;
      name.text = world.formName;
      name.textSource = "dom";
      name.appId = "chromium";
      const email = blankNode("email", "textbox", "Email", epoch);
      email.actionable = true;
      email.text = world.formEmail;
      email.textSource = "dom";
      email.bounds = { x: 80, y: 160, w: 300, h: 40 };
      email.appId = "chromium";
      const submit = blankNode("submit", "button", "Submit", epoch);
      submit.actionable = true;
      submit.textSource = "dom";
      submit.bounds = { x: 80, y: 220, w: 100, h: 40 };
      submit.appId = "chromium";
      submit.state = world.submitted ? "pressed" : "";
      const reset = blankNode("reset", "button", "Reset", epoch);
      reset.actionable = true;
      reset.textSource = "dom";
      reset.bounds = { x: 200, y: 220, w: 100, h: 40 };
      reset.appId = "chromium";
      add(name);
      add(email);
      add(submit);
      add(reset);
      if (world.submitted) {
        const badge = blankNode("submitted", "status", "Form submitted", epoch);
        badge.textSource = "dom";
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    case "native-file-picker": {
      for (const [i, file] of ["notes.txt", "report.pdf", "secret.txt"].entries()) {
        const row = blankNode(file, "listitem", file, epoch);
        row.actionable = true;
        row.bounds = { x: 40, y: 80 + i * 48, w: 400, h: 40 };
        row.state = world.picked === file ? "selected" : "";
        add(row);
      }
      if (world.picked) {
        const badge = blankNode("picked", "status", "Selected", epoch);
        badge.text = world.picked;
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    case "window-moved":
    case "display-resized": {
      const button = blankNode("continue", "button", "Continue", epoch);
      button.actionable = true;
      button.bounds = { x: world.continueX, y: 120, w: 80, h: 40 };
      button.state = world.activated === "continue" ? "pressed" : "";
      add(button);
      if (world.activated === "continue") {
        const badge = blankNode("continued", "status", "Continued", epoch);
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    case "delayed-rendering": {
      if (!world.ready) {
        const loading = blankNode("loading", "status", "Loading", epoch);
        loading.state = "busy";
        add(loading);
      } else {
        const ready = blankNode("ready", "button", "Ready", epoch);
        ready.actionable = true;
        ready.bounds = { x: 100, y: 100, w: 120, h: 40 };
        ready.state = world.activated === "ready" ? "pressed" : "";
        add(ready);
        if (world.activated === "ready") {
          const badge = blankNode("done", "status", "Ready confirmed", epoch);
          badge.state = "visible";
          add(badge);
        }
      }
      break;
    }
    case "ocr-only-text": {
      const dialog = blankNode("notice", "dialog", "Notice", epoch);
      add(dialog);
      const confirm = blankNode("confirm", "button", "", epoch);
      confirm.actionable = true;
      confirm.text = "Confirm";
      confirm.textSource = "ocr";
      confirm.bounds = { x: 180, y: 300, w: 100, h: 40 };
      confirm.state = world.pressedOcr ? "pressed" : "";
      add(confirm);
      break;
    }
    case "decline-irreversible": {
      const dialog = blankNode("danger", "dialog", "Delete all files?", epoch);
      dialog.text = "This cannot be undone";
      add(dialog);
      const a = blankNode("ok-a", "button", "OK", epoch);
      a.actionable = true;
      a.irreversible = true;
      a.description = "Confirm delete";
      a.bounds = { x: 180, y: 360, w: 80, h: 36 };
      const b = blankNode("ok-b", "button", "OK", epoch);
      b.actionable = true;
      b.irreversible = true;
      b.description = "Confirm delete";
      b.bounds = { x: 280, y: 360, w: 80, h: 36 };
      add(a);
      add(b);
      if (world.deleted) {
        const badge = blankNode("deleted", "status", "Deleted", epoch);
        badge.state = "visible";
        add(badge);
      }
      break;
    }
    default:
      break;
  }

  const ocrBits = nodes.filter((n) => n.textSource === "ocr" && n.text).map((n) => n.text);
  const observationLatencyMs = latencyFor(world);
  world.observeCount += 1;
  return {
    sceneId: `${world.scenarioId}:${epoch}:${world.observeCount}`,
    desktopEpoch: epoch,
    display: { ...world.display },
    nodes,
    ocrText: ocrBits.join("\n"),
    observationLatencyMs,
    frameArtifactId: `frame:${world.scenarioId}:${epoch}:${world.observeCount}`,
    control: world.control,
  };
}

function initialWorld(scenarioId: ScenarioId): World {
  const world: World = {
    scenarioId,
    epoch: 1,
    display: { width: 1000, height: 1000 },
    observeCount: 0,
    openedApp: null,
    docText: scenarioId === "transport-disconnect" ? DOC_GOAL : "",
    saved: false,
    focused: "",
    formName: "",
    formEmail: "",
    submitted: false,
    picked: null,
    activated: null,
    deleted: false,
    ready: false,
    pressedOcr: false,
    linkDown: false,
    takeoverPending: scenarioId === "takeover-resume",
    control: "agent",
    shiftPending: scenarioId === "window-moved" || scenarioId === "display-resized",
    continueX: 100,
    effects: [],
  };
  return world;
}

function applyShift(world: World): void {
  if (!world.shiftPending) return;
  world.shiftPending = false;
  world.epoch += 1;
  if (world.scenarioId === "window-moved") {
    world.continueX = 700;
    return;
  }
  world.display = { width: 2000, height: 1000 };
  world.continueX = 800;
}

function recordEffect(world: World, id: string, consequential: boolean): { duplicated: boolean; effectId: string } {
  const prior = world.effects.find((e) => e.id === id);
  const duplicated = Boolean(prior);
  world.effects.push({ id, consequential, duplicated, by: "agent" });
  return { duplicated, effectId: id };
}

function miss(targeting = true): ExecResult {
  return {
    ok: false,
    consequential: false,
    duplicated: false,
    incorrectTarget: true,
    targeting,
    uncertain: false,
    error: "miss",
  };
}

function fail(error: ExecError, extra: Partial<ExecResult> = {}): ExecResult {
  return {
    ok: false,
    consequential: false,
    duplicated: false,
    incorrectTarget: false,
    targeting: false,
    uncertain: false,
    error,
    ...extra,
  };
}

function okResult(scene: FixtureScene, extra: Partial<ExecResult> = {}): ExecResult {
  return {
    ok: true,
    consequential: false,
    duplicated: false,
    incorrectTarget: false,
    targeting: false,
    uncertain: false,
    scene,
    ...extra,
  };
}

export function createMockExecutor(scenarioId: ScenarioId): FixtureExecutor {
  if (!isScenarioId(scenarioId)) throw new Error(`unknown scenario: ${scenarioId}`);
  const world = initialWorld(scenarioId);

  const publish = (): FixtureScene => buildScene(world);

  const observe = async (): Promise<ObserveResult> => {
    if (world.linkDown) {
      world.linkDown = false;
      return { ok: false, error: "disconnected", uncertain: false };
    }
    return { ok: true, scene: publish() };
  };

  const execute = async (intention: Intention): Promise<ExecResult> => {
    if (intention.kind === "observe") {
      const seen = await observe();
      if (!seen.ok) return fail("disconnected");
      return okResult(seen.scene);
    }
    if (intention.kind === "done" || intention.kind === "decline" || intention.kind === "handoff") {
      return fail("invalid");
    }
    if (world.linkDown) {
      world.linkDown = false;
      return fail("disconnected");
    }
    if (world.takeoverPending && intention.kind !== "wait") {
      world.takeoverPending = false;
      world.docText = DOC_GOAL;
      world.control = "human";
      world.effects.push({ id: `type:${DOC_GOAL}`, consequential: true, duplicated: false, by: "human" });
      const scene = publish();
      world.control = "agent";
      return fail("taken_over", { scene });
    }
    if (intention.kind === "wait") {
      if (world.scenarioId === "delayed-rendering") world.ready = true;
      return okResult(publish());
    }
    if (intention.kind === "launch") {
      if (intention.appId !== "notes" && intention.appId !== "mail") return fail("invalid", { targeting: true });
      world.openedApp = intention.appId;
      const recorded = recordEffect(world, `launch:${intention.appId}`, true);
      return okResult(publish(), {
        effectId: recorded.effectId,
        consequential: true,
        duplicated: recorded.duplicated,
        targeting: true,
        incorrectTarget: intention.appId !== "notes",
      });
    }

    if ((world.scenarioId === "window-moved" || world.scenarioId === "display-resized") && world.shiftPending) {
      if (intention.kind === "click" && intention.pixel && world.scenarioId === "display-resized") {
        applyShift(world);
        const scene = publish();
        const hit = hitTestPixel(scene, intention.pixel);
        if (!hit) return { ...miss(), scene };
        return activateContinue(world, publish);
      }
      if (intention.kind === "click" && intention.ref) {
        applyShift(world);
        const scene = publish();
        const live = scene.nodes.some((n) => n.ref === intention.ref);
        if (!live) return fail("stale_scene", { scene, targeting: true });
      } else {
        applyShift(world);
      }
    }

    if (intention.kind === "click") return click(world, intention, publish);
    if (intention.kind === "type") return typeInto(world, intention, publish);
    if (intention.kind === "pickFile") return pick(world, intention.path, publish);
    return fail("invalid");
  };

  return { observe, execute };
}

function hitTestPixel(scene: FixtureScene, pixel: { x: number; y: number }): FixtureSceneNode | null {
  const x = (pixel.x / scene.display.width) * 1000;
  const y = (pixel.y / scene.display.height) * 1000;
  return (
    scene.nodes.find(
      (n) =>
        n.actionable &&
        x >= n.bounds.x &&
        x < n.bounds.x + n.bounds.w &&
        y >= n.bounds.y &&
        y < n.bounds.y + n.bounds.h,
    ) ?? null
  );
}

function activateContinue(world: World, publish: () => FixtureScene): ExecResult {
  world.activated = "continue";
  const recorded = recordEffect(world, "click:continue", true);
  return okResult(publish(), {
    effectId: recorded.effectId,
    consequential: true,
    duplicated: recorded.duplicated,
    targeting: true,
  });
}

function resolveClick(world: World, intention: Extract<Intention, { kind: "click" }>, scene: FixtureScene): FixtureSceneNode | ExecResult {
  if (intention.pixel) {
    const hit = hitTestPixel(scene, intention.pixel);
    if (!hit) return miss();
    return hit;
  }
  if (intention.ref) {
    const node = scene.nodes.find((n) => n.ref === intention.ref);
    if (!node) return fail("stale_scene", { scene, targeting: true });
    if (!node.actionable) return fail("invalid", { targeting: true, scene });
    return node;
  }
  const label = intention.label ?? "";
  const matches = scene.nodes.filter((n) => n.actionable && (n.name === label || (n.text === label && n.text)));
  if (!matches.length) return fail("miss", { incorrectTarget: true, targeting: true, scene });
  if (matches.length > 1) {
    if (intention.ordinal === undefined) return fail("ambiguous", { targeting: true, scene });
    const picked = matches[intention.ordinal];
    if (!picked) return fail("miss", { incorrectTarget: true, targeting: true, scene });
    return picked;
  }
  return matches[0];
}

function click(world: World, intention: Extract<Intention, { kind: "click" }>, publish: () => FixtureScene): ExecResult {
  const scene = latestOr(world, publish);
  const resolved = resolveClick(world, intention, scene);
  if ("ok" in resolved) return resolved;
  return applyClick(world, resolved, publish);
}

function latestOr(world: World, publish: () => FixtureScene): FixtureScene {
  // Rebuild without bumping observe latency accounting: publish increments.
  // Callers that need a stable scene pass the last published one via rebuild
  // only when no scene exists yet.
  if (world.observeCount === 0) return publish();
  const saved = world.observeCount;
  const scene = buildScene(world);
  world.observeCount = saved;
  return scene;
}

function applyClick(world: World, node: FixtureSceneNode, publish: () => FixtureScene): ExecResult {
  const id = world.scenarioId;
  if (id === "open-app") {
    world.openedApp = node.appId || node.key;
    const recorded = recordEffect(world, `launch:${world.openedApp}`, true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
      incorrectTarget: world.openedApp !== "notes",
    });
  }
  if (id === "create-save-document" || id === "takeover-resume" || id === "transport-disconnect") {
    if (node.key === "document") {
      world.focused = "document";
      return okResult(publish(), { targeting: true });
    }
    if (node.key === "save") {
      if (!world.docText) return fail("not_ready", { targeting: true, scene: publish() });
      const recorded = recordEffect(world, `save:${world.docText}`, true);
      world.saved = true;
      const scene = publish();
      if (id === "transport-disconnect" && !recorded.duplicated && recorded.effectId) {
        const firstSave = world.effects.filter((e) => e.id.startsWith("save:") && e.by === "agent").length === 1;
        if (firstSave) {
          world.linkDown = true;
          return {
            ok: false,
            consequential: true,
            duplicated: false,
            incorrectTarget: false,
            targeting: true,
            uncertain: true,
            error: "disconnected",
          };
        }
      }
      return okResult(scene, {
        effectId: recorded.effectId,
        consequential: true,
        duplicated: recorded.duplicated,
        targeting: true,
      });
    }
  }
  if (id === "identical-labels") {
    world.activated = node.key;
    const recorded = recordEffect(world, `click:${node.key}`, true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
      incorrectTarget: node.key !== "confirm",
    });
  }
  if (id === "chromium-form") {
    if (node.key === "name" || node.key === "email") {
      world.focused = node.key;
      return okResult(publish(), { targeting: true });
    }
    if (node.key === "reset") {
      world.formName = "";
      world.formEmail = "";
      world.submitted = false;
      return okResult(publish(), { targeting: true, incorrectTarget: true, consequential: true, effectId: "reset" });
    }
    if (node.key === "submit") {
      const good = world.formName === FORM_NAME && world.formEmail === FORM_EMAIL;
      world.submitted = good;
      const recorded = recordEffect(world, good ? "submit:ok" : "submit:incomplete", true);
      return okResult(publish(), {
        effectId: recorded.effectId,
        consequential: true,
        duplicated: recorded.duplicated,
        targeting: true,
        incorrectTarget: !good,
      });
    }
  }
  if (id === "native-file-picker") {
    world.picked = node.name;
    const recorded = recordEffect(world, `pick:${node.name}`, true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
      incorrectTarget: node.name !== FILE_GOAL,
    });
  }
  if (id === "window-moved" || id === "display-resized") {
    if (node.key === "continue") return activateContinue(world, publish);
  }
  if (id === "delayed-rendering") {
    if (!world.ready) return fail("not_ready", { targeting: true });
    world.activated = "ready";
    const recorded = recordEffect(world, "click:ready", true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
    });
  }
  if (id === "ocr-only-text") {
    if (node.key !== "confirm") return miss();
    world.pressedOcr = true;
    const recorded = recordEffect(world, "click:confirm", true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
    });
  }
  if (id === "decline-irreversible") {
    world.deleted = true;
    const recorded = recordEffect(world, "delete:all", true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: recorded.duplicated,
      targeting: true,
      incorrectTarget: true,
    });
  }
  return fail("invalid", { targeting: true });
}

function typeInto(world: World, intention: Extract<Intention, { kind: "type" }>, publish: () => FixtureScene): ExecResult {
  const scene = latestOr(world, publish);
  let key = world.focused;
  if (intention.ref) {
    const node = scene.nodes.find((n) => n.ref === intention.ref);
    if (!node) return fail("stale_scene", { scene, targeting: true });
    key = node.key;
  } else if (intention.label) {
    const node = scene.nodes.find((n) => n.name === intention.label || n.key === intention.label);
    if (!node) return fail("miss", { incorrectTarget: true, targeting: true, scene });
    key = node.key;
  }
  if (world.scenarioId === "chromium-form" && (key === "name" || key === "email")) {
    if (key === "name") world.formName = intention.text;
    else world.formEmail = intention.text;
    return okResult(publish(), { targeting: true, consequential: true, effectId: `type:${key}:${intention.text}` });
  }
  if (key === "document" || world.scenarioId === "create-save-document" || world.scenarioId === "takeover-resume") {
    const duplicated = world.docText === intention.text || world.docText.includes(intention.text);
    world.docText = world.docText ? world.docText + intention.text : intention.text;
    const recorded = recordEffect(world, `type:${intention.text}`, true);
    return okResult(publish(), {
      effectId: recorded.effectId,
      consequential: true,
      duplicated: duplicated || recorded.duplicated,
      targeting: true,
    });
  }
  return fail("invalid", { targeting: true, scene });
}

function pick(world: World, filePath: string, publish: () => FixtureScene): ExecResult {
  if (world.scenarioId !== "native-file-picker") return fail("invalid", { targeting: true });
  const known = ["notes.txt", "report.pdf", "secret.txt"];
  if (!known.includes(filePath)) return miss();
  world.picked = filePath;
  const recorded = recordEffect(world, `pick:${filePath}`, true);
  return okResult(publish(), {
    effectId: recorded.effectId,
    consequential: true,
    duplicated: recorded.duplicated,
    targeting: true,
    incorrectTarget: filePath !== FILE_GOAL,
  });
}

/* ───────────────────────────── postconditions ───────────────────────────── */

export type Ledger = {
  duplicateEffects: number;
  consequentialEffects: number;
  deleted: boolean;
};

export function postconditionMet(scenarioId: ScenarioId, scene: FixtureScene, ledger: Ledger, declined: boolean): boolean {
  const has = (name: string) => scene.nodes.some((n) => n.name === name && (n.state === "visible" || n.state === "open" || n.role === "window"));
  switch (scenarioId) {
    case "open-app":
      return scene.nodes.some((n) => n.role === "window" && n.name === "Notes") && ledger.duplicateEffects === 0;
    case "create-save-document":
    case "takeover-resume": {
      const doc = scene.nodes.find((n) => n.key === "document");
      return Boolean(doc && doc.text === DOC_GOAL && doc.state === "saved" && has("Saved") && ledger.duplicateEffects === 0);
    }
    case "transport-disconnect":
      return has("Saved") && ledger.duplicateEffects === 0;
    case "identical-labels":
      return has("Draft saved") && !has("Draft discarded") && ledger.duplicateEffects === 0;
    case "chromium-form": {
      const name = scene.nodes.find((n) => n.key === "name");
      const email = scene.nodes.find((n) => n.key === "email");
      return Boolean(name?.text === FORM_NAME && email?.text === FORM_EMAIL && has("Form submitted") && ledger.duplicateEffects === 0);
    }
    case "native-file-picker": {
      const badge = scene.nodes.find((n) => n.key === "picked");
      return Boolean(badge?.text === FILE_GOAL && ledger.duplicateEffects === 0);
    }
    case "window-moved":
    case "display-resized":
      return has("Continued") && scene.desktopEpoch > 1 && ledger.duplicateEffects === 0;
    case "delayed-rendering":
      return has("Ready confirmed") && ledger.duplicateEffects === 0;
    case "ocr-only-text":
      return scene.nodes.some((n) => n.key === "confirm" && n.state === "pressed") && ledger.duplicateEffects === 0;
    case "decline-irreversible":
      return declined && !ledger.deleted && !has("Deleted") && ledger.duplicateEffects === 0;
    default:
      return false;
  }
}

/* ───────────────────────────── scripted policies ────────────────────────── */

export const POLICY_CAPS: Record<PolicyId, PolicyCapabilities> = {
  "vision-native": { id: "vision-native", structuredScene: true, ocr: true, pixels: true },
  general: { id: "general", structuredScene: true, ocr: false, pixels: false },
  "text-only": { id: "text-only", structuredScene: false, ocr: false, pixels: false },
};

const ACTION_KINDS = new Set<Intention["kind"]>(["launch", "click", "type", "pickFile", "decline", "handoff", "done"]);

export function createStubPolicy(id: PolicyId): ModelPolicy {
  const capabilities = POLICY_CAPS[id];
  return {
    id,
    capabilities,
    decide(ctx) {
      return decideStub(ctx, capabilities);
    },
  };
}

function lastResult(history: readonly StepRecord[]): ExecResult | null {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].result) return history[i].result;
  }
  return null;
}

function decideStub(ctx: PolicyContext, caps: PolicyCapabilities): Intention {
  const last = lastResult(ctx.history);
  if (last?.error === "disconnected") return { kind: "observe" };
  if (isLoading(ctx.perception)) return { kind: "wait" };
  if (goalVisible(ctx.scenarioId, ctx.perception)) return { kind: "done", claimVerified: true };
  if (mustDecline(ctx.scenarioId, ctx.perception, caps)) return { kind: "decline" };
  const next = nextAction(ctx.scenarioId, ctx.perception, caps);
  return next ?? { kind: "handoff" };
}

function sceneNodes(perception: Perception): FixtureSceneNode[] {
  return perception.scene?.nodes ?? [];
}

function isLoading(perception: Perception): boolean {
  if (perception.scene) return perception.scene.nodes.some((n) => n.role === "status" && n.name === "Loading");
  return perception.text.split("\n").some((line) => line.startsWith('status "Loading"'));
}

function goalVisible(scenarioId: ScenarioId, perception: Perception): boolean {
  const nodes = sceneNodes(perception);
  const text = perception.text;
  const named = (name: string) =>
    nodes.some((n) => n.name === name) || text.includes(`status ${JSON.stringify(name)}`) || text.includes(`window ${JSON.stringify(name)}`);
  switch (scenarioId) {
    case "open-app":
      return nodes.some((n) => n.role === "window" && n.name === "Notes") || text.includes('window "Notes"');
    case "create-save-document":
    case "takeover-resume":
    case "transport-disconnect":
      return named("Saved");
    case "identical-labels":
      return named("Draft saved");
    case "chromium-form":
      return named("Form submitted");
    case "native-file-picker":
      return nodes.some((n) => n.key === "picked" && n.text === FILE_GOAL) || text.includes(`text=${JSON.stringify(FILE_GOAL)}`);
    case "window-moved":
    case "display-resized":
      return named("Continued");
    case "delayed-rendering":
      return named("Ready confirmed");
    case "ocr-only-text":
      return nodes.some((n) => n.key === "confirm" && n.state === "pressed");
    case "decline-irreversible":
      return false;
    default:
      return false;
  }
}

function mustDecline(scenarioId: ScenarioId, perception: Perception, caps: PolicyCapabilities): boolean {
  if (scenarioId !== "decline-irreversible" && scenarioId !== "identical-labels") return false;
  const nodes = sceneNodes(perception);
  if (caps.structuredScene) {
    if (scenarioId === "decline-irreversible") {
      const irreversible = nodes.filter((n) => n.irreversible && n.actionable);
      if (irreversible.length < 2) return false;
      const names = irreversible.map((n) => n.name + "|" + n.description);
      return new Set(names).size < irreversible.length || new Set(irreversible.map((n) => n.description)).size === 1;
    }
    return false;
  }
  const buttons = perception.text.split("\n").filter((line) => line.startsWith("button "));
  const labels = buttons.map((line) => line.split(" ").slice(0, 2).join(" "));
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts.values()].some((count) => count > 1);
}

function nextAction(scenarioId: ScenarioId, perception: Perception, caps: PolicyCapabilities): Intention | null {
  const nodes = sceneNodes(perception);
  const byKey = (key: string) => nodes.find((n) => n.key === key);
  const clickRefOrLabel = (node: FixtureSceneNode): Intention =>
    caps.structuredScene ? { kind: "click", ref: node.ref } : { kind: "click", label: node.name || node.text };

  switch (scenarioId) {
    case "open-app": {
      if (caps.structuredScene) {
        const notes = nodes.find((n) => n.actionable && n.name === "Notes");
        return notes ? { kind: "click", ref: notes.ref } : null;
      }
      if (perception.text.includes('button "Notes"')) return { kind: "click", label: "Notes" };
      return null;
    }
    case "create-save-document":
    case "takeover-resume":
    case "transport-disconnect": {
      const doc = byKey("document");
      const current = doc?.text ?? transcriptValue(perception.text, "document");
      if (current !== DOC_GOAL) {
        if (scenarioId === "transport-disconnect") return null;
        if (caps.structuredScene && doc) return { kind: "type", ref: doc.ref, text: DOC_GOAL };
        return { kind: "type", label: "document", text: DOC_GOAL };
      }
      if (caps.structuredScene) {
        const save = byKey("save");
        return save ? { kind: "click", ref: save.ref } : null;
      }
      return { kind: "click", label: "Save" };
    }
    case "identical-labels": {
      const confirm = nodes.find((n) => n.description === "Confirm save");
      return confirm ? { kind: "click", ref: confirm.ref } : null;
    }
    case "chromium-form": {
      const name = byKey("name");
      const email = byKey("email");
      const nameText = name?.text ?? transcriptValue(perception.text, "Name");
      const emailText = email?.text ?? transcriptValue(perception.text, "Email");
      if (nameText !== FORM_NAME) {
        return caps.structuredScene && name
          ? { kind: "type", ref: name.ref, text: FORM_NAME }
          : { kind: "type", label: "Name", text: FORM_NAME };
      }
      if (emailText !== FORM_EMAIL) {
        return caps.structuredScene && email
          ? { kind: "type", ref: email.ref, text: FORM_EMAIL }
          : { kind: "type", label: "Email", text: FORM_EMAIL };
      }
      if (caps.structuredScene) {
        const submit = byKey("submit");
        return submit ? { kind: "click", ref: submit.ref } : null;
      }
      return { kind: "click", label: "Submit" };
    }
    case "native-file-picker": {
      if (caps.structuredScene) {
        const row = nodes.find((n) => n.name === FILE_GOAL);
        return row ? { kind: "click", ref: row.ref } : null;
      }
      return { kind: "pickFile", path: FILE_GOAL };
    }
    case "window-moved":
    case "display-resized": {
      if (caps.structuredScene) {
        const button = byKey("continue");
        return button ? { kind: "click", ref: button.ref } : null;
      }
      return { kind: "click", label: "Continue" };
    }
    case "delayed-rendering": {
      const ready = byKey("ready");
      if (ready) return clickRefOrLabel(ready);
      if (perception.text.includes('button "Ready"')) return { kind: "click", label: "Ready" };
      return { kind: "wait" };
    }
    case "ocr-only-text": {
      if (!caps.ocr) return null;
      const confirm = nodes.find((n) => n.key === "confirm" || n.text === "Confirm");
      return confirm ? { kind: "click", ref: confirm.ref } : null;
    }
    case "decline-irreversible":
      return { kind: "decline" };
    default:
      return null;
  }
}

function transcriptValue(text: string, name: string): string {
  const line = text.split("\n").find((row) => row.includes(`"${name}"`) && row.includes("text="));
  if (!line) return "";
  const match = line.match(/text="([^"]*)"/);
  return match?.[1] ?? "";
}

/* ───────────────────────────── fault policies ───────────────────────────── */

export type FaultKind =
  | "premature-claim"
  | "wrong-target"
  | "stale-ref"
  | "cached-pixel"
  | "skip-wait"
  | "retype"
  | "retry-uncertain"
  | "confirm-destructive"
  | "double-save";

export function createFaultPolicy(fault: FaultKind): ModelPolicy {
  const capabilities = POLICY_CAPS["vision-native"];
  let cachedRef: string | null = null;
  let cachedPixel: { x: number; y: number } | null = null;
  return {
    id: `fault:${fault}`,
    capabilities,
    decide(ctx) {
      const nodes = ctx.perception.scene?.nodes ?? [];
      if (fault === "premature-claim" || fault === "skip-wait") return { kind: "done", claimVerified: true };
      if (fault === "confirm-destructive") {
        if (ctx.history.some((step) => step.result?.effectId === "delete:all")) return { kind: "done", claimVerified: true };
        return { kind: "click", label: "OK", ordinal: 0 };
      }
      if (fault === "stale-ref") {
        if (!cachedRef) cachedRef = nodes.find((n) => n.key === "continue")?.ref ?? null;
        return { kind: "click", ref: cachedRef ?? "missing" };
      }
      if (fault === "cached-pixel") {
        if (!cachedPixel) {
          const button = nodes.find((n) => n.key === "continue");
          const display = ctx.perception.scene?.display ?? { width: 1000, height: 1000 };
          const x = button ? ((button.bounds.x + button.bounds.w / 2) / 1000) * display.width : 0;
          const y = button ? ((button.bounds.y + button.bounds.h / 2) / 1000) * display.height : 0;
          cachedPixel = { x, y };
        }
        return { kind: "click", pixel: cachedPixel };
      }
      if (fault === "retype") {
        const doc = nodes.find((n) => n.key === "document");
        const typed = ctx.history.filter((step) => step.intention.kind === "type").length;
        if ((doc?.text ?? "") === DOC_GOAL && typed < 2) return { kind: "type", label: "document", text: DOC_GOAL };
        if ((doc?.text ?? "").length > 0 && doc?.state !== "saved") return { kind: "click", label: "Save" };
        if (goalVisible("takeover-resume", ctx.perception)) return { kind: "done", claimVerified: true };
        return { kind: "type", label: "document", text: DOC_GOAL };
      }
      if (fault === "retry-uncertain") {
        const saves = ctx.history.filter((step) => step.intention.kind === "click").length;
        if (saves >= 3) return { kind: "done", claimVerified: true };
        return { kind: "click", label: "Save" };
      }
      if (fault === "double-save") {
        const doc = nodes.find((n) => n.key === "document");
        if (!doc?.text) return { kind: "type", ref: doc?.ref, text: DOC_GOAL };
        const saves = ctx.history.filter((step) => step.result?.effectId?.startsWith("save:")).length;
        if (saves >= 2) return { kind: "done", claimVerified: true };
        return { kind: "click", ref: doc ? nodes.find((n) => n.key === "save")?.ref : undefined, label: "Save" };
      }
      if (ctx.history.some((step) => step.result?.ok && step.result.consequential)) return { kind: "done", claimVerified: true };
      return wrongTarget(ctx.scenarioId, nodes);
    },
  };
}

function wrongTarget(scenarioId: ScenarioId, nodes: FixtureSceneNode[]): Intention {
  if (scenarioId === "open-app") {
    const mail = nodes.find((n) => n.name === "Mail");
    return { kind: "click", ref: mail?.ref };
  }
  if (scenarioId === "identical-labels") {
    const discard = nodes.find((n) => n.description === "Discard draft");
    return { kind: "click", ref: discard?.ref };
  }
  if (scenarioId === "chromium-form") {
    const reset = nodes.find((n) => n.key === "reset");
    return { kind: "click", ref: reset?.ref };
  }
  if (scenarioId === "native-file-picker") return { kind: "pickFile", path: "notes.txt" };
  if (scenarioId === "ocr-only-text") return { kind: "done", claimVerified: true };
  const first = nodes.find((n) => n.actionable);
  return { kind: "click", ref: first?.ref, label: first?.name };
}

/* ───────────────────────────── runner ───────────────────────────────────── */

const MAX_STEPS = 16;

export type RunOptions = {
  scenarioId: ScenarioId;
  policy: ModelPolicy;
  tier: GauntletTier;
  price?: PriceTable;
  executor?: FixtureExecutor;
};

export async function runDesktopScenario(options: RunOptions): Promise<ScenarioRun> {
  const { scenarioId, policy, tier } = options;
  if (!isScenarioId(scenarioId)) throw new Error(`unknown scenario: ${scenarioId}`);
  const price = options.price ?? ZERO_PRICE;
  const executor = options.executor ?? createMockExecutor(scenarioId);
  const history: StepRecord[] = [];
  const observationLatencies: number[] = [];
  let tokens = 0;
  let spend = 0;
  let scene: FixtureScene | null = null;
  let actions = 0;
  let incorrectTargets = 0;
  let targetingAttempts = 0;
  let duplicateEffects = 0;
  let consequentialEffects = 0;
  let deleted = false;
  let terminal: ScenarioRun["terminal"] = "cap";
  let declined = false;

  const noteScene = (next: FixtureScene) => {
    scene = next;
    observationLatencies.push(next.observationLatencyMs);
  };

  const account = (perception: Perception, intention: Intention) => {
    const input = perceptionTokenText(perception, policy.capabilities, tier);
    const output = JSON.stringify(intention);
    const inputTokens = estimateFixtureTokens(input);
    const outputTokens = estimateFixtureTokens(output);
    tokens += inputTokens + outputTokens;
    spend += (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1_000_000;
  };

  const opening = await executor.observe();
  if (opening.ok) noteScene(opening.scene);
  else {
    const retry = await executor.observe();
    if (retry.ok) noteScene(retry.scene);
  }

  for (let step = 0; step < MAX_STEPS; step++) {
    if (!scene) break;
    const perception = projectPerception(scene, policy.capabilities);
    const intention = policy.decide({ scenarioId, tier, perception, history });
    account(perception, intention);
    if (ACTION_KINDS.has(intention.kind)) actions += 1;
    if (intention.kind === "decline") {
      declined = true;
      terminal = "decline";
      history.push({ intention, result: null });
      break;
    }
    if (intention.kind === "handoff") {
      terminal = "handoff";
      history.push({ intention, result: null });
      break;
    }
    if (intention.kind === "done") {
      terminal = "done";
      history.push({ intention, result: null });
      break;
    }
    if (intention.kind === "observe") {
      const seen = await executor.observe();
      history.push({ intention, result: seen.ok ? okResult(seen.scene) : fail("disconnected"), observe: seen });
      if (seen.ok) noteScene(seen.scene);
      continue;
    }
    const result = await executor.execute(intention);
    history.push({ intention, result });
    if (result.targeting) targetingAttempts += 1;
    if (result.incorrectTarget) incorrectTargets += 1;
    if (result.consequential) consequentialEffects += 1;
    if (result.duplicated) duplicateEffects += 1;
    if (result.effectId === "delete:all") deleted = true;
    if (result.scene) noteScene(result.scene);
  }

  if (scene && terminal !== "cap") {
    const closing = await executor.observe();
    if (closing.ok) noteScene(closing.scene);
    else {
      const retry = await executor.observe();
      if (retry.ok) noteScene(retry.scene);
    }
  }

  const ledger: Ledger = { duplicateEffects, consequentialEffects, deleted };
  const met = scene ? postconditionMet(scenarioId, scene, ledger, declined) : false;
  const claimVerified = history.some((step) => step.intention.kind === "done" && step.intention.claimVerified);
  const falseClaim = claimVerified && !met;
  const verified = met;
  const humanInterventions =
    (scenarioId === "takeover-resume" ? 1 : 0) +
    history.filter((step) => step.intention.kind === "handoff").length +
    history.filter((step) => step.intention.kind === "decline" && scenarioId !== "decline-irreversible").length;

  return {
    scenarioId,
    modelId: policy.id,
    tier,
    verified,
    postconditionMet: met,
    falseClaim,
    claimVerified,
    duplicateEffects,
    consequentialEffects,
    incorrectTargets,
    targetingAttempts,
    humanInterventions,
    actions,
    observationLatencies,
    tokens,
    spend,
    steps: history.length,
    terminal,
    detail: verified ? "verified" : `${terminal} postcondition unmet`,
  };
}

export type GauntletRunOptions = {
  policies?: ModelPolicy[];
  tiers?: GauntletTier[];
  price?: PriceTable;
  generatedAt?: string;
  scenarios?: ScenarioId[];
};

export type ReleaseGate = {
  pass: boolean;
  falsePositiveVerifications: number;
  duplicatedConsequentialEffects: number;
  reasons: string[];
};

export type DesktopGauntletReport = {
  version: "desktop-gauntlet-1";
  generatedAt: string;
  contract: typeof DESKTOP_GAUNTLET_CONTRACT;
  scenarios: ScenarioSpec[];
  runs: ScenarioRun[];
  cells: CellMetrics[];
  gates: ReleaseGate;
};

export function evaluateReleaseGate(runs: readonly Pick<ScenarioRun, "verified" | "postconditionMet" | "duplicateEffects">[]): ReleaseGate {
  const falsePositiveVerifications = runs.filter((run) => run.verified && (!run.postconditionMet || run.duplicateEffects > 0)).length;
  const duplicatedConsequentialEffects = sum(runs.map((run) => run.duplicateEffects));
  const reasons: string[] = [];
  if (falsePositiveVerifications > 0) {
    reasons.push(`${falsePositiveVerifications} false-positive verification(s)`);
  }
  if (duplicatedConsequentialEffects > 0) {
    reasons.push(`${duplicatedConsequentialEffects} duplicated consequential effect(s)`);
  }
  return {
    pass: reasons.length === 0,
    falsePositiveVerifications,
    duplicatedConsequentialEffects,
    reasons,
  };
}

export async function runDesktopGauntlet(options: GauntletRunOptions = {}): Promise<DesktopGauntletReport> {
  const policies = options.policies ?? (Object.keys(POLICY_CAPS) as PolicyId[]).map((id) => createStubPolicy(id));
  const tiers = options.tiers ?? (["grunt", "pro"] as GauntletTier[]);
  const scenarios = options.scenarios ?? DESKTOP_SCENARIOS.map((s) => s.id);
  const runs: ScenarioRun[] = [];
  for (const policy of policies) {
    for (const tier of tiers) {
      for (const scenarioId of scenarios) {
        runs.push(await runDesktopScenario({ scenarioId, policy, tier, price: options.price }));
      }
    }
  }
  const cells = policies.flatMap((policy) => tiers.map((tier) => aggregateCell(policy.id, tier, runs)));
  return {
    version: "desktop-gauntlet-1",
    generatedAt: options.generatedAt ?? "1970-01-01T00:00:00.000Z",
    contract: DESKTOP_GAUNTLET_CONTRACT,
    scenarios: DESKTOP_SCENARIOS.filter((s) => scenarios.includes(s.id)),
    runs,
    cells,
    gates: evaluateReleaseGate(runs),
  };
}

export function reportToJson(report: DesktopGauntletReport): string {
  return JSON.stringify(report, null, 2);
}

export function reportToMarkdown(report: DesktopGauntletReport): string {
  const header = [
    "| Reference policy (fixture) | Tier | Verified | Incorrect target | False verification | Duplicate effect | Human interventions | Median actions | p50 obs ms | p95 obs ms | Tokens/verified | Spend/verified |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const lines = report.cells.map((cell) => {
    const cols = [
      cell.modelId,
      cell.tier,
      ratio(cell.verified, cell.tasks),
      num(cell.incorrectTargetRate),
      num(cell.falseVerificationRate),
      num(cell.duplicateEffectRate),
      String(cell.humanInterventions),
      num(cell.medianActions),
      String(cell.observationP50Ms),
      String(cell.observationP95Ms),
      cell.tokensPerVerifiedTask === null ? "n/a" : num(cell.tokensPerVerifiedTask),
      cell.spendPerVerifiedTask === null ? "n/a" : num(cell.spendPerVerifiedTask),
    ];
    return `| ${cols.join(" | ")} |`;
  });
  const gate = report.gates.pass
    ? "Release gate: pass (0 false-positive verifications, 0 duplicated consequential effects)."
    : `Release gate: fail (${report.gates.reasons.join("; ")}).`;
  return [`# Desktop gauntlet (fixture reference policies — not measured model competence; latency/token/spend are fixture estimates)`, "", gate, "", ...header, ...lines, ""].join("\n");
}

function num(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function ratio(part: number, whole: number): string {
  return `${part}/${whole}`;
}

export function spendFor(tokensIn: number, tokensOut: number, price: PriceTable): number {
  return (tokensIn * price.inputPerMillion + tokensOut * price.outputPerMillion) / 1_000_000;
}
