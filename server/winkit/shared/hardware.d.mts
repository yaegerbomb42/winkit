export interface GpuProfile {
  vendor: string;
  model: string;
  vramGb: number;
  unified: boolean;
}
export interface HardwareProfile {
  platform: string;
  arch: string;
  cpuModel: string;
  cores: number;
  ramGb: number;
  diskFreeGb: number | null;
  gpu: GpuProfile | null;
}
export interface CatalogModel {
  id: string;
  label: string;
  tier: string;
  paramsB: number;
  downloadGb: number;
  runtimeGb: number;
  minRamGb: number;
  note: string;
}
export interface VmSize {
  id: string;
  preset: string;
  label: string;
  cpus: number;
  memGb: number;
  diskGb: number;
  scaled?: boolean;
}
export declare const OLLAMA_DEFAULT_HOST: string;
export declare const MODEL_CATALOG: CatalogModel[];
export declare function catalogModel(id: string): CatalogModel | null;
export declare const VM_SIZES: Record<string, VmSize>;
export declare const VM_SIZE_IDS: string[];
export declare function normalizeHardware(raw?: Partial<HardwareProfile>): HardwareProfile;
export declare function recommendModel(hw: Partial<HardwareProfile>): {
  model: CatalogModel;
  basis: "ram" | "vram";
  reason: string;
  warnings: string[];
  hardware: HardwareProfile;
};
export declare function fitVmSize(
  hw: Partial<HardwareProfile>,
  opts?: { requested?: string; model?: CatalogModel | null; modelOnGpu?: boolean },
): { size: VmSize; reason: string; memBudgetGb: number; cpuBudget: number };
export declare function recommendSetup(
  hw: Partial<HardwareProfile>,
  opts?: { vmSize?: string; modelId?: string | null },
): {
  hardware: HardwareProfile;
  model: CatalogModel;
  modelBasis: string;
  modelReason: string;
  warnings: string[];
  vm: VmSize | null;
  vmReason: string;
};
export declare function parseNvidiaSmi(text: string): GpuProfile | null;
export declare function parseSystemProfilerDisplays(jsonText: string | unknown): GpuProfile | null;
export declare function parseLspciGpu(text: string): GpuProfile | null;
export declare function parseMeminfoGb(text: string): number;
