/* Structured, low-cardinality logs.
 *
 * Every server log line is one JSON object so the VPS can ship/scan it without
 * a parser per subsystem. `LOG_LEVEL=debug|info|warn|error` (default info).
 * Keep fields small and non-sensitive: ids, codes, reasons — never tokens.
 */
const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });

function threshold() {
  const raw = String(process.env.LOG_LEVEL || "info").toLowerCase();
  return LEVELS[raw] ?? LEVELS.info;
}

export function logEvent(level, event, fields = {}) {
  if ((LEVELS[level] ?? LEVELS.info) < threshold()) return;
  const line = { t: new Date().toISOString(), level, event, ...fields };
  const write = level === "error" || level === "warn" ? console.error : console.log;
  try {
    write(JSON.stringify(line));
  } catch {
    write(`${level} ${event}`);
  }
}

export function createLogger(scope) {
  return {
    event: (level, event, fields) => logEvent(level, `${scope}.${event}`, fields),
    debug: (event, fields) => logEvent("debug", `${scope}.${event}`, fields),
    info: (event, fields) => logEvent("info", `${scope}.${event}`, fields),
    warn: (event, fields) => logEvent("warn", `${scope}.${event}`, fields),
    error: (event, err, fields = {}) =>
      logEvent("error", `${scope}.${event}`, {
        ...fields,
        message: err?.message ? String(err.message).slice(0, 200) : String(err || "").slice(0, 200),
      }),
  };
}
