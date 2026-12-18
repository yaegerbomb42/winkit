/**
 * Pure room bookkeeping for the StickShot multiplayer relay. No sockets
 * here, so every rule (codes, slots, host, reconnect grace) is unit-tested
 * directly. server/index.ts wires it to Socket.IO.
 */

import {
  ERROR_MESSAGES,
  MAX_PLAYERS,
  RECONNECT_GRACE_MS,
  SLOT_COLORS,
  normalizeRoomCode,
  randomRoomCode,
  sanitizeName,
  type JoinErrorCode,
  type PlayerInfo,
  type RoomState,
} from '../shared/protocol-v1.ts';

export type Player = {
  id: string;
  token: string;
  slot: number;
  name: string;
  connected: boolean;
  /** ms timestamp of the drop; 0 while connected. */
  droppedAt: number;
};

export type Room = {
  code: string;
  hostId: string;
  players: Player[];
  createdAt: number;
};

export type RoomOk = { ok: true; room: Room; player: Player; rejoined: boolean };
export type RoomErr = { ok: false; error: JoinErrorCode; message: string };

export type LeaveResult = {
  room: Room;
  player: Player;
  /** True when the host left, which ends the room for everyone. */
  closed: boolean;
};

export type RoomManagerOptions = {
  now?: () => number;
  rng?: () => number;
  /** Secret generator for ids/tokens (crypto in production). */
  secret?: () => string;
  maxRooms?: number;
  graceMs?: number;
  maxPlayers?: number;
};

