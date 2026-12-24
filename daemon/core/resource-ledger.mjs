// Durable, single-writer quota/resource reservation ledger for the Winkit daemon.
//
// This is the admission/accounting authority. QuotaPacer may still estimate
// rates and order work, but callers must reserve here before dispatch.
//
// Durability model:
// - one process owns <dir>/resource-ledger.lock (stale same-host PIDs are reclaimed)
// - mutations are serialized in-process and appended to an fsync'd hash-chain WAL
// - periodic atomic snapshots bound WAL growth
// - an interrupted DISPATCHED reservation recovers as UNCERTAIN and retains its
//   full reservation; an interrupted RESERVED reservation is safely released
//   because the dispatch marker must be durable before network I/O
//
// This is intentionally a single-daemon-process ledger, not a distributed DB.
// For multiple hosts, replace the storage adapter with a DB transaction plus
// row/advisory locks. Do not share this file over a network filesystem.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { writeFileAtomicSync } from "./atomic-files.mjs";

export const RESOURCE_LEDGER_VERSION = 1;
export const DEFAULT_SNAPSHOT_EVERY = 250;
export const DEFAULT_RESERVATION_TTL_MS = 30_000;
export const DEFAULT_UNCERTAIN_AFTER_MS = 30_000;
export const DEFAULT_TERMINAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_SAFETY_FRACTION = 0;
export const ZERO_HASH = "0".repeat(64);

const TERMINAL = new Set(["SETTLED", "RELEASED"]);
const ACTIVE = new Set(["RESERVED", "DISPATCHED", "UNCERTAIN"]);
const METRICS = new Set(["rpm", "rpd", "tpm", "tokens", "money_micro", "custom"]);
const INTEGER_METRICS = new Set(["rpm", "rpd", "tpm", "tokens", "money_micro"]);
const SETTLEMENT_TIME_METRICS = new Set(["tpm", "tokens", "money_micro"]);

function assertString(value, name, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(`${name} must be a non-empty string (max ${max})`);
  }
  return value;
}

function finiteNonNegative(value, name) {
  if (!Number.isFinite(value) || value < 0 || Object.is(value, -0)) {
    throw new RangeError(`${name} must be finite and >= 0 (negative zero is not allowed)`);
  }
  return value;
}

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new TypeError("ledger values must use finite non-negative-zero numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value) && Object.keys(value).length === value.length) {
    return `[${Array.from(value, canonicalJson).join(",")}]`;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype &&
      !Object.getOwnPropertySymbols(value).length) {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new TypeError("ledger values must be plain JSON data");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function syncParent(file) {
  if (process.platform === "win32") return;
  const fd = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function procStartTicks(pid) {
  if (process.platform !== "linux") return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    if (end < 0) return null;
    // The suffix starts at field 3; starttime is field 22 (index 19).
    return stat.slice(end + 1).trim().split(/\s+/)[19] ?? null;
  } catch { return null; }
}

function pidIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

function validateQuotaSpec(input) {
  const key = assertString(input?.key, "quota.key");
  const metric = assertString(input?.metric ?? "custom", "quota.metric", 32);
  if (!METRICS.has(metric)) throw new TypeError(`unsupported quota metric: ${metric}`);
  const capacity = finiteNonNegative(Number(input.capacity), "quota.capacity");
  if (!(capacity > 0)) throw new RangeError("quota.capacity must be > 0");
  if (INTEGER_METRICS.has(metric) && !Number.isSafeInteger(capacity)) {
    throw new RangeError(`quota.capacity for ${metric} must be a safe integer`);
  }
  const windowMs = finiteNonNegative(Number(input.windowMs), "quota.windowMs");
  if (!(windowMs > 0)) throw new RangeError("quota.windowMs must be > 0");
  const windowType = input.windowType ?? "sliding";
  if (windowType !== "sliding" && windowType !== "fixed") {
    throw new TypeError("quota.windowType must be sliding or fixed");
  }
  const anchorAtMs = Number(input.anchorAtMs ?? 0);
  if (!Number.isFinite(Number(input.updatedAtMs ?? Date.now()))) {
    throw new RangeError("quota.updatedAtMs must be finite");
  }
  if (!Number.isFinite(anchorAtMs)) {
    throw new RangeError("quota.anchorAtMs must be finite");
  }
  const safetyFraction = Number(input.safetyFraction ?? DEFAULT_SAFETY_FRACTION);
  if (!(Number.isFinite(safetyFraction) && safetyFraction >= 0 && safetyFraction < 1)) {
    throw new RangeError("quota.safetyFraction must be in [0, 1)");
  }
  const safetyUnits = finiteNonNegative(Number(input.safetyUnits ?? 0), "quota.safetyUnits");
  if (safetyUnits >= capacity) throw new RangeError("quota.safetyUnits must be less than capacity");
  if (INTEGER_METRICS.has(metric) && !Number.isSafeInteger(safetyUnits)) {
    throw new RangeError(`quota.safetyUnits for ${metric} must be a safe integer`);
  }
  return {
    key,
    providerId: input.providerId == null ? null : assertString(input.providerId, "quota.providerId", 128).trim().toLowerCase(),
    metric,
    capacity,
    windowMs,
    windowType,
    anchorAtMs,
    safetyFraction,
    safetyUnits,
    resetAtMs: input.resetAtMs == null ? null : finiteNonNegative(Number(input.resetAtMs), "quota.resetAtMs"),
    updatedAtMs: Number(input.updatedAtMs ?? Date.now()),
  };
}

function normalizeResources(resources) {
  if (!Array.isArray(resources) || resources.length === 0) {
    throw new TypeError("resources must be a non-empty array");
  }
  const seen = new Set();
  return resources.map((resource) => {
    const key = assertString(resource?.key, "resource.key");
    if (seen.has(key)) throw new TypeError(`duplicate resource key: ${key}`);
    seen.add(key);
    const amount = finiteNonNegative(Number(resource.amount), `resource ${key} amount`);
    if (!(amount > 0)) throw new RangeError(`resource ${key} amount must be > 0`);
    return { key, amount };
  }).sort((a, b) => a.key.localeCompare(b.key));
}

function normalizeActuals(actuals) {
  if (actuals == null) return [];
  if (!Array.isArray(actuals)) throw new TypeError("actuals must be an array");
  const seen = new Set();
  return actuals.map((entry) => {
    const key = assertString(entry?.key, "actual.key");
    if (seen.has(key)) throw new TypeError(`duplicate actual resource key: ${key}`);
    seen.add(key);
    return { key, amount: finiteNonNegative(Number(entry.amount), `actual ${key} amount`) };
  }).sort((a, b) => a.key.localeCompare(b.key));
}

function usableQuotaCapacity(spec) {
  const fractionalReserve = INTEGER_METRICS.has(spec.metric)
    ? Math.floor(spec.capacity * spec.safetyFraction)
    : spec.capacity * spec.safetyFraction;
  return Math.max(0, spec.capacity - fractionalReserve - spec.safetyUnits);
}

export function providerQuotaKey(providerId, metric) {
  return `provider:${assertString(providerId, "providerId", 128).trim().toLowerCase()}:${assertString(metric, "metric", 32).trim().toLowerCase()}`;
}

/**
 * Build conventional provider quota dimensions without guessing reset semantics.
 * Supply the provider's observed/declared capacities and the exact next daily
 * reset when it uses a fixed daily window. Without resetAtMs, RPD is rolling 24h.
 */
export function providerQuotaSpecs(providerId, {
  rpm = null,
  rpd = null,
  tpm = null,
  dailyResetAtMs = null,
  now = Date.now(),
  safetyFraction = 0.05,
} = {}) {
  const id = assertString(providerId, "providerId", 128).trim().toLowerCase();
  if (!Number.isFinite(now)) throw new RangeError("provider quota observation time must be finite");
  if (dailyResetAtMs != null && !(Number.isFinite(Number(dailyResetAtMs)) && Number(dailyResetAtMs) > now)) {
    throw new RangeError("dailyResetAtMs must be the provider's next reset in the future");
  }
  const specs = [];
  if (rpm != null) specs.push({
    key: providerQuotaKey(id, "rpm"), providerId: id, metric: "rpm",
    capacity: Number(rpm), windowMs: 60_000, windowType: "sliding",
    safetyFraction, updatedAtMs: now,
  });
  if (rpd != null) {
    const fixed = dailyResetAtMs != null;
    const windowMs = 86_400_000;
    specs.push({
      key: providerQuotaKey(id, "rpd"), providerId: id, metric: "rpd",
      capacity: Number(rpd), windowMs,
      windowType: fixed ? "fixed" : "sliding",
      anchorAtMs: fixed ? Number(dailyResetAtMs) - windowMs : 0,
      resetAtMs: fixed ? Number(dailyResetAtMs) : null,
      safetyFraction, updatedAtMs: now,
    });
  }
  if (tpm != null) specs.push({
    key: providerQuotaKey(id, "tpm"), providerId: id, metric: "tpm",
    capacity: Number(tpm), windowMs: 60_000, windowType: "sliding",
    safetyFraction, updatedAtMs: now,
  });
  return specs.map(validateQuotaSpec);
}

function lockOwnerIsLive(owner, hostname) {
  if (!owner || owner.hostname !== hostname || !pidIsAlive(owner.pid)) return false;
  const currentStart = procStartTicks(owner.pid);
  // On Linux the kernel start time disambiguates a recycled PID. This matters
  // most inside a container, where every generation's init is PID 1: a
  // different start time means a different container, so the old lock is dead.
  if (owner.processStartTicks && currentStart && owner.processStartTicks !== currentStart) return false;
  return true;
}

function safeReadJson(file) {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text);
}

