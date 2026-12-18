// Online pose/finish encoding + race standings (pure logic).

export const PLAYER_COLORS = ['#7dd3fc', '#f9a8d4', '#fbbf24', '#6ee7b7', '#c4b5fd', '#fca5a5'];

export function cleanPlayerName(name, fallback = 'Pilot') {
  const clean = String(name == null ? '' : name)
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return clean || fallback;
}

export function colorForId(id) {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return PLAYER_COLORS[h % PLAYER_COLORS.length];
}

/** Compact, JSON-friendly pose for mp.send("pose", ...). */
export function encodePose(state) {
  return {
    v: 1,
    x: Math.round(state.x),
    y: Math.round(state.y),
    vx: Math.round(state.vx || 0),
    vy: Math.round(state.vy || 0),
    a: Math.round((state.angle || 0) * 1000),
    g: Math.round(state.gate ?? 0),
    fin: state.finished ? 1 : 0,
    t: Math.round(state.timeMs ?? 0),
    f: Math.round(state.fuel ?? 100),
  };
}

function finiteNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function decodePose(data) {
  if (!data || typeof data !== 'object') return null;
  if (!Number.isFinite(Number(data.x)) || !Number.isFinite(Number(data.y))) return null;
  return {
    x: finiteNum(data.x),
    y: finiteNum(data.y),
    vx: finiteNum(data.vx),
    vy: finiteNum(data.vy),
    angle: finiteNum(data.a) / 1000,
    gate: Math.max(0, Math.round(finiteNum(data.g))),
    finished: data.fin === 1 || data.fin === true,
    timeMs: Math.max(0, Math.round(finiteNum(data.t))),
    fuel: Math.max(0, Math.min(100, finiteNum(data.f, 100))),
  };
}

export function encodeFinish(data) {
  return {
    v: 1,
    timeMs: Math.max(0, Math.round(finiteNum(data.timeMs))),
    gate: Math.max(0, Math.round(finiteNum(data.gate))),
  };
}

export function decodeFinish(data) {
  if (!data || typeof data !== 'object') return null;
  if (!Number.isFinite(Number(data.timeMs))) return null;
  return {
    timeMs: Math.max(0, Math.round(Number(data.timeMs))),
    gate: Math.max(0, Math.round(finiteNum(data.gate))),
  };
}

/**
 * Standings: finished racers first (fastest first), then by gate reached
 * (desc), then by elapsed time at that gate (asc). Stable id tie-break.
 */
export function computeStandings(entries) {
  const list = (entries || []).filter((e) => e && e.id != null);
  list.sort((a, b) => {
    const af = a.finished ? 0 : 1;
    const bf = b.finished ? 0 : 1;
    if (af !== bf) return af - bf;
    if (a.finished && b.finished) {
      const dt = (a.timeMs || 0) - (b.timeMs || 0);
      if (dt !== 0) return dt;
    } else {
      const dg = (b.gate || 0) - (a.gate || 0);
      if (dg !== 0) return dg;
      const dt = (a.timeMs || 0) - (b.timeMs || 0);
      if (dt !== 0) return dt;
    }
    return String(a.id).localeCompare(String(b.id));
  });
  return list.map((e, i) => ({ ...e, rank: i + 1 }));
}

export function formatMs(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const cs = Math.floor((total % 1000) / 10);
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}` : `${s}.${String(cs).padStart(2, '0')}s`;
}
