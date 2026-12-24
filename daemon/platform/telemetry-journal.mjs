// Per-user typed telemetry journal: append-only NDJSON, capped + redacted,
// user-toggleable, retention-prunable, replay-reconstructable.
//
// On-disk layout (dir mode 0700, files 0600):
//   <sha256(userId).slice(0,32)>.ndjson      one event per line, oldest → newest
//   <sha256(userId).slice(0,32)>.state.json  { v: 1, enabled: boolean }
//
// The file is append-only until a cap (count or bytes) is exceeded, at which
// point it is rewritten atomically with the newest events that fit. Events are
// validated + redacted on write (shared/telemetry-events.mjs); corrupt lines are
// skipped on read, never thrown.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import {
  TELEMETRY_MAX_BYTES,
  TELEMETRY_MAX_EVENTS,
  appendCapped,
  makeTelemetryEvent,
  reconstructReplay,
  sanitizeTelemetryEvent,
} from "../../shared/telemetry-events.mjs";

const USER_ID_MAX = 200;
export const TELEMETRY_RETENTION_DEFAULT_MS = 30 * 24 * 60 * 60 * 1000;

const userKey = (userId) => crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);

function validUserId(userId) {
  return typeof userId === "string" && userId.length > 0 && userId.length <= USER_ID_MAX;
}

export class TelemetryJournal {
  constructor({
    dir,
    now = Date.now,
    maxEvents = TELEMETRY_MAX_EVENTS,
    maxBytes = TELEMETRY_MAX_BYTES,
    retentionMs = TELEMETRY_RETENTION_DEFAULT_MS,
  } = {}) {
    if (!dir) throw new Error("TelemetryJournal requires a dir");
    this.dir = dir;
    this.now = now;
    this.maxEvents = maxEvents;
    this.maxBytes = maxBytes;
    this.retentionMs = retentionMs;
  }

  fileFor(userId) {
    if (!validUserId(userId)) throw new TypeError("telemetry journal requires a userId");
    return path.join(this.dir, userKey(userId) + ".ndjson");
  }

  stateFileFor(userId) {
    return path.join(this.dir, userKey(userId) + ".state.json");
  }

  isEnabled(userId) {
    let raw;
    try {
      raw = fs.readFileSync(this.stateFileFor(userId), "utf8");
    } catch {
      return true; // no state file yet: default on
    }
    try {
      const state = JSON.parse(raw);
      if (typeof state?.enabled === "boolean") return state.enabled;
    } catch {
      /* corrupt state below */
    }
    // A state file exists but is unreadable: the user may have turned
    // telemetry OFF. Fail closed instead of silently resuming collection.
    return false;
  }

  setEnabled(userId, enabled) {
    const next = enabled !== false;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.stateFileFor(userId), JSON.stringify({ v: 1, enabled: next, updatedAt: this.now() }));
    return { enabled: next };
  }

  /** Raw parsed events for one user (corrupt lines skipped, capped view). */
  list(userId) {
    let text = "";
    try {
      text = fs.readFileSync(this.fileFor(userId), "utf8");
    } catch {
      return [];
    }
    const events = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let raw;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const event = sanitizeTelemetryEvent(raw);
      if (event) events.push(event);
    }
    // Re-apply caps on read in case the file was written by an older/larger config.
    let out = [];
    for (const event of events) out = appendCapped(out, event, { maxEvents: this.maxEvents, maxBytes: this.maxBytes });
    return out;
  }

  /**
   * Append one event for a user. Returns { appended: true, event } or
   * { appended: false, reason: "disabled" }. Throws on an invalid event.
   */
  append(userId, input) {
    if (!validUserId(userId)) throw new TypeError("telemetry journal requires a userId");
    const event = makeTelemetryEvent(input, { now: this.now });
    if (!this.isEnabled(userId)) return { appended: false, reason: "disabled" };
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.fileFor(userId);
    const existing = this.list(userId);
    // Exactly-once journal: a retried append of the same event id (e.g. a
    // batch POST retried after a partial failure) must not duplicate history.
    const duplicate = existing.find((e) => e.id === event.id);
    if (duplicate) return { appended: false, reason: "duplicate", event: duplicate };
    const next = appendCapped(existing, event, { maxEvents: this.maxEvents, maxBytes: this.maxBytes });
    // Fast path: plain append when the cap is not yet reached.
    const line = JSON.stringify(event) + "\n";
    const overCount = existing.length + 1 > this.maxEvents;
    let fileBytes = 0;
    try {
      fileBytes = fs.statSync(file).size;
    } catch {
      /* absent */
    }
    // A bloated/corrupt on-disk file (list() shows only the capped view)
    // must be rewritten, not appended to forever past the byte cap.
    const overBytes = utf8Bytes(JSON.stringify(next)) >= this.maxBytes || fileBytes > this.maxBytes;
    if (!overCount && !overBytes) {
      try {
        fs.appendFileSync(file, line, { mode: 0o600 });
        return { appended: true, event };
      } catch {
        /* fall through to atomic rewrite */
      }
    }
    writeFileAtomicSync(file, next.map((e) => JSON.stringify(e)).join("\n") + "\n");
    return { appended: true, event };
  }

  replay(userId) {
    return reconstructReplay(this.list(userId));
  }

  /** Drop events older than retentionMs for every user. Idempotent. */
  prune() {
    const cutoff = this.now() - this.retentionMs;
    let pruned = 0;
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith(".ndjson"));
    } catch {
      return { pruned: 0 };
    }
    for (const name of files) {
      const file = path.join(this.dir, name);
      let events = [];
      try {
        const text = fs.readFileSync(file, "utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          let raw;
          try {
            raw = JSON.parse(line);
          } catch {
            continue;
          }
          const event = sanitizeTelemetryEvent(raw);
          if (event) events.push(event);
        }
      } catch {
        continue;
      }
      const kept = events.filter((e) => Number(e.ts) >= cutoff);
      pruned += events.length - kept.length;
      if (kept.length !== events.length) {
        try {
          writeFileAtomicSync(file, kept.map((e) => JSON.stringify(e)).join("\n") + (kept.length ? "\n" : ""));
        } catch {
          /* leave the original file; next prune retries */
        }
      }
    }
    return { pruned };
  }

  /** Delete every file belonging to one user (journal + toggle state). */
  erase(userId) {
    if (!validUserId(userId)) return { erased: false };
    let erased = false;
    for (const file of [this.fileFor(userId), this.stateFileFor(userId)]) {
      try {
        fs.unlinkSync(file);
        erased = true;
      } catch {
        /* absent */
      }
    }
    return { erased };
  }
}

function utf8Bytes(text) {
  return new TextEncoder().encode(text).length;
}
