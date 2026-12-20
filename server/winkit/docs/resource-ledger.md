# Winkit Resource Ledger

A durable, single-writer quota admission ledger for the Winkit daemon.

## Responsibility

`ResourceLedger` is the durable admission/accounting authority. A scheduler or
`QuotaPacer` may estimate provider capacity and order work, but it must not
start a provider request until this ledger has durably transitioned the
reservation from `RESERVED` to `DISPATCHED`.

The ledger handles multiple dimensions atomically: for example, RPM + RPD + TPM
must all be available or none are reserved. It persists a hash-chained NDJSON
write-ahead log, periodically writes an integrity-checked snapshot, serializes
concurrent async callers, and enforces a single process owner for its storage
folder.

It does not itself call providers, infer unknown quotas, or claim that an API
HTTP success means task success.

## Storage model

Use a private directory under the daemon's state home, for example:

```js
const ledger = new ResourceLedger({
  dir: path.join(WINKIT_HOME, "resource-ledger"),
  snapshotEvery: 250,
  reservationTtlMs: 30_000,
  uncertainAfterMs: 30_000,
  terminalRetentionMs: 30 * 24 * 60 * 60 * 1000,
});
```

The directory contains:

- `resource-ledger.lock`: exclusive process ownership record.
- `resource-ledger.reaper.lock`: serialization for stale-lock reclamation.
- `resource-ledger.ndjson`: append-only, fsync'd, hash-chained event log.
- `resource-ledger.snapshot.json`: atomically replaced compact state with a checksum.

Only one Node process may own a ledger directory. Async requests inside that
process are serialized. Do not put the directory on NFS or share it between
hosts. A multi-process or multi-host deployment must replace this storage
implementation with a transactional database implementation using atomic
multi-row reservations and row/advisory locking.

If the main process lock is stale, the next process checks the PID and Linux
process start ticks before reclaiming it. If the *reaper* lock itself is left
behind by a process crash, startup fails closed with `RESOURCE_LEDGER_REAPER_STALE`.
An operator must verify that no writer/reclaimer is alive before removing that
stale reaper lock. Do not delete a lock merely to make startup succeed.

## Provider quota configuration

Only configure limits known from provider documentation or a fresh provider
quota response. Never invent missing limits.

```js
const providerId = "groq";
const now = Date.now();

await ledger.configureProvider(providerId, {
  rpm: 30,
  rpd: 1_000,
  tpm: 60_000,
  // Supply the provider's exact next reset only when its daily limit is a
  // fixed-reset quota. Otherwise RPD is modeled as a rolling 24-hour window.
  dailyResetAtMs: knownNextDailyResetMs,
  safetyFraction: 0.05,
  now,
});
```

RPM and TPM are modeled as 60-second sliding windows. RPD is a rolling 24-hour
window unless a real next daily reset is supplied, in which case it is modeled
as a fixed 24-hour window. The five-percent safety margin above is a
configurable starting policy, not a provider guarantee.

If the provider key was already consumed outside this daemon before startup,
seed that observed usage once per dimension before allowing any local request:

```js
await ledger.seedExternalUsage({
  key: providerQuotaKey(providerId, "tpm"),
  amount: alreadyUsedTokensFromProviderSnapshot,
  seedId: `startup:${providerId}:tpm:${quotaWindowIdentity}`,
  source: "provider-quota-response",
  observedAtMs: Date.now(),
});
```

`seedExternalUsage` is deliberately one-time per quota key and must precede
local usage/reservations. It timestamps the baseline at observation time,
which is conservative for a rolling window. It is not a continuous external
usage synchronization API. If the same API key is used by other applications
while Winkit is running, add a provider-specific authoritative reconciliation
adapter before treating this ledger as a complete account-wide quota view.

## Mandatory dispatch protocol

Every provider call must follow this sequence:

```js
const resources = [
  { key: providerQuotaKey(providerId, "rpm"), amount: 1 },
  { key: providerQuotaKey(providerId, "rpd"), amount: 1 },
  {
    key: providerQuotaKey(providerId, "tpm"),
    amount: estimatedInputTokens + maximumOutputTokens,
  },
];

const reservation = await ledger.reserveAtomic({
  runId,
  idempotencyKey: `${runId}:${stepId}:${attempt}`,
  purpose: "MODEL_CALL",
  resources,
  metadata: { modelId, stepId },
});

if (!reservation.accepted || !reservation.dispatchEligible) {
  // Do not call the provider. Replan, wait, or report that no route is feasible.
  return { scheduled: false, reason: reservation.reason, blockers: reservation.blockers };
}

const dispatch = await ledger.markDispatched(reservation.reservationId);
if (!dispatch.ok || dispatch.duplicate) {
  // Crucial: a repeated DISPATCHED marker never authorizes a second network call.
  return { scheduled: false, reason: dispatch.reason ?? dispatch.status };
}

// Only now may the network request begin.
```

The `DISPATCH` marker is fsync'd before `markDispatched` returns. If the process
crashes after that marker but before the request is actually sent, restart
conservatively changes the reservation to `UNCERTAIN`. This may waste quota,
but prevents an accidental duplicate call when the original effect is unknown.

