/* Winkit browser vault (Step 51): provider keys + daemon token encrypted
   at rest in the browser. Envelope: passphrase -> PBKDF2-HMAC-SHA256 KEK;
   per-entry random DEK (AES-256-GCM, AAD = entry name, so ciphertexts
   cannot be transplanted between entries) wrapped by the KEK. Rotation
   re-wraps DEKs only. Sync payload is the ciphertext blob verbatim —
   a sync server never sees plaintext or the passphrase. Audit log holds
   action + entry name + timestamp only, never secret material.
   Pure WebCrypto: browser (window.WinkitBrowserVault) and Node tests.
   Honest limits: XSS on the origin can read unlocked keys (no browser
   vault fixes that); a forgotten passphrase is unrecoverable by design. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WinkitBrowserVault = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  const DEFAULTS = { kdf: "PBKDF2-SHA256", iterations: 600000, minIterations: 100000, version: 1 };
  const SYNC_KIND = "winkit.browser-vault.sync.v1";
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const rand = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

  function checkPassphrase(p) {
    if (typeof p !== "string" || p.length < 8) throw new Error("passphrase must be at least 8 characters");
  }
  async function deriveKek(passphrase, salt, iterations) {
    const base = await subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      base, { name: "AES-GCM", length: 256 }, false, ["wrapKey", "unwrapKey"]);
  }
  async function encryptEntry(kek, name, value) {
    const dek = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = rand(12), wrapIv = rand(12);
    const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, dek, enc.encode(value));
    const wrapped = await subtle.wrapKey("raw", dek, kek, { name: "AES-GCM", iv: wrapIv });
    return { iv: b64(iv), ct: b64(ct), wrapIv: b64(wrapIv), wrappedDek: b64(wrapped) };
  }
  async function decryptEntry(kek, name, e) {
    const dek = await subtle.unwrapKey("raw", unb64(e.wrappedDek), kek,
      { name: "AES-GCM", iv: unb64(e.wrapIv) }, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const pt = await subtle.decrypt({ name: "AES-GCM", iv: unb64(e.iv), additionalData: enc.encode(name) }, dek, unb64(e.ct));
    return dec.decode(pt);
  }
  const AUDIT_MAX = 200; // bounded: audit rides in every persisted/synced blob
  function auditEntry(action, name) { return { action, name: name || "", at: new Date().toISOString() }; }
  function pushAudit(blob, action, name) { blob.audit = [...(blob.audit || []), auditEntry(action, name)].slice(-AUDIT_MAX); }

  async function createVault(passphrase, entries, opts) {
    if (!subtle) throw new Error("WebCrypto unavailable (secure context required)");
    checkPassphrase(passphrase);
    const iterations = Math.max((opts && opts.iterations) || DEFAULTS.iterations, DEFAULTS.minIterations);
    const salt = rand(16);
    const kek = await deriveKek(passphrase, salt, iterations);
    const blob = { version: 1, kdf: { name: DEFAULTS.kdf, iterations, salt: b64(salt) }, entries: {}, audit: [auditEntry("create")] };
    for (const [name, value] of Object.entries(entries || {})) {
      if (typeof value === "string" && value) blob.entries[name] = await encryptEntry(kek, name, value);
    }
    blob.entries["__verifier__"] = await encryptEntry(kek, "__verifier__", "winkit-vault-v1");
    return blob;
  }

  async function unlockVault(blob, passphrase) {
    if (!subtle) throw new Error("WebCrypto unavailable (secure context required)");
    if (!blob || blob.version !== 1 || !blob.kdf || !blob.entries) throw new Error("unlock failed: not a v1 browser vault");
    if (!(blob.kdf.iterations >= DEFAULTS.minIterations)) throw new Error("unlock failed: kdf iterations below floor (downgrade refused)");
    const kek = await deriveKek(passphrase, unb64(blob.kdf.salt), blob.kdf.iterations);
    const values = new Map();
    try {
      for (const [name, e] of Object.entries(blob.entries)) values.set(name, await decryptEntry(kek, name, e));
    } catch { throw new Error("unlock failed: wrong passphrase or tampered vault"); }
    if (values.get("__verifier__") !== "winkit-vault-v1") throw new Error("unlock failed: verifier mismatch");
    values.delete("__verifier__");
    let locked = false, currentBlob = structuredClone(blob), currentKek = kek;
    const guard = () => { if (locked) throw new Error("vault locked"); };
    return {
      get(name) { guard(); return values.get(name); },
      names() { guard(); return [...values.keys()]; },
      audit() { return structuredClone(currentBlob.audit || []); },
      blob() { guard(); return structuredClone(currentBlob); },
      lock() { locked = true; values.clear(); currentKek = null; },
      async set(name, value) {
        guard();
        if (!name || name === "__verifier__") throw new Error("invalid entry name");
        if (value) { currentBlob.entries[name] = await encryptEntry(currentKek, name, String(value)); values.set(name, String(value)); }
        else { delete currentBlob.entries[name]; values.delete(name); }
        pushAudit(currentBlob, value ? "set" : "delete", name);
        return structuredClone(currentBlob);
      },
      async delete(name) { return this.set(name, ""); },
      async rotatePassphrase(next) {
        guard(); checkPassphrase(next);
        const fresh = await createVault(next, Object.fromEntries(values), { iterations: currentBlob.kdf.iterations });
        fresh.audit = [...(currentBlob.audit || [])]; pushAudit(fresh, "rotate");
        currentBlob = fresh;
        currentKek = await deriveKek(next, unb64(fresh.kdf.salt), fresh.kdf.iterations);
        return structuredClone(fresh);
      },
    };
  }

  /* Migrate plaintext settings ({keys:{provider:secret}, daemonToken})
     into a vault; returns scrubbed settings safe to persist. Caller must
     persist blob+scrubbed and drop the plaintext object. */
  async function migrateSettings(settings, passphrase, opts) {
    const entries = {};
    for (const [id, v] of Object.entries((settings && settings.keys) || {})) if (v) entries["provider:" + id] = v;
    if (settings && settings.daemonToken) entries["daemon:token"] = settings.daemonToken;
    const blob = await createVault(passphrase, entries, opts);
    pushAudit(blob, "migrate");
    const scrubbed = { ...settings, keys: {}, daemonToken: "" };
    return { blob, scrubbed };
  }
  function syncPayload(blob) { return { kind: SYNC_KIND, blob: structuredClone(blob) }; }
  function fromSyncPayload(payload) {
    if (!payload || payload.kind !== SYNC_KIND || !payload.blob) throw new Error("invalid sync payload");
    return structuredClone(payload.blob);
  }
  return { DEFAULTS, SYNC_KIND, createVault, unlockVault, migrateSettings, syncPayload, fromSyncPayload };
});