/** A serialized, durable quota ledger. One instance owns the directory. */
export class ResourceLedger {
  constructor({
    dir,
    now = Date.now,
    snapshotEvery = DEFAULT_SNAPSHOT_EVERY,
    reservationTtlMs = DEFAULT_RESERVATION_TTL_MS,
    uncertainAfterMs = DEFAULT_UNCERTAIN_AFTER_MS,
    terminalRetentionMs = DEFAULT_TERMINAL_RETENTION_MS,
    allowDockerHostReclaim = process.env.WINKIT_RUNNER === "1" || fs.existsSync("/.dockerenv"),
  } = {}) {
    if (!dir) throw new Error("ResourceLedger requires dir");
    if (typeof now !== "function") throw new TypeError("now must be a function");
    if (!Number.isSafeInteger(snapshotEvery) || snapshotEvery < 1) throw new RangeError("snapshotEvery must be >= 1");
    if (!(reservationTtlMs > 0) || !Number.isFinite(reservationTtlMs)) throw new RangeError("reservationTtlMs must be > 0");
    if (!(uncertainAfterMs > 0) || !Number.isFinite(uncertainAfterMs)) throw new RangeError("uncertainAfterMs must be > 0");
    if (!(terminalRetentionMs > 0) || !Number.isFinite(terminalRetentionMs)) throw new RangeError("terminalRetentionMs must be > 0");

    this.dir = path.resolve(dir);
    this.now = now;
    this.snapshotEvery = snapshotEvery;
    this.reservationTtlMs = reservationTtlMs;
    this.uncertainAfterMs = uncertainAfterMs;
    this.terminalRetentionMs = terminalRetentionMs;
    this.allowDockerHostReclaim = allowDockerHostReclaim === true;
    this.hostname = os.hostname();
    this.nonce = crypto.randomUUID();
    this.lockFd = null;
    this.logFd = null;
    this.closed = false;
    this.poisoned = false;
    this.queue = Promise.resolve();

    this.logFile = path.join(this.dir, "resource-ledger.ndjson");
    this.snapshotFile = path.join(this.dir, "resource-ledger.snapshot.json");
    this.lockFile = path.join(this.dir, "resource-ledger.lock");
    this.reaperLockFile = path.join(this.dir, "resource-ledger.reaper.lock");
    this.closing = false;

    this.seq = 0;
    this.head = ZERO_HASH;
    this.quotas = new Map();
    this.reservations = new Map();
    this.idempotency = new Map();
    this.usageEvents = new Map();
    this.usageSeedIds = new Set();

    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      this.#acquireProcessLock();
      this.#loadSnapshot();
      const existed = fs.existsSync(this.logFile);
      this.logFd = fs.openSync(this.logFile, "a+", 0o600);
      try { fs.fchmodSync(this.logFd, 0o600); } catch {}
      if (!existed) syncParent(this.logFile);
      this.#loadWal();
      this.#recoverInterrupted();
    } catch (error) {
      this.#releaseProcessLock();
      if (this.logFd != null) { try { fs.closeSync(this.logFd); } catch {} this.logFd = null; }
      throw error;
    }
  }

  #acquireProcessLock() {
    const owner = {
      pid: process.pid,
      hostname: this.hostname,
      processStartTicks: procStartTicks(process.pid),
      startedAtMs: this.now(),
      nonce: this.nonce,
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const fd = fs.openSync(this.lockFile, "wx", 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify(owner));
          fs.fsyncSync(fd);
          syncParent(this.lockFile);
        } catch (error) {
          try { fs.closeSync(fd); } catch {}
          try { fs.unlinkSync(this.lockFile); } catch {}
          throw error;
        }
        this.lockFd = fd;
        return;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        let existing;
        try { existing = safeReadJson(this.lockFile); }
        catch { throw new Error("RESOURCE_LEDGER_LOCK_CORRUPT: inspect lock file and confirm no live writer before removal"); }
        if (existing.hostname !== this.hostname) {
          // A recreated Docker container gets a fresh hostname and runs the
          // daemon as PID 1, so the previous container's lock can look
          // "remote" even though it is a dead generation on this same volume.
          // Only reclaim that narrow shape, and only when explicitly allowed.
          const reclaimable = this.allowDockerHostReclaim &&
            /^[0-9a-f]{12}$/.test(String(existing.hostname || "")) &&
            existing.pid === 1;
          if (!reclaimable) {
            throw new Error(`RESOURCE_LEDGER_LOCKED_REMOTE: owner host ${existing.hostname}`);
          }
        } else if (lockOwnerIsLive(existing, this.hostname)) {
          throw new Error(`RESOURCE_LEDGER_ALREADY_LOCKED: pid ${existing.pid}`);
        }
        // Serialize stale-lock reclamation. Without this second O_EXCL lock,
        // two reclaimers could both read the stale owner and the slower one
        // might unlink the faster one's newly-created live lock.
        let reaperFd;
        try { reaperFd = fs.openSync(this.reaperLockFile, "wx", 0o600); }
        catch (reaperError) {
          if (reaperError?.code === "EEXIST") {
            let reaper;
            try { reaper = safeReadJson(this.reaperLockFile); }
            catch { throw new Error("RESOURCE_LEDGER_REAPER_LOCK_CORRUPT: inspect before removal"); }
            if (!lockOwnerIsLive(reaper, this.hostname)) {
              throw new Error("RESOURCE_LEDGER_REAPER_STALE: confirm no writer/reclaimer is active, then remove the stale reaper lock");
            }
            throw new Error(`RESOURCE_LEDGER_RECLAIM_IN_PROGRESS: pid ${reaper.pid}`);
          }
          throw reaperError;
        }
        try {
          const reaperOwner = {
            pid: process.pid,
            hostname: this.hostname,
            processStartTicks: procStartTicks(process.pid),
            startedAtMs: this.now(),
            nonce: this.nonce,
          };
          fs.writeFileSync(reaperFd, JSON.stringify(reaperOwner));
          fs.fsyncSync(reaperFd);
          let check;
          try { check = safeReadJson(this.lockFile); }
          catch (readError) { if (readError?.code === "ENOENT") continue; throw readError; }
          if (check.nonce !== existing.nonce || check.pid !== existing.pid) continue;
          if (lockOwnerIsLive(check, this.hostname)) {
            throw new Error(`RESOURCE_LEDGER_ALREADY_LOCKED: pid ${check.pid}`);
          }
          fs.unlinkSync(this.lockFile);
          syncParent(this.lockFile);
        } finally {
          try { fs.closeSync(reaperFd); } catch {}
          try { fs.unlinkSync(this.reaperLockFile); syncParent(this.reaperLockFile); } catch {}
        }
      }
    }
    throw new Error("RESOURCE_LEDGER_LOCK_RETRY_EXHAUSTED");
  }

  #releaseProcessLock() {
    if (this.lockFd != null) { try { fs.closeSync(this.lockFd); } catch {} this.lockFd = null; }
    try {
      const existing = safeReadJson(this.lockFile);
      if (existing.nonce === this.nonce && existing.pid === process.pid) {
        fs.unlinkSync(this.lockFile);
        syncParent(this.lockFile);
      }
    } catch {}
  }

  #loadSnapshot() {
    if (!fs.existsSync(this.snapshotFile)) return;
    let snapshot;
    try { snapshot = safeReadJson(this.snapshotFile); }
    catch { throw new Error("RESOURCE_LEDGER_SNAPSHOT_CORRUPT: refusing to start"); }
    const { snapshotHash, ...snapshotBody } = snapshot ?? {};
    if (snapshot?.version !== RESOURCE_LEDGER_VERSION ||
        !Number.isSafeInteger(snapshot.seq) || snapshot.seq < 0 ||
        !/^[0-9a-f]{64}$/.test(snapshot.head ?? "") ||
        !/^[0-9a-f]{64}$/.test(snapshotHash ?? "") ||
        snapshotHash !== sha256(canonicalJson(snapshotBody))) {
      throw new Error("RESOURCE_LEDGER_SNAPSHOT_INVALID: refusing to start");
    }
    const state = snapshot.state;
    if (!state || !Array.isArray(state.quotas) || !Array.isArray(state.reservations) ||
        !Array.isArray(state.idempotency) || !Array.isArray(state.usageEvents) ||
        !Array.isArray(state.usageSeedIds ?? [])) {
      throw new Error("RESOURCE_LEDGER_SNAPSHOT_INVALID_STATE: refusing to start");
    }
    this.seq = snapshot.seq;
    this.head = snapshot.head;
    this.quotas = new Map(state.quotas.map(([k, v]) => [k, validateQuotaSpec(v)]));
    this.reservations = new Map(state.reservations.map(([k, v]) => [k, clone(v)]));
    this.idempotency = new Map(state.idempotency.map(([k, v]) => [k, clone(v)]));
    this.usageEvents = new Map(state.usageEvents.map(([k, v]) => [k, clone(v)]));
    this.usageSeedIds = new Set(state.usageSeedIds ?? []);
  }

  #loadWal() {
    let raw;
    try { raw = fs.readFileSync(this.logFile); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    if (!raw.length) return;

    const newline = raw.lastIndexOf(10);
    if (newline !== raw.length - 1) {
      // Only an unterminated tail is uncommitted. A malformed complete line
      // is corruption and fails closed below.
      const keep = newline + 1;
      fs.ftruncateSync(this.logFd, keep);
      fs.fsyncSync(this.logFd);
      raw = raw.subarray(0, keep);
    }
    const lines = raw.toString("utf8").split("\n").filter(Boolean);
    if (!lines.length) return;

    const snapshotSeq = this.seq;
    const snapshotHead = this.head;
    let expectedSeq;
    let chainHead;
    let sawSnapshotBoundary = snapshotSeq === 0;
    let first;
    try { first = JSON.parse(lines[0]); }
    catch { throw new Error("RESOURCE_LEDGER_WAL_CORRUPT: malformed first record"); }
    if (snapshotSeq === 0) {
      expectedSeq = 1;
      chainHead = ZERO_HASH;
      if (first.seq !== 1) throw new Error("RESOURCE_LEDGER_WAL_GAP: first sequence must be 1");
    } else if (first.seq === 1) {
      // Crash after snapshot rename but before WAL truncation: verify the old
      // prefix; snapshot remains authoritative for all events <= snapshotSeq.
      expectedSeq = 1;
      chainHead = ZERO_HASH;
    } else if (first.seq === snapshotSeq + 1) {
      expectedSeq = snapshotSeq + 1;
      chainHead = snapshotHead;
      sawSnapshotBoundary = true;
    } else {
      throw new Error("RESOURCE_LEDGER_WAL_ANCHOR_MISMATCH: refusing to start");
    }

    let lastSeen = expectedSeq - 1;
    for (const line of lines) {
      let record;
      try { record = JSON.parse(line); }
      catch { throw new Error("RESOURCE_LEDGER_WAL_CORRUPT: malformed complete record"); }
      const { hash, ...body } = record ?? {};
      if (body.version !== RESOURCE_LEDGER_VERSION || body.seq !== expectedSeq ||
          body.prevHash !== chainHead || !/^[0-9a-f]{64}$/.test(hash ?? "") ||
          hash !== sha256(chainHead + canonicalJson(body))) {
        throw new Error(`RESOURCE_LEDGER_WAL_INTEGRITY: invalid event at sequence ${body.seq ?? "?"}`);
      }
      chainHead = hash;
      lastSeen = body.seq;
      if (body.seq === snapshotSeq) {
        if (hash !== snapshotHead) throw new Error("RESOURCE_LEDGER_SNAPSHOT_WAL_DIVERGENCE");
        sawSnapshotBoundary = true;
      }
      if (body.seq > snapshotSeq) this.#applyEvent(body.type, body.payload, body.atMs);
      expectedSeq++;
    }

    if (snapshotSeq > 0 && lastSeen <= snapshotSeq) {
      // Old prefix survived a crash during compaction. Snapshot already has
      // its state; clear that stale prefix before the next append.
      fs.ftruncateSync(this.logFd, 0);
      fs.fsyncSync(this.logFd);
      return;
    }
    if (snapshotSeq > 0 && !sawSnapshotBoundary) {
      throw new Error("RESOURCE_LEDGER_SNAPSHOT_BOUNDARY_MISSING");
    }
    this.seq = lastSeen > snapshotSeq ? lastSeen : snapshotSeq;
    this.head = lastSeen > snapshotSeq ? chainHead : snapshotHead;
  }

  #snapshotState() {
    const body = {
      version: RESOURCE_LEDGER_VERSION,
      seq: this.seq,
      head: this.head,
      state: {
        quotas: [...this.quotas].sort(([a], [b]) => a.localeCompare(b)),
        reservations: [...this.reservations].sort(([a], [b]) => a.localeCompare(b)),
        idempotency: [...this.idempotency].sort(([a], [b]) => a.localeCompare(b)),
        usageEvents: [...this.usageEvents].sort(([a], [b]) => a.localeCompare(b)),
        usageSeedIds: [...this.usageSeedIds].sort(),
      },
    };
    return { ...body, snapshotHash: sha256(canonicalJson(body)) };
  }

  #compact() {
    const snapshot = this.#snapshotState();
    writeFileAtomicSync(this.snapshotFile, JSON.stringify(snapshot), { mode: 0o600 });
    syncParent(this.snapshotFile);
    fs.ftruncateSync(this.logFd, 0);
    fs.fsyncSync(this.logFd);
  }

  #pruneUsage(now = this.now()) {
    for (const [key, events] of this.usageEvents) {
      const spec = this.quotas.get(key);
      if (!spec) { this.usageEvents.delete(key); continue; }
      const cutoff = now - spec.windowMs;
      const kept = events.filter((event) => event.atMs >= cutoff);
      for (const expired of events) {
        if (expired.atMs < cutoff && expired.external && expired.reservationId?.startsWith("external:")) {
          this.usageSeedIds.delete(expired.reservationId.slice("external:".length));
        }
      }
      if (kept.length) this.usageEvents.set(key, kept);
      else this.usageEvents.delete(key);
    }
  }

  #pruneTerminalHistory(now = this.now()) {
    const cutoff = now - this.terminalRetentionMs;
    for (const [idempotencyHash, entry] of this.idempotency) {
      const reservation = this.reservations.get(entry.reservationId);
      if (!reservation) {
        if (entry.createdAtMs < cutoff) this.idempotency.delete(idempotencyHash);
        continue;
      }
      const terminalAt = reservation.completedAtMs ?? entry.createdAtMs;
      if (TERMINAL.has(reservation.status) && terminalAt < cutoff) {
        this.reservations.delete(reservation.id);
        this.idempotency.delete(idempotencyHash);
      }
    }
  }

  #pruneState(now = this.now()) {
    this.#pruneUsage(now);
    this.#pruneTerminalHistory(now);
  }

  #applyEvent(type, payload, eventAtMs = this.now()) {
    switch (type) {
      case "QUOTA_SET":
        this.quotas.set(payload.spec.key, validateQuotaSpec(payload.spec));
        break;
      case "QUOTA_REMOVE":
        this.quotas.delete(payload.key);
        this.usageEvents.delete(payload.key);
        break;
      case "SEED_USAGE": {
        if (this.usageSeedIds.has(payload.seedId)) throw new Error("duplicate external usage seed in WAL");
        const events = this.usageEvents.get(payload.key) ?? [];
        events.push({
          atMs: payload.observedAtMs,
          amount: payload.amount,
          reservationId: `external:${payload.seedId}`,
          external: true,
          source: payload.source,
        });
        this.usageEvents.set(payload.key, events);
        this.usageSeedIds.add(payload.seedId);
        break;
      }
      case "RESERVE": {
        this.reservations.set(payload.reservation.id, clone(payload.reservation));
        this.idempotency.set(payload.idempotencyHash, {
          fingerprint: payload.reservation.fingerprint,
          reservationId: payload.reservation.id,
          createdAtMs: payload.reservation.createdAtMs,
        });
        break;
      }
      case "DISPATCH": {
        const reservation = this.reservations.get(payload.reservationId);
        if (!reservation) throw new Error("WAL dispatch references missing reservation");
        reservation.status = "DISPATCHED";
        reservation.dispatchedAtMs = payload.atMs;
        break;
      }
      case "SETTLE": {
        const reservation = this.reservations.get(payload.reservationId);
        if (!reservation) throw new Error("WAL settlement references missing reservation");
        this.#applySettlement(reservation, payload.actuals, payload.atMs, payload.evidenceId ?? null);
        break;
      }
      case "RELEASE": {
        const reservation = this.reservations.get(payload.reservationId);
        if (!reservation) throw new Error("WAL release references missing reservation");
        reservation.status = "RELEASED";
        reservation.completedAtMs = payload.atMs;
        reservation.releaseReason = payload.reason;
        reservation.evidenceId = payload.evidenceId ?? null;
        break;
      }
      case "UNCERTAIN": {
        const reservation = this.reservations.get(payload.reservationId);
        if (!reservation) throw new Error("WAL uncertainty references missing reservation");
        reservation.status = "UNCERTAIN";
        reservation.uncertainAtMs = payload.atMs;
        reservation.uncertainReason = payload.reason;
        break;
      }
      default:
        throw new Error(`unknown resource-ledger event: ${type}`);
    }
    this.#pruneState(eventAtMs);
  }

  #applySettlement(reservation, actuals, atMs, evidenceId = null) {
    const actualMap = new Map(actuals.map((x) => [x.key, x.amount]));
    const reservedKeys = new Set();
    const dispatchedAtMs = Number.isFinite(reservation.dispatchedAtMs)
      ? reservation.dispatchedAtMs
      : reservation.createdAtMs;

    for (const reserved of reservation.resources) {
      reservedKeys.add(reserved.key);
      const amount = actualMap.has(reserved.key) ? actualMap.get(reserved.key) : reserved.amount;
      if (amount <= 0) continue;
      const spec = this.quotas.get(reserved.key);
      // RPM/RPD are request events and are charged at dispatch. TPM/tokens
      // are settled as one aggregate at completion; while in flight their
      // full reservation is held in the current window.
      const occurredAtMs = SETTLEMENT_TIME_METRICS.has(spec?.metric)
        ? atMs : dispatchedAtMs;
      const events = this.usageEvents.get(reserved.key) ?? [];
      events.push({ atMs: occurredAtMs, amount, reservationId: reservation.id });
      this.usageEvents.set(reserved.key, events);
    }

    for (const actual of actuals) {
      if (reservedKeys.has(actual.key) || actual.amount <= 0) continue;
      const spec = this.quotas.get(actual.key);
      const occurredAtMs = SETTLEMENT_TIME_METRICS.has(spec?.metric) ? atMs : dispatchedAtMs;
      const events = this.usageEvents.get(actual.key) ?? [];
      events.push({ atMs: occurredAtMs, amount: actual.amount, reservationId: reservation.id, overrun: true });
      this.usageEvents.set(actual.key, events);
    }

    reservation.status = "SETTLED";
    reservation.actuals = clone(actuals);
    reservation.completedAtMs = atMs;
    reservation.evidenceId = evidenceId;
    reservation.overrun = reservation.resources.some((reserved) =>
      actualMap.has(reserved.key) && actualMap.get(reserved.key) > reserved.amount)
      || actuals.some((actual) => !reservedKeys.has(actual.key) && actual.amount > 0);
  }

  #recoverInterrupted() {
    const now = this.now();
    for (const reservation of this.reservations.values()) {
      if (reservation.status === "RESERVED") {
        this.#commit("RELEASE", {
          reservationId: reservation.id,
          reason: "recovered-undispatched-after-restart",
          evidenceId: "LOCAL_WAL_PROVES_NO_DISPATCH_MARKER",
          atMs: now,
        });
      } else if (reservation.status === "DISPATCHED") {
        this.#commit("UNCERTAIN", {
          reservationId: reservation.id,
          reason: "process-restarted-after-dispatch-marker",
          atMs: now,
        });
      }
    }
  }

  #commit(type, payload) {
    this.#assertOpen();
    const body = {
      version: RESOURCE_LEDGER_VERSION,
      seq: this.seq + 1,
      atMs: this.now(),
      type,
      payload,
      prevHash: this.head,
    };
    const hash = sha256(this.head + canonicalJson(body));
    const record = { ...body, hash };
    const line = Buffer.from(JSON.stringify(record) + "\n", "utf8");
    try {
      let offset = 0;
      while (offset < line.length) {
        const written = fs.writeSync(this.logFd, line, offset, line.length - offset, null);
        if (written <= 0) throw new Error("zero-byte WAL write");
        offset += written;
      }
      fs.fsyncSync(this.logFd);
    } catch (error) {
      this.poisoned = true;
      throw new Error(`RESOURCE_LEDGER_DURABILITY_FAILURE: ${error?.message ?? error}`);
    }
    try {
      this.#applyEvent(type, payload, body.atMs);
      this.seq = body.seq;
      this.head = hash;
      if (this.seq % this.snapshotEvery === 0) this.#compact();
    } catch (error) {
      this.poisoned = true;
      throw new Error(`RESOURCE_LEDGER_APPLY_FAILURE: ${error?.message ?? error}`);
    }
    return record;
  }

  #assertOpen() {
    if (this.closed) throw new Error("RESOURCE_LEDGER_CLOSED");
    if (this.poisoned) throw new Error("RESOURCE_LEDGER_POISONED: restart and recover from durable log");
  }

  async #exclusive(fn) {
    if (this.closing) throw new Error("RESOURCE_LEDGER_CLOSING");
    this.#assertOpen();
    const previous = this.queue;
    let release;
    this.queue = new Promise((resolve) => { release = resolve; });
    await previous;
    try { this.#assertOpen(); return await fn(); }
    finally { release(); }
  }

  #windowBounds(spec, nowMs) {
    if (spec.windowType === "fixed") {
      const index = Math.floor((nowMs - spec.anchorAtMs) / spec.windowMs);
      const start = spec.anchorAtMs + index * spec.windowMs;
      return { startMs: start, endMs: start + spec.windowMs };
    }
    return { startMs: nowMs - spec.windowMs, endMs: nowMs };
  }

  #isInWindow(spec, atMs, nowMs) {
    const bounds = this.#windowBounds(spec, nowMs);
    if (spec.windowType === "fixed") return atMs >= bounds.startMs && atMs < bounds.endMs;
    return atMs > bounds.startMs && atMs <= bounds.endMs;
  }

  #usage(key, nowMs, excludeReservationId = null) {
    const spec = this.quotas.get(key);
    if (!spec) return { used: 0, held: 0, total: 0 };
    let used = 0;
    let external = 0;
    for (const event of this.usageEvents.get(key) ?? []) {
      if (!this.#isInWindow(spec, event.atMs, nowMs)) continue;
      if (event.external) external += event.amount;
      else used += event.amount;
    }
    let held = 0;
    for (const reservation of this.reservations.values()) {
      if (reservation.id === excludeReservationId || !ACTIVE.has(reservation.status)) continue;
      const resource = reservation.resources.find((x) => x.key === key);
      if (!resource) continue;
      const specMetric = spec.metric;
      const atMs = reservation.status === "RESERVED" ||
        (SETTLEMENT_TIME_METRICS.has(specMetric) && ACTIVE.has(reservation.status))
        ? nowMs
        : (reservation.dispatchedAtMs ?? reservation.createdAtMs);
      if (this.#isInWindow(spec, atMs, nowMs)) held += resource.amount;
    }
    return { used, external, held, total: used + external + held };
  }

  #checkResources(resources, nowMs, excludeReservationId = null) {
    const blockers = [];
    for (const resource of resources) {
      const spec = this.quotas.get(resource.key);
      if (!spec) {
        blockers.push({ key: resource.key, reason: "UNKNOWN_QUOTA" });
        continue;
      }
      const usage = this.#usage(resource.key, nowMs, excludeReservationId);
      const reservedCapacity = usableQuotaCapacity(spec);
      const available = Math.max(0, reservedCapacity - usage.total);
      if (resource.amount > available) blockers.push({
        key: resource.key,
        reason: "QUOTA_EXCEEDED",
        requested: resource.amount,
        available,
        capacity: spec.capacity,
        usage: usage.used,
        externalUsed: usage.external,
        held: usage.held,
        total: usage.total,
      });
    }
    return { feasible: blockers.length === 0, blockers };
  }

  /** Configure/replace one provider quota dimension. Existing reservations remain held. */
  async configureQuota(input) {
    const spec = validateQuotaSpec(input);
    return this.#exclusive(async () => {
      this.#commit("QUOTA_SET", { spec });
      return clone(spec);
    });
  }

  async configureProvider(providerId, limits) {
    const specs = providerQuotaSpecs(providerId, { ...limits, now: this.now() });
    return this.#exclusive(async () => {
      for (const spec of specs) this.#commit("QUOTA_SET", { spec });
      return specs.map(clone);
    });
  }

  /**
   * Seed quota consumed outside this ledger at startup. Call once per quota
   * dimension before dispatching any work, using a fresh provider quota
   * snapshot. The seed is conservatively timestamped at observation time.
   */
  async seedExternalUsage({ key, amount, seedId, source = "provider-quota-snapshot", observedAtMs = this.now() } = {}) {
    key = assertString(key, "quota key");
    seedId = assertString(seedId, "seedId", 512);
    source = assertString(source, "source", 128);
    amount = finiteNonNegative(Number(amount), "external usage amount");
    observedAtMs = finiteNonNegative(Number(observedAtMs), "observedAtMs");
    if (amount === 0) return { seeded: false, duplicate: false, reason: "ZERO_USAGE" };
    const seedHash = sha256(seedId);
    return this.#exclusive(async () => {
      const spec = this.quotas.get(key);
      if (!spec) throw new Error(`RESOURCE_LEDGER_UNKNOWN_QUOTA:${key}`);
      if (observedAtMs > this.now()) throw new RangeError("observedAtMs cannot be in the future");
      if (INTEGER_METRICS.has(spec.metric) && !Number.isSafeInteger(amount)) {
        throw new RangeError(`external usage for ${spec.metric} must be a safe integer`);
      }
      if (this.usageSeedIds.has(seedHash)) return { seeded: false, duplicate: true };
      const existing = this.usageEvents.get(key) ?? [];
      if (existing.length ||
          [...this.reservations.values()].some(r => ACTIVE.has(r.status) && r.resources.some(x => x.key === key))) {
        throw new Error("RESOURCE_LEDGER_EXTERNAL_SEED_MUST_PRECEDE_LOCAL_USAGE");
      }
      this.#commit("SEED_USAGE", {
        key, amount, seedId: seedHash, source, observedAtMs,
      });
      return { seeded: true, duplicate: false, key, amount, observedAtMs };
    });
  }

  async removeQuota(key) {
    assertString(key, "quota key");
    return this.#exclusive(async () => {
      const outstanding = [...this.reservations.values()].some((reservation) =>
        ACTIVE.has(reservation.status) && reservation.resources.some((r) => r.key === key));
      if (outstanding) throw new Error("RESOURCE_LEDGER_QUOTA_HAS_OUTSTANDING_RESERVATIONS");
      if (!this.quotas.has(key)) return false;
      this.#commit("QUOTA_REMOVE", { key });
      return true;
    });
  }

  /**
   * Atomically reserve all resource dimensions or none. Idempotency keys are
   * bound to their first request while the terminal record is retained. The
   * default terminal retention is 30 days; callers must use unique attempt keys.
   */
  async reserveAtomic({
    runId,
    idempotencyKey,
    resources,
    purpose = "MODEL_CALL",
    reservationId = crypto.randomUUID(),
    ttlMs = this.reservationTtlMs,
    metadata = {},
  } = {}) {
    runId = assertString(runId, "runId", 128);
    idempotencyKey = assertString(idempotencyKey, "idempotencyKey", 512);
    purpose = assertString(purpose, "purpose", 64);
    reservationId = assertString(reservationId, "reservationId", 128);
    const normalized = normalizeResources(resources);
    if (!(Number.isFinite(ttlMs) && ttlMs > 0)) throw new RangeError("ttlMs must be > 0");
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
        Object.getPrototypeOf(metadata) !== Object.prototype) {
      throw new TypeError("reservation metadata must be a plain JSON object");
    }
    const metadataJson = canonicalJson(metadata);
    if (Buffer.byteLength(metadataJson, "utf8") > 64 * 1024) {
      throw new RangeError("reservation metadata exceeds 64 KiB");
    }
    const fingerprint = sha256(canonicalJson({ runId, purpose, resources: normalized, metadata }));
    const idempotencyHash = sha256(idempotencyKey);

    return this.#exclusive(async () => {
      const prior = this.idempotency.get(idempotencyHash);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new Error("RESOURCE_LEDGER_IDEMPOTENCY_CONFLICT");
        const existing = this.reservations.get(prior.reservationId);
        const dispatchEligible = existing?.status === "RESERVED";
        return {
          accepted: dispatchEligible,
          dispatchEligible,
          duplicate: true,
          reservation: existing ? clone(existing) : null,
          reservationId: prior.reservationId,
          reason: dispatchEligible ? null
            : existing ? `IDEMPOTENT_REPLAY_${existing.status}` : "IDEMPOTENCY_RECORD_COMPACTED",
        };
      }
      if (this.reservations.has(reservationId)) throw new Error("RESOURCE_LEDGER_RESERVATION_ID_CONFLICT");
      for (const resource of normalized) {
        const metric = this.quotas.get(resource.key)?.metric;
        if (INTEGER_METRICS.has(metric) && !Number.isSafeInteger(resource.amount)) {
          throw new RangeError(`resource amount for ${metric} must be a safe integer`);
        }
      }
      const now = this.now();
      const check = this.#checkResources(normalized, now);
      if (!check.feasible) return {
        accepted: false,
        duplicate: false,
        reservationId,
        reason: "QUOTA_EXCEEDED",
        blockers: check.blockers,
      };
      const reservation = {
        id: reservationId,
        runId,
        idempotencyHash,
        fingerprint,
        purpose,
        resources: normalized,
        metadata: clone(metadata),
        status: "RESERVED",
        createdAtMs: now,
        expiresAtMs: now + ttlMs,
        dispatchedAtMs: null,
        completedAtMs: null,
      };
      this.#commit("RESERVE", { reservation, idempotencyHash });
      return { accepted: true, dispatchEligible: true, duplicate: false, reservation: clone(reservation), reservationId };
    });
  }

  /** Durable dispatch marker. Caller MUST await this before sending bytes to a provider. */
  async markDispatched(reservationId) {
    assertString(reservationId, "reservationId", 128);
    return this.#exclusive(async () => {
      const reservation = this.reservations.get(reservationId);
      if (!reservation) throw new Error("RESOURCE_LEDGER_RESERVATION_NOT_FOUND");
      if (reservation.status === "DISPATCHED" || reservation.status === "UNCERTAIN") {
        // Never tell a retrying caller to send the request again. The first
        // caller receives ok:true only on the durable RESERVED -> DISPATCHED
        // transition; all duplicate attempts must reconcile the existing call.
        return { ok: false, duplicate: true, status: reservation.status, reason: "ALREADY_DISPATCHED_OR_UNCERTAIN" };
      }
      if (reservation.status !== "RESERVED") {
        return { ok: false, duplicate: true, status: reservation.status };
      }
      const now = this.now();
      if (now >= reservation.expiresAtMs) {
        this.#commit("RELEASE", {
          reservationId,
          reason: "reservation-expired-before-dispatch",
          evidenceId: "NO_DISPATCH_MARKER",
          atMs: now,
        });
        return { ok: false, duplicate: false, status: "RELEASED", reason: "RESERVATION_EXPIRED" };
      }
      const check = this.#checkResources(reservation.resources, now, reservationId);
      if (!check.feasible) return {
        ok: false,
        duplicate: false,
        status: "RESERVED",
        reason: "QUOTA_WINDOW_CHANGED",
        blockers: check.blockers,
      };
      this.#commit("DISPATCH", { reservationId, atMs: now });
      return { ok: true, duplicate: false, status: "DISPATCHED", dispatchedAtMs: now };
    });
  }

  /** Settle a completed request. Unreported dimensions conservatively retain their reserved amount. */
  async settle({ reservationId, actuals = [], evidenceId = null } = {}) {
    assertString(reservationId, "reservationId", 128);
    const normalizedActuals = normalizeActuals(actuals);
    return this.#exclusive(async () => {
      const reservation = this.reservations.get(reservationId);
      if (!reservation) throw new Error("RESOURCE_LEDGER_RESERVATION_NOT_FOUND");
      if (reservation.status === "SETTLED") return { settled: true, duplicate: true, reservation: clone(reservation) };
      if (!ACTIVE.has(reservation.status) || reservation.status === "RESERVED") {
        throw new Error("RESOURCE_LEDGER_SETTLEMENT_REQUIRES_DISPATCH");
      }
      if (reservation.status === "UNCERTAIN" && evidenceId == null) {
        throw new Error("RESOURCE_LEDGER_UNCERTAIN_SETTLEMENT_REQUIRES_EVIDENCE");
      }
      for (const actual of normalizedActuals) {
        const spec = this.quotas.get(actual.key);
        if (!spec) throw new Error(`RESOURCE_LEDGER_UNKNOWN_ACTUAL_QUOTA:${actual.key}`);
        if (INTEGER_METRICS.has(spec.metric) && !Number.isSafeInteger(actual.amount)) {
          throw new RangeError(`actual for ${spec.metric} must be a safe integer`);
        }
      }
      if (evidenceId != null) evidenceId = assertString(evidenceId, "evidenceId", 512);
      this.#commit("SETTLE", { reservationId, actuals: normalizedActuals, evidenceId, atMs: this.now() });
      return { settled: true, duplicate: false, reservation: clone(this.reservations.get(reservationId)) };
    });
  }

  /** Mark a dispatched request ambiguous. Its full reservation remains charged. */
  async markUncertain(reservationId, reason = "provider-outcome-unknown") {
    assertString(reservationId, "reservationId", 128);
    reason = assertString(reason, "reason", 512);
    return this.#exclusive(async () => {
      const reservation = this.reservations.get(reservationId);
      if (!reservation) throw new Error("RESOURCE_LEDGER_RESERVATION_NOT_FOUND");
      if (reservation.status === "UNCERTAIN") return { status: "UNCERTAIN", duplicate: true };
      if (reservation.status !== "DISPATCHED") throw new Error("RESOURCE_LEDGER_UNCERTAIN_REQUIRES_DISPATCH");
      this.#commit("UNCERTAIN", { reservationId, reason, atMs: this.now() });
      return { status: "UNCERTAIN", duplicate: false };
    });
  }

  /**
   * Release is permitted before dispatch, or after dispatch only with explicit
   * authoritative proof that the provider did not execute the request.
   */
  async release(reservationId, {
    reason = "not-dispatched",
    confirmedNoEffect = false,
    evidenceId = null,
  } = {}) {
    assertString(reservationId, "reservationId", 128);
    reason = assertString(reason, "reason", 512);
    return this.#exclusive(async () => {
      const reservation = this.reservations.get(reservationId);
      if (!reservation) return { released: false, reason: "NOT_FOUND" };
      if (reservation.status === "RELEASED") return { released: true, duplicate: true };
      if (reservation.status === "SETTLED") return { released: false, reason: "ALREADY_SETTLED" };
      if (reservation.status !== "RESERVED" && !(confirmedNoEffect && evidenceId)) {
        throw new Error("RESOURCE_LEDGER_AMBIGUOUS_RELEASE_REQUIRES_EVIDENCE");
      }
      this.#commit("RELEASE", {
        reservationId,
        reason,
        evidenceId: evidenceId == null ? null : assertString(evidenceId, "evidenceId", 512),
        atMs: this.now(),
      });
      return { released: true, duplicate: false };
    });
  }

  /** Reconcile an UNCERTAIN request only with an explicit outcome and evidence reference. */
  async reconcile(reservationId, { outcome, evidenceId, actuals = [] } = {}) {
    assertString(reservationId, "reservationId", 128);
    evidenceId = assertString(evidenceId, "evidenceId", 512);
    if (outcome !== "NOT_EXECUTED" && outcome !== "EXECUTED") throw new TypeError("outcome must be NOT_EXECUTED or EXECUTED");
    if (outcome === "EXECUTED") return this.settle({ reservationId, actuals, evidenceId });
    return this.release(reservationId, {
      reason: "reconciled-not-executed",
      confirmedNoEffect: true,
      evidenceId,
    });
  }

  /** Expire safe pre-dispatch holds; dispatched timeouts become UNCERTAIN, never refunded. */
  async sweepExpired() {
    return this.#exclusive(async () => {
      const now = this.now();
      const released = [];
      const uncertain = [];
      for (const reservation of this.reservations.values()) {
        if (reservation.status === "RESERVED" && now >= reservation.expiresAtMs) {
          this.#commit("RELEASE", {
            reservationId: reservation.id,
            reason: "reservation-ttl-expired",
            evidenceId: "NO_DISPATCH_MARKER",
            atMs: now,
          });
          released.push(reservation.id);
        } else if (reservation.status === "DISPATCHED" &&
          now - (reservation.dispatchedAtMs ?? reservation.createdAtMs) >= this.uncertainAfterMs) {
          this.#commit("UNCERTAIN", {
            reservationId: reservation.id,
            reason: "dispatch-outcome-timeout",
            atMs: now,
          });
          uncertain.push(reservation.id);
        }
      }
      return { released, uncertain };
    });
  }

  getReservation(reservationId) {
    const value = this.reservations.get(reservationId);
    return value ? clone(value) : null;
  }

  getOutstanding({ providerId = null, runId = null } = {}) {
    return [...this.reservations.values()]
      .filter((r) => ACTIVE.has(r.status))
      .filter((r) => runId == null || r.runId === runId)
      .filter((r) => providerId == null || r.resources.some((resource) =>
        this.quotas.get(resource.key)?.providerId === String(providerId).trim().toLowerCase()))
      .map(clone);
  }

  availability(key, nowMs = this.now()) {
    const spec = this.quotas.get(key);
    if (!spec) return null;
    const usage = this.#usage(key, nowMs);
    const usableCapacity = usableQuotaCapacity(spec);
    const bounds = this.#windowBounds(spec, nowMs);
    return {
      key,
      providerId: spec.providerId,
      metric: spec.metric,
      capacity: spec.capacity,
      safetyReserve: spec.capacity - usableCapacity,
      used: usage.used,
      externalUsed: usage.external,
      held: usage.held,
      total: usage.total,
      available: Math.max(0, usableCapacity - usage.total),
      windowType: spec.windowType,
      windowStartMs: bounds.startMs,
      windowEndMs: bounds.endMs,
      resetAtMs: spec.windowType === "fixed" ? bounds.endMs : null,
    };
  }

  snapshot() {
    return {
      version: RESOURCE_LEDGER_VERSION,
      seq: this.seq,
      head: this.head,
      quotas: [...this.quotas.values()].map(clone),
      outstanding: this.getOutstanding(),
      reservations: this.reservations.size,
      usageEvents: [...this.usageEvents.values()].reduce((n, events) => n + events.length, 0),
    };
  }

  async #exclusiveCompact() {
    return this.#exclusive(async () => {
      this.#pruneState(this.now());
      this.#compact();
      return { seq: this.seq, head: this.head };
    });
  }

  compact() { return this.#exclusiveCompact(); }

  async close() {
    if (this.closed) return;
    this.closing = true;
    await this.queue;
    this.closed = true;
    let failure = null;
    if (this.logFd != null) {
      try { fs.fsyncSync(this.logFd); } catch (error) { failure = error; }
      try { fs.closeSync(this.logFd); } catch (error) { failure ??= error; }
      this.logFd = null;
    }
    this.#releaseProcessLock();
    if (failure) throw failure;
  }
}

export default ResourceLedger;
