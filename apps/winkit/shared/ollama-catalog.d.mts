export type OllamaToolCalling = "native" | "partial" | "none";
export interface OllamaCatalogEntry {
  id: string; family: string; paramsB: number; sizeGB: number;
  minRamGB: number; minVramGB: number; contextWindow: number;
  toolCalling: OllamaToolCalling; vision: boolean; note: string;
}
export interface HardwareProfile { ramGB: number; vramGB?: number; unifiedMemory?: boolean }
export type FitLevel = "gpu" | "ram" | "partial" | "too-big";
export interface MeasuredScore { score: number; tasks: number; simulated?: boolean }
export type OllamaRoutingTier = "pro" | "standard" | "grunt" | "compactor";
export type OllamaFailureKind = "oom" | "not-found" | "timeout" | "unreachable" | "server-error" | "tool-failures" | "unknown";

export declare const OLLAMA_CATALOG_VERSION: number;
export declare const DEFAULT_RESERVE_GB: number;
export declare const OLLAMA_CATALOG: OllamaCatalogEntry[];
export declare const MEASURED_MIN_TASKS: number;
export declare function catalogEntry(modelId: string): OllamaCatalogEntry | null;
export declare function sizeClass(entry: OllamaCatalogEntry | null | undefined): string;
export declare function fitLevel(entry: OllamaCatalogEntry, hardware: HardwareProfile, opts?: { reserveGB?: number }): FitLevel;
export declare function recommendOllamaModel(hardware: HardwareProfile, opts?: { reserveGB?: number; requireTools?: boolean; installed?: string[] | null }): {
  primary: OllamaCatalogEntry | null;
  alternatives: (OllamaCatalogEntry & { fit: FitLevel })[];
  fit: FitLevel; warnings: string[]; copy: string;
};
export declare function fallbackLadder(modelId: string, opts?: { hardware?: HardwareProfile | null; reserveGB?: number; installed?: string[] | null }): OllamaCatalogEntry[];
export declare function classifyOllamaFailure(error: unknown): OllamaFailureKind;
export declare function planOllamaFallback(input: {
  current: string; reason?: OllamaFailureKind; tried?: string[];
  hardware?: HardwareProfile | null; installed?: string[] | null; reserveGB?: number;
}): { action: "retry-model" | "give-up"; model: string | null; reason: OllamaFailureKind; needsDownload?: boolean; message: string };
export declare function routingTierForOllamaModel(modelId: string, measured?: MeasuredScore | null): OllamaRoutingTier | null;
export declare function ollamaCapabilityScore(modelId: string, measured?: MeasuredScore | null): number | null;

/* Mirror helper-installer API (union seam — see ollama-catalog.mjs). */
export interface OllamaCatalogModel {
  id: string; label: string; paramsB: number; downloadGb: number;
  minRamGb: number; minVramGb: number; contextK: number;
  toolCalling: "good" | "ok" | "weak"; blurb: string;
}
export interface HardwareSummary {
  ramGb?: number; vramGb?: number; unifiedMemory?: boolean;
  diskFreeGb?: number; cpuCores?: number;
}
export interface ModelRecommendation {
  model: OllamaCatalogModel; fits: boolean; alternates: OllamaCatalogModel[];
  budgetGb: number; onGpu: boolean; warnings: string[]; reason: string;
}
export interface VmPreset { id: string; label: string; cpus: number; memGb: number; diskGb: number }
export declare const HELPER_OLLAMA_CATALOG: OllamaCatalogModel[];
export declare const VM_PRESETS: VmPreset[];
export declare function catalogModel(id: string): OllamaCatalogModel | null;
export declare function recommendModel(input?: HardwareSummary): ModelRecommendation;
export declare function recommendVmSize(input?: HardwareSummary): {
  preset: VmPreset & { fits: boolean };
  options: Array<VmPreset & { fits: boolean }>;
};
