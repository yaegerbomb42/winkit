/**
 * Host-side SecretVault (docs/notes/03).
 *
 * Provider/connector secrets are encrypted at rest in ~/.winkit/vault.enc
 * (mode 0600) with per-entry envelope encryption (format v2):
 *
 *   - Each secret gets a fresh random 256-bit data key (DEK); the value is
 *     AES-256-GCM under the DEK with AAD binding it to "<owner>:<name>", so a
 *     ciphertext transplanted to another slot fails authentication.
 *   - The DEK is wrapped (AES-256-GCM) under a versioned key-encryption key
 *     (KEK). The KEK is WINKIT_VAULT_KEY (base64/hex, 32 bytes, e.g. injected
 *     from a KMS) or ~/.winkit/vault.key (0600). Every entry records its
 *     kekId (HKDF-derived, non-reversible), so rotation is a re-wrap of DEKs,
 *     never a re-encryption of values.
 *   - Keyring: current KEK + one previous KEK (WINKIT_VAULT_KEY_PREVIOUS or
 *     ~/.winkit/vault.key.previous). Entries wrapped under the previous KEK
 *     stay readable and are re-wrapped to the current KEK on the next write,
 *     or eagerly via rewrapToCurrentKey(). rotateMasterKey() performs the
 *     crash-safe file-key rotation (previous -> new current -> rewrap ->
 *     retire previous only once every entry is verified on the new KEK;
 *     otherwise the previous key is retained and the remaining count is
 *     reported). It refuses to start when a pre-existing previous key still
 *     wraps entries (overwriting it would destroy their only key) or when
 *     WINKIT_VAULT_KEY_PREVIOUS is set (it would shadow the file rotation).
 *     Operator entry point: `npm run vault:rotate` (file key) or
 *     `npm run vault:rotate -- --rewrap` (env/KMS: set
 *     WINKIT_VAULT_KEY_PREVIOUS=<old>, WINKIT_VAULT_KEY=<new>, rewrap, and
 *     drop the previous value only when remaining is 0).
 *   - Format v1 (whole-vault single blob) is still readable and migrates to
 *     v2 on the first write. Corrupt entries fail closed per entry: one bad
 *     entry never blocks or silently drops the others.
 *   - Mutations append to ~/.winkit/vault-audit.jsonl (0600): timestamp,
 *     action, owner/name, keyed fingerprint, kekId. Secret values are never
 *     logged, printed, or returned to API responses (profileId + fingerprint
 *     only; fingerprints are HMACs under a KEK-derived key, not unsalted
 *     hashes an outsider can confirm offline).
 *
 * The same on-disk format is implemented by the daemon (public/winkit.mjs)
 * and scripts/import-provider-keys.mjs; keep all three in lockstep.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomicSync } from "./atomic-write";

export function winkitHome(): string {
  return path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
}

export function ensurePrivateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
}

/** Atomic private write: temp file + rename, 0600. */
export function writePrivateFile(file: string, data: string | Buffer) {
  ensurePrivateDir(path.dirname(file));
  // Exclusive-create temp: the old random name was still opened with
  // writeFileSync, which follows a planted symlink at that name.
  writeFileAtomicSync(file, data, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
}

function parseKey(raw: string): Buffer | null {
  const s = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
  try {
    const b = Buffer.from(s, "base64");
    if (b.length === 32) return b;
  } catch {}
  return null;
}

export type VaultEntry = { value: string; updatedAt: string };
type Sealed = { iv: string; tag: string; data: string };
type EntryRecord = Sealed & { kekId: string; wrappedDek: Sealed; updatedAt: string };
type VaultFileV2 = { v: 2; alg: "aes-256-gcm"; kekId: string; entries: Record<string, EntryRecord> };
type VaultFileV1 = { v: 1; alg: "aes-256-gcm"; iv: string; tag: string; data: string };

const secretId = (owner: string, name: string) => owner + ":" + name;

/** Non-reversible KEK identifier (HKDF domain-separated from the key itself). */
export function kekIdFor(key: Buffer): string {
  return Buffer.from(crypto.hkdfSync("sha256", key, "winkit-vault-v2", "kek-id", 8)).toString("hex");
}

/**
 * Legacy unsalted fingerprint. Kept only so old callers keep compiling;
 * new code must use SecretVault.fingerprint (keyed HMAC).
 */
export function fingerprintSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function seal(key: Buffer, plaintext: Buffer, aad: string): Sealed {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function unseal(key: Buffer, sealed: Sealed, aad: string): Buffer {
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(sealed.data, "base64")), d.final()]);
}

