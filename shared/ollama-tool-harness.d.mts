export interface ToolExpectation {
  tool: string | null;
  args?: Record<string, { equals?: unknown; contains?: string; matches?: string }>;
}
export interface ToolFixtureTask {
  id: string; category: string; prompt: string;
  expect?: ToolExpectation;
  turns?: { expect: ToolExpectation; toolResult?: string }[];
}
export interface HarnessTaskResult {
  id: string; category: string; pass: boolean;
  failure: string | null; detail: string | null; latencyMs: number;
}
export interface HarnessResult {
  harnessVersion: number; model: string; host: string; simulated: boolean;
  ranAt: string; passed: number; total: number; score: number;
  avgLatencyMs: number;
  byCategory: Record<string, { passed: number; total: number }>;
  results: HarnessTaskResult[];
}
export declare const HARNESS_VERSION: number;
export declare const HARNESS_TOOLS: unknown[];
export declare const TOOL_FIXTURE_TASKS: ToolFixtureTask[];
export declare function scoreToolCall(message: unknown, expect: ToolExpectation): { pass: boolean; failure: string | null; detail?: string };
export declare function runToolHarness(opts: {
  host?: string; model: string; fetchImpl?: typeof fetch;
  tasks?: ToolFixtureTask[]; timeoutMs?: number; simulated?: boolean;
  now?: () => number;
}): Promise<HarnessResult>;
export declare function measuredFromHarness(result: HarnessResult): { score: number; tasks: number; simulated: boolean; model: string; ranAt: string };
export declare function formatHarnessReport(results: HarnessResult | HarnessResult[]): string;
export declare function createSimulatedOllamaFetch(profile?: "strong" | "weak"): typeof fetch;
