/**
 * Ambient typing for importing the native daemon ESM module (public/winkit.mjs)
 * from TypeScript. The daemon runs on Node and is imported by the gauntlet
 * harness and tests. We keep it loosely typed here because the daemon is plain
 * JavaScript; the functions we actually consume are named explicitly so a typo
 * fails at runtime, not silently.
 */
declare module "*.mjs" {
  export function isVisionModel(model: string): boolean;
  export function stripImagesForTextModel(req: unknown, model: string): { req: unknown; replaced: number };
  export function fromAnthropicRequest(body: unknown, maxTokensDefault?: number): unknown;
  export function requestHasImages(req: unknown): boolean;
  export function resolveUpstreamModel(requested: string, cand: unknown, tier?: unknown): string;
  export function normalizeUpstreamModelId(model: string, cand: unknown): string;
  export function bareModelId(model: string): string;
  export function isClaudeModelAlias(model: string): boolean;
  export function idleAction(state: unknown, opts?: { pauseMs?: number; stopMs?: number }): string | null;
  export function compactionConfig(env?: unknown): { enabled: boolean; threshold: number; keepRecent: number };
  export function contextWindowForModel(model: string): number | null;
  export function estimateCanonicalTokens(req: unknown): number;
  export function compactCanonicalRequest(
    req: unknown,
    opts: { budget: number; threshold?: number; keepRecent?: number },
  ): { compacted: boolean; before: number; after: number; target: number; elided: { toolResults: number; images: number }; req: unknown };
  export function isContextLengthError(status: number, text: string): boolean;
  export const gatewayAdapters: Record<string, { buildRequest(req: unknown, profile: unknown): { url: string; method: string; headers: Record<string, string>; body: unknown } }>;
  /* App-adapter exports (shared/app-adapters.mjs re-exports + daemon loaders).
     Types live in shared/app-adapters.d.mts; referenced, not duplicated. */
  export const adapterApprovalGate: typeof import("../../shared/app-adapters.mjs").adapterApprovalGate;
  export const adapterAuditEvent: typeof import("../../shared/app-adapters.mjs").adapterAuditEvent;
  export const createAdapterRegistry: typeof import("../../shared/app-adapters.mjs").createAdapterRegistry;
  export const parseAdapterManifest: typeof import("../../shared/app-adapters.mjs").parseAdapterManifest;
  export const parseAdapterPolicy: typeof import("../../shared/app-adapters.mjs").parseAdapterPolicy;
  export const resolveAdapter: typeof import("../../shared/app-adapters.mjs").resolveAdapter;
  export const resolveAdapterSurface: typeof import("../../shared/app-adapters.mjs").resolveAdapterSurface;
  export function validatePluginManifest(manifest: unknown): string | null;
  export function loadWorkspacePlugins(
    workDir: string,
    opts?: { audit?: import("../../shared/app-adapters.mjs").AdapterAuditSink },
  ): {
    plugins: import("../../shared/app-adapters.mjs").AppAdapter[];
    shadowed: import("../../shared/app-adapters.mjs").AdapterRegistry["shadowed"];
    errors: string[];
    policy: import("../../shared/app-adapters.mjs").AdapterPolicy | null;
  };
  /** Durable sink appending redacted events to .winkit/adapter-audit.jsonl. */
  export function adapterAuditSink(
    workDir: string,
  ): import("../../shared/app-adapters.mjs").AdapterAuditSink;
  export function resolveWorkspaceAdapter(
    workDir: string,
    ctx?: import("../../shared/app-adapters.mjs").AdapterResolveContext & {
      pluginMatch?: boolean;
      filePicker?: boolean;
      codeTask?: boolean;
      browser?: boolean;
      domAvailable?: boolean;
      gui?: boolean;
    },
  ): {
    resolution: import("../../shared/app-adapters.mjs").AdapterResolution | null;
    route: {
      tier: number;
      name: "plugin" | "code" | "dom" | "vision";
      reason: string;
      adapter?: import("../../shared/app-adapters.mjs").AdapterResolution;
    };
    errors: string[];
  };
  export function resolveRunAdapter(
    w: { work?: string; routeOutcomes?: unknown[] } | null | undefined,
    ctx?: { task?: string; app?: string; domain?: string; capability?: string; pin?: string; surface?: string },
  ): import("../../shared/app-adapters.mjs").AdapterResolution | null;
  export function adapterOutcomeStamp(
    w: {
      run?: { adapterResolution?: Partial<import("../../shared/app-adapters.mjs").AdapterResolution> | null } | null;
    } | null | undefined,
  ): { adapterId: string; adapterSurface: import("../../shared/app-adapters.mjs").AdapterSurface } | Record<string, never>;
  export class ShadowCheckpointEngine {
    constructor(opts: { workTree: string; storeDir?: string; largeFileBytes?: number });
    snapshot(message?: string): Promise<{ sha: string; tree: string; created: boolean }>;
    summary(fromSha: string, toSha: string): Promise<{ filesChanged: number; insertions: number; deletions: number }>;
    diff(fromSha: string, toSha: string, opts?: { path?: string; context?: number }): Promise<unknown>;
    rollback(targetSha: string, opts?: { backup?: boolean }): Promise<{ targetSha: string; backupSha: string | null; headSha: string; filesRestored: number; filesDeleted: number }>;
    head(): Promise<string | null>;
  }
}
