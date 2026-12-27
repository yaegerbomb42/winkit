# Deploy automation — no Mac operator

Goal: merging to `main` deploys Winkit to the VPS and proves it live, with
no human/Mac in the loop. Pipeline: `.github/workflows/deploy-vps.yml` →
`vps.mjs release --mode repo --auto-rollback --expect-commit $GITHUB_SHA` →
`verify` → `doctor --public` → `audit`. Rules in `ops/AGENTS.md` and
`ops/REDEPLOY.md` still outrank this page. Never touch `55.conf`.

## One-time owner setup (~10 min, James only — secrets never go in chat/repo)

1. **Dedicated deploy key** (on a trusted machine, e.g. the Mac). This is a
   new key used only by GitHub Actions — never reuse the `ubuntu` admin key
   (`~/.ssh/infra_vps_key`) or any agent key:

   ```bash
   ssh-keygen -t ed25519 -f ~/winkit-deploy-key -C github-actions-winkit-deploy -N ""
   # authorize the PUBLIC half on the VPS, restricted:
   echo "no-agent-forwarding,no-port-forwarding,no-X11-forwarding,no-pty $(cat ~/winkit-deploy-key.pub)" \
     | ssh yaeger-vps 'cat >> ~/.ssh/authorized_keys'
   ```

   Why `ubuntu`: `release` publishes the site with `sudo rsync` and writes
   under `/home/ubuntu` (`~/winkit-release`, `~/winkit-runner-src`). The
   dedicated key is revocable alone: delete its `authorized_keys` line.

2. **Pinned host key** (public data, but verify it — do not trust a blind
   keyscan). Compare against a known-good source (Mac `~/.ssh/known_hosts`
   entry for the VPS, or the Oracle console):

   ```bash
   ssh-keyscan -t ed25519 147.224.158.118   # line must match known-good
   ```

3. **GitHub environment secrets**: repo Settings → Environments → New
   environment `production` → add secrets:
   - `VPS_SSH_KEY` — contents of `~/winkit-deploy-key` (private half), then
     delete the local private file or move it to a password manager.
   - `VPS_HOST` — `147.224.158.118`
   - `VPS_HOST_KEY` — the verified `ssh-keyscan` line from step 2.
   Do **not** add required reviewers if deploys should be automatic; branch
   protection on `main` is the gate. Optionally restrict the environment to
   the `main` branch.

4. **Prove it**: Actions → deploy-vps → Run workflow. Green means release +
   verify (health commit == that SHA) + doctor + audit all passed. A push to
   `main` before step 3 warns `deploy NOT run` and skips — that is **not** a
   deploy and live stays stale; a manual run without secrets fails fast.

## Muse (CEO 1) VPS access

Separate from Actions: Muse gets its **own named agent key**, never the
deploy or admin key.

1. Muse generates a keypair inside its own VM (`~/.ssh/`, persistent) and
   gives James only the **public** line, comment `muse-ceo1`.
2. James (or `ubuntu`) appends it to the agent account (see `ops/AGENTS.md`):

   ```bash
   echo "ssh-ed25519 AAAA... muse-ceo1" | ssh yaeger-vps 'sudo tee -a /home/agent/.ssh/authorized_keys'
   ```

3. Muse verifies read-only first: `ssh agent@147.224.158.118 'docker ps'`,
   then `node ops/scripts/vps.mjs audit` / `doctor`.
4. Revoke = delete the `muse-ceo1` line. Note: the Muse VM's SSH egress has
   reset at key exchange before; if that persists, Actions remains the deploy
   path and Muse access is doctor/audit via public checks until egress works.
   Docker-group membership makes `agent` trusted — treat the key accordingly.

## VPS Winkit-only audit + cleanup

`node ops/scripts/vps.mjs audit [--json]` is read-only and report-first:
containers (only `winkit-runner` + `traffic-controller` + sanctioned
`litellm-pool`), public listeners
(22/80/443; NPM admin `:81` and daemon `:7777` must not be public), cron
(backup/cert/winkit only), proxy confs (`55/60/61/62.conf`, plus `63.conf` = serth.147-224-158-118.sslip.io SERTH; 62 = litellm.winkit.live pool —
never recreate
`55.conf` in the NPM UI), disk, stray images/volumes. Exit 0 PASS / 1 FAIL /
2 UNCERTAIN. It runs after every automated deploy.

Cleanup is deliberate, never automatic: read the audit, archive anything
being removed (restore command recorded), remove one thing at a time, re-run
`audit` + `doctor`. Unknown container/cron/image = investigate first; it may
be a legacy archive someone still needs.
