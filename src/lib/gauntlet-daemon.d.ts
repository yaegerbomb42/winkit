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
  export function gatewayMessages(req: unknown, res: unknown, body: unknown, upstream: unknown, workspace: unknown): Promise<void>;
  export const gatewayAdapters: Record<string, { buildRequest(req: unknown, profile: unknown): { url: string; method: string; headers: Record<string, string>; body: unknown } }>;
  export class ShadowCheckpointEngine {
    constructor(opts: { workTree: string; storeDir?: string; largeFileBytes?: number });
    snapshot(message?: string): Promise<{ sha: string; tree: string; created: boolean }>;
    summary(fromSha: string, toSha: string): Promise<{ filesChanged: number; insertions: number; deletions: number }>;
    diff(fromSha: string, toSha: string, opts?: { path?: string; context?: number }): Promise<unknown>;
    rollback(targetSha: string, opts?: { backup?: boolean }): Promise<{ targetSha: string; backupSha: string | null; headSha: string; filesRestored: number; filesDeleted: number }>;
    head(): Promise<string | null>;
  }
}
