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

## Export / import (shipped 2026-12-22, muse/product-0952)
- Setup pane: **Export encrypted vault** downloads the sync payload as
  `winkit-vault-export.json` (ciphertext only, works locked or unlocked);
  **Import vault file** moves keys to another browser with the same
  passphrase — no account or server needed.
- Import is untrusted input: `parseSyncImport` bounds file size (1MB),
  entry count (500), entry-name/field shapes, and KDF iterations
  (100k floor, 2M cap — a hostile 999M-iteration blob previously hung
  unlock; `unlockVault` enforces the same cap). The imported blob is
  unlock-verified with the typed passphrase **before** anything is
  replaced, and replacing an existing vault needs an explicit confirm
  naming the entry count. Wrong passphrase/tamper/cancel = nothing changed.
- A corrupt vault record is never silently overwritten by Enable.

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
