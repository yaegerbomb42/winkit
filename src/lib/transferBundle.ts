/**
 * Workspace transfer bundle: one secret-free JSON file carrying the parts of
 * Winkit that live on this device — preferences, memories, taught procedures
 * and captured playbooks — so a user can back them up or move to another
 * browser/machine.
 *
 * Secret posture (the whole point of the allowlist):
 *  - Settings are exported by ALLOWLIST, never by spreading the settings
 *    object. API keys, saved keys, the daemon pairing token, connector
 *    tokens, custom MCP config (may embed env secrets) and device-specific
 *    URLs never enter the bundle, even if a future settings field is added.
 *  - Import is untrusted input: every section is re-validated field by
 *    field, counts are capped, and a bundle that smuggles secret-shaped
 *    settings keys has them dropped (and reported), never applied.
 *  - Procedures import through parseProcedureLibraryImport, so they always
 *    land as review-flagged candidates — an imported "ready" is discarded.
 *  - Memories import as candidates through the normal save planner (see the
 *    panel), so dedupe/supersede rules apply exactly as for learned facts.
 */

import {
  cleanMemoryText,
  isMemoryBucket,
  memoryFingerprint,
  type MemoryCandidate,
  type MemoryRecord,
} from "./memory";
import {
  normalizeProcedureLibrary,
  parseProcedureLibraryImport,
  type ProcedureLibrary,
} from "./procedures";
import { isCapturedProcedure, type CapturedProcedure } from "./procedureCapture";
import type { Settings } from "./settings";

export const TRANSFER_BUNDLE_FORMAT = "winkit.transfer-bundle";
export const TRANSFER_BUNDLE_VERSION = 1;
/** Hard caps so a hostile or corrupt bundle cannot flood local stores. */
export const MAX_BUNDLE_MEMORIES = 2000;
export const MAX_BUNDLE_CAPTURED = 200;
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

/**
 * The only settings fields that may travel. Everything else — credentials,
 * pairing, connector tokens, custom MCP, device URLs, workspace identity —
 * stays on the device that owns it.
 */
export const TRANSFERABLE_SETTING_KEYS = [
  "provider",
  "baseUrl",
  "model",
  "maxTokens",
  "cpus",
  "memGb",
  "diskGb",
  "vmPreset",
  "computeAuto",
  "swapGb",
  "shmMb",
  "gpuMode",
  "gpuDeviceIds",
  "gpuStrict",
  "computeBackend",
  "sidecarMemReserveGb",
  "thermalPolicy",
  "allowUnsafeLimits",
  "mcpEnabled",
  "uiMode",
  "runNotifications",
  "vmPersistence",
  "maxContextTokens",
] as const;
export type TransferableSettingKey = (typeof TRANSFERABLE_SETTING_KEYS)[number];
export type TransferableSettings = Partial<Pick<Settings, TransferableSettingKey>>;

export type TransferBundle = {
  format: typeof TRANSFER_BUNDLE_FORMAT;
  version: typeof TRANSFER_BUNDLE_VERSION;
  exportedAt: string;
  settings: TransferableSettings;
  memories: MemoryRecord[];
  procedures: ProcedureLibrary;
  capturedProcedures: CapturedProcedure[];
};