function err(error: JoinErrorCode): RoomErr {
  return { ok: false, error, message: ERROR_MESSAGES[error] };
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private byPlayer = new Map<string, Room>();
  private now: () => number;
  private rng: () => number;
  private secret: () => string;
  private maxRooms: number;
  private graceMs: number;
  private maxPlayers: number;

  constructor(opts: RoomManagerOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.rng = opts.rng ?? Math.random;
    this.secret = opts.secret ?? (() => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
    this.maxRooms = opts.maxRooms ?? 500;
    this.graceMs = opts.graceMs ?? RECONNECT_GRACE_MS;
    this.maxPlayers = Math.min(MAX_PLAYERS, opts.maxPlayers ?? MAX_PLAYERS);
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get playerCount(): number {
    return this.byPlayer.size;
  }

  get(code: string): Room | undefined {
    const c = normalizeRoomCode(code);
    return c ? this.rooms.get(c) : undefined;
  }

  roomOf(playerId: string): Room | undefined {
    return this.byPlayer.get(playerId);
  }

  playerById(playerId: string): Player | undefined {
    return this.byPlayer.get(playerId)?.players.find((p) => p.id === playerId);
  }

  isHost(playerId: string): boolean {
    return this.byPlayer.get(playerId)?.hostId === playerId;
  }

  hostOf(room: Room): Player | undefined {
    return room.players.find((p) => p.id === room.hostId);
  }

  /** New room with the caller as host in slot 0. */
  create(rawName: unknown): RoomOk | RoomErr {
    if (this.rooms.size >= this.maxRooms) return err('server_full');
    let code = '';
    for (let i = 0; i < 50; i++) {
      const c = randomRoomCode(this.rng);
      if (!this.rooms.has(c)) {
        code = c;
        break;
      }
    }
    if (!code) return err('server_full');
    const player = this.makePlayer(0, rawName);
    const room: Room = { code, hostId: player.id, players: [player], createdAt: this.now() };
    this.rooms.set(code, room);
    this.byPlayer.set(player.id, room);
    return { ok: true, room, player, rejoined: false };
  }

  /**
   * Join by code. A matching reconnect token reclaims the same slot (even
   * as host); otherwise the lowest free slot is assigned.
   */
  join(rawCode: unknown, rawName: unknown, token?: unknown): RoomOk | RoomErr {
    const code = normalizeRoomCode(rawCode);
    if (!code) return err('bad_request');
    const room = this.rooms.get(code);
    if (!room) return err('not_found');
    if (typeof token === 'string' && token) {
      const existing = room.players.find((p) => p.token === token);
      if (existing) {
        existing.connected = true;
        existing.droppedAt = 0;
        if (typeof rawName === 'string' && rawName.trim()) existing.name = sanitizeName(rawName, existing.name);
        return { ok: true, room, player: existing, rejoined: true };
      }
    }
    if (room.players.length >= this.maxPlayers) return err('full');
    return this.addToRoom(room, rawName);
  }

  /**
   * "Join Online": take the lowest free slot in the oldest open room, or open
   * a new room when every room is full. An optional code (from a ?room= share
   * link) targets that room first; if it is gone or full we still find the
   * player a game. A room counts as open only while its host is connected —
   * nobody should drop into a game that cannot be simulated.
   */
  autoJoin(rawName: unknown, preferredCode?: unknown): RoomOk | RoomErr {
    const code = normalizeRoomCode(preferredCode);
    if (code) {
      const preferred = this.rooms.get(code);
      if (preferred && preferred.players.length < this.maxPlayers && this.hostOf(preferred)?.connected) {
        return this.addToRoom(preferred, rawName);
      }
    }
    for (const room of this.rooms.values()) {
      if (room.players.length >= this.maxPlayers) continue;
      if (!this.hostOf(room)?.connected) continue;
      return this.addToRoom(room, rawName);
    }
    return this.create(rawName);
  }

  private addToRoom(room: Room, rawName: unknown): RoomOk {
    const used = new Set(room.players.map((p) => p.slot));
    let slot = 1;
    while (used.has(slot)) slot++;
    const player = this.makePlayer(slot, rawName);
    room.players.push(player);
    room.players.sort((a, b) => a.slot - b.slot);
    this.byPlayer.set(player.id, room);
    return { ok: true, room, player, rejoined: false };
  }

  /** Socket dropped: keep the slot for the grace window. */
  disconnect(playerId: string): Room | undefined {
    const room = this.byPlayer.get(playerId);
    const p = room?.players.find((x) => x.id === playerId);
    if (!room || !p) return undefined;
    p.connected = false;
    p.droppedAt = this.now();
    return room;
  }

  /** Explicit leave (or grace expiry). Host leaving closes the room. */
  leave(playerId: string): LeaveResult | undefined {
    const room = this.byPlayer.get(playerId);
    const player = room?.players.find((x) => x.id === playerId);
    if (!room || !player) return undefined;
    const closed = room.hostId === playerId;
    if (closed) {
      for (const p of room.players) this.byPlayer.delete(p.id);
      this.rooms.delete(room.code);
    } else {
      room.players = room.players.filter((x) => x.id !== playerId);
      this.byPlayer.delete(playerId);
    }
    return { room, player, closed };
  }

  /** Free slots whose grace ran out. Returns what changed. */
  sweep(): LeaveResult[] {
    const t = this.now();
    const out: LeaveResult[] = [];
    for (const room of [...this.rooms.values()]) {
      for (const p of [...room.players]) {
        if (p.connected || t - p.droppedAt < this.graceMs) continue;
        if (!this.rooms.has(room.code)) break;
        const r = this.leave(p.id);
        if (r) out.push(r);
      }
    }
    return out;
  }

  state(room: Room): RoomState {
    return {
      code: room.code,
      max: this.maxPlayers,
      players: room.players.map((p): PlayerInfo => ({
        id: p.id,
        slot: p.slot,
        name: p.name,
        color: SLOT_COLORS[p.slot] ?? SLOT_COLORS[1],
        connected: p.connected,
        host: p.id === room.hostId,
      })),
    };
  }

  private makePlayer(slot: number, rawName: unknown): Player {
    return {
      id: this.secret().slice(0, 12),
      token: this.secret(),
      slot,
      name: sanitizeName(rawName, `P${slot + 1}`),
      connected: true,
      droppedAt: 0,
    };
  }
}
