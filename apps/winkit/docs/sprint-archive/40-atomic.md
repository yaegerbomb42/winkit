# WINKIT — Atomicity Inventory & Patches (BUILDER-40, Lead Hardening Architect)

Scanner/proof: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/40-atomic.mjs`
(run: `node sprint/40-atomic.mjs` — ranked inventory + fixture experiment, exit 0).
Scope: every persistent write in `public/winkit.mjs` + `shared/*.mjs`
(shared has **zero** writers — pure readers/helpers). Post Patch B (drain/log) and
Patch C (`sessions.json` → `atomicWrite`, verified at `public/winkit.mjs:305`).

## Inventory outcome

46 writer sites found (embedded `EMBEDDED_VM_FILES` literal excluded):
**26 already atomic** (`atomicWrite` or tmp+rename), **3 appends**, **9 ranked DIRECT**
non-atomic JSON/state writers (patched below), remainder trivial/self-healing.

Already-atomic (no action): `sessions.json` (Patch C), `scheduler.json`
(`writeSchedulerStore`), `autonomous.json` (`persistAutonomousSnapshot`),
`vault.enc` + provider `writeVault` (tmp+rename), `providers.json`
(tmp+rename), connectors store (tmp+rename), `catalog.json`/`pinned.json`/
`ephemeral.json`, contexts index+state, `models.json` snapshot, HITL files
(lock/delta/mode), approvals, verify config, session-state, GPU fallback,
secret env file, gradient/sculpt `deps.writeFile` (both already `atomicWrite`).

Reader tolerance pattern (why most corruption ≠ boot failure): `readJsonFile`
(`:9322`) returns `null` on any parse error and nearly every reader degrades to
defaults/empty. The exceptions that *throw* are `vaultMasterKey` (length≠32 →
`vault.key is corrupt`) — see P2. Silent-loss readers: scheduler (normalize →
empty store), sessions (`load()` catch → all sessions dropped), profiles/
connectors/MCP-lock (→ empty), run meta (`loadRunMeta` → null → run invisible).

## Ranked non-atomic writers → patches P1–P9

Rank = crash impact × writer frequency (scanner rules, boot-critical first).
All patches: mechanically generated (difflib, anchored strings asserted unique),
each independently optional, verified in a temp tree (method below). Every patch
converts the direct `writeFileSync` to the daemon's existing `atomicWrite`
(tmp `0600` + rename, `:9318`) — same final mode (0600) as the current calls,
except P1/P6/P8 noted below.

| # | site | target | impact×freq | crash effect if killed mid-write |
|---|---|---|---|---|
| P1 | `installClaudeHooks` :9468 | `<wsHome>/.claude/settings.json` | 4×5=20 | every run start; truncated → daemon re-reads as `{}` and rewrites **clobbering other hooks**; Claude Code may fail loading hooks that run |
| P3 | `RunJournal.writeMeta` :10366 | `~/.winkit/runs/<id>.meta.json` | 3×3=9 | run create/finish; truncated → meta null → run invisible (ndjson survives) |
| P4 | `pruneRunJournals` :10543 | same meta files | 3×3=9 | boot prune rewrite; same invisibility |
| P5 | `writeSeccomp` :2529 | `~/seccomp-winkit.json` (`SECCOMP_FILE` :60) | 3×2=6 | rewritten each boot; truncated hurts only that boot's VM starts, self-heals next boot |
| P2 | `vaultMasterKey` :10602 | `~/.winkit/vault.key` | 5×1=5 | once-ever creation, but truncated → length≠32 **throws on every vault read until manual repair** |
| P8 | `buildContext` :1627 | VM image build-context files | 2×2=4 | every boot; partial → docker build fails until next boot rewrite |
| P9 | `writeLocalPairSecret` :12571 | `~/.winkit/local-pair` | 2×2=4 | every boot; truncated → Next autopair mismatch until next boot |
| P6 | `writeMcpLock` :9765 | `<ws>/winkit-mcp.lock.json` (`mcpLockPath` :9721) | 3×1=3 | MCP install only; truncated → empty lock, installed servers forgotten |
| P7 | `loadOperatorToken` :13701 | `~/.winkit/token` | 3×1=3 | once; truncated/empty → silently regenerated, manual pairings invalidated |

Mode notes: P1/P6 currently write default mode (no `{mode}` option, i.e. 0666&~umask);
`atomicWrite` makes them 0600 — strictly tighter, no reader impact (same OS user;
in-VM reader of P6? lock is host-side via daemon API, host user only). P8 files go
0600 (was default): build context is read by the Docker daemon (root/buildkit
bypasses DAC in practice); flagged here so the merger can decide — drop P8 if a
live image build ever objects to the tighter mode.

### P1 — Claude hooks settings (highest frequency)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -9465,7 +9465,7 @@
     const file = path.join(dir, "settings.json");
     const cur = readJsonFile(file) || {};
     cur.hooks = { ...(cur.hooks || {}), PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "node /opt/winkit/pretool-hook.cjs", timeout: 960 }] }] };
-    fs.writeFileSync(file, JSON.stringify(cur, null, 2));
+    atomicWrite(file, JSON.stringify(cur, null, 2));
   } catch {}
 }
 
```

### P2 — vault master key (highest impact; `atomicWrite` accepts Buffer, tmp mode 0600)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -10599,7 +10599,7 @@
   if (!create) return Buffer.alloc(0);
   const k = crypto.randomBytes(32);
   fs.mkdirSync(home, { recursive: true, mode: 0o700 });
-  fs.writeFileSync(file, k, { mode: 0o600 });
+  atomicWrite(file, k);
   return k;
 }
 
```

### P3 — run journal meta (create/finish)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -10363,7 +10363,7 @@
   }
   writeMeta() {
     try {
-      fs.writeFileSync(this.metaFile, JSON.stringify(this.meta), { mode: 0o600 });
+      atomicWrite(this.metaFile, JSON.stringify(this.meta));
     } catch (e) { logCatch("b1:writeMeta", e); }
   }
   append(event) {
```

### P4 — run journal meta (boot prune rewrite)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -10540,7 +10540,7 @@
       if (!stale) continue;
       // Finalize instead of keeping a zombie "running" entry forever; retention then applies.
       meta = { ...meta, status: "error", endedAt: new Date(started || now).toISOString(), note: aliveNow === false ? "daemon process exited while run was active" : "stale running journal pruned" };
-      try { fs.writeFileSync(path.join(dir, id + ".meta.json"), JSON.stringify(meta), { mode: 0o600 }); } catch (e) { logCatch("b1:pruneRunJournals", e); }
+      try { atomicWrite(path.join(dir, id + ".meta.json"), JSON.stringify(meta)); } catch (e) { logCatch("b1:pruneRunJournals", e); }
       journals.delete(id);
     }
     const ended = Date.parse(meta.endedAt || meta.startedAt || "") || 0;
```

### P5 — seccomp profile (rewritten each boot)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -2526,7 +2526,7 @@
 }
 
 function writeSeccomp() {
-  fs.writeFileSync(SECCOMP_FILE, JSON.stringify(seccompProfile(), null, 2), { mode: 0o600 });
+  atomicWrite(SECCOMP_FILE, JSON.stringify(seccompProfile(), null, 2));
   return SECCOMP_FILE;
 }
 
```

### P6 — MCP install lock

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -9762,7 +9762,7 @@
 }
 
 function writeMcpLock(w, lock) {
-  fs.writeFileSync(mcpLockPath(w), JSON.stringify(lock, null, 2));
+  atomicWrite(mcpLockPath(w), JSON.stringify(lock, null, 2));
 }
 
 /** MCP servers recorded in winkit-mcp.lock.json that are safe to start (allowlisted command, not blocked). */
