export interface OllamaCatalogModel {
  id: string;
  label: string;
  paramsB: number;
  downloadGb: number;
  minRamGb: number;
  minVramGb: number;
  contextK: number;
  toolCalling: "good" | "ok" | "weak";
  blurb: string;
}
export interface HardwareSummary {
  ramGb?: number;
  vramGb?: number;
  unifiedMemory?: boolean;
  diskFreeGb?: number;
  cpuCores?: number;
}
export interface ModelRecommendation {
  model: OllamaCatalogModel;
  fits: boolean;
  alternates: OllamaCatalogModel[];
  budgetGb: number;
  onGpu: boolean;
  warnings: string[];
  reason: string;
}
export interface VmPreset {
  id: string;
  label: string;
  cpus: number;
  memGb: number;
  diskGb: number;
}
export declare const OLLAMA_CATALOG: OllamaCatalogModel[];
export declare const VM_PRESETS: VmPreset[];
export declare function catalogModel(id: string): OllamaCatalogModel | null;
export declare function recommendModel(input?: HardwareSummary): ModelRecommendation;
export declare function recommendVmSize(input?: HardwareSummary): {
  preset: VmPreset & { fits: boolean };
  options: Array<VmPreset & { fits: boolean }>;
};
