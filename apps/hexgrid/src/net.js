// Online helpers: state serialisation for WonderMP, room parsing, move validation.
// DOM-free (URL parsing only) so it is unit-testable in Node.
import { serializeState, deserializeState, isLegalMove } from "./game.js";
import { keyOf } from "./hex.js";

export const GAME_SLUG = "hexgrid";

export function parseRoomCode(search) {
  try {
    const params = new URLSearchParams(search || "");
    const code = params.get("room");
    return code ? String(code).toUpperCase().slice(0, 16) : null;
  } catch {
    return null;
  }
}

/** Snapshot broadcast by the host via mp.setState(). */
export function buildSnapshot(state, extra = {}) {
  return {
    type: "hexgrid-state",
    v: 1,
    game: serializeState(state),
    started: extra.started !== false,
    phase: extra.phase || (state.status === "finished" ? "finished" : "playing"),
    lastMove: extra.lastMove || null,
    moveNumber: extra.moveNumber ?? state.totalMoves ?? 0,
  };
}

export function parseSnapshot(data) {
  if (!data || typeof data !== "object" || data.type !== "hexgrid-state") return null;
  const state = deserializeState(data.game);
  if (!state) return null;
  return { state, phase: data.phase, lastMove: data.lastMove || null, moveNumber: data.moveNumber ?? 0, started: data.started !== false };
}

export function buildMoveMessage(q, r, playerIndex) {
  return { event: "move", data: { q, r, key: keyOf(q, r), playerIndex } };
}

/**
 * Validate an incoming client move against the authoritative state.
 * Returns key if legal for that player on their turn, else null.
 */
export function validateIncomingMove(state, data) {
  if (!state || !data) return null;
  const key = data.key || (typeof data.q === "number" && typeof data.r === "number" ? keyOf(data.q, data.r) : null);
  if (!key || !state.cells[key]) return null;
  if (typeof data.playerIndex === "number" && data.playerIndex !== state.current) return null;
  if (!isLegalMove(state, key)) return null;
  return key;
}

/** Map a WonderMP room player id to a game slot (join order). */
export function slotForPlayerId(room, playerId) {
  if (!room || !Array.isArray(room.players)) return -1;
  return room.players.findIndex((p) => p.id === playerId);
}

export function playerDefsFromRoom(room) {
  if (!room || !Array.isArray(room.players) || room.players.length < 2) return null;
  return room.players.slice(0, 4).map((p, i) => ({
    name: String(p.name || `Player ${i + 1}`).slice(0, 24),
    human: true,
    ai: false,
    mpId: p.id || null,
  }));
}

export { serializeState, deserializeState };
