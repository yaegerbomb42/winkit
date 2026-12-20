export interface FreeProvider {
  id: string;
  label: string;
  protocol: string;
  authScheme: string;
  baseUrl: string;
  freeStatus: "free" | "trial" | "not-free" | "local";
  defaultModel: string;
  freeModels: string[];
  trialModels?: string[];
  requiresAccountId?: boolean;
  limitsNote: string;
  keyHint: string;
}
export interface ProviderValidation {
  ok: boolean;
  providerId: string;
  freeStatus?: string;
  status: number;
  models: string[];
  freeModels: string[];
  error: string | null;
  note?: string;
}
export declare const MAX_MODELS_BODY_BYTES: number;
export declare const MAX_MODELS_RETURNED: number;
export declare const FREE_PROVIDERS_VERIFIED_AT: string;
export declare const FREE_PROVIDERS: FreeProvider[];
export declare function freeProvider(id: string): FreeProvider | null;
export declare function freeProviderCatalog(): { verifiedAt: string; providers: FreeProvider[] };
export declare function freeModelsFromList(provider: FreeProvider, modelIds: string[]): string[];
export declare function validateProviderKey(
  providerId: string,
  apiKey: string,
  deps?: { fetch?: typeof fetch; timeoutMs?: number; accountId?: string },
): Promise<ProviderValidation>;
