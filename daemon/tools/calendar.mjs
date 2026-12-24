/**
 * Calendar + timezone scheduling. Wall times use IANA zones via the
 * recurring helpers (DST gap → refuse, fall-back → first occurrence).
 * Guest notices are external sends and stay approval-gated in comms.
 */
import {
  canonicalTimeZone, wallClockInZone, wallTimeToUtcMs, parseTimeOfDay,
} from "../runs/recurring.mjs";

export { canonicalTimeZone, wallClockInZone, wallTimeToUtcMs };

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

// Each candidate costs an Intl zone format per requested zone (~0.4ms
// measured for one zone), so the scan is capped: 1000 candidates is
// ~10.4 days at the default 15-minute step. Wider searches chunk the
// window or raise stepMs.
const MAX_FREE_TIME_CANDIDATES = 1000;
const MAX_FREE_TIME_ZONES = 8;

export function parseLocalStamp(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(local || "").trim());
  if (!m) return null;
  return { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] };
}

/** Convert a local wall time in `timeZone` to UTC ms. Throws on invalid/DST gap. */
export function zonedLocalToUtcMs(local, timeZone) {
  const tz = canonicalTimeZone(timeZone);
  if (!tz) throw new Error("timeZone must be an IANA name");
  const parts = typeof local === "string" ? parseLocalStamp(local) : local;
  if (!parts) throw new Error('local time must be "YYYY-MM-DD HH:MM"');
  if (!parseTimeOfDay(`${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`)) {
    throw new Error("invalid wall clock");
  }
  const utc = wallTimeToUtcMs(tz, parts);
  if (utc == null) throw new Error("wall time falls in a DST gap");
  return utc;
}

export function formatInZone(utcMs, timeZone) {
  const tz = canonicalTimeZone(timeZone);
  if (!tz) throw new Error("timeZone must be an IANA name");
  const w = wallClockInZone(tz, utcMs);
  const pad = (n) => String(n).padStart(2, "0");
  return `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}`;
}

function overlaps(a, b) {
  return a.startUtc < b.endUtc && b.startUtc < a.endUtc;
}

