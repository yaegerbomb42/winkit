/**
 * Version compatibility between the web app and the daemon.
 *
 * They ship together but can run apart (a web app kept open against an
 * upgraded daemon, a stale daemon behind a reverse proxy, a runner image from
 * last week). The honest answer is a three-way one: compatible, probably
 * compatible with a skew warning, or incompatible. Never claim "ok" when a
 * version is missing or unparseable.
 */

/** Parse the leading semver triplet. Returns null for anything unparseable. */
export function parseVersion(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3])];
  return Number.isSafeInteger(nums[0]) && Number.isSafeInteger(nums[1]) && Number.isSafeInteger(nums[2])
    ? { major: nums[0], minor: nums[1], patch: nums[2] }
    : null;
}

const norm = (v) => (v === undefined || v === null || v === "" ? "unknown" : String(v));

/**
 * Compare the web app version with the daemon version.
 * - mismatch: different major version (or a daemon older than the web app major) -> incompatible
 * - warn: same major, different minor -> one side is behind; most things work, some may not
 * - ok: same major.minor (patch differences are fine)
 * - unknown: either side missing/unparseable; say so instead of guessing
 */
export function versionSkew(webVersion, daemonVersion) {
  const web = norm(webVersion);
  const daemon = norm(daemonVersion);
  const w = parseVersion(web);
  const d = parseVersion(daemon);
  if (!w || !d) {
    return {
      level: "unknown",
      web,
      daemon,
      message: `Cannot compare versions (web ${w ? web : "unknown"}, daemon ${d ? daemon : "unknown"}). Make sure both are running the same Winkit release.`,
    };
  }
  if (w.major !== d.major) {
    return {
      level: "mismatch",
      web,
      daemon,
      message: `Web app ${web} and daemon ${daemon} are incompatible (major version differs). Upgrade both to the same Winkit release before continuing.`,
    };
  }
  const pick = (a, b) => (a.patch !== b.patch ? `${a.major}.${a.minor}.${Math.max(a.patch, b.patch)}` : `${a.major}.${a.minor}.0`);
  if (d.minor < w.minor) {
    return {
      level: "warn",
      web,
      daemon,
      message: `Daemon ${daemon} is older than the web app ${web}. Some features may be missing or fail; upgrade the daemon (expected ${pick(w, d)} or newer).`,
    };
  }
  if (d.minor > w.minor) {
    return {
      level: "warn",
      web,
      daemon,
      message: `Daemon ${daemon} is newer than the web app ${web}. Some features may be unavailable in this browser tab; reload or upgrade the web app.`,
    };
  }
  if (w.patch !== d.patch) {
    return {
      level: "ok",
      web,
      daemon,
      message: `Web app ${web} and daemon ${daemon} are compatible (same major.minor; patch skew only).`,
    };
  }
  return { level: "ok", web, daemon, message: `Web app and daemon are both ${web}.` };
}
