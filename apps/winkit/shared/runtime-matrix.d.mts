export interface RuntimeOs {
  os: "windows" | "macos" | "linux" | "unsupported";
  platform: string;
  arch: string;
  release: string;
  supported: boolean;
  label: string;
}
export interface RuntimeCandidate {
  id: string;
  kind: "container" | "wsl2" | "native";
  runtime: string;
  label: string;
  available: boolean;
  ready: boolean;
  detail: string;
  recovery: string | null;
}
export interface RuntimeError {
  code: string;
  message: string;
  recovery: string;
}
export interface RuntimeMatrixResult {
  os: RuntimeOs["os"];
  platform: string;
  vmRequested: boolean;
  selected: RuntimeCandidate | null;
  candidates: RuntimeCandidate[];
  errors: RuntimeError[];
  warnings: string[];
  ok: boolean;
}
export interface RuntimeCaps {
  cpus: number;
  memGb: number;
  diskGb: number;
  host: { platform: string; cores: number; memGb: number; diskFreeGb: number };
  notes: string[];
}
export interface RuntimePill {
  state: "offline" | "blocked" | "setup" | "ready";
  label: string;
  detail: string;
  recovery: string | null;
}
export declare const RUNTIME_OS: Record<string, string>;
export declare const DEFAULT_EGRESS_ALLOWLIST: readonly string[];
export declare const RUNTIME_SNAPSHOT_FORMAT: string;
export declare const RUNTIME_SNAPSHOT_VERSION: number;
export declare function detectOsHost(input?: { platform?: string; arch?: string; release?: string }): RuntimeOs;
export declare function runtimeMatrix(probe?: Record<string, unknown>): RuntimeMatrixResult;
export declare function clampRuntimeCaps(input?: { requested?: Record<string, number>; host?: Record<string, unknown> }): RuntimeCaps;
export declare function parseEgressAllowlist(raw?: string | string[] | null): string[];
export declare function runtimeEgress(env?: Record<string, string | undefined>): {
  policy: string; allowlist: string[]; enforcedFor: string; workspaceVm: string;
};
export declare function buildRuntimeSnapshot(input?: Record<string, unknown>): Record<string, unknown>;
export declare function validateRuntimeSnapshot(raw: unknown): { ok: boolean; error?: string };
export declare function runtimePill(input?: {
  daemonUp?: boolean; vm?: string; ollamaOnline?: boolean; modelPulled?: boolean;
  runtime?: RuntimeMatrixResult | null; error?: string | null;
}): RuntimePill;
