/** Pure rink simulation. Units: rink pixels, milliseconds. */

export const W = 1000;
export const H = 560;
export const GOAL_HALF = 70;
export const PERIOD_MS = 90_000;
export const PUCK_R = 12;
export const PLAYER_R = 22;

export function createMatch() {
  return {
    phase: "kickoff",
    clock: PERIOD_MS,
    ot: false,
    score: [0, 0],
    freeze: 1600,
    winner: null,
    message: "Kickoff",
    lastGoal: null,
    puck: { x: W / 2, y: H / 2, vx: 0, vy: 0 },
    players: [
      slot(0, 180, H / 2),
      slot(1, W - 180, H / 2),
      slot(2, 280, H / 2 - 90),
      slot(3, W - 280, H / 2 + 90),
    ],
  };
}

function slot(id, x, y) {
  return { id, team: id % 2, x, y, vx: 0, vy: 0, homeX: x, homeY: y, active: id < 2 };
}

export function faceoff(m) {
  m.puck.x = W / 2;
  m.puck.y = H / 2;
  m.puck.vx = 0;
  m.puck.vy = 0;
  for (const p of m.players) {
    p.x = p.homeX;
    p.y = p.homeY;
    p.vx = 0;
    p.vy = 0;
  }
  m.freeze = 1400;
  m.phase = m.winner ? "end" : "kickoff";
}

export function step(m, dt, inputs) {
  if (m.phase === "end") return m;
  const d = Math.min(dt, 40);
  if (m.freeze > 0) {
    m.freeze -= d;
    if (m.freeze <= 0) {
      m.phase = "play";
      m.message = m.ot ? "Overtime" : "Play";
    }
    return m;
  }
  if (m.phase === "goal") {
    m.freeze = 0;
    return m;
  }

  if (!m.ot) {
    m.clock -= d;
    if (m.clock <= 0) {
      m.clock = 0;
      if (m.score[0] !== m.score[1]) {
        m.winner = m.score[0] > m.score[1] ? 0 : 1;
        m.phase = "end";
        m.message = m.winner === 0 ? "Home wins" : "Away wins";
        return m;
      }
      m.ot = true;
      m.message = "Overtime — next goal";
      faceoff(m);
      m.phase = "kickoff";
      return m;
    }
  }

  for (const p of m.players) {
    if (!p.active) continue;
    const inp = inputs[p.id] || { x: 0, y: 0 };
    const ax = clamp(inp.x, -1, 1);
    const ay = clamp(inp.y, -1, 1);
    const speed = 420;
    p.vx = ax * speed;
    p.vy = ay * speed;
    p.x += (p.vx * d) / 1000;
    p.y += (p.vy * d) / 1000;
    p.x = clamp(p.x, PLAYER_R, W - PLAYER_R);
    p.y = clamp(p.y, PLAYER_R, H - PLAYER_R);
  }

  m.puck.vx *= 0.992;
  m.puck.vy *= 0.992;
  m.puck.x += (m.puck.vx * d) / 1000;
  m.puck.y += (m.puck.vy * d) / 1000;

  for (const p of m.players) {
    if (!p.active) continue;
    const dx = m.puck.x - p.x;
    const dy = m.puck.y - p.y;
    const dist = Math.hypot(dx, dy) || 0.001;
    const min = PLAYER_R + PUCK_R;
    if (dist < min) {
      const nx = dx / dist;
      const ny = dy / dist;
      m.puck.x = p.x + nx * min;
      m.puck.y = p.y + ny * min;
      const push = 520 + Math.hypot(p.vx, p.vy) * 0.45;
      m.puck.vx = nx * push;
      m.puck.vy = ny * push;
    }
  }

  if (m.puck.y < PUCK_R) {
    m.puck.y = PUCK_R;
    m.puck.vy = Math.abs(m.puck.vy);
  }
  if (m.puck.y > H - PUCK_R) {
    m.puck.y = H - PUCK_R;
    m.puck.vy = -Math.abs(m.puck.vy);
  }

  const inMouth = Math.abs(m.puck.y - H / 2) < GOAL_HALF;
  if (m.puck.x < PUCK_R) {
    if (inMouth) return score(m, 1);
    m.puck.x = PUCK_R;
    m.puck.vx = Math.abs(m.puck.vx);
  }
  if (m.puck.x > W - PUCK_R) {
    if (inMouth) return score(m, 0);
    m.puck.x = W - PUCK_R;
    m.puck.vx = -Math.abs(m.puck.vx);
  }
  return m;
}

function score(m, team) {
  m.score[team] += 1;
  m.lastGoal = team;
  m.message = team === 0 ? "Home goal" : "Away goal";
  if (m.ot) {
    m.winner = team;
    m.phase = "end";
    m.message = team === 0 ? "Home wins in OT" : "Away wins in OT";
    return m;
  }
  m.phase = "goal";
  m.freeze = 1600;
  faceoff(m);
  m.phase = "goal";
  m.message = team === 0 ? "Home goal" : "Away goal";
  return m;
}

export function aiInput(m, id) {
  const p = m.players[id];
  if (!p || !p.active || m.phase === "end" || m.freeze > 0) return { x: 0, y: 0 };
  const defend = p.team === 0 ? m.puck.x < W * 0.42 : m.puck.x > W * 0.58;
  const targetX = defend ? (p.team === 0 ? Math.min(m.puck.x, 360) : Math.max(m.puck.x, W - 360)) : m.puck.x;
  const targetY = m.puck.y + (id === 2 || id === 3 ? 36 : -18);
  let dx = targetX - p.x;
  let dy = targetY - p.y;
  const goalX = p.team === 0 ? W - 20 : 20;
  if (Math.hypot(m.puck.x - p.x, m.puck.y - p.y) < 70) {
    dx = goalX - p.x;
    dy = H / 2 - p.y;
  }
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

export function setRoster(m, count) {
  for (const p of m.players) p.active = p.id < count;
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}
