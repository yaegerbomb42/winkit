# Implementation Note 05: Persistence, Session Replay & Disconnect Recovery

> Source: Architecture & code spec for `src/db/schema.ts`, `src/db/index.ts`, `public/winkit.mjs`, `/api/sessions/*`, `src/lib/storage.ts`, and `src/lib/agent.ts`.

## Core Invariants
1. **Monotonic per-run `seq`**: `public/winkit.mjs` assigns 1-based `seq` integers to every event in a run.
2. **Idempotent dual-path ingestion**: Both the daemon (background batched webhook `400ms / 40 events`) and the client (`350ms` write-behind flusher + `sendBeacon` on `pagehide`) can post to `POST /api/sessions/[id]/events`, using `ON CONFLICT (run_id, seq) DO NOTHING` + `GREATEST(last_seq, ...)`.
3. **Zero-gap replay-to-tail handoff**: `GET /runs/:id/stream?after=<seq>` subscribes the live listener *before* replaying from the 512-frame in-memory `RingBuffer` or `~/.winkit/runs/<runId>.ndjson` disk journal, buffers live frames during replay, then drains `seq > lastSentSeq`.
4. **Offline / No-Postgres fallback**: `src/db/index.ts` exports `isDatabaseConfigured` and `db: ... | null` instead of throwing; API routes return `503 { mode: "offline" }` when unconfigured, and `WinkitPersistenceClient` (`src/lib/storage.ts`) seamlessly falls back to an IndexedDB mirror (`winkit_local_v1`).

---

## 1. Drizzle PostgreSQL Schema (`src/db/schema.ts`)
- **`sessions`**: `id`, `title`, `workspaceId`, `claudeSessionId`, `providerProfileId`, `createdAt`, `updatedAt`, `archivedAt`.
- **`runs`**: `id`, `sessionId` (cascade), `status` (`running | paused | completed | error | stopped`), `prompt`, `configSnapshot` (JSONB), `stats` (JSONB), `lastSeq`, `startedAt`, `endedAt`.
- **`runEvents`**: `id`, `runId` (cascade), `seq`, `kind`, `tag`, `text`, `detail`, `err`, `rawPayload` (JSONB), `createdAt` — unique index on `(runId, seq)`.
- **`contexts`**: `id`, `sessionId`, `runId`, `kind` (`repo | file | image`), `label`, `source` (`attached | agent`), `uri`, `metadata`, `pinned`, `removedAt` — unique index on `(sessionId, kind, label)`.
- **`checkpoints`**: `id`, `sessionId`, `runId`, `seq`, `label`, `claudeSessionId`, `gitRef`, `contextSnapshot`, `statsSnapshot`, `createdAt`.

---

## 2. Daemon Detached Execution (`public/winkit.mjs`)
- `POST /runs` spawns `claude -p ... --output-format stream-json --verbose` detached from the HTTP socket.
- `GET /runs/:id/stream?after=<seq>` (also honors `Last-Event-ID`) with 15s SSE keepalive pings.
- `POST /runs/:id/stop` & `GET /runs/:id/status` (reads memory or `<runId>.meta.json`).
- **Retention**: Prune `~/.winkit/runs/*.ndjson` older than 7 days when `status !== "running"`.

---

## 3. Next.js Routes & Client `useAgent()`
- `GET/POST /api/sessions`, `GET/PATCH /api/sessions/[id]`, `POST /api/sessions/[id]/events` (optional `WINKIT_WEBHOOK_TOKEN` Bearer auth).
- `useAgent(sessionId)` hydrates `entries`, `ctx`, `checkpoints`, `stats`, and `claudeSessionId` on mount, auto-reconnects to `activeRun` with exponential backoff (`MAX_RECONNECT_ATTEMPTS = 6`), and reconciles stale DB `"running"` runs to `"error"` if daemon returns `404`.
