# Browser vault + account sync design (Step 51)

## At rest (shipped)
- `assets/browser-vault.js`: passphrase → PBKDF2-HMAC-SHA256 (600k) KEK;
  per-entry random DEK, AES-256-GCM with AAD = entry name; DEK wrapped by KEK.
- Entries: `provider:<id>`, `daemon:token`. Blob in localStorage
  `winkit.v2.browserVault`; once enabled, persisted settings carry
  `keys:{}`/`daemonToken:""` — plaintext secrets are never written again.
- Migration encrypts existing plaintext keys and scrubs settings atomically
  (blob first, then scrubbed settings). Tamper/wrong passphrase/KDF
  downgrade fail closed. Rotation re-encrypts under a new passphrase/salt.
- Audit log: action + entry name + timestamp only.

## Account sync (protocol, server endpoint is a later step)
- Payload: `{kind:"winkit.browser-vault.sync.v1", blob}` — ciphertext only.
  Server stores per-account blob + monotonic version + updated-at; it never
  sees passphrase or plaintext (zero-knowledge sync).
- Conflict: last-writer-wins per entry is unsafe (deleted key resurrects);
  use blob version + client merge on unlock: union entries, tombstones in
  audit (`delete` actions) win over older `set`. Until merge ships, sync is
  single-device restore only — stated honestly, not silently lossy.
- Rollback: disabling vault requires unlock, then re-persisting plaintext
  settings (explicit user action); pre-vault settings backup is the user's
  export. Forgotten passphrase = unrecoverable by design.

## Threat model / limits
- Protects: localStorage exfiltration at rest, synced-blob server breach,
  ciphertext transplant between entries, KDF downgrade.
- Does not protect: XSS on the origin while unlocked, malicious extension,
  weak passphrase (600k PBKDF2 slows, does not save, a bad passphrase).