export type BundleSummary = {
  settingsFields: number;
  memories: number;
  activeMemories: number;
  procedures: number;
  capturedProcedures: number;
  exportedAt: string | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/* ───────────────────────────── settings ───────────────────────────── */

const ENUMS: Partial<Record<TransferableSettingKey, readonly string[]>> = {
  provider: ["anthropic", "openai", "openrouter", "gemini", "xai", "custom"],
  vmPreset: ["light", "recommended", "heavy"],
  gpuMode: ["auto", "off", "nvidia", "dri", "sidecar"],
  computeBackend: ["docker", "krunkit"],
  thermalPolicy: ["auto", "off"],
  uiMode: ["full", "simple"],
  vmPersistence: ["persistent", "reset"],
};
// Generous ceilings (estimates, well above any real host/model): a bundle
// carrying absurd limits is corrupt or hostile, so the field is dropped and
// reported instead of landing on the importing machine.
const NUMBER_CEILINGS: Partial<Record<TransferableSettingKey, number>> = {
  maxTokens: 4_194_304,
  cpus: 256,
  memGb: 1024,
  diskGb: 16_384,
  swapGb: 1024,
  sidecarMemReserveGb: 1024,
  shmMb: 1_048_576,
  maxContextTokens: 100_000_000,
};
const BOOLEAN_KEYS: readonly TransferableSettingKey[] = [
  "computeAuto", "gpuStrict", "allowUnsafeLimits", "runNotifications",
];
const STRING_KEYS: readonly TransferableSettingKey[] = ["baseUrl", "model"];

/**
 * A transferable baseUrl is a plain http(s) endpoint: no embedded
 * credentials, no query/fragment (where ?api_key= secrets hide), no
 * whitespace/control obfuscation, no other schemes. Anything else is
 * dropped rather than rewritten, so the import report names it.
 */
function isTransferableBaseUrl(value: string): boolean {
  if (value.length > 512 || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
  if (value === "") return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}
const STRING_LIST_KEYS: readonly TransferableSettingKey[] = ["gpuDeviceIds", "mcpEnabled"];

/**
 * Picks the transferable settings out of a full settings object (export) or
 * an untrusted bundle section (import), validating types either way.
 * Returns the clean patch plus the names of any keys that were present but
 * dropped — on import that list is how smuggled secret keys get reported.
 */
export function pickTransferableSettings(raw: unknown): {
  settings: TransferableSettings;
  dropped: string[];
} {
  const settings: Record<string, unknown> = {};
  const dropped: string[] = [];
  if (!isRecord(raw)) return { settings: {}, dropped };
  for (const [key, value] of Object.entries(raw)) {
    if (!(TRANSFERABLE_SETTING_KEYS as readonly string[]).includes(key)) {
      dropped.push(key);
      continue;
    }
    const k = key as TransferableSettingKey;
    const allowed = ENUMS[k];
    if (allowed) {
      if (typeof value === "string" && allowed.includes(value)) settings[k] = value;
      else dropped.push(key);
    } else if (k in NUMBER_CEILINGS) {
      const ceiling = NUMBER_CEILINGS[k] as number;
      const nullable = k === "shmMb" || k === "maxContextTokens";
      if (nullable && value === null) settings[k] = value;
      else if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= ceiling) settings[k] = value;
      else dropped.push(key);
    } else if (BOOLEAN_KEYS.includes(k)) {
      // allowUnsafeLimits raises daemon compute ceilings to host max; that
      // opt-in is per-machine and must never arrive via a bundle.
      if (typeof value === "boolean" && !(k === "allowUnsafeLimits" && value)) settings[k] = value;
      else dropped.push(key);
    } else if (STRING_KEYS.includes(k)) {
      if (typeof value === "string" && value.length <= 512 && (k !== "baseUrl" || isTransferableBaseUrl(value))) {
        settings[k] = value;
      } else dropped.push(key);
    } else if (STRING_LIST_KEYS.includes(k)) {
      if (Array.isArray(value) && value.every((v) => typeof v === "string" && v.length <= 128)) {
        settings[k] = value.slice(0, 128);
      } else dropped.push(key);
    }
  }
  return { settings: settings as TransferableSettings, dropped };
}

/* ───────────────────────────── memories ───────────────────────────── */

/** Rebuilds one memory from untrusted input; null when it cannot be trusted. */
export function sanitizeBundleMemory(raw: unknown): MemoryRecord | null {
  if (!isRecord(raw)) return null;
  if (!isMemoryBucket(raw.bucket)) return null;
  const text = typeof raw.text === "string" ? cleanMemoryText(raw.text) : "";
  if (!text) return null;
  const str = (v: unknown, cap: number) => (typeof v === "string" ? v.slice(0, cap) : "");
  const strList = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 256)).slice(0, 32) : [];
  const now = new Date().toISOString();
  return {
    id: str(raw.id, 128) || `mem_import_${memoryFingerprint(text)}`,
    bucket: raw.bucket,
    text,
    fingerprint: memoryFingerprint(text),
    source: str(raw.source, 64) || "import",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId.slice(0, 128) : null,
    paths: strList(raw.paths),
    keywords: strList(raw.keywords),
    pinned: raw.pinned === true,
    hits: typeof raw.hits === "number" && Number.isFinite(raw.hits) ? Math.max(0, Math.floor(raw.hits)) : 0,
    supersededAt: typeof raw.supersededAt === "string" ? raw.supersededAt : null,
    supersededBy: typeof raw.supersededBy === "string" ? raw.supersededBy.slice(0, 128) : null,
    createdAt: str(raw.createdAt, 64) || now,
    updatedAt: str(raw.updatedAt, 64) || now,
  };
}

