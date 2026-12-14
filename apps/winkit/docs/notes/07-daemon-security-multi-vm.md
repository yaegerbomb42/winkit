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
  - Hardcoded `upstreamOrigin` per service (`anthropic`, `github`, `slack`), method allowlist (blocks `DELETE` on GitHub), blocked high-risk paths (`/user/keys`, `/authorizations`, `/admin.*`), path traversal rejection, and **`redirect: "manual"`** so secrets never leak on 3xx redirects.

---

## 2. Container Hardening Flags
- `--user 1000:1000`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`
- Custom seccomp profile (`~/.winkit/seccomp-winkit.json`) blocking `ptrace`, `bpf`, `userfaultfd`, `mount`, `unshare`, `setns`, `kexec_load`, `keyctl`, etc.
- `--read-only` rootfs with bounded `nosuid,nodev` tmpfs (`/tmp`, `/run`, `/var/tmp`, `/home/winkit/.cache`), `--pids-limit=512`, `--ulimit nofile=4096:8192`.
