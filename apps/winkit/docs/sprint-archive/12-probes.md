# Sprint 12 — Attack-Sim Probes (BUILDER-12, import-only retry)

- Probe suite: `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/12-probes.mjs`
- Target module (read-only, not edited): `/Users/yaeger/Desktop/winkit/apps/winkit/public/winkit.mjs`
- Method: import-only. No daemon subprocess was spawned in this round. Pure Node builtins (`node:assert/strict`).
- Run: `node --check sprint/12-probes.mjs && node sprint/12-probes.mjs` (from `apps/winkit/`)

## Real result

```text
SUMMARY pass=65 fail=0 total=65
exit:0
```

`node --check` passed (the run was chained with `&&`), and the suite exited 0.

## Adaptations (import names)

No renames were needed. All five required exports exist exactly as named and are callable/class constructors:

- `createSecurityPolicy` — `public/winkit.mjs:111`
- `PairingCodes` — `public/winkit.mjs:241`
- `SessionStore` — `public/winkit.mjs:283`
- `TicketStore` — `public/winkit.mjs:376`
- `isValidWorkspaceId` — `public/winkit.mjs:415`

One addition beyond the required five: `validateRequest` (`public/winkit.mjs:165`) was also imported, because it is the full request gate (Host → Origin → Sec-Fetch) that `createSecurityPolicy` alone does not exercise. Clock injection was used where constructors accept `now`: `PairingCodes({now})` at line 242, `SessionStore({now})` at line 284, `TicketStore({now})` at line 377. TTLs were overridden (`ttlMs`) for deterministic expiry probes instead of importing the module-private constants (`PAIR_TTL_MS` line 52, `SESSION_TTL_MS` line 54, `TICKET_TTL_MS` line 55).

## Results by group (65 probes, all PASS)

| Group | Probes | Result | Source lines |
|---|---|---|---|
| Baseline imports callable | 1 | PASS | — |
| Policy Host (`checkHost`) | 16 | PASS | `winkit.mjs:111-151` |
| Policy Origin (`isAllowedOrigin`) | 8 | PASS | `winkit.mjs:118-154` |
| `validateRequest` full gate | 13 | PASS | `winkit.mjs:165-190` |
| Pairing codes | 9 | PASS | `winkit.mjs:241-280` |
| Sessions | 7 | PASS | `winkit.mjs:283-329` |
| Tickets | 6 | PASS | `winkit.mjs:376-410` |
| Workspace IDs | 5 | PASS | `winkit.mjs:414-415` |
| **Total** | **65** | **65 PASS / 0 FAIL** | |

Attack coverage, in brief: spoofed Host (`evil.example`, lookalikes, `@`/path injection, wrong port, trailing dot, empty, spoofed `X-Forwarded-Port`) rejected; foreign/`null`/lookalike Origins rejected; cross-site `Sec-Fetch-Site` without Origin rejected for fetch (403) and for WebSocket upgrade; pairing brute-force revoked after 5 well-formed wrong guesses and the correct code then fails, reuse fails, expiry (injected clock) fails; session/ticket tampering, garbage inputs, wrong-workspace tickets, and expiry rejected without throwing; workspace traversal (`../../etc`, `/etc/passwd`, `a/b`, `a\b`, `%2e%2e/etc`, etc.) rejected by `isValidWorkspaceId`.

## FAIL findings

None. There are 0 FAIL probes, so there are no severity-ranked failures to report.

## Observations (not failures — documented, intentional exceptions)

Severity-ranked residual considerations, all passing as designed and commented in source:

1. **Low — cross-site top-level navigation allowed without Origin** (`winkit.mjs:177,187`). `Sec-Fetch-Mode: navigate` + `Dest: document` bypasses the cross-site check so the pairing link can be opened from a browser. Safe only if GET navigations have no state-changing side effects beyond pairing redemption. The same exception is correctly denied to WebSocket upgrades (`!websocket`, line 177; probed PASS).
2. **Low — cross-site `no-cors` subresources allowed without Origin** (`winkit.mjs:178`). Documented for noVNC static assets. `no-cors` responses are opaque to the requester, so read-out risk is limited, but any future state-changing `no-cors` endpoint would inherit this bypass.
3. **Low — iframe navigation allowed with absent Referer** (`winkit.mjs:182-186`). `dest: iframe` + `navigate` is allowed when Referer is absent or from an allowlisted origin; an evil Referer is rejected (probed PASS). Absent-referer allowance is the weaker branch — worth re-checking if the viewer gains sensitive query handling.
4. **Info — forwarded headers trusted in `checkHost`** (`winkit.mjs:142-150`). A portless `localhost` Host with `X-Forwarded-Proto: https` is accepted for reverse-proxy deployments. The hostname allowlist still gates this (evil Host + spoofed forwarded headers is rejected; probed PASS), so exploitability requires already controlling the Host to a loopback name.
5. **Info — malformed pairing guesses don't count toward revocation** (`winkit.mjs:265-267`). Codes shorter than 16 chars (and non-strings) return invalid without incrementing failures. This prevents lockout-DoS via truncated junk; well-formed brute force is still revoked after 5 failures (`winkit.mjs:273-277`; probed PASS).

## Verification

- Step 1 was verified live before expansion: minimal file printed `import-ok function function function function function` and was read back from disk.
- Final suite: `node --check` clean, run output ends `SUMMARY pass=65 fail=0 total=65`, exit 0.
- No files outside `sprint/12-probes.mjs` and this report were edited.
