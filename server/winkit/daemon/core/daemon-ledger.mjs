// Daemon lifecycle for the durable ResourceLedger. One process owns
// <dir>; startup configures only quotas with a real catalog/override
// source. Header observations may add dimensions later.
import fs from "node:fs";
import path from "node:path";
import { ResourceLedger } from "./resource-ledger.mjs";
import { quotaConfigFromResolved, resolveProviderQuota } from "./provider-quota-config.mjs";

export function defaultLedgerDir(home) {
  return path.join(home, "resource-ledger");
}

export async function openDaemonLedger({
  dir, overrides = null, now = Date.now, snapshotEvery = 250,
} = {}) {
  if (!dir) throw new Error("openDaemonLedger requires dir");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ledger = new ResourceLedger({ dir, now, snapshotEvery });
  const configured = [];
  const seeds = [
    { providerId: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free" },
    { providerId: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b" },
  ];
  for (const seed of seeds) {
    const resolved = resolveProviderQuota({
      candidate: seed, model: seed.model, overrides, now: now(),
    });
    const limits = quotaConfigFromResolved(resolved, { now: now() });
    if (!limits) continue;
    await ledger.configureProvider(resolved.providerId, limits);
    configured.push({ providerId: resolved.providerId, known: resolved.known, sources: resolved.sources });
  }
  if (overrides && typeof overrides.entries === "function") {
    for (const [host, limit] of overrides.entries()) {
      const resolved = resolveProviderQuota({
        candidate: { providerId: host, baseUrl: "https://" + host + "/" },
        overrides, now: now(),
      });
      const limits = quotaConfigFromResolved(resolved, { now: now() });
      if (!limits) continue;
      await ledger.configureProvider(resolved.providerId, limits);
      configured.push({ providerId: resolved.providerId, known: resolved.known, sources: resolved.sources });
    }
  }
  await ledger.sweepExpired();
  return { ledger, configured };
}

export async function closeDaemonLedger(ledger) {
  if (!ledger) return;
  await ledger.close();
}

export async function applyObservedQuota(ledger, resolved, { now = Date.now() } = {}) {
  if (!ledger || !resolved?.known?.length) return null;
  const limits = quotaConfigFromResolved(resolved, { now });
  if (!limits) return null;
  return ledger.configureProvider(resolved.providerId, limits);
}
