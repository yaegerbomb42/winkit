// Stroke model, compact wire encoding, live batching, and merge helpers.
// Points are normalized to 0..1 (x right, y down) so strokes survive resize.
// Pure logic: no DOM access.

export const PAPER_COLOR = "#fffdf6";

export const PALETTE = [
  "#20242b", // ink
  "#ffffff", // white
  "#ef4444", // red
  "#f97316", // orange
  "#facc15", // yellow
  "#22c55e", // green
  "#14b8a6", // teal
  "#38bdf8", // sky
  "#6366f1", // indigo
  "#a855f7", // purple
  "#ec4899", // pink
  "#92400e", // brown
];

/** Brush widths as a fraction of canvas width. */
export const BRUSH_SIZES = [0.0035, 0.007, 0.012, 0.02];
export const BRUSH_LABELS = ["Fine", "Medium", "Bold", "Chunky"];

export function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function round3(v) {
  return Math.round(clamp01(v) * 1000) / 1000;
}

let idCounter = 0;
/** Unique-enough stroke id (not a security token). */
export function newStrokeId(prefix = "s") {
  idCounter++;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function normPoint(p) {
  if (Array.isArray(p)) return { x: clamp01(p[0]), y: clamp01(p[1]) };
  return { x: clamp01(p && p.x), y: clamp01(p && p.y) };
}

/** Create a normalized stroke object: {id,color,size,erase,points,done}. */
export function createStroke({ id, color, size, erase = false, points = [], done = false } = {}) {
  return {
    id: id || newStrokeId(),
    color: color || PALETTE[0],
    size: Number(size) || BRUSH_SIZES[1],
    erase: Boolean(erase),
    points: (points || []).map(normPoint),
    done: Boolean(done),
  };
}

/** Palette index for known colors, the hex string otherwise. */
export function encodeColor(color) {
  const idx = PALETTE.indexOf(String(color || "").toLowerCase());
  return idx >= 0 ? idx : String(color || PALETTE[0]);
}

export function decodeColor(code) {
  if (typeof code === "number" && code >= 0 && code < PALETTE.length) return PALETTE[code];
  if (typeof code === "string" && code) return code.toLowerCase();
  return PALETTE[0];
}

function sizeToMilli(size) {
  return Math.round((Number(size) || BRUSH_SIZES[1]) * 100000);
}
function sizeFromMilli(m) {
  const n = Number(m);
  return Number.isFinite(n) && n > 0 ? n / 100000 : BRUSH_SIZES[1];
}

/**
 * Compact encoding of a full stroke:
 * [id, colorCode, sizeMilli, eraseFlag, x0, y0, x1, y1, ...] (coords round3).
 */
export function encodeStroke(stroke) {
  const s = stroke || {};
  const out = [
    String(s.id || ""),
    encodeColor(s.erase ? PAPER_COLOR : s.color),
    sizeToMilli(s.size),
    s.erase ? 1 : 0,
  ];
  for (const p of s.points || []) out.push(round3(p.x), round3(p.y));
  return out;
}

export function decodeStroke(arr) {
  const a = Array.isArray(arr) ? arr : [];
  const points = [];
  for (let i = 4; i + 1 < a.length; i += 2) points.push({ x: clamp01(a[i]), y: clamp01(a[i + 1]) });
  return {
    id: String(a[0] || ""),
    color: decodeColor(a[1]),
    size: sizeFromMilli(a[2]),
    erase: a[3] === 1,
    points,
    done: true,
  };
}

export function encodeBatch(strokes) {
  return (strokes || []).map(encodeStroke);
}

export function decodeBatch(encoded) {
  return (encoded || []).map(decodeStroke).filter((s) => s.id);
}

/** Live-stream packet for a fragment of a stroke (new points only). */
export function makePacket(stroke, pointsSlice, done = false) {
  return {
    id: String(stroke.id || ""),
    c: encodeColor(stroke.erase ? PAPER_COLOR : stroke.color),
    s: sizeToMilli(stroke.size),
    e: stroke.erase ? 1 : 0,
    p: (pointsSlice || []).map((pt) => {
      const n = normPoint(pt);
      return [round3(n.x), round3(n.y)];
    }),
    d: done ? 1 : 0,
  };
}

/**
 * Apply a live packet to a strokes array (mutates): creates the stroke on
 * first sight, appends points, marks done when the packet says so.
 * Returns the affected stroke, or null for malformed packets.
 */
export function applyPacket(strokes, packet) {
  if (!packet || typeof packet !== "object" || !packet.id) return null;
  let stroke = strokes.find((s) => s.id === packet.id);
  if (!stroke) {
    stroke = {
      id: String(packet.id),
      color: decodeColor(packet.c),
      size: sizeFromMilli(packet.s),
      erase: packet.e === 1,
      points: [],
      done: false,
    };
    strokes.push(stroke);
  }
  for (const pt of packet.p || []) {
    const n = normPoint(pt);
    stroke.points.push(n);
  }
  if (packet.d === 1) stroke.done = true;
  return stroke;
}

/**
 * Merge a host snapshot into the local list.
 * Incoming (snapshot) strokes are authoritative for finished strokes —
 * this is how undo/clear propagate to late joiners. Local in-progress
 * strokes that the snapshot has not seen yet are preserved.
 * Returns a new array.
 */
export function mergeStrokes(local, incoming) {
  const byId = new Map();
  for (const s of incoming || []) {
    if (s && s.id) byId.set(s.id, { ...s, points: [...(s.points || [])] });
  }
  for (const s of local || []) {
    if (!s || !s.id) continue;
    const existing = byId.get(s.id);
    if (!existing) {
      if (!s.done) byId.set(s.id, { ...s, points: [...(s.points || [])] });
      continue;
    }
    // Both sides have it: keep whichever version has more points (live packets may lead).
    if ((s.points || []).length > (existing.points || []).length) {
      byId.set(s.id, { ...existing, points: [...s.points], color: s.color, size: s.size, erase: s.erase });
    }
  }
  return [...byId.values()];
}

/** Remove a stroke by id (mutates). Returns true if removed. */
export function removeStrokeById(strokes, id) {
  const i = strokes.findIndex((s) => s.id === id);
  if (i < 0) return false;
  strokes.splice(i, 1);
  return true;
}

/**
 * Undo: remove the most recent stroke (optionally only one matching the
 * predicate, e.g. an own stroke). Mutates; returns the removed stroke or null.
 */
export function undoLastStroke(strokes, predicate) {
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (!predicate || predicate(strokes[i])) {
      const [removed] = strokes.splice(i, 1);
      return removed || null;
    }
  }
  return null;
}

