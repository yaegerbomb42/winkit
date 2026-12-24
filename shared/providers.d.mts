export interface ProviderDefault {
  id: string;
  label: string;
  protocol: "anthropic" | "openai-chat" | "openai-responses" | "gemini-native";
  authScheme: "bearer" | "header" | "query" | "none";
  baseUrl: string;
  model: string;
  models: string[];
  local?: boolean;
  keyHint?: string;
  requiresAccountId?: boolean;
}
export interface FreeTierFacts {
  status: "free" | "trial" | "not-free" | "local";
  cardRequired: boolean;
  paceMs: number;
  freeModels: string[];
  trialModels?: string[];
  note: string;
}
export interface FreePathEntry {
  providerId: string;
  label: string;
  note: string;
  getKey: string;
}
export declare const PROVIDERS_VERIFIED_AT: string;
export declare const CLOUDFLARE_BASE_TEMPLATE: string;
export declare function cloudflareBaseUrl(accountId: string): string | null;
export declare function resolveProviderBaseUrl(
  provider: string | { baseUrl?: string },
  opts?: { accountId?: string },
): string | null;
export declare const PROVIDER_DEFAULTS: ProviderDefault[];
export declare const CATALOG_PROVIDER_IDS: string[];
export declare const FREE_TIER: Record<string, FreeTierFacts>;
export declare const RETIRED_MODELS: Record<string, string[]>;
export declare const FREE_PATHS: FreePathEntry[];
export declare const PROVIDER_ENV_KEYS: Record<string, string[]>;
export interface RetiredProvider { label: string; host: string; retiredAt: string; note: string }
export declare const RETIRED_PROVIDERS: Record<string, RetiredProvider>;
export declare function providerById(id: string): ProviderDefault | null;