/**
 * The candidates an import should feed the save planner: active memories
 * only (retired/superseded ones are history, not facts to re-learn), deduped
 * by fingerprint within the bundle itself.
 */
export function bundleMemoryCandidates(memories: readonly MemoryRecord[]): {
  candidates: MemoryCandidate[];
  retiredSkipped: number;
  duplicatesSkipped: number;
} {
  const seen = new Set<string>();
  const candidates: MemoryCandidate[] = [];
  let retiredSkipped = 0;
  let duplicatesSkipped = 0;
  for (const m of memories) {
    if (m.supersededAt) {
      retiredSkipped++;
      continue;
    }
    if (seen.has(m.fingerprint)) {
      duplicatesSkipped++;
      continue;
    }
    seen.add(m.fingerprint);
    candidates.push({
      bucket: m.bucket,
      text: m.text,
      source: "import",
      paths: m.paths,
      pinned: m.pinned,
    });
  }
  return { candidates, retiredSkipped, duplicatesSkipped };
}

/* ───────────────────────────── build / parse ───────────────────────────── */

export function buildTransferBundle(input: {
  settings: Settings;
  memories: readonly MemoryRecord[];
  procedures: ProcedureLibrary;
  capturedProcedures: readonly CapturedProcedure[];
  exportedAt?: string;
}): TransferBundle {
  const { settings } = pickTransferableSettings(input.settings);
  const memories = input.memories
    .map(sanitizeBundleMemory)
    .filter((m): m is MemoryRecord => m !== null)
    .slice(0, MAX_BUNDLE_MEMORIES);
  return {
    format: TRANSFER_BUNDLE_FORMAT,
    version: TRANSFER_BUNDLE_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    settings,
    memories,
    procedures: normalizeProcedureLibrary(input.procedures),
    capturedProcedures: input.capturedProcedures.filter(isCapturedProcedure).slice(0, MAX_BUNDLE_CAPTURED),
  };
}

export function bundleSummary(bundle: TransferBundle): BundleSummary {
  return {
    settingsFields: Object.keys(bundle.settings).length,
    memories: bundle.memories.length,
    activeMemories: bundle.memories.filter((m) => !m.supersededAt).length,
    procedures: bundle.procedures.procedures.length,
    capturedProcedures: bundle.capturedProcedures.length,
    exportedAt: bundle.exportedAt || null,
  };
}

export type ParsedBundle =
  | { ok: true; bundle: TransferBundle; warnings: string[] }
  | { ok: false; error: string };

/**
 * Parses and validates an untrusted bundle (file contents or already-parsed
 * JSON). Sections that fail validation degrade to empty with a warning
 * rather than sinking the whole import; a wrong format/version is fatal.
 */