const valueAad = (id: string) => "winkit-vault:v2:value:" + id;
const wrapAad = (kekId: string, id: string) => "winkit-vault:v2:wrap:" + kekId + ":" + id;

type KeyringEntry = { kekId: string; key: Buffer };

// Logging-only helper for previously silent catches (daemon logCatch pattern):
// expected-missing files stay quiet; every other failure is reported WITHOUT
// secret values (messages are redacted, values never logged).
function logCatch(tag: string, err: unknown, extra = "") {
  const e = err as NodeJS.ErrnoException | null;
  if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) return;
  const raw = String((e && e.message) || err || "").slice(0, 300);
  const msg = raw.replace(/(token|secret|password|passwd|pair|code|authorization|api[_-]?key)\b[^=\s:=]*\s*[=:]\s*\S+/gi, "$1=[redacted]");
  console.error(`[winkit:${tag}]${extra ? " " + extra : ""} ${e && e.code ? e.code + " " : ""}${msg}`);
}

export class SecretVault {
  readonly home: string;
  constructor(home = winkitHome()) {
    this.home = home;
  }
  get file() {
    return path.join(this.home, "vault.enc");
  }
  get keyFile() {
    return path.join(this.home, "vault.key");
  }
  get previousKeyFile() {
    return path.join(this.home, "vault.key.previous");
  }
  get auditFile() {
    return path.join(this.home, "vault-audit.jsonl");
  }

  private readKeyFile(file: string): Buffer | null {
    try {
      const k = fs.readFileSync(file);
      if (k.length !== 32) throw new Error(path.basename(file) + " is corrupt (" + k.length + " bytes, expected 32); refusing to overwrite it");
      return k;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  /** Current KEK. Creates vault.key on first write when no env key is set. */
  private currentKey(create: boolean): Buffer {
    if (process.env.WINKIT_VAULT_KEY) {
      const k = parseKey(process.env.WINKIT_VAULT_KEY);
      if (!k) throw new Error("WINKIT_VAULT_KEY must be 32 bytes (base64 or hex)");
      return k;
    }
    const existing = this.readKeyFile(this.keyFile);
    if (existing) return existing;
    if (!create) return Buffer.alloc(0);
    const k = crypto.randomBytes(32);
    ensurePrivateDir(path.dirname(this.keyFile));
    try {
      fs.writeFileSync(this.keyFile, k, { mode: 0o600, flag: "wx" });
      return k;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const winner = this.readKeyFile(this.keyFile);
      if (!winner) throw new Error("vault.key is corrupt");
      return winner;
    }
  }

  private previousKey(): Buffer | null {
    if (process.env.WINKIT_VAULT_KEY_PREVIOUS) {
      const k = parseKey(process.env.WINKIT_VAULT_KEY_PREVIOUS);
      if (!k) throw new Error("WINKIT_VAULT_KEY_PREVIOUS must be 32 bytes (base64 or hex)");
      return k;
    }
    if (process.env.WINKIT_VAULT_KEY) return null;
    return this.readKeyFile(this.previousKeyFile);
  }

  private keyring(create: boolean): KeyringEntry[] {
    const ring: KeyringEntry[] = [];
    const current = this.currentKey(create);
    if (current.length === 32) ring.push({ kekId: kekIdFor(current), key: current });
    const previous = this.previousKey();
    if (previous && !ring.some((r) => r.kekId === kekIdFor(previous))) {
      ring.push({ kekId: kekIdFor(previous), key: previous });
    }
    return ring;
  }

  private audit(action: string, fields: Record<string, unknown> = {}) {
    ensurePrivateDir(this.home);
    const line = JSON.stringify({ ts: new Date().toISOString(), action, ...fields }) + "\n";
    const fd = fs.openSync(this.auditFile, "a", 0o600);
    try {
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.chmodSync(this.auditFile, 0o600);
    } catch (e) {
      logCatch("vault:audit-chmod", e);
    }
  }

  /** Keyed fingerprint for display/API metadata; never confirms a guessed key offline. */
  fingerprint(value: string): string {
    const key = this.currentKey(false);
    if (key.length !== 32) return fingerprintSecret(value);
    const fpKey = Buffer.from(crypto.hkdfSync("sha256", key, "winkit-vault-v2", "fingerprint", 32));
    return crypto.createHmac("sha256", fpKey).update(value).digest("hex").slice(0, 12);
  }

  /**
   * Raw entry records without decrypting values. A v1 file is decrypted as a
   * whole (its format has no per-entry records) and returned as `legacy`
   * plaintext entries for migration on the next write.
   */
  private readRecords(): { entries: Record<string, EntryRecord>; legacy: Record<string, VaultEntry> | null } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { entries: {}, legacy: null };
      throw e;
    }
    const parsed = JSON.parse(raw) as VaultFileV1 | VaultFileV2;
    if (parsed.alg !== "aes-256-gcm") throw new Error("unsupported vault format");
    if (parsed.v === 2) {
      const entries = (parsed as VaultFileV2).entries;
      if (!entries || typeof entries !== "object") throw new Error("unsupported vault format");
      return { entries, legacy: null };
    }
    if (parsed.v !== 1) throw new Error("unsupported vault format");
    const ring = this.keyring(false);
    if (!ring.length) throw new Error("vault key missing");
    let lastError: unknown = null;
    for (const { key } of ring) {
      try {
        const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parsed.iv, "base64"));
        d.setAuthTag(Buffer.from(parsed.tag, "base64"));
        const plain = Buffer.concat([d.update(Buffer.from(parsed.data, "base64")), d.final()]);
        const data = JSON.parse(plain.toString("utf8")) as { secrets?: Record<string, VaultEntry> };
        return { entries: {}, legacy: data.secrets ?? {} };
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("vault decrypt failed");
  }