export function createCalendar({ now = () => Date.now() } = {}) {
  const events = new Map();
  let seq = 0;

  const normalizeEvent = (input) => {
    const timeZone = canonicalTimeZone(input.timeZone || "UTC");
    if (!timeZone) throw new Error("timeZone must be an IANA name");
    const startUtc = input.startUtc ?? zonedLocalToUtcMs(input.startLocal, timeZone);
    const endUtc = input.endUtc ?? (input.endLocal ? zonedLocalToUtcMs(input.endLocal, timeZone) : startUtc + (input.durationMs || 30 * 60_000));
    if (!(endUtc > startUtc)) throw new Error("event end must be after start");
    const guests = (input.guests || []).map((g) => String(g).trim().toLowerCase());
    for (const g of guests) if (!EMAIL_RE.test(g)) throw new Error("invalid guest email: " + g);
    return {
      title: String(input.title || "").trim() || "Untitled",
      timeZone, startUtc, endUtc, guests,
      location: input.location ? String(input.location) : null,
    };
  };

  return {
    list({ fromUtc = 0, toUtc = Infinity } = {}) {
      return [...events.values()]
        .filter((e) => e.endUtc > fromUtc && e.startUtc < toUtc)
        .sort((a, b) => a.startUtc - b.startUtc)
        .map((e) => ({ ...e, guests: [...e.guests] }));
    },
    get(id) { const e = events.get(id); return e ? { ...e, guests: [...e.guests] } : null; },
    create(input) {
      const body = normalizeEvent(input);
      const id = input.id || `evt-${++seq}`;
      if (events.has(id)) throw new Error("duplicate event id");
      const event = { id, ...body, createdAt: now(), updatedAt: now() };
      events.set(id, event);
      return { ...event, guests: [...event.guests] };
    },
    update(id, patch = {}) {
      const cur = events.get(id);
      if (!cur) throw new Error("event not found: " + id);
      // The stored startUtc/endUtc must not shadow a local-time patch:
      // normalizeEvent prefers *Utc over *Local, so spreading `cur` made
      // startLocal/endLocal/durationMs patches silent no-ops (the tool
      // schema exposes only the local forms, so rescheduling through
      // calendar.manage never moved the event and never errored).
      // A start-only patch is a move: the end shifts with it, keeping
      // the duration, instead of staying behind and failing end>start.
      if (patch.durationMs != null && !(Number.isFinite(patch.durationMs) && patch.durationMs > 0)) {
        throw new Error("durationMs must be positive");
      }
      const startPatched = patch.startUtc != null || patch.startLocal != null;
      const endPatched = patch.endUtc != null || patch.endLocal != null || patch.durationMs != null;
      const body = normalizeEvent({
        ...cur, ...patch,
        startLocal: patch.startLocal, endLocal: patch.endLocal,
        timeZone: patch.timeZone || cur.timeZone,
        startUtc: patch.startUtc ?? (patch.startLocal != null ? undefined : cur.startUtc),
        endUtc: patch.endUtc ?? (endPatched || startPatched ? undefined : cur.endUtc),
        durationMs: patch.durationMs ?? (startPatched && !endPatched ? cur.endUtc - cur.startUtc : undefined),
      });
      const event = { ...cur, ...body, id, updatedAt: now() };
      events.set(id, event);
      return { ...event, guests: [...event.guests] };
    },
    /**
     * Free slots of `durationMs` inside [from, to) that do not overlap any
     * event. Returned in UTC and in each requested zone so mixed-TZ guests
     * can read the same instant.
     */
    findFreeTimes({ fromUtc, toUtc, durationMs = 30 * 60_000, zones = ["UTC"], stepMs = 15 * 60_000 } = {}) {
      // stepMs/finiteness are validated too: a zero/negative step never
      // advances t, and an infinite bound never ends the scan — either
      // hangs the daemon on one tool call.
      if (![fromUtc, toUtc, durationMs, stepMs].every(Number.isFinite)
        || !(toUtc > fromUtc) || !(durationMs > 0) || !(stepMs > 0)) {
        throw new Error("invalid free-time window");
      }
      if (!Array.isArray(zones)) throw new Error("zones must be an array");
      if (zones.length > MAX_FREE_TIME_ZONES) throw new Error(`at most ${MAX_FREE_TIME_ZONES} zones`);
      for (const z of zones) {
        if (!canonicalTimeZone(z)) throw new Error("timeZone must be an IANA name");
      }
      const candidates = durationMs <= toUtc - fromUtc
        ? Math.floor((toUtc - durationMs - fromUtc) / stepMs) + 1
        : 0;
      if (candidates > MAX_FREE_TIME_CANDIDATES) {
        throw new Error(`free-time window too large: ${candidates} candidates exceeds ${MAX_FREE_TIME_CANDIDATES}; narrow the window or increase stepMs`);
      }
      const busy = this.list({ fromUtc, toUtc });
      const slots = [];
      for (let t = fromUtc; t + durationMs <= toUtc; t += stepMs) {
        const cand = { startUtc: t, endUtc: t + durationMs };
        if (busy.some((e) => overlaps(cand, e))) continue;
        const local = {};
        for (const z of zones) local[canonicalTimeZone(z) || z] = { start: formatInZone(t, z), end: formatInZone(t + durationMs, z) };
        slots.push({ ...cand, local });
      }
      return slots;
    },
  };
}

const obj = (properties, required = []) => ({ type: "object", required, properties });

export function calendarTools({ calendar = null } = {}) {
  const cal = calendar || createCalendar();
  return [
    {
      id: "calendar.manage", category: "calendar", status: "implemented", version: "1.0.0",
      description: "Read calendars, find free times across timezones, create or change events; guest notice stays approval-gated.",
      permissions: ["credentials"], costCredits: 0, latencyP50Ms: 10, latencyP95Ms: 80, reliability: 0.95,
      verification: "event id + readback",
      input: obj({
        action: { type: "string", enum: ["list", "get", "create", "update", "free", "convert"] },
        id: { type: "string" }, title: { type: "string" }, timeZone: { type: "string" },
        startLocal: { type: "string" }, endLocal: { type: "string" }, durationMs: { type: "number" },
        guests: { type: "array" }, fromUtc: { type: "number" }, toUtc: { type: "number" },
        zones: { type: "array" }, local: { type: "string" },
      }, ["action"]),
      output: { type: "object" },
      handler: (input) => {
        switch (input.action) {
          case "list": return { events: cal.list(input) };
          case "get": return { event: cal.get(input.id) };
          case "create": return { event: cal.create(input) };
          case "update": return { event: cal.update(input.id, input) };
          case "free": return { slots: cal.findFreeTimes(input) };
          case "convert": return { utcMs: zonedLocalToUtcMs(input.local, input.timeZone), local: formatInZone(zonedLocalToUtcMs(input.local, input.timeZone), input.timeZone) };
          default: throw new Error("unknown calendar action");
        }
      },
    },
  ];
}