/**
 * Batches points of the stroke being drawn and flushes a compact packet
 * through `send(packets)` at most every `intervalMs` (default 50ms).
 * Time is injectable (`now`) so batching is testable without timers.
 */
export class StrokeBatcher {
  constructor({ send, intervalMs = 50, now = () => Date.now() } = {}) {
    this.send = typeof send === "function" ? send : () => {};
    this.intervalMs = Math.max(0, Number(intervalMs) || 0);
    this.now = typeof now === "function" ? now : () => Date.now();
    this.current = null;
    this.pending = [];
    this.lastFlush = 0;
  }

  get active() {
    return Boolean(this.current);
  }

  get pendingCount() {
    return this.pending.length;
  }

  begin(strokeMeta) {
    this.current = createStroke({ ...strokeMeta, points: [], done: false });
    this.pending = [];
    this.lastFlush = this.now();
    return this.current;
  }

  addPoint(x, y) {
    if (!this.current) return;
    const pt = { x: round3(x), y: round3(y) };
    this.current.points.push(pt);
    this.pending.push(pt);
  }

  /** Send due packets. Returns true if something was sent. */
  tick() {
    if (!this.current || !this.pending.length) return false;
    if (this.now() - this.lastFlush < this.intervalMs) return false;
    return this.flush(false);
  }

  flush(done = false) {
    if (!this.current) return false;
    if (!this.pending.length && !done) return false;
    const packet = makePacket(this.current, this.pending, done);
    this.pending = [];
    this.lastFlush = this.now();
    this.send([packet]);
    return true;
  }

  end() {
    if (!this.current) return false;
    const sent = this.flush(true);
    this.current = null;
    this.pending = [];
    return sent;
  }
}
