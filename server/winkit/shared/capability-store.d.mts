import type {
  AdapterApprovalGate,
  AdapterAuthScope,
  AdapterRiskTier,
  AdapterSandbox,
  AdapterSandboxDeclaration,
} from "./app-adapters.mjs";

export declare const CAPABILITY_MANIFEST_VERSION: 1;
export declare const CAPABILITY_KINDS: readonly string[];
export declare const MARKDOWN_KINDS: readonly string[];

export type CapabilityKind =
  | "mcp" | "skill" | "agent" | "tool" | "workflow" | "persona"
  | "memory" | "bundle" | "knowledge" | "security" | "sandbox" | "evaluation";

export interface CapabilityCredential {
  name: string;
  label: string;
  why: string;
  profile?: boolean;
}

export type CapabilityInstall =
  | { type: "markdown"; body: string }
  | { type: "mcp-catalog"; catalogId: string }
  | { type: "bundle" }
  | { type: "none"; reason: string };

export interface CapabilityListing {
  manifestVersion: 1;
  id: string;
  kind: CapabilityKind;
  name: string;
  description: string;
  publisher: string;
  license: string;
  version: string;
  source?: string;
  riskTier: AdapterRiskTier;
  authScope: AdapterAuthScope;
  sandbox?: AdapterSandboxDeclaration;
  triggers?: string[];
  needs?: string[];
  credentials?: CapabilityCredential[];
  install: CapabilityInstall;
  signature?: string;
}

export interface SecretFinding { rule: string; field: string }

export interface CredentialPrompt {
  type: "credential-approval";
  capabilityId: string;
  capabilityName: string;
  reason: string;
  needs: { name: string; label: string; why: string; profile: boolean; source: "vault" }[];
  scope: { riskTier: AdapterRiskTier; authScope: AdapterAuthScope; egress: string; hosts: string[] };
}

export interface AutoInstallDecision {
  id: string;
  kind: CapabilityKind;
  version: string;
  action: "install" | "already-installed" | "needs-credential" | "blocked" | "reference-only";
  reason: string;
  credentialPrompt?: CredentialPrompt;
}

export interface CapabilityRecord {
  id: string; kind: CapabilityKind; name: string; version: string; publisher: string;
  hash: string; signed: boolean; riskTier: AdapterRiskTier; authScope: AdapterAuthScope;
  sandbox: AdapterSandbox; installType: string; catalogId?: string;
  credentials: string[]; installedBy: string; installedAt: string; reason: string;
}

export interface CapabilityContext {
  version: 1;
  contextId: string;
  capabilities: Record<string, CapabilityRecord>;
  journal: Record<string, unknown>[];
}

export declare function capabilityHash(listing: CapabilityListing): string;
export declare function signCapability(listing: CapabilityListing): string;
export declare function withSignature<T extends CapabilityListing>(listing: T): T;
export declare function scanForSecrets(fields: Record<string, unknown>): SecretFinding[];
export declare function validateCapability(listing: unknown): string | null;
export declare function isInstallable(listing: unknown): boolean;
export declare function capabilityGate(listing: CapabilityListing): {
  sandbox: AdapterSandbox; signed: boolean; approval: AdapterApprovalGate;
};
export declare const CAPABILITY_CATALOG: CapabilityListing[];
export declare function validateCatalog(catalog?: CapabilityListing[]): { id: string; error: string }[];
export declare function planAutoInstall(
  taskText: string,
  opts?: {
    catalog?: CapabilityListing[];
    installed?: Record<string, unknown> | string[];
    vaultNames?: string[];
    maxInstalls?: number;
  },
): { decisions: AutoInstallDecision[]; prompts: CredentialPrompt[] };
export declare function emptyCapabilityContext(id?: string): CapabilityContext;
export declare function applyCapabilityInstall(
  context: CapabilityContext, listing: CapabilityListing,
  opts?: { reason?: string; installedBy?: string },
): CapabilityContext;
export declare function applyCapabilityUninstall(
  context: CapabilityContext, id: string, opts?: { reason?: string },
): CapabilityContext;
export declare function capabilityProvenance(context: CapabilityContext): Omit<CapabilityRecord, "installType" | "catalogId">[];
export declare function publishCapability(
  input: unknown, existing?: CapabilityListing[],
): { ok: true; listing: CapabilityListing } | { ok: false; error: string; findings?: SecretFinding[] };
export declare function capabilityAgentCard(origin: string): Record<string, unknown>;
