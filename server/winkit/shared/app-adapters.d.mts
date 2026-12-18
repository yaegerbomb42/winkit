export declare const ADAPTER_MANIFEST_VERSION: 1;
export declare const ADAPTER_SURFACES: readonly ["plugin", "code", "dom", "gui"];
export declare const SURFACE_TIERS: Record<AdapterSurface, { tier: number; name: string }>;
export declare const ADAPTER_RISK_TIERS: readonly ["read", "write", "execute", "destructive_or_external"];
export declare const ADAPTER_AUTH_SCOPES: readonly ["none", "workspace", "user", "company"];
export declare const ADAPTER_SOURCES: readonly ["builtin", "workspace", "company"];
/** Egress modes a manifest may declare. "undeclared" is loader-assigned only. */
export declare const ADAPTER_EGRESS_MODES: readonly ["none", "allowlist", "open"];

export type AdapterSurface = "plugin" | "code" | "dom" | "gui";
export type AdapterRiskTier = "read" | "write" | "execute" | "destructive_or_external";
export type AdapterAuthScope = "none" | "workspace" | "user" | "company";
export type AdapterSource = "builtin" | "workspace" | "company";
export type AdapterEgressMode = "none" | "allowlist" | "open";
/** Normalized egress: declared modes plus "undeclared" for legacy manifests. */
export type AdapterSandboxEgress = AdapterEgressMode | "undeclared";

export interface AdapterProvenance {
  source: AdapterSource;
  installedBy: string;
  file: string;
  hash: string;
  trust: "signed" | "unsigned";
}

/** Sandbox scope as declared in a manifest; omitted parts default restrictive. */
export interface AdapterSandboxDeclaration {
  network?: { egress?: AdapterEgressMode; hosts?: string[] };
  fs?: { read?: string[]; write?: string[] };
}

/**
 * Normalized sandbox scope. `declared: false` (egress "undeclared") means the
 * manifest promised no sandbox — never present it as sandboxed.
 */
export interface AdapterSandbox {
  declared: boolean;
  network: { egress: AdapterSandboxEgress; hosts: string[] };
  fs: { read: string[]; write: string[] };
}

export type AdapterApprovalLevel = "none" | "standard" | "elevated";

/** Approval-gate data derived from risk tier, auth scope, trust and sandbox. */
export interface AdapterApprovalGate {
  required: boolean;
  level: AdapterApprovalLevel;
  reasons: string[];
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
  sandbox: AdapterSandbox;
  approval: AdapterApprovalGate;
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
  riskTier: AdapterRiskTier;
  authScope: AdapterAuthScope;
  sandbox: AdapterSandbox;
  approval: AdapterApprovalGate;
}

export type AdapterAuditEventKind =
  | "adapter-loaded"
  | "adapter-rejected"
  | "adapter-shadowed"
  | "adapter-resolved"
  | "adapter-unresolved"
  | "adapter-egress-denied"
  | "adapter-fs-denied";

/**
 * What adapterAuditEvent reads from its subject: a normalized adapter, a
 * resolution, or a partial record (e.g. `{ reason }` for a rejection).
 */
export interface AdapterAuditSubject {
  adapterId?: string;
  id?: string;
  version?: string;
  surface?: AdapterSurface;
  surfaceSource?: AdapterResolution["surfaceSource"];
  tier?: number;
  riskTier?: AdapterRiskTier;
  authScope?: AdapterAuthScope;
  sandbox?: AdapterSandbox;
  approval?: AdapterApprovalGate;
  provenance?: Partial<AdapterProvenance>;
  reason?: string;
}

/**
 * Redacted trajectory/audit event: ids, tiers, declared scope and provenance
 * hash only — never task text, action argv/expressions, or credentials.
 * Fields the subject did not carry are present but undefined; `extra` keys
 * passed to adapterAuditEvent are spread over the result.
 */
export interface AdapterAuditEvent {
  t: string;
  type: "winkit";
  event: AdapterAuditEventKind;
  adapterId?: string;
  version?: string;
  surface?: AdapterSurface;
  surfaceSource?: AdapterResolution["surfaceSource"];
  tier?: number;
  riskTier?: AdapterRiskTier;
  authScope?: AdapterAuthScope;
  sandbox?: {
    declared: boolean;
    egress?: AdapterSandboxEgress;
    hosts: string[];
    fsRead: number;
    fsWrite: number;
  };
  approval?: AdapterApprovalGate;
  provenance?: {
    source: AdapterSource;
    trust: "signed" | "unsigned";
    hash: string;
    file?: string;
  };
  reason?: string;
  [key: string]: unknown;
}

/** Sink for audit events (resolveAdapter ctx.audit, daemon adapterAuditSink). */
export type AdapterAuditSink = (event: AdapterAuditEvent) => void;

/** opts for the enforcement decision functions: receive redacted denial events. */
export interface AdapterEnforcementOpts {
  /** Audit sink; denial events go through the existing adapterAuditEvent shape. */
  audit?: AdapterAuditSink;
}

/** checkAdapterEgress / checkAdapterFsAccess decision: reason is null when allowed. */
export interface AdapterEgressDecisionResult {
  allowed: boolean;
  reason: string | null;
}
export interface AdapterFsAccessDecisionResult {
  allowed: boolean;
  reason: string | null;
}