export function parseTransferBundle(raw: unknown): ParsedBundle {
  let data: unknown = raw;
  if (typeof raw === "string") {
    if (raw.length > MAX_BUNDLE_BYTES) return { ok: false, error: "Bundle is too large to import." };
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, error: "That file is not valid JSON." };
    }
  }
  if (!isRecord(data)) return { ok: false, error: "That file is not a Winkit transfer bundle." };
  if (data.format !== TRANSFER_BUNDLE_FORMAT) {
    return { ok: false, error: "That file is not a Winkit transfer bundle (wrong format marker)." };
  }
  if (data.version !== TRANSFER_BUNDLE_VERSION) {
    return { ok: false, error: `Unsupported bundle version ${String(data.version)} — this Winkit reads version ${TRANSFER_BUNDLE_VERSION}.` };
  }
  const warnings: string[] = [];

  const { settings, dropped } = pickTransferableSettings(data.settings);
  if (dropped.length) {
    warnings.push(`Ignored ${dropped.length} settings field${dropped.length === 1 ? "" : "s"} that never transfer (${dropped.slice(0, 6).join(", ")}${dropped.length > 6 ? ", …" : ""}).`);
  }

  const rawMemories = Array.isArray(data.memories) ? data.memories : [];
  if (rawMemories.length > MAX_BUNDLE_MEMORIES) {
    warnings.push(`Bundle held ${rawMemories.length} memories; only the first ${MAX_BUNDLE_MEMORIES} were read.`);
  }
  const memories = rawMemories
    .slice(0, MAX_BUNDLE_MEMORIES)
    .map(sanitizeBundleMemory)
    .filter((m): m is MemoryRecord => m !== null);
  if (memories.length < Math.min(rawMemories.length, MAX_BUNDLE_MEMORIES)) {
    warnings.push(`${Math.min(rawMemories.length, MAX_BUNDLE_MEMORIES) - memories.length} malformed memories were skipped.`);
  }

  // Procedures go through the untrusted-import path: hardened, forced back
  // to review-flagged candidates, invalid ones rejected with issues.
  let procedures: ProcedureLibrary = { version: 1, procedures: [], updatedAt: new Date().toISOString() };
  if (isRecord(data.procedures) || Array.isArray(data.procedures)) {
    const parsed = parseProcedureLibraryImport(data.procedures);
    if (parsed.library) {
      procedures = parsed.library;
      const errors = parsed.issues.filter((i) => i.severity === "error").length;
      if (errors) warnings.push(`${errors} procedure issue${errors === 1 ? "" : "s"} on import; invalid procedures were skipped.`);
    } else {
      warnings.push("The procedures section could not be imported and was skipped.");
    }
  }

  const rawCaptured = Array.isArray(data.capturedProcedures) ? data.capturedProcedures : [];
  const capturedProcedures = rawCaptured.filter(isCapturedProcedure).slice(0, MAX_BUNDLE_CAPTURED);
  if (capturedProcedures.length < rawCaptured.length) {
    warnings.push(`${rawCaptured.length - capturedProcedures.length} malformed captured playbooks were skipped.`);
  }

  return {
    ok: true,
    warnings,
    bundle: {
      format: TRANSFER_BUNDLE_FORMAT,
      version: TRANSFER_BUNDLE_VERSION,
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : "",
      settings,
      memories,
      procedures,
      capturedProcedures,
    },
  };
}

/**
 * Merges imported procedures into the local library. Same id: the newer
 * updatedAt wins; ties keep the local copy (the one already reviewed here).
 * Imported procedures arrive review-flagged from parseTransferBundle and
 * stay that way — merging never promotes them.
 */
export function mergeProcedureLibraries(
  local: ProcedureLibrary,
  incoming: ProcedureLibrary,
  now: string = new Date().toISOString(),
): { library: ProcedureLibrary; added: number; updated: number; keptLocal: number } {
  const byId = new Map(local.procedures.map((p) => [p.id, p]));
  let added = 0;
  let updated = 0;
  let keptLocal = 0;
  for (const proc of incoming.procedures) {
    const existing = byId.get(proc.id);
    if (!existing) {
      byId.set(proc.id, proc);
      added++;
    } else if (proc.updatedAt > existing.updatedAt) {
      byId.set(proc.id, proc);
      updated++;
    } else {
      keptLocal++;
    }
  }
  return {
    library: normalizeProcedureLibrary({ version: 1, procedures: [...byId.values()], updatedAt: now }),
    added,
    updated,
    keptLocal,
  };
}

/** Merges captured playbooks by id; existing local copies win ties. */
export function mergeCapturedProcedures(
  local: readonly CapturedProcedure[],
  incoming: readonly CapturedProcedure[],
): { merged: CapturedProcedure[]; added: number; keptLocal: number } {
  const byId = new Map(local.map((p) => [p.id, p]));
  let added = 0;
  let keptLocal = 0;
  for (const proc of incoming) {
    if (byId.has(proc.id)) keptLocal++;
    else {
      byId.set(proc.id, proc);
      added++;
    }
  }
  return { merged: [...byId.values()].slice(0, MAX_BUNDLE_CAPTURED), added, keptLocal };
}

export const transferBundleFilename = (exportedAt: string): string =>
  `winkit-transfer-${exportedAt.slice(0, 10) || "bundle"}.json`;