  private encryptEntry(id: string, value: string, updatedAt: string, current: KeyringEntry): EntryRecord {
    const dek = crypto.randomBytes(32);
    const sealed = seal(dek, Buffer.from(value, "utf8"), valueAad(id));
    return {
      ...sealed,
      kekId: current.kekId,
      wrappedDek: seal(current.key, dek, wrapAad(current.kekId, id)),
      updatedAt,
    };
  }

  private decryptEntry(id: string, record: EntryRecord, ring: KeyringEntry[]): string {
    const kek = ring.find((r) => r.kekId === record.kekId);
    if (!kek) {
      throw new Error(
        "vault entry " + id + " is wrapped under unknown kek " + record.kekId +
        "; set WINKIT_VAULT_KEY_PREVIOUS to the previous master key to read/rewrap it",
      );
    }
    const dek = unseal(kek.key, record.wrappedDek, wrapAad(record.kekId, id));
    return unseal(dek, record, valueAad(id)).toString("utf8");
  }

  /**
   * Persist records as v2 under the current KEK. Legacy plaintext entries are
   * encrypted per-entry (migration); entries still wrapped under the previous
   * KEK are re-wrapped (DEK only, values untouched). Entries under an unknown
   * KEK or corrupt entries are preserved verbatim for recovery.
   */
  private writeRecords(
    entries: Record<string, EntryRecord>,
    legacy: Record<string, VaultEntry> | null,
  ): { migrated: number; rewrapped: number; kekId: string } {
    const ring = this.keyring(true);
    const current = ring[0];
    let migrated = 0;
    let rewrapped = 0;
    const out: Record<string, EntryRecord> = { ...entries };
    if (legacy) {
      for (const [id, entry] of Object.entries(legacy)) {
        if (!out[id]) out[id] = this.encryptEntry(id, entry.value, entry.updatedAt, current);
        migrated++;
      }
    }
    for (const [id, record] of Object.entries(out)) {
      if (record.kekId === current.kekId) continue;
      const old = ring.find((r) => r.kekId === record.kekId);
      if (!old) continue; // unknown KEK: preserve verbatim, fail closed on read
      try {
        const dek = unseal(old.key, record.wrappedDek, wrapAad(record.kekId, id));
        out[id] = { ...record, kekId: current.kekId, wrappedDek: seal(current.key, dek, wrapAad(current.kekId, id)) };
        rewrapped++;
      } catch (e) {
        // Corrupt wrapped DEK: preserve verbatim; reads of this entry fail closed.
        logCatch("vault:rewrap-corrupt", e, id);
      }
    }
    const file: VaultFileV2 = { v: 2, alg: "aes-256-gcm", kekId: current.kekId, entries: out };
    writePrivateFile(this.file, JSON.stringify(file));
    return { migrated, rewrapped, kekId: current.kekId };
  }

