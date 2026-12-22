export type ExperimentVariant = { id: string; label: string; weight: number };
export type Experiment = {
  id: string;
  flag: string;
  status: string;
  hypothesis: string;
  primaryMetric: string;
  variants: ExperimentVariant[];
  killCriteria: { minFirstRunsPerVariant: number; killIfSecondTaskRateBelow: number; winnerMargin: number };
};
export type VariantVerdict = {
  id: string;
  label: string;
  visit: number;
  firstRun: number;
  secondTask: number;
  votes: number;
  secondTaskRate: number | null;
  guardrails: GuardrailResult[];
  verdict: "insufficient-data" | "kill" | "continue" | "guardrail-stop" | "holdout";
};
export type ExperimentResult = {
  id: string;
  flag: string;
  status: string;
  hypothesis: string;
  primaryMetric: string;
  killCriteria: Experiment["killCriteria"];
  variants: VariantVerdict[];
  winner: string | null;
  significance: { significant: boolean; pValue: number | null; alpha: number; maxLooks: number; comparisons: number; leader?: string; runnerUp?: string };
  srm: { status: "pass" | "fail" | "insufficient-data"; chiSquare: number | null; pValue: number | null; basis: string; total: number };
  killSwitch: boolean;
  state: string;
};
export declare const EXPERIMENT_REGISTRY: Experiment[];
export declare function experimentById(id: string): Experiment | null;
export declare function assignVariant(experiment: Experiment, anonId: string): string | null;
export declare function evaluateExperiment(
  experiment: Experiment,
  stats?: Record<string, { visit?: number; first_run?: number; second_task?: number; votes?: number }>,
): ExperimentResult;
export declare function evaluateRegistry(
  variantStatsByExperiment?: Record<string, Record<string, { visit?: number; first_run?: number; second_task?: number; votes?: number }>>,
): ExperimentResult[];

export type GuardrailDef = { id: string; maxRate?: number; minRate?: number; minTotal?: number };
export type GuardrailResult = { id: string | null; status: "pass" | "breach" | "insufficient-data"; rate: number | null; events: number; total: number };
export type Enrollment = { enrolled: boolean; variant: string | null; reason: string };
export declare function assignExperiment(
  experiment: Experiment & { killSwitch?: boolean; holdoutPct?: number; rolloutPct?: number; targeting?: { allow?: Record<string, unknown[]>; deny?: Record<string, unknown[]> } },
  anonId: string,
  context?: Record<string, unknown>,
): Enrollment;
export declare function validateLayers(experiments: Array<Experiment & { layer?: { id: string; start: number; end: number } }>): { valid: boolean; errors: string[] };
export declare function assignLayered(
  experiments: Array<Experiment & { layer?: { id: string; start: number; end: number } }>,
  anonId: string,
  context?: Record<string, unknown>,
): Array<Enrollment & { experimentId: string | null }>;
export declare function chiSquarePValue(chi2: number, df: number): number | null;
export declare function dedupeExposures(events: unknown): {
  exposures: Array<{ experimentId: string; anonId: string; variant: string; at: number }>;
  duplicates: number; contaminated: number; invalid: number;
};
