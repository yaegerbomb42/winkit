# Implementation Note 07: Daemon Security, Origin Hardening & Multi-Workspace VMs

> Source: Architecture & code spec for `public/winkit.mjs`.

## 4 Trust-Boundary Failures Closed
1. **Browser-to-localhost exposure**: Replace `Access-Control-Allow-Origin: *` with strict `Host` header check (`ALLOWED_HOSTS` blocks DNS rebinding), strict `Origin` allowlist (`ALLOWED_ORIGINS` + `Sec-Fetch-Site` check + gated `Access-Control-Allow-Private-Network`), rate-limited one-time pairing codes (`2m` TTL, auto-revoked after 5 failures) -> scoped session tokens + `HttpOnly` cookie (`SameSite=None; Secure; Partitioned` for HTTPS cross-site, `SameSite=Strict` for local dev), and `crypto.timingSafeEqual`.
2. **Unauthenticated local display (`noVNC`)**: Replace fixed `6080` + `-SecurityTypes None` with dynamic loopback port (`127.0.0.1:0:6080`), per-container `0400` `/run/winkit/vnc.pass` (`-PasswordFile`), and an authenticated WebSocket proxy (`/workspaces/:id/vnc?ticket=...`) using single-use `30s` tickets + `Origin`/`Host` validation on HTTP upgrade.
3. **Shared multi-project state**: Validate `workspaceId` (`^[a-z0-9][a-z0-9_-]{1,47}$`), symlink-checked `0700` host dirs (`~/.winkit/workspaces/{id}`), isolated `winkit-vm-{id}` containers, and an idle sweeper (`15m` -> `docker pause`, `60m` -> `docker stop`).
4. **Credential exposure to `--dangerously-skip-permissions`**: Keep raw `ANTHROPIC_API_KEY`, `GH_TOKEN`, `SLACK_BOT_TOKEN` out of container `/proc/PID/environ` via a host-side **credential-injecting reverse proxy** (`WINKIT_PROXY_TOKEN`).

---

## 1. Host-Side Secret Proxy
- **Linux**: Bind-mounted Unix domain socket (`~/.winkit/run/{id}/secret-proxy.sock` -> `/run/winkit/secret-proxy.sock`), completely removing `--add-host host.docker.internal:host-gateway` so the container cannot reach `:7777` or host services.
- **macOS / Windows**: Automatic fallback to a per-workspace loopback listener (`host.docker.internal:<port>`) authenticated with `WINKIT_PROXY_TOKEN`.
- **Policy Enforcement**:
  - Hardcoded `upstreamOrigin` per service (`anthropic`, `github`, `slack`, `linear`, `notion`, `vercel`, `browseruse`), method allowlist (blocks `DELETE` on GitHub), blocked high-risk paths (`/user/keys`, `/authorizations`, `/admin.*`), path traversal rejection, and **`redirect: "manual"`** so secrets never leak on 3xx redirects.
  - Service connectors (GitHub, Slack, Linear, Notion, Vercel, Browser Use) resolve vault-first; their env names (`GH_TOKEN`, `SLACK_BOT_TOKEN`, `LINEAR_API_KEY`, `NOTION_TOKEN`, `VERCEL_TOKEN`, `BROWSER_USE_API_KEY`) are stripped from the agent env and serialized MCP config. The GitHub and Browser Use remote MCP endpoints are repointed at the proxy (`127.0.0.1:8787/github/mcp`, `127.0.0.1:8787/browseruse/v3/mcp`) with Authorization injected host-side. Browser Use routing is deny-by-default to `/v3/(mcp|tasks|browsers|profiles|files|workspaces|domains|cookies|sessions)`; account/billing/API-key paths are blocked. Legacy browser-settings values are only a proxy-resolution fallback when no vault item exists — they never enter VM env.
  - Test Connection is honest per service: Verified only on a confirming identity/handshake response (Browser Use: MCP `initialize` JSON-RPC result), Invalid on 401/403 or explicit auth failure, Unchecked otherwise. Results never carry the token.

## Residual Risks (accepted, documented)
- **Custom/locked MCP secrets**: arbitrary user MCP servers can still receive vault secrets via env/header `${NAME}` expansion inside the VM (0400 env file, passed by name). The agent process can read its own environment, so a custom MCP secret is exposed to agent-run code by design; only built-in service connectors are proxy-only.
- **Legacy plaintext settings**: pre-vault provider/connector keys may sit in browser localStorage until migration runs; migration moves them to the host vault and strips them, and `stripLegacySecrets` prevents write-back.
- **Proxy token in VM**: the per-workspace proxy token is readable inside the VM (`/run/winkit/proxy-token`, 0400) and doubles as the placeholder `ANTHROPIC_API_KEY`. It authorizes proxied API calls but is not itself a provider/service credential; upstream keys never enter the VM.
- **VNC password**: per-workspace, host-persisted `0600`, DES password file `0400` in the VM run dir; never in env, prompts, events, or API responses.

---

## 2. Container Hardening Flags
- `--user 1000:1000`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`
- Custom seccomp profile (`~/.winkit/seccomp-winkit.json`) blocking `ptrace`, `bpf`, `userfaultfd`, `mount`, `unshare`, `setns`, `kexec_load`, `keyctl`, etc.
- `--read-only` rootfs with bounded `nosuid,nodev` tmpfs (`/tmp`, `/run`, `/var/tmp`, `/home/winkit/.cache`), `--pids-limit=512`, `--ulimit nofile=4096:8192`.
