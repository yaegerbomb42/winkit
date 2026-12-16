# 58 — Encrypted bundle (`.wkenc` v1): format, threat model, runbook

Single-file encrypted transport for a 42/46-style backup dest, built because
a core-backup store contains credential-bearing blobs (`auth.*`, `token`,
`vault.*`, `local-pair`, `run/*/proxy-token` — see 46). Plaintext dests stay
on encrypted local volumes; `.wkenc` bundles are what you copy **off-box**.

```bash
export WINKIT_BACKUP_PASSPHRASE='…'   # or: --passphrase-file /path (0600; looser WARNs)
node sprint/58-encbundle.mjs export --dest <46dest> --out <file.wkenc>
node sprint/58-encbundle.mjs verify  --bundle <file.wkenc>
node sprint/58-encbundle.mjs import  --bundle <file.wkenc> --to <emptydir>
```

Pure Node builtins (`node:crypto` only for crypto). Tests:
`node --test sprint/58-encbundle.test.mjs` — **10/10 pass** (temp fixtures).

## Format v1 (every field)

Single file. JSON header lines are LF-terminated UTF-8; ciphertext is raw
bytes immediately following its entry header (length from the header — no
separator). Entries are sorted by `path`.

| Part | Field | Meaning |
|---|---|---|
| Magic header | `v` | format version, `1` |
| | `kdf` | `"scrypt"` |
| | `N`,`r`,`p` | scrypt cost params used for this bundle's key |
| | `saltB64` | per-bundle random 16-byte scrypt salt |
| | `createdAt` | ISO-8601 creation time |
| | `tool` | producer id, `"sprint/58"` |
| Entry header | `path` | `_blobs/<sha256>` for store blobs; `manifests/<timestamp>/manifest.json` for dest manifests (manifests are entries, so bundles are self-describing) |
| | `size` | plaintext byte length (= ciphertext length, GCM is a stream mode) |
| | `sha256` | hex sha256 of the **plaintext** |
| | `ivB64` | per-entry random 12-byte AES-GCM nonce |
| | `tagB64` | per-entry 16-byte GCM authentication tag |
| Footer | `{"end":true,"entries":N}` | EOF before it = truncated bundle |

Crypto: `key = scrypt(passphrase, salt, 32, {N,r,p})`; each entry encrypted
with AES-256-GCM under a fresh IV. Decode verifies **every** entry's GCM tag
and plaintext sha256 in memory **before writing anything**; any failure
refuses the whole import (dest untouched — nonexistent stays nonexistent,
empty stays empty). Import writes with `flag:"wx"` into a nonexistent-or-empty
target only, then re-hashes each written file.

Passphrase handling: `--passphrase-env VAR` (default
`WINKIT_BACKUP_PASSPHRASE`) or `--passphrase-file` (0600 expected; looser
permissions warn on stderr but proceed). `--passphrase …` on argv is
**refused with exit 2** (visible in `ps`). Passphrase and plaintext secrets
are never printed. Wrong passphrase and any tag failure surface as:
`decryption failed (wrong passphrase or corrupt bundle) — entry <path>`
(exit 1). Truncation/corruption are clean one-line errors, never stack traces.

## Real proof (real home → 46 core dest → bundle → import)

| Step | Result |
|---|---|
| `46-corebackup backup` (real home, temp dest) | 315 files / 10,411,872B, 208 blobs, 73ms |
| `export` (.wkenc, env passphrase) | **209 entries** (208 blobs + 1 manifest), 10,403,255 plaintext bytes → **10,452,270-byte bundle** (~49KB overhead), bundle sha256 `e8ec69c9…`, 46ms |
| `verify` | OK — 209 hash matches, 32ms, nothing written |
| `import` to fresh temp dest | 209 entries / 10,403,255B restored, 60ms |
| Sampled hash compare (5 files) | **all equal**: `sessions.json`, a `runs/*.ndjson`, a checkpoint `objects/…` payload, chromium `Default/Account Web Data`, a `.claude/projects/*.jsonl` |
| Real home | `sessions.json` sha256 identical before/after; all temp dests/bundle removed and verified gone |

For scale: the metadata-only 16 snapshot is 7.1MiB/100 files; the encrypted
core bundle above (~10.0MiB on disk) is the 46 core (9.9MiB logical) made
transportable.

## Threat model (honest limits)

**What it protects:** bundle contents at rest/in transit — blob bytes and the
manifests themselves are encrypted (manifests are included *as entries*, so
an imported bundle yields a complete, verifiable 46 dest). An attacker with
the file but not the passphrase faces scrypt + AES-256-GCM.