  get(owner: string, name: string): string | null {
    const id = secretId(owner, name);
    const { entries, legacy } = this.readRecords();
    if (legacy) return legacy[id]?.value ?? null;
    const record = entries[id];
    if (!record) return null;
    return this.decryptEntry(id, record, this.keyring(false));
  }

  set(owner: string, name: string, value: string): { fingerprint: string } {
    if (!value) throw new Error("secret value is empty");
    const id = secretId(owner, name);
    const { entries, legacy } = this.readRecords();
    const ring = this.keyring(true);
    entries[id] = this.encryptEntry(id, value, new Date().toISOString(), ring[0]);
    if (legacy) delete legacy[id];
    const { migrated, rewrapped, kekId } = this.writeRecords(entries, legacy);
    if (migrated) this.audit("migrate", { count: migrated, kekId });
    if (rewrapped) this.audit("rewrap", { count: rewrapped, kekId });
    const fingerprint = this.fingerprint(value);
    this.audit("set", { owner, name, fingerprint, kekId });
    return { fingerprint };
  }

  delete(owner: string, name: string): boolean {
    const id = secretId(owner, name);
    const { entries, legacy } = this.readRecords();
    const existed = Boolean(entries[id] || legacy?.[id]);
    if (!existed) return false;
    delete entries[id];
    if (legacy) delete legacy[id];
    const { migrated, rewrapped, kekId } = this.writeRecords(entries, legacy);
    if (migrated) this.audit("migrate", { count: migrated, kekId });
    if (rewrapped) this.audit("rewrap", { count: rewrapped, kekId });
    this.audit("delete", { owner, name, kekId });
    return true;
  }

  has(owner: string, name: string): boolean {
    return this.get(owner, name) !== null;
  }

