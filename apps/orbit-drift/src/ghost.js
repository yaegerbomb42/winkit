// Ghost replay recording + compact serialization (pure logic).
// Frames at a fixed rate, quantized to 0.25px and 0.001 rad, packed
// 6 bytes/frame (int16 x, int16 y, int16 angleMilli) then base64url.
// String format: ODG1.<base64url-meta-json>.<base64url-binary>

export const FRAME_DT = 0.05; // 20 Hz
const POS_SCALE = 4; // 0.25 px steps
const ANGLE_SCALE = 1000;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64REV = new Map([...B64].indexOf ? [...B64].map((c, i) => [c, i]) : []);

export function bytesToBase64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b >> 4)];
    if (i + 1 < bytes.length) out += B64[((b & 15) << 2) | (c >> 6)];
    if (i + 2 < bytes.length) out += B64[c & 63];
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_');
}

export function base64UrlToBytes(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const clean = s.replace(/=+$/, '');
  const bytes = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B64REV.get(ch);
    if (v === undefined) throw new Error('invalid base64url');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function utf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  return new Uint8Array([...unescape(encodeURIComponent(text))].map((c) => c.charCodeAt(0)));
}

function bytesToUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return decodeURIComponent(escape(s));
}

export function normalizeAngle(a) {
  let r = a % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r;
}

export function createRecorder() {
  return { frames: [], lastBucket: -1 };
}

/** Record a ship pose if the current fixed-rate bucket is new. */
export function recordFrame(rec, ship, timeSec) {
  const bucket = Math.round(timeSec / FRAME_DT);
  if (bucket === rec.lastBucket) return false;
  rec.lastBucket = bucket;
  rec.frames.push({ x: ship.x, y: ship.y, angle: ship.angle });
  return true;
}

export function encodeGhost(ghost) {
  const frames = ghost.frames || [];
  const bytes = new Uint8Array(8 + frames.length * 6);
  const dv = new DataView(bytes.buffer);
  dv.setUint16(0, Math.round(FRAME_DT * 1000), true);
  dv.setUint32(2, frames.length, true);
  // bytes 6..7 reserved zero
  frames.forEach((f, i) => {
    const o = 8 + i * 6;
    const xq = Math.max(-32768, Math.min(32767, Math.round(f.x * POS_SCALE)));
    const yq = Math.max(-32768, Math.min(32767, Math.round(f.y * POS_SCALE)));
    const aq = Math.max(0, Math.min(65535, Math.round(normalizeAngle(f.angle) * ANGLE_SCALE)));
    dv.setInt16(o, xq, true);
    dv.setInt16(o + 2, yq, true);
    dv.setInt16(o + 4, aq > 32767 ? aq - 65536 : aq, true);
  });
  const meta = {
    v: 1,
    seed: String(ghost.seed ?? ''),
    timeMs: Math.round(ghost.timeMs ?? frames.length * FRAME_DT * 1000),
  };
  return `ODG1.${bytesToBase64Url(utf8Bytes(JSON.stringify(meta)))}.${bytesToBase64Url(bytes)}`;
}

export function decodeGhost(str) {
  try {
    const parts = String(str || '').trim().split('.');
    if (parts.length !== 3 || parts[0] !== 'ODG1') return null;
    const meta = JSON.parse(bytesToUtf8(base64UrlToBytes(parts[1])));
    const bytes = base64UrlToBytes(parts[2]);
    if (bytes.length < 8) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dtMs = dv.getUint16(0, true);
    const count = dv.getUint32(2, true);
    if (!count || count > 200000 || bytes.length < 8 + count * 6) return null;
    const dt = dtMs >= 10 && dtMs <= 1000 ? dtMs / 1000 : FRAME_DT;
    const frames = [];
    for (let i = 0; i < count; i++) {
      const o = 8 + i * 6;
      frames.push({
        x: dv.getInt16(o, true) / POS_SCALE,
        y: dv.getInt16(o + 2, true) / POS_SCALE,
        angle: (((dv.getInt16(o + 4, true) + 65536) % 65536) / ANGLE_SCALE),
        t: i * dt,
      });
    }
    return { seed: String(meta.seed ?? ''), timeMs: Number(meta.timeMs) || Math.round(count * dt * 1000), dt, frames };
  } catch {
    return null;
  }
}

function angleLerp(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Interpolate a ghost pose at time t seconds. Null outside [0, duration]. */
export function sampleGhost(ghost, tSec) {
  const frames = ghost && ghost.frames;
  if (!frames || !frames.length) return null;
  const dt = ghost.dt || FRAME_DT;
  const duration = (frames.length - 1) * dt;
  if (tSec < -0.001 || tSec > duration + 0.001) return null;
  const t = Math.max(0, Math.min(duration, tSec));
  const pos = t / dt;
  const i = Math.floor(pos);
  const frac = pos - i;
  const a = frames[i];
  const b = frames[Math.min(frames.length - 1, i + 1)];
  if (i >= frames.length - 1 || frac === 0) return { x: a.x, y: a.y, angle: a.angle };
  return {
    x: a.x + (b.x - a.x) * frac,
    y: a.y + (b.y - a.y) * frac,
    angle: angleLerp(a.angle, b.angle, frac),
  };
}

export function ghostDuration(ghost) {
  if (!ghost || !ghost.frames || !ghost.frames.length) return 0;
  return (ghost.frames.length - 1) * (ghost.dt || FRAME_DT);
}

export function ghostStorageKey(seedLabel) {
  return `orbit-drift:ghost:${seedLabel}`;
}