```

### P7 — operator token

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -13698,7 +13698,7 @@
   try { t = fs.readFileSync(tokenFile, "utf8").trim(); } catch (e) { logCatch("b1:loadOperatorToken", e); }
   if (!t) {
     t = crypto.randomBytes(24).toString("hex");
-    fs.writeFileSync(tokenFile, t, { mode: 0o600 });
+    atomicWrite(tokenFile, t);
   }
   try { fs.chmodSync(tokenFile, 0o600); } catch (e) { logCatch("b1:loadOperatorToken", e); }
   return t;
```

### P8 — VM image build context (see mode note above)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -1624,7 +1624,7 @@
   };
   const h = crypto.createHash("sha256");
   fs.mkdirSync(dir, { recursive: true });
-  for (const [n, c] of Object.entries(files)) { fs.writeFileSync(path.join(dir, n), c); h.update(n + c); }
+  for (const [n, c] of Object.entries(files)) { atomicWrite(path.join(dir, n), c); h.update(n + c); }
   return "winkit-vm:" + h.digest("hex").slice(0, 10);
 }
 
```

### P9 — local auto-pair secret (rewritten each boot; exit-hook cleanup unchanged)

```diff
--- a/apps/winkit/public/winkit.mjs
+++ b/apps/winkit/public/winkit.mjs
@@ -12648,7 +12648,7 @@
       const st = fs.lstatSync(file);
       if (st.isSymbolicLink() || !st.isFile()) fs.rmSync(file, { force: true });
     } catch (e) { logCatch("b1:writeLocalPairSecret", e); }
