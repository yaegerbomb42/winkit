export declare const ADAPTER_MANIFEST_VERSION: 1;
export declare const ADAPTER_SURFACES: readonly ["plugin", "code", "dom", "gui"];
export declare const SURFACE_TIERS: Record<AdapterSurface, { tier: number; name: string }>;
export declare const ADAPTER_RISK_TIERS: readonly ["read", "write", "execute", "destructive_or_external"];
export declare const ADAPTER_AUTH_SCOPES: readonly ["none", "workspace", "user", "company"];
export declare const ADAPTER_SOURCES: readonly ["builtin", "workspace", "company"];

export type AdapterSurface = "plugin" | "code" | "dom" | "gui";
export type AdapterRiskTier = "read" | "write" | "execute" | "destructive_or_external";
export type AdapterAuthScope = "none" | "workspace" | "user" | "company";
export type AdapterSource = "builtin" | "workspace" | "company";

export interface AdapterProvenance {
  source: AdapterSource;
  installedBy: string;
  file: string;
  hash: string;
  trust: "signed" | "unsigned";
}

export interface AppAdapter {
  id: string;
  name: string;
  version: string;
  description: string;
  kind: "mcp" | "declarative";
  surfaces: AdapterSurface[];
  capabilities: string[];
  riskTier: AdapterRiskTier;
  authScope: AdapterAuthScope;
  match: { apps: string[]; domains: string[]; keywords: string[] };
  actions: string[];
  provenance: AdapterProvenance;
}

export interface AdapterRegistry {
  adapters: AppAdapter[];
  byId: Map<string, AppAdapter>;
  shadowed: { id: string; source: AdapterSource; shadowedBy: AdapterSource }[];
}

export interface AdapterResolution {
  adapterId: string;
  version: string;
  surface: AdapterSurface;
  surfaceSource: "pin" | "policy" | "measured" | "default";
  tier: number;
  name: string;
  score: number | null;
  reason: string;
  provenance: AdapterProvenance;
}

export declare function canonicalManifestJson(value: unknown): string;
export declare function adapterManifestHash(manifest: Record<string, unknown>): string;
export declare function signAdapterManifest(manifest: Record<string, unknown>): string;
export declare function validateAdapterManifest(
  manifest: unknown,
  opts?: { source?: AdapterSource },
): string | null;
export declare function adapterSurfaces(manifest: Record<string, unknown>): AdapterSurface[];
export declare function normalizeAdapter(
  manifest: Record<string, unknown>,
  provenance?: Partial<AdapterProvenance>,
): AppAdapter;
export declare function parseAdapterManifest(
  text: string,
  provenance?: Partial<AdapterProvenance>,
): { adapter: AppAdapter | null; error: string | null };
export declare function createAdapterRegistry(entries?: AppAdapter[]): AdapterRegistry;
export interface AdapterPolicy {
  policyVersion: 1;
  defaultSurfaceOrder?: AdapterSurface[];
  apps?: Record<string, {
    surfaceOrder?: AdapterSurface[];
    pinSurface?: AdapterSurface;
    disabledSurfaces?: AdapterSurface[];
  }>;
  measured?: { enabled?: boolean; minOutcomes?: number };
}

export declare const ADAPTER_POLICY_VERSION: 1;
export declare function validateAdapterPolicy(policy: unknown): string | null;
export declare function parseAdapterPolicy(text: string): { policy: AdapterPolicy | null; error: string | null };
export declare function adapterSurfaceStats(
  records: unknown[],
  adapterId: string,
): Partial<Record<AdapterSurface, { successes: number; failures: number; comparable: number; conservative: number; mature: boolean }>>;
export declare function resolveAdapterSurface(
  adapter: AppAdapter,
  ctx?: { surface?: AdapterSurface; app?: string; policy?: AdapterPolicy | null; outcomes?: unknown[] },
): { surface: AdapterSurface; source: "pin" | "policy" | "measured" | "default"; reason: string };
export declare function resolveAdapter(
  registry: AdapterRegistry,
  ctx?: { app?: string; domain?: string; task?: string; text?: string; capability?: string; pin?: string; surface?: AdapterSurface; policy?: AdapterPolicy | null; outcomes?: unknown[] },
): AdapterResolution | null;