  /** Names (without owner prefix) stored for an owner. No decryption needed. */
  list(owner: string): string[] {
    const prefix = owner + ":";
    const { entries, legacy } = this.readRecords();
    return Object.keys(legacy ?? entries)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  /** Moves every secret of one owner to another owner (e.g. "local" -> admin user id). Existing targets win. */
  transferOwner(from: string, to: string): number {
    if (from === to) return 0;
    const { entries, legacy } = this.readRecords();
    const ring = this.keyring(true);
    let moved = 0;
    const ids = Object.keys(legacy ?? entries).filter((k) => k.startsWith(from + ":"));
    for (const id of ids) {
      const target = secretId(to, id.slice(from.length + 1));
      const targetExists = Boolean(entries[target] || legacy?.[target]);
      if (!targetExists) {
        // AAD binds ciphertext to its slot, so a move re-encrypts under the target id.
        const value = legacy ? legacy[id].value : this.decryptEntry(id, entries[id], ring);
        const updatedAt = legacy ? legacy[id].updatedAt : entries[id].updatedAt;
        entries[target] = this.encryptEntry(target, value, updatedAt, ring[0]);
      }
      delete entries[id];
      if (legacy) delete legacy[id];
      moved++;
    }
    if (moved) {
      const { migrated, rewrapped, kekId } = this.writeRecords(entries, legacy);
      if (migrated) this.audit("migrate", { count: migrated, kekId });
      if (rewrapped) this.audit("rewrap", { count: rewrapped, kekId });
      this.audit("transfer", { from, to, count: moved, kekId });
    }
    return moved;
  }

  /**
   * Re-wrap every entry still under the previous KEK to the current KEK.
   * Env/KMS rotation procedure: set WINKIT_VAULT_KEY_PREVIOUS=<old key> and
   * WINKIT_VAULT_KEY=<new key>, call this, then drop the previous value.
   */
  rewrapToCurrentKey(): { rewrapped: number; total: number; remaining: number; kekId: string } {
    const { entries, legacy } = this.readRecords();
    const total = Object.keys(legacy ?? entries).length;
    const { migrated, rewrapped, kekId } = this.writeRecords(entries, legacy);
    if (migrated) this.audit("migrate", { count: migrated, kekId });
    // Entries still off the current KEK (unknown KEK or corrupt wrapped DEK,
    // preserved verbatim by writeRecords). Callers must not retire/drop the
    // previous key while remaining > 0.
    const after = this.readRecords();
    const remaining = Object.values(after.entries).filter((r) => r.kekId !== kekId).length;
    this.audit("rewrap", { count: rewrapped, remaining, kekId });
    return { rewrapped, total, remaining, kekId };
  }

  /**
   * Rotate the file master key crash-safely: current key is first copied to
   * vault.key.previous (keyring keeps old entries readable at every step),
   * then a fresh vault.key is written and entries are re-wrapped. The
   * previous key file is retired ONLY after verifying every entry landed on
   * the new KEK; entries that could not move (unknown KEK, corrupt wrapped
   * DEK) keep the previous key in place and are reported via `remaining`.
   *
   * Refuses to start (destroying nothing) when:
   *   - WINKIT_VAULT_KEY_PREVIOUS is set: it shadows vault.key.previous in
   *     the keyring, so a file rotation would rewrap against the wrong key
   *     and then delete the file copy. Unset it (after rewrapping any
   *     entries it wraps) and retry.
   *   - a pre-existing vault.key.previous still wraps entries (or a legacy
   *     v1 vault may be sealed under it): overwriting it would destroy the
   *     only copy of a needed key. Rewrap those entries to the current KEK
   *     first (rewrapToCurrentKey / `npm run vault:rotate -- --rewrap`),
   *     then rotate.
   * Env/KMS keys rotate via WINKIT_VAULT_KEY_PREVIOUS + rewrapToCurrentKey()
   * instead; see the file header.
   */
  rotateMasterKey(): {
    kekId: string;
    previousKekId: string | null;
    rewrapped: number;
    remaining: number;
    previousRetained: boolean;
  } {
    if (process.env.WINKIT_VAULT_KEY) {
      throw new Error(
        "WINKIT_VAULT_KEY is set: rotate via WINKIT_VAULT_KEY_PREVIOUS=<old> + WINKIT_VAULT_KEY=<new> + rewrapToCurrentKey()",
      );
    }
    if (process.env.WINKIT_VAULT_KEY_PREVIOUS) {
      throw new Error(
        "WINKIT_VAULT_KEY_PREVIOUS is set and shadows vault.key.previous; refusing file-key rotation. " +
        "Rewrap entries it wraps (npm run vault:rotate -- --rewrap), unset it, then rotate.",
      );
    }
    const oldKey = this.currentKey(true);
    const previousKekId = kekIdFor(oldKey);
    // Fail closed before touching any key file: a corrupt vault or a
    // pre-existing previous key that still wraps entries must stop here.
    const { entries, legacy } = this.readRecords();
    const preExistingPrevious = this.readKeyFile(this.previousKeyFile);
    if (preExistingPrevious && kekIdFor(preExistingPrevious) !== previousKekId) {
      const preExistingKekId = kekIdFor(preExistingPrevious);
      const stranded = Object.values(entries).filter((r) => r.kekId === preExistingKekId).length;
      const legacyCount = legacy ? Object.keys(legacy).length : 0;
      if (stranded > 0 || legacyCount > 0) {
        throw new Error(
          "vault.key.previous (kek " + preExistingKekId + ") still wraps " +
          (stranded > 0 ? stranded + " entr" + (stranded === 1 ? "y" : "ies") : "a legacy v1 vault (" + legacyCount + " entries)") +
          "; refusing to overwrite the only copy of that key. " +
          "Rewrap to the current key first (npm run vault:rotate -- --rewrap), then rotate.",
        );
      }
    }
    writePrivateFile(this.previousKeyFile, oldKey);
    const newKey = crypto.randomBytes(32);
    writePrivateFile(this.keyFile, newKey);
    // If rewrap throws, vault.key.previous still holds the old key and every
    // entry stays readable via the keyring; nothing is retired.
    const { rewrapped, remaining, kekId } = this.rewrapToCurrentKey();
    const previousRetained = remaining > 0;
    if (!previousRetained) {
      fs.rmSync(this.previousKeyFile, { force: true });
    }
    this.audit("rotate", { kekId, previousKekId, count: rewrapped, remaining, previousRetained });
    return { kekId, previousKekId, rewrapped, remaining, previousRetained };
  }
}

let shared: SecretVault | null = null;
let sharedHome = "";
export function getVault(): SecretVault {
  const home = winkitHome();
  if (!shared || sharedHome !== home) {
    shared = new SecretVault(home);
    sharedHome = home;
  }
  return shared;
}
