// Counts dispatches, including failures. All clocks are milliseconds.
// https://openrouter.ai/docs/api_reference/limits (lower credit tier)
export const FREE_LIMITS = Object.freeze({ rpm: 20, rpd: 50 });
const DAY = 86_400_000;
export function retryDelay(value, now) {
  if (!value) return 0;
  const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}
export function rejectedModel(status, text) {
  return [400, 404, 410, 422].includes(status) && /invalid[_ ]model|model[_ ]not[_ ]found|model.*(not found|does not exist|not exist|unknown|invalid|retired|decommissioned)|unknown model|no such model|not a valid model|no endpoints.*model/i.test(text);
}
export function safeFailure(status) {
  if (status === 429) return 'Provider quota exhausted; retry after reset.';
  if (status === 402) return 'Provider credits unavailable.';
  if (status === 401 || status === 403) return 'Provider authorization failed.';
  return 'Provider request failed (' + status + ').';
}
export function quotaOverrides(raw) {
  const result = new Map();
  try {
    for (const [host, limit] of Object.entries(JSON.parse(raw || '{}'))) {
      if ([limit?.rpm, limit?.rpd].every(n => Number.isSafeInteger(n) && n > 0)) result.set(host, limit);
    }
  } catch { /* invalid overrides never disable built-in limits */ }
  return result;
}
export class ProviderHealth {
  lanes = new Map();
  constructor(limits = new Map(), clock = Date.now) {
    this.limits = limits;
    this.now = clock;
  }
  reserve(candidate, model) {
    const now = this.now();
    const host = new URL(candidate.baseUrl).host;
    const free = host === 'openrouter.ai' && (model === 'openrouter/free' || model.endsWith(':free'));
    const key = host + (free ? ':free' : '');
    const limits = this.limits.get(key) ?? (free ? FREE_LIMITS : null);
    // Explicit budgets pool all profiles on the host. Custom endpoints may
    // represent independent accounts, so isolate their unbudgeted circuits.
    const id = limits ? key : JSON.stringify([host, candidate.profileId]);
    let lane = this.lanes.get(id);
    if (!lane) {
      lane = { minute: [], daily: 0, day: -1, until: 0, failures: 0, probe: false, dead: new Map() };
      this.lanes.set(id, lane);
    }
    if (lane.until > now || lane.probe || (lane.dead.get(model) ?? 0) > now) return null;
    if (limits) {
      const day = Math.floor(now / DAY);
      if (day !== lane.day) { lane.daily = 0; lane.day = day; }
      lane.minute = lane.minute.filter(t => t > now - 60_000);
      if (lane.daily >= limits.rpd || lane.minute.length >= limits.rpm) return null;
      lane.daily++;
      lane.minute.push(now);
    }
    const probe = lane.failures > 0;
    if (probe) lane.probe = true;
    let done = false;
    return (status, delay = 0, dead = false) => {
      if (done) return;
      done = true;
      if (probe) lane.probe = false;
      const at = this.now();
      if (dead) lane.dead.set(model, at + DAY);
      const backoff = status === 402 ? 3600000 : status === 429 ? 60000 : status >= 500 || status === 0 ? 5000 : 0;
      if (backoff) {
        // Cap/floor provider-supplied Retry-After: a hostile or broken
        // endpoint must not park a lane forever or re-hammer exhausted credits.
        const wait = Math.min(8 * 3600000, Math.max(backoff, delay || backoff * 2 ** Math.min(lane.failures, 3)));
        lane.until = Math.max(lane.until, at + wait);
        lane.failures++;
      } else if (probe && status >= 200 && status < 300 && lane.until <= at) {
        lane.failures = lane.until = 0;
      }
    };
  }
}