Use a stable idempotency key for the exact same logical attempt. Reusing that
key with changed resources, purpose, or metadata throws an idempotency conflict.
Terminal reservations and idempotency records are retained for 30 days by
default, then compacted from the snapshot. Use globally unique attempt keys
(UUID-backed run/step/attempt identities); do not rely on permanent idempotency
protection after the retention period. Active and `UNCERTAIN` reservations are
never pruned by terminal-history retention.

## Settlement and uncertain outcomes

On a completed provider response:

```js
await ledger.settle({
  reservationId: reservation.reservationId,
  actuals: [
    { key: providerQuotaKey(providerId, "rpm"), amount: 1 },
    { key: providerQuotaKey(providerId, "rpd"), amount: 1 },
    { key: providerQuotaKey(providerId, "tpm"), amount: actualInputTokens + actualOutputTokens },
  ],
  evidenceId: providerRequestId,
});
```

An actual amount above the reservation is recorded in full and marked as an
overrun; it is never clipped to the estimate. If a dimension is absent from
`actuals`, the original reserved amount is conservatively charged.

After the dispatch marker, a timeout, socket reset, or generic 5xx is not proof
that a provider did not execute the request. Mark it `UNCERTAIN` and retain the
full hold:

```js
await ledger.markUncertain(reservationId, "socket-reset-after-send");
```

Release a dispatched/uncertain hold only with authoritative no-effect evidence:

```js
await ledger.reconcile(reservationId, {
  outcome: "NOT_EXECUTED",
  evidenceId: "provider-request-status-404",
});
```

For a confirmed execution, reconcile with `outcome: "EXECUTED"`, an evidence
identifier, and actual usage. Do not use a local timeout or user cancellation
as proof of no provider-side effect.

## Time-window accounting assumptions

- RPM/RPD reservations and settled usage are attached to request dispatch time.
- Active TPM/token reservations remain held in the current window while the
  request is in flight, even if generation lasts longer than one minute.
- Settled TPM/token usage is recorded as one aggregate at completion time.
  This deliberately conservative model is a v1 approximation. Provider-specific
  token-window semantics and quota headers should be reconciled by adapters.
- Quota windows use epoch wall-clock timestamps. Keep the daemon host clock
  synchronized; use a monotonic clock separately for run deadlines.
- Undispatched reservations expire and are released. A dispatched reservation
  that times out becomes `UNCERTAIN`, never automatically refunded.

## Maintenance

Run periodically from the daemon's maintenance loop:

```js
await ledger.sweepExpired();
```

Undispatched expired holds are released. Dispatched requests that exceed the
uncertainty timeout move to `UNCERTAIN` and continue to consume reservation
capacity. The scheduler must reconcile those requests or escalate them for
manual handling.

Close the ledger during orderly daemon shutdown:

```js
await ledger.close();
```

## Public API

- `configureQuota(spec)` and `configureProvider(providerId, limits)`
- `seedExternalUsage({ key, amount, seedId, source, observedAtMs })`
- `reserveAtomic({ runId, idempotencyKey, resources, purpose, metadata })`
- `markDispatched(reservationId)`
- `settle({ reservationId, actuals, evidenceId })`
- `markUncertain(reservationId, reason)`
- `release(reservationId, { confirmedNoEffect, evidenceId })`
- `reconcile(reservationId, { outcome, evidenceId, actuals })`
- `sweepExpired()`, `getReservation()`, `getOutstanding()`, `availability()`
- `compact()` and `close()` (terminal history defaults to a 30-day retention window)

## Test coverage

`tests/resource-ledger.test.mjs` exercises multi-dimensional all-or-nothing
admission, concurrent reservation pressure, idempotency conflicts, duplicate
dispatch prevention, fixed and sliding windows, external usage bootstrap,
long-running TPM reservations, overruns, uncertain reconciliation, TTL sweeps,
crash recovery, stale process-lock reclamation, snapshot integrity, WAL tamper
rejection, torn-tail recovery, and single-writer exclusion.

## Union with math-core / controller (PR #189)

Installed at `server/winkit/daemon/core/resource-ledger.mjs` (+ `.d.mts`),
tests at `server/winkit/tests/resource-ledger.test.mjs`. The in-memory
`QuotaLedger` in `daemon/runs/intelligence/math-core.mjs` remains the
CentralController planning estimator (it clips actuals to reservations and
has no durability); this durable ledger is the admission authority and
records overruns in full. `daemon/core/resource-ledger-dispatch.mjs`
(`withLedgerDispatch`, `providerResources`, `providerActuals`) is the
wiring adapter: reserve -> durable dispatch marker -> network ->
settle(actuals) / UNCERTAIN on ambiguous failure.

Wired into the monolith gateway (`public/winkit.mjs`): daemon startup
opens `<WINKIT_HOME>/resource-ledger`, configures only catalog/override
quotas (OpenRouter-free, Groq-free documented limits, `WINKIT_PROVIDER_LIMITS`),
and each provider attempt goes reserve → dispatch marker → fetch →
settle(stream/json usage) or UNCERTAIN. Header observations may add
dimensions. Unknown providers stay unledgered rather than receiving
invented limits.
