/* Server-authoritative PuckOff match state.
 *
 * Before this module the puck namespace was a pure relay: a client said
 * "playerDamage 9999" (or moved itself across the arena) and the server
 * forwarded it. This engine keeps the authoritative copy of health, damage,
 * eliminations and last-known positions per room.
 *
 * The legacy event names are unchanged:
 *   playerPosition -> playerMoved / positionCorrection
 *   playerDamage   -> damageUpdate + playerHealth
 *   reportStomp    -> stomp + playerHealth
 *   playerKnockout -> knockout (server-computed scores)
 *   reportGameEnd  -> gameOver (server-computed winner when it has data)
 *
 * So an old client keeps working, while a client that renders playerHealth /
 * positionCorrection (or the server-computed gameOver) gets arbitration.
 *
 * Clients are still untrusted: every coordinate is clamped to the arena,
 * movement is speed-limited, damage is per-hit capped and rate limited per
 * attacker, and knockouts only score for live room members.
 */
export const PUCK_LIMITS = Object.freeze({
  maxHp: 100,
  /** Per-attacker delay between accepted hits. */
  hitCooldownMs: 250,
  /** Largest single hit a client may claim. */
  maxDamagePerHit: 25,
  /** Respawn delay after a knockout. */
  respawnMs: 3000,
  /** Largest accepted movement speed, world units per second. */
  maxSpeed: 40,
  /** Slack for latency/jitter when validating a position update. */
  positionTolerance: 1.5,
  /** A victim may only be reported knocked out this often (ring-outs). */
  knockoutCooldownMs: 2000,
  arena: Object.freeze({ minX: -14, maxX: 14, minY: 0, maxY: 8, minZ: -12, maxZ: 12 }),
});

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function point(value) {
  if (Array.isArray(value)) return { x: value[0], y: value[1], z: value[2] };
  if (value && typeof value === "object") return { x: value.x, y: value.y, z: value.z };
  return null;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * @param {object} [opts]
 * @param {number} [opts.seed]
 * @param {() => number} [opts.now]
 * @param {typeof PUCK_LIMITS} [opts.limits]
 * @param {(event: object) => void} [opts.onEvent] called on knockout/respawn
 */
export function createPuckAuthority({ now = () => Date.now(), limits = PUCK_LIMITS, onEvent = null, log = null } = {}) {
  const rooms = new Map();

  function room(code) {
    return rooms.get(code) || null;
  }

  function ensure(code) {
    let r = rooms.get(code);
    if (!r) {
      r = {
        code,
        hp: new Map(),
        lastHitAt: new Map(),
        lastKnockoutAt: new Map(),
        position: new Map(),
        damage: new Map(),
        eliminations: new Map(),
        timers: new Map(),
      };
      rooms.set(code, r);
    }
    return r;
  }

  function scores(code) {
    const r = room(code);
    if (!r) return {};
    return Object.fromEntries([...r.eliminations].filter(([, n]) => n > 0));
  }

  function snapshot(code) {
    const r = room(code);
    if (!r) return { hp: {}, damage: {}, eliminations: {}, scores: {} };
    return {
      hp: Object.fromEntries(r.hp),
      damage: Object.fromEntries(r.damage),
      eliminations: Object.fromEntries(r.eliminations),
      scores: scores(code),
    };
  }

  function emit(event) {
    try {
      onEvent?.(event);
    } catch (err) {
      log?.error?.("[puck] event handler failed", err);
    }
  }

  function clearTimer(r, playerId) {
    const timer = r.timers.get(playerId);
    if (timer) clearTimeout(timer);
    r.timers.delete(playerId);
  }

  function scheduleRespawn(code, playerId) {
    const r = room(code);
    if (!r) return;
    clearTimer(r, playerId);
    const timer = setTimeout(() => {
      if (rooms.get(code) !== r) return;
      r.timers.delete(playerId);
      if (!r.hp.has(playerId)) return;
      r.hp.set(playerId, limits.maxHp);
      emit({ type: "respawn", code, playerId, hp: limits.maxHp });
    }, limits.respawnMs);
    timer.unref?.();
    r.timers.set(playerId, timer);
  }

  function join(code, playerId, at = now()) {
    const r = ensure(code);
    if (!r.hp.has(playerId)) r.hp.set(playerId, limits.maxHp);
    if (!r.damage.has(playerId)) r.damage.set(playerId, 0);
    if (!r.eliminations.has(playerId)) r.eliminations.set(playerId, 0);
    // No last position until the client actually moves: the first update is
    // accepted (and clamped), later updates are speed checked.
    r.position.delete(playerId);
    return { hp: r.hp.get(playerId), scores: scores(code) };
  }

  function leave(code, playerId) {
    const r = room(code);
    if (!r) return false;
    clearTimer(r, playerId);
    r.hp.delete(playerId);
    r.lastHitAt.delete(playerId);
    r.lastKnockoutAt.delete(playerId);
    r.position.delete(playerId);
    r.damage.delete(playerId);
    r.eliminations.delete(playerId);
    if (r.hp.size === 0) {
      for (const timer of r.timers.values()) clearTimeout(timer);
      rooms.delete(code);
    }
    return true;
  }

  function reset(code, playerIds = []) {
    const r = room(code);
    if (!r) return false;
    for (const timer of r.timers.values()) clearTimeout(timer);
    r.timers.clear();
    r.hp.clear();
    r.lastHitAt.clear();
    r.lastKnockoutAt.clear();
    r.position.clear();
    r.damage.clear();
    r.eliminations.clear();
    for (const id of playerIds) join(code, id);
    return true;
  }

  function move(code, playerId, raw, at = now()) {
    const r = room(code);
    if (!r || !r.hp.has(playerId)) return { ok: false, reason: "not_in_room" };
    const p = point(raw);
    if (!p) return { ok: false, reason: "bad_position" };
    const { arena } = limits;
    const outside =
      p.x < arena.minX - limits.positionTolerance || p.x > arena.maxX + limits.positionTolerance ||
      p.y < arena.minY - limits.positionTolerance || p.y > arena.maxY + limits.positionTolerance ||
      p.z < arena.minZ - limits.positionTolerance || p.z > arena.maxZ + limits.positionTolerance;
    if (outside) {
      const last = r.position.get(playerId);
      return { ok: false, reason: "out_of_bounds", position: last ? { x: last.x, y: last.y, z: last.z } : { x: 0, y: 0.5, z: 0 } };
    }
    const next = {
      x: clamp(p.x, arena.minX, arena.maxX, 0),
      y: clamp(p.y, arena.minY, arena.maxY, 0.5),
      z: clamp(p.z, arena.minZ, arena.maxZ, 0),
    };
    const last = r.position.get(playerId);
    if (last) {
      const dt = Math.min(1, Math.max(0.001, (at - last.at) / 1000));
      const allowed = limits.maxSpeed * dt + limits.positionTolerance;
      if (distance(last, next) > allowed) {
        return { ok: false, reason: "too_fast", position: { x: last.x, y: last.y, z: last.z } };
      }
    }
    const position = { ...next, at };
    r.position.set(playerId, position);
    const clamped = next.x !== point.x || next.y !== point.y || next.z !== point.z;
    return { ok: true, position: next, clamped };
  }

  function damage(code, attackerId, targetId, rawAmount, at = now()) {
    const r = room(code);
    if (!r) return { ok: false, reason: "not_in_room" };
    if (!attackerId || !targetId || attackerId === targetId) return { ok: false, reason: "bad_target" };
    if (!r.hp.has(attackerId) || !r.hp.has(targetId)) return { ok: false, reason: "bad_target" };
    if ((r.hp.get(attackerId) || 0) <= 0) return { ok: false, reason: "attacker_down" };
    if ((r.hp.get(targetId) || 0) <= 0) return { ok: false, reason: "target_down" };
    const last = r.lastHitAt.get(attackerId) || 0;
    if (at - last < limits.hitCooldownMs) return { ok: false, reason: "cooldown" };
    const amount = Math.round(clamp(rawAmount, 0, limits.maxDamagePerHit, 0));
    if (amount <= 0) return { ok: false, reason: "bad_damage" };
    r.lastHitAt.set(attackerId, at);
    const hp = Math.max(0, (r.hp.get(targetId) || 0) - amount);
    r.hp.set(targetId, hp);
    r.damage.set(attackerId, (r.damage.get(attackerId) || 0) + amount);
    let knockedOut = false;
    if (hp === 0) {
      knockedOut = true;
      r.eliminations.set(attackerId, (r.eliminations.get(attackerId) || 0) + 1);
      scheduleRespawn(code, targetId);
      emit({ type: "knockout", code, attackerId, targetId, scores: scores(code) });
    }
    return { ok: true, applied: amount, hp, knockedOut, damageDealt: r.damage.get(attackerId), scores: scores(code) };
  }

  function environmentalKnockout(code, victimId, byId, at = now()) {
    const r = room(code);
    if (!r || !r.hp.has(victimId) || !r.hp.has(byId)) return { ok: false, reason: "bad_target" };
    if ((r.hp.get(victimId) || 0) <= 0) return { ok: false, reason: "already_down" };
    const last = r.lastKnockoutAt.get(victimId) || 0;
    if (at - last < limits.knockoutCooldownMs) return { ok: false, reason: "cooldown" };
    r.lastKnockoutAt.set(victimId, at);
    r.hp.set(victimId, 0);
    r.eliminations.set(byId, (r.eliminations.get(byId) || 0) + 1);
    scheduleRespawn(code, victimId);
    const result = { ok: true, knockedOutId: victimId, scorerId: byId, scores: scores(code) };
    emit({ type: "knockout", code, attackerId: byId, targetId: victimId, scores: result.scores });
    return result;
  }

  function respawn(code, playerId) {
    const r = room(code);
    if (!r || !r.hp.has(playerId)) return false;
    clearTimer(r, playerId);
    r.hp.set(playerId, limits.maxHp);
    return true;
  }

  function winner(code) {
    const r = room(code);
    if (!r || r.eliminations.size === 0) return "";
    let best = "";
    let bestScore = 0;
    for (const [id, n] of r.eliminations) {
      if (n > bestScore) {
        best = id;
        bestScore = n;
      }
    }
    return bestScore > 0 ? best : "";
  }

  function stats() {
    return { rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.hp.size, 0) };
  }

  function clear() {
    for (const r of rooms.values()) {
      for (const timer of r.timers.values()) clearTimeout(timer);
    }
    rooms.clear();
  }

  return {
    rooms,
    join,
    leave,
    reset,
    move,
    damage,
    environmentalKnockout,
    respawn,
    snapshot,
    scores,
    winner,
    stats,
    clear,
  };
}