-    fs.writeFileSync(file, secret + "\n", { mode: 0o600 });
+    atomicWrite(file, secret + "\n");
     fs.chmodSync(file, 0o600);
     localPairSecret = secret;
   } catch (e) {
```

## Deliberately not patched

- **Appends** (`RunJournal.append` ndjson :10331, autonomous journal :8180,
  gradient `appendFile` :8141): whole-file rewrite per frame would destroy the
  append-only journal design and its frequency profile. Partial-last-line risk is
  bounded: one frame lost, `seq` gap detectable on replay. Correct fix class is
  length/checksum framing, not atomic rename — out of scope here.
- **VNC password** (:586): reader validates `/^[A-Za-z0-9_-]{8}$/` and regenerates
  on any mismatch — self-healing by design.
- **`host.alive`** (:9358/:9380): trivial timestamp, overwritten every 15 s; a
  truncated value is never parsed (mtime is the signal).
- **Git excludes** (:922-954): non-JSON, rewritten when content differs.
- **Uploads** (:4596): user data files, not state JSON; atomic rename would be
  valid but doubles disk churn for large uploads — merger's call, unranked here.

## Verification (method + results)

Temp-tree method: `cp -R public shared` into a fresh `mktemp` tree mirroring
`apps/winkit/…`, `git init` there, then for each patch `git apply --check`
(against pristine copy), then applied **all nine** in the temp tree only:
`node --check` on the patched copy passed, and an import smoke
(`WINKIT_HOME=<temp> node -e import(...)`) loaded **406 exports** clean.
The real tree was never patched (`git apply --check` only; daemon grep for the
new lines = 0). Re-extracting the diffs *from this md* and `git apply --check`-ing
them against a fresh temp copy also passes 9/9. Note: `public/winkit.mjs` shifted
under parallel Batch-1 work mid-assignment (anchors moved, P4's catch became
`logCatch`); diffs above were regenerated from the then-current file and
re-verified — re-run `--check` at merge time as usual.

Fixture proof (in `40-atomic.mjs` Part 2 — **fixture logic, not the daemon**):
child loops writing 32 MB JSON payloads, ready-file handshake, parent SIGKILLs
at random 0–10 ms points, 25 kills/mode/run. Across 6 runs today (150 kills/mode):
**old direct-write truncated 5/150, patched tmp+rename 0/150, missing 0/150**.
The window is narrow per-write (~3%) — the risk is cumulative across the
thousands of hook/meta writes a 24/7 daemon performs, and a single hit on
`vault.key` (P2) or hooks `settings.json` (P1) is the expensive case. Exit 0.

Suggested merge order: **P2, P1, P3+P4, P6, P5, P7, P9, P8** (catastrophe-first,
then frequency; P8 last due to its mode-change caveat). Post-apply:
`node --check public/winkit.mjs && node sprint/28-shutdown.mjs && node sprint/40-atomic.mjs`
(40's ranked list should then show only appends + trivial writers remaining).
