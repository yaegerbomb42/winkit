export type CapabilitySource = "verified" | "reported" | "registry" | "unknown";
export interface ModelCapabilities {
  vision: boolean;
  nativeComputerUse: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  contextWindow: number | null;
  source: CapabilitySource;
}
export type CapabilityMeta = Partial<Omit<ModelCapabilities, "source">>;
export type PerceptionTier = "vision-native" | "vision-general" | "text-only";
export declare const CAPABILITY_SOURCES: CapabilitySource[];
export declare const VISION_HINTS: RegExp[];
export declare const TEXT_ONLY_HINTS: RegExp[];
export declare function registryVision(model: string): boolean;
export declare function registryContextWindow(model: string): number | null;
export declare function normalizeCapabilityMeta(raw: unknown): CapabilityMeta | null;
export declare function resolveModelCapabilities(input?: { model?: string; verified?: CapabilityMeta | null; reported?: CapabilityMeta | null }): ModelCapabilities;
export declare function perceptionTier(caps: ModelCapabilities | null | undefined): PerceptionTier;
export declare const DESKTOP_DECISION_KINDS: string[];
export type DesktopDecision =
  | { kind: "observe" }
  | { kind: "verified_action"; step: Record<string, unknown> }
  | { kind: "ask_human"; question: string }
  | { kind: "finish"; summary?: string };
export declare function parseDesktopDecision(text: string): { ok: true; decision: DesktopDecision } | { ok: false; error: string };
export declare function decisionToToolCall(decision: DesktopDecision, id?: string): Record<string, unknown> | null;
export declare function runDesktopDecisionAdapter(input: { ask: (prompt: string) => Promise<string>; sceneText?: string; goal?: string }): Promise<{ ok: true; decision: DesktopDecision; corrections: number } | { ok: false; unsupported: true; error: string; corrections: number }>;
