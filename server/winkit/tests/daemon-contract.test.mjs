import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { daemon } from "./helpers.mjs";
import * as registry from "../daemon/runs/registry.mjs";
import * as journal from "../daemon/runs/journal.mjs";

test("facade re-exports extracted modules identically", () => {
  for (const k of ["RunRegistry", "runRegistryFor", "activeRuns", "normalizeRunConcurrency", "providerFingerprint"])
    assert.equal(daemon[k], registry[k], k);
  for (const k of ["RunJournal", "RingBuffer", "slimRingPayload", "loadRunMeta", "pruneRunJournals", "runJournals"])
    assert.equal(daemon[k], journal[k], k);
  assert.equal(daemon.RUNS_DIR, journal.RUNS_DIR);
});

test("export surface characterized (710 names: + run messages, runner prompt, computer access, prompt-recorder probe)", () => {
  const names = Object.keys(daemon);
  assert.equal(names.length, 710);
  for (const k of ["ensureOperatorDesk", "mayUseComputer", "RUNNER_SYSTEM", "withUserMessages", "recordsFirstPrompt"]) assert.ok(k in daemon, k);
  for (const k of ["openRouterBootstrap", "persistentComputerDesk", "providerSetup", "providerSetupState", "removeProviderProfile", "routeIsFree", "saveCustomProvider"]) assert.ok(k in daemon, k);
  assert.ok("plugRunContexts" in daemon, "plugRunContexts");
  assert.ok("buildDashboardState" in daemon, "buildDashboardState");
  assert.ok("persistentComputerCdpPort" in daemon, "persistentComputerCdpPort");
  assert.ok("loadOperatorToken" in daemon, "loadOperatorToken");
  for (const k of ["runtimeSnapshotPath", "readRuntimeSnapshotFile", "writeRuntimeSnapshotFile", "runtimeStatusPayload", "safeRuntimeEgress", "safeOllamaHost"]) assert.ok(k in daemon, k);
  for (const k of ["resolveFamousJobDir", "runFamousJobRoute", "famousJobBusy"]) assert.ok(k in daemon, k);
  for (const k of ["importProviderKeys", "importProviderText", "promoteProviderBackup", "providerBackupCounts", "storeProviderImportUpload", "importProviderUpload", "executeProviderAction", "configureServerPool", "revealServerPoolKey"]) assert.ok(k in daemon, k);
  assert.ok("capOutputForTpm" in daemon, "capOutputForTpm");
  assert.ok("hydrateLtm" in daemon, "hydrateLtm");
  for (const k of ["buildSha", "normalizeBuildSha"]) assert.ok(k in daemon, k);
  for (const k of ["ensureDaemonLedger", "shutdownDaemonLedger", "daemonLedgerConfigured"])
    assert.ok(k in daemon, k);
  for (const k of ["sanitizeProxyPath", "hitlTakeOver", "ShadowCheckpointEngine", "clampCompute", "validateRequest", "resolveWorkspace", "dockerfileText", "entrypointText", "EMBEDDED_VM_FILES", "resolveModelCapabilities", "perceptionTier", "stripAnthropicImages", "PersistentRunEngine", "normalizePersistentSpec", "reducePersistentEvents", "readPersistentStore", "persistentStatus", "persistentActiveFor", "startPersistent", "stopPersistent", "pausePersistent", "resumePersistent", "persistentBoot", "PresenceTracker", "NotificationHub", "deriveResumeState", "resumePlan", "pauseLiveRun", "resumeLiveRun", "presence", "notifications", "notifyRunEvent", "pauseWorkspaceRuns", "resumeWorkspaceRuns", "resumeRunById", "sessionSnapshot", "sweepContinuity", "consumeApprovalGrant", "recordApprovalGrant", "approvalPayloadHash", "semanticApprovalPayload", "shellApprovalDispatch", "canonicalApprovalActionForRecord", "approvalTargetsFromArgs", "proxyApprovalTargets", "daemonHitlMode", "proxyApprovalAction", "readHelperProfile", "machinePresenceEnabled", "machinePresenceTick", "MACHINE_DEVICE_ID", "TURN_CAP_TOKENS", "brainStateSnapshot", "claudeRoutes", "cleanGeminiSchema", "cleanGeminiToolParameters", "computerScreenRoute", "proxyApprovalNeedsBody", "tokenPreflightCompact", "turnCapTokens", "vmLifecycle", "vncViewAllowed", "writeAttachmentFile", "runProviderPreflight", "enginePreflight", "effectiveNamespace", "callerOwnerForWorkspace", "clientAddressForRateLimit", "platformNamespaceAllows", "platformWorkspaceFor"])
    assert.ok(k in daemon, k);
});

test("generated Dockerfile/entrypoint shapes stable", () => {
  assert.match(daemon.dockerfileText(), /^FROM /m);
  assert.match(daemon.entrypointText(), /winkit/);
  assert.ok(Object.keys(daemon.EMBEDDED_VM_FILES).includes("scene.cjs"));
});

test("importing daemon does not listen (no side effects)", () => {
  const out = execFileSync(process.execPath, ["-e",
    "import('./public/winkit.mjs').then(()=>{console.log('imported');process.exit(0)})"],
    { cwd: new URL("..", import.meta.url).pathname, timeout: 15000, encoding: "utf8" });
  assert.match(out, /imported/);
});

test("embedded parity check script passes", () => {
  const out = execFileSync(process.execPath, ["scripts/sync-embedded-vm.mjs", "--check"],
    { cwd: new URL("..", import.meta.url).pathname, timeout: 15000, encoding: "utf8" });
  assert.match(out, /parity \(\d+ files\)/);
});
