/**
 * Host-side SecretVault (docs/notes/03).
 *
 * API keys are encrypted at rest with AES-256-GCM in ~/.winkit/vault.enc (mode 0600). The
 * master key lives in ~/.winkit/vault.key (0600) or in WINKIT_VAULT_KEY (base64/hex, 32 bytes).
 * Secrets are scoped per owner ("local" for the unpaired single-user case, otherwise the user id)
 * and are only ever returned to server-side code — API responses expose profileId + fingerprint.
 *
 * The same on-disk format is implemented by the daemon (public/winkit.mjs) and the CLI scripts.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatErrorForLog } from "@/lib/errorInfo";

export function winkitHome(): string {
  return path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
}

export function ensurePrivateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch (e) { console.warn("[b3:ensurePrivateDir]", formatErrorForLog(e)); }
}

/** Atomic private write: temp file + rename, 0600. */
export function writePrivateFile(file: string, data: string | Buffer) {
  ensurePrivateDir(path.dirname(file));
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch (e) { console.warn("[b3:writePrivateFile]", formatErrorForLog(e)); }
}

function parseKey(raw: string): Buffer | null {
  const s = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, "hex");
  try {
    const b = Buffer.from(s, "base64");
    if (b.length === 32) return b;
  } catch (e) { console.warn("[b3:parseKey]", formatErrorForLog(e)); }
  return null;
}

export type VaultEntry = { value: string; updatedAt: string };
type VaultData = { v: 1; secrets: Record<string, VaultEntry> };
type Envelope = { v: 1; alg: "aes-256-gcm"; iv: string; tag: string; data: string };

const secretId = (owner: string, name: string) => owner + ":" + name;

export function fingerprintSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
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

  private masterKey(create: boolean): Buffer {
    if (process.env.WINKIT_VAULT_KEY) {
      const k = parseKey(process.env.WINKIT_VAULT_KEY);
      if (!k) throw new Error("WINKIT_VAULT_KEY must be 32 bytes (base64 or hex)");
      return k;
    }
    try {
      const k = fs.readFileSync(this.keyFile);
      if (k.length === 32) return k;
      throw new Error("vault.key is corrupt");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (!create) return Buffer.alloc(0);
    const k = crypto.randomBytes(32);
    writePrivateFile(this.keyFile, k);
    return k;
  }

  private read(): VaultData {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { v: 1, secrets: {} };
      throw e;
    }
    const env = JSON.parse(raw) as Envelope;
    if (env.v !== 1 || env.alg !== "aes-256-gcm") throw new Error("unsupported vault format");
    const key = this.masterKey(false);
    if (key.length !== 32) throw new Error("vault key missing");
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
    d.setAuthTag(Buffer.from(env.tag, "base64"));
    const plain = Buffer.concat([d.update(Buffer.from(env.data, "base64")), d.final()]);
    const data = JSON.parse(plain.toString("utf8")) as VaultData;
    return { v: 1, secrets: data.secrets ?? {} };
  }

  private write(data: VaultData) {
    const key = this.masterKey(true);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
    const env: Envelope = { v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: enc.toString("base64") };
    writePrivateFile(this.file, JSON.stringify(env));
  }

  get(owner: string, name: string): string | null {
    return this.read().secrets[secretId(owner, name)]?.value ?? null;
  }

  set(owner: string, name: string, value: string): { fingerprint: string } {
    if (!value) throw new Error("secret value is empty");
    const data = this.read();
    data.secrets[secretId(owner, name)] = { value, updatedAt: new Date().toISOString() };
    this.write(data);
    return { fingerprint: fingerprintSecret(value) };
  }

  delete(owner: string, name: string): boolean {
    const data = this.read();
    const id = secretId(owner, name);
    if (!data.secrets[id]) return false;
    delete data.secrets[id];
    this.write(data);
    return true;
  }

  has(owner: string, name: string): boolean {
    return this.get(owner, name) !== null;
  }

  /** Names (without owner prefix) stored for an owner. */
  list(owner: string): string[] {
    const prefix = owner + ":";
    return Object.keys(this.read().secrets)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  /** Moves every secret of one owner to another owner (e.g. "local" -> admin user id). Existing targets win. */
  transferOwner(from: string, to: string): number {
    if (from === to) return 0;
    const data = this.read();
    let moved = 0;
    for (const [k, v] of Object.entries(data.secrets)) {
      if (!k.startsWith(from + ":")) continue;
      const target = secretId(to, k.slice(from.length + 1));
      if (!data.secrets[target]) data.secrets[target] = v;
      delete data.secrets[k];
      moved++;
    }
    if (moved) this.write(data);
    return moved;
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
