export type ToolRisk = "read" | "write" | "execute" | "destructive_or_external";
export declare const DESTRUCTIVE_COMMAND: RegExp;
export declare const HIGH_STAKES_ACTION: RegExp;
export declare function classifyToolRisk(name: string, input?: Record<string, unknown>): ToolRisk;