**The passphrase IS the security.** There is no key escrow — forget it and
the bundle is permanently unrecoverable (by design). Offline brute force is
bounded only by passphrase entropy × scrypt cost: default `N=16384, r=8, p=1`
(~16MiB memory, tens of ms per guess on this machine) is a reasonable floor,
not a high one. Use a generated passphrase (≥5–6 diceware words or 20+
random chars) from a password manager, unique per dest lineage, and raise
`--kdf-n 32768` (or 65536) for high-value bundles — import reads params from
the header, so older bundles stay readable. Store the passphrase **separately**
from the bundle (password manager; never in the same directory/email thread).

**Metadata leakage (by format design):** entry headers are plaintext JSON, so
anyone holding the bundle sees entry count, each entry's `path` — including
**blob sha256 filenames** — plaintext `size`, plaintext `sha256`, bundle
`createdAt`, and KDF params. A sha256 name lets an attacker confirm "this
blob is file X" if they already possess X. Sizes reveal approximate content
structure (encryption here is length-preserving; no padding/compression).
If that metadata is unacceptable, pad/encrypt at the volume layer instead.

**Unauthenticated headers (v1 limitation):** the GCM tag authenticates
ciphertext under its header's IV, but header fields themselves (`path`,
`size`, `sha256`) are not cryptographically bound to the ciphertext. Tampering
is still caught in practice — wrong `size` desyncs framing (auth/truncation
failure), wrong `sha256` fails the post-decrypt hash check, `path` is confined
by safe-path rules (`..`/absolute refused on import) — but a v2 should
HMAC/sign the header JSON with a derived key. Treat header metadata as
advisory, contents as authenticated.

**Other limits:** entries are held in memory (plaintext buffers) — fine at
~10MiB scale, not designed for multi-GB single blobs (streaming is a v2).
No compression (bundle ≈ plaintext + ~235B/entry overhead). Same passphrase
across bundles = same compromise blast radius (salts/IVs differ per
bundle/entry, so keys differ; passphrase reuse is still discouraged).
Export enumerates only `_blobs/<64-hex>` files and `manifests/*/manifest.json`;
anything else in the dest is skipped and listed in the export summary.
Bundle file is written `0600` via tmp+rename; `--force` required to overwrite.

## Off-box runbook

```bash
# 0. Fresh core backup (read-only on the real home) — or reuse an existing dest:
node sprint/46-corebackup.mjs backup --dest /Volumes/Encrypted/winkit-core

# 1. Passphrase in a 0600 file (created by your password manager/editor, not echo-less shell history games):
chmod 600 /path/to/passphrase.txt
node sprint/58-encbundle.mjs export --dest /Volumes/Encrypted/winkit-core \
  --out /Volumes/Encrypted/winkit-core-$(date +%Y%m%d).wkenc --passphrase-file /path/to/passphrase.txt

# 2. Prove it before it leaves the machine:
node sprint/58-encbundle.mjs verify --bundle winkit-core-YYYYMMDD.wkenc --passphrase-file /path/to/passphrase.txt

# 3. Copy off-box (scp/rsync/object storage). Keep the passphrase elsewhere.

# 4. Recovery on a new machine:
node sprint/58-encbundle.mjs import --bundle winkit-core-YYYYMMDD.wkenc --to ~/.winkit.core-restored \
  --passphrase-file /path/to/passphrase.txt
node sprint/46-corebackup.mjs verify --dest ~/.winkit.core-restored   # store-level re-check
# then compose per 46/38: 16 metadata snapshot (if any) under the core overlay,
# 42 workspace content, boot via 08-service units, re-pair in the browser.
```

Before any `16-update.mjs --apply` on the live install, the hardening chain
is: 31 drill → 38 boot drill → 46 core backup → **58 encrypted export**
(so the pre-update state exists off-box, encrypted, before the store that
rollbacks read from is touched).

## Tests

`node --test sprint/58-encbundle.test.mjs` — **10/10 pass**: round-trip +
header shape, no passphrase/plaintext (incl. no 9-byte plaintext runs from
blob fixtures) in bundle bytes, export→import byte-identical trees, wrong
passphrase refused with clean message and untouched dests, flipped-ciphertext
byte refused naming the entry, truncated bundle → clean `truncated` error
(no stack), argv passphrase refused (both forms, exit 2), passphrase-file
0600 silent / 0644 warns-but-works, non-empty import target refused intact,
unit-level corrupt-header handling. No real home touched by tests.