export declare function canonicalManifestJson(value: unknown): string;
export declare function adapterManifestHash(manifest: Record<string, unknown>): string;
export declare function signAdapterManifest(manifest: Record<string, unknown>): string;
export declare function validateAdapterManifest(
  manifest: unknown,
  opts?: { source?: AdapterSource },
): string | null;
/** Validate a manifest's declared sandbox scope. Error string, or null when valid/absent. */
export declare function validateAdapterSandbox(
  manifest: { sandbox?: unknown; riskTier?: unknown },
): string | null;
export declare function normalizeAdapterSandbox(
  manifest: { sandbox?: unknown } | null | undefined,
): AdapterSandbox;
export declare function adapterApprovalGate(adapter: {
  riskTier: AdapterRiskTier;
  authScope: AdapterAuthScope;
  sandbox?: AdapterSandbox;
  provenance?: Partial<AdapterProvenance>;
}): AdapterApprovalGate;
export declare function adapterAuditEvent(
  kind: AdapterAuditEventKind,
  subject?: AdapterAuditSubject,
  extra?: Record<string, unknown>,
): AdapterAuditEvent;
/**
 * Egress/sandbox enforcement decision for one adapter + url.
 * Honors the adapter's declared sandbox scope only: "undeclared" (legacy,
 * not sandboxed) is never treated as sandboxed; egress none/allowlist/open;
 * `*.domain` allowlist entries match exactly one extra label; private/loopback
 * hosts are always denied; the url must be http(s) with a valid port.
 * Every denial emits a redacted "adapter-egress-denied" audit event via
 * opts.audit (if provided).
 */
export declare function checkAdapterEgress(
  adapter: unknown,
  url: string,
  opts?: AdapterEnforcementOpts,
): AdapterEgressDecisionResult;
/**
 * Filesystem enforcement decision for one adapter + path + mode
 * ("read" | "write"): the path must be a relative workspace path with no
 * `..` segments (absolute, `~`, NUL/backslash rejected) and must live
 * under a declared read root (mode "read") or write root (mode "write");
 * write does not imply read.
 * Every denial emits a redacted "adapter-fs-denied" audit event via
 * opts.audit (if provided).
 */
export declare function checkAdapterFsAccess(
  adapter: unknown,
  path: string,
  mode: "read" | "write",
  opts?: AdapterEnforcementOpts,
): AdapterFsAccessDecisionResult;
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
): Partial<Record<AdapterSurface, {
  successes: number; failures: number; outages: number; cancelled: number; unknown: number;
  comparable: number; alpha: number; beta: number; mean: number; conservative: number;
  mature: boolean; avgCostUsd: number | null; avgLatencyMs: number | null;
}>>;

export interface AdapterSurfaceContext {
  surface?: AdapterSurface;
  app?: string;
  policy?: AdapterPolicy | null;
  outcomes?: unknown[];
}

export interface AdapterResolveContext extends AdapterSurfaceContext {
  domain?: string;
  task?: string;
  text?: string;
  capability?: string;
  pin?: string;
  /** Receives the redacted adapter-resolved / adapter-unresolved audit event. */
  audit?: AdapterAuditSink;
}

export declare function resolveAdapterSurface(
  adapter: AppAdapter,
  ctx?: AdapterSurfaceContext,
): { surface: AdapterSurface; source: "pin" | "policy" | "measured" | "default"; reason: string };
export declare function resolveAdapter(
  registry: AdapterRegistry,
  ctx?: AdapterResolveContext,
): AdapterResolution | null;

export interface AdapterScopeRequest {
  urls?: string[];
  paths?: { path: string; access?: "read" | "write" }[];
}
export interface AdapterScopeCheck {
  kind: "network" | "fs";
  target: string;
  access?: "read" | "write";
  allowed: boolean;
  hard: boolean;
  reason: string;
}
export interface AdapterScopeDecision {
  allowed: boolean;
  hardDeny: boolean;
  approvable: boolean;
  checks: AdapterScopeCheck[];
  reasons: string[];
}
export type AdapterGateTier = "low" | "medium" | "high";
export interface AdapterRiskGate {
  tier: AdapterGateTier;
  action: "auto" | "notify" | "approve" | "deny";
  scope: AdapterScopeDecision;
  reasons: string[];
}
export declare function adapterScopeDecision(
  adapter: { sandbox?: AdapterSandbox } | null | undefined,
  request?: AdapterScopeRequest,
): AdapterScopeDecision;
export declare function adapterScopeRequestFromArgs(
  args: unknown,
  access?: "read" | "write",
): Required<AdapterScopeRequest>;
export declare function adapterRiskGate(
  adapter: {
    riskTier?: AdapterRiskTier;
    authScope?: AdapterAuthScope;
    sandbox?: AdapterSandbox;
    approval?: AdapterApprovalGate;
    provenance?: Partial<AdapterProvenance>;
  } | null | undefined,
  request?: AdapterScopeRequest,
): AdapterRiskGate;
export declare function adapterInvocationAudit(subject?: Record<string, unknown>): Record<string, unknown>;
export declare function adapterProvenanceLabel(subject?: {
  adapterId?: string; id?: string; surface?: string; surfaceSource?: string; reason?: string;
}): { adapterId: string; surface: string; surfaceSource: string; why: string; label: string };
