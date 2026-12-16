# Workspace bundles (portable export/import)

A workspace bundle is one JSON file carrying the portable, non-secret parts of a Winkit workspace:

- **settings** (exported by an allowlist of known-safe keys only),
- **memory** (`WINKIT_MEMORY.md` and/or the memory JSON export),
- **goals** (`goals.json`),
- **procedures** (Teach Winkit procedures / workspace skills),
- **trajectories** (recent run journals — opt-in and redacted; not included by default).

It is built for moving a workspace between machines, backing up before an upgrade, or inspecting what you own. It is **not** a vault backup: provider keys, daemon tokens and sessions never enter a bundle.

## Secret exclusion: layers and residual risk

No bundle format can prove a negative, so exclusion is layered:

1. **File allowlist** — collectors read named files only. `vault.enc`, `vault.key`, `token`, `local-pair`, `.env*`, `*.pem`/`*.key` and private keys are never opened, and symlinks are never followed.
2. **Settings allowlist** — only known-safe settings keys with the right primitive shape export (`model`, `maxTokens`, compute knobs, …). `apiKey`, `savedKeys`, `daemonToken`, `browserUseKey`, `connectors`, `mcpCustom` and anything unknown are dropped; only dropped **key names** are recorded in the manifest. Non-JSON settings/goals are refused outright rather than exported raw.
3. **Trajectories opt-in + redacted** — run journals (`runs/*.ndjson`) are excluded unless `--trajectories` is passed, and known credential shapes are replaced with `[REDACTED]` before writing.
4. **Import re-scan** — every file is re-scanned for credential shapes (`sk-…`, `gsk_…`, `AIza…`, `ghp_…`, `xox…`, `AKIA…`, JWTs, `#pair=…` codes, URL userinfo, `password=…`, `DATABASE_URL=…`, private-key blocks, long `Bearer` values); settings must additionally contain allowlisted keys only. A hit refuses the whole import (values are never echoed, only the path/code).

**Residual risk:** a secret pasted into memory, procedure or goal text in a
shape none of the patterns recognize can still travel in a bundle. Bundles are
plain JSON — grep one before sharing it, and treat trajectory-bearing bundles
as sensitive even after redaction.

## Export

```bash
# daemon-owned files from ~/.winkit (no trajectories unless opted in)
npm run workspace:export -- --out ~/winkit-backup.winkit.json
npm run workspace:export -- --trajectories 20 --out ~/winkit-backup.winkit.json

# include browser-owned exports saved from the web app
npm run workspace:export -- \
  --settings ~/Downloads/settings.json \
  --memory ~/Downloads/memory.json \
  --procedures ~/Downloads/procedure-library.json \
  --trajectories 10 --out ~/winkit-backup.winkit.json

# inspect without writing
npm run workspace:export -- --dry-run --json
```

Defaults:

| Section | Source |
|---|---|
| settings | `--settings`, else `<home>/imported/settings.json`, else `<home>/settings.json` |
| memory | `--memory`, else `workspaces/<id>/work/WINKIT_MEMORY.md` (legacy `workspace/`) |
| goals | `--goals`, else `<home>/goals.json` |
| procedures | `--procedures` library JSON + `workspaces/<id>/work/.winkit/skills/*/SKILL.md` |
| trajectories | none by default; `--trajectories N\|all` takes recent `runs/*.ndjson`, redacted |

`--home` defaults to `$WINKIT_HOME` or `~/.winkit`; `--workspace` defaults to `default`.

## Bundle format

```jsonc
{
  "manifest": {
    "format": "winkit-workspace-bundle",
    "version": 1,
    "createdAt": "2026-12-15T…",
    "workspaceId": "default",
    "secretsExcluded": true,          // must be true to import
    "strippedKeys": ["savedKeys.anthropic"],
    "counts": { "settings": 1, "memory": 1, "goals": 1, "procedures": 2, "trajectories": 5 },
    "bytes": 123456,
    "sectionSummary": { "settings": { "files": 1, "bytes": 321, "sha256": "…" }, … },
    "files": [{ "path": "settings.json", "section": "settings", "bytes": 321, "sha256": "…" }]
  },
  "files": [{ "path": "settings.json", "section": "settings", "text": "…", "sha256": "…", "bytes": 321 }]
}
```

Every file carries its own SHA-256, and each section has an aggregate checksum over `path:sha256` lines.

## Import

```bash
# validate and show the plan; writes nothing
npm run workspace:import -- ~/winkit-backup.winkit.json --dry-run

# restore (refuses to overwrite existing files)
npm run workspace:import -- ~/winkit-backup.winkit.json

# overwrite with timestamped `.bak-<stamp>` backups
npm run workspace:import -- ~/winkit-backup.winkit.json --force

# skip run journals
npm run workspace:import -- ~/winkit-backup.winkit.json --no-trajectories
```

Validation before anything is written:

- manifest format/version, valid workspace id, `secretsExcluded: true`;
- every path is relative, NUL-free, no `..`, no sensitive file names, and inside its section prefix;
- section allowlist, duplicate paths, per-file (8 MB), total (64 MB) and file-count (500) caps;
- every SHA-256 and byte count recomputed, manifest entries and section checksums cross-checked;
- the credential scan above.

Then each target is resolved **inside** the Winkit home (a path that escapes it is rejected), existing files become conflicts unless `--force`, and writes are atomic (`0600`).

Where files land:

| Section | Target |
|---|---|
| settings | `<home>/imported/settings.json` (staged for inspection; there is no in-app import-apply yet, so re-apply values manually) |
| goals | `<home>/goals.json` |
| memory | `workspaces/<id>/work/WINKIT_MEMORY.md` or `…/.winkit/memory/<rest>` |
| procedures | `workspaces/<id>/work/.winkit/skills/<rest>` |
| trajectories | `<home>/runs/<rest>` |

A bundle is plain JSON: you can diff it, grep it, or open it in an editor before importing.
