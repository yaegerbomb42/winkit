/* Optional shared rate limiting across API instances.
 *
 * Fixed one-minute windows keyed by `yaeger:rl:<scope>:<identity>:<window>`.
 * INCR is atomic in Redis, so two API processes share one budget per client.
 * If Redis is unavailable the limiter returns null and the caller falls back
 * to the in-process token bucket (fail-open to the local guard, not to "no
 * limit").
 */
import { connectRedis } from "./redis-client.mjs";
import { logEvent } from "./log.mjs";

export function createSharedRateLimiter({ redis, prefix = "yaeger:rl:", windowMs = 60_000, now = () => Date.now(), log = null } = {}) {
  let up = Boolean(redis);
  let lastErrorAt = 0;

  async function allow(key, policy) {
    if (!redis) return null;
    const capacity = Math.max(1, Number(policy?.capacity) || 1);
    const bucket = `${prefix}${key}:${Math.floor(now() / windowMs)}`;
    try {
      const count = Number(await redis.command("INCR", bucket));
      if (count === 1) await redis.command("PEXPIRE", bucket, String(windowMs * 2));
      up = true;
      return count <= capacity;
    } catch (err) {
      up = false;
      if (now() - lastErrorAt > 30_000) {
        lastErrorAt = now();
        (log || { warn: (event, fields) => logEvent("warn", event, fields) }).warn?.("redis.rate_limit_down", {
          key,
          message: String(err?.message || err).slice(0, 120),
        });
      }
      return null;
    }
  }

  return {
    allow,
    up: () => up,
    windowMs,
    close: () => redis?.close?.(),
  };
}

/** Connect using REDIS_URL/REDIS_RATE_WINDOW_MS; null means "stay local". */
export async function sharedRateLimiterFromEnv(env = process.env) {
  const url = String(env.REDIS_URL || "").trim();
  if (!url) return null;
  const redis = await connectRedis(url);
  if (!redis) return null;
  const windowMs = Number(env.REDIS_RATE_WINDOW_MS) || 60_000;
  return createSharedRateLimiter({ redis, windowMs });
}
