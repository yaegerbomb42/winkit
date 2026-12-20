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
  verdict: "insufficient-data" | "kill" | "continue";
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
