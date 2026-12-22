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
 *     retire previous); with an env/KMS key, rotate by setting
 *     WINKIT_VAULT_KEY_PREVIOUS=<old>, WINKIT_VAULT_KEY=<new>, calling
 *     rewrapToCurrentKey(), then dropping the previous value.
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
    writePrivateFile(this.keyFile, k);
    return k;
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
    } catch {}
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
      } catch {
        // Corrupt wrapped DEK: preserve verbatim; reads of this entry fail closed.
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
  rewrapToCurrentKey(): { rewrapped: number; total: number; kekId: string } {
    const { entries, legacy } = this.readRecords();
    const total = Object.keys(legacy ?? entries).length;
    const { migrated, rewrapped, kekId } = this.writeRecords(entries, legacy);
    if (migrated) this.audit("migrate", { count: migrated, kekId });
    this.audit("rewrap", { count: rewrapped, kekId });
    return { rewrapped, total, kekId };
  }

  /**
   * Rotate the file master key crash-safely: current key is first copied to
   * vault.key.previous (keyring keeps old entries readable at every step),
   * then a fresh vault.key is written, entries are re-wrapped, and the
   * previous key file is retired. Env/KMS keys rotate via
   * WINKIT_VAULT_KEY_PREVIOUS + rewrapToCurrentKey() instead.
   */
  rotateMasterKey(): { kekId: string; previousKekId: string | null; rewrapped: number } {
    if (process.env.WINKIT_VAULT_KEY) {
      throw new Error(
        "WINKIT_VAULT_KEY is set: rotate via WINKIT_VAULT_KEY_PREVIOUS=<old> + WINKIT_VAULT_KEY=<new> + rewrapToCurrentKey()",
      );
    }
    const oldKey = this.currentKey(true);
    const previousKekId = kekIdFor(oldKey);
    writePrivateFile(this.previousKeyFile, oldKey);
    const newKey = crypto.randomBytes(32);
    writePrivateFile(this.keyFile, newKey);
    const { rewrapped, kekId } = this.rewrapToCurrentKey();
    fs.rmSync(this.previousKeyFile, { force: true });
    this.audit("rotate", { kekId, previousKekId, count: rewrapped });
    return { kekId, previousKekId, rewrapped };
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
