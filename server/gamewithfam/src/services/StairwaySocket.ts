import { Server, Socket } from 'socket.io';

interface RagdollState {
    head: { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number };
    torso: { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number };
}

interface Player {
    id: string;
    name: string;
    color: string;
    ragdoll?: RagdollState;
    aim?: { dirX: number; dirY: number; dirZ: number };
    deaths: number;
    hits: number;
}

interface StairwayRoom {
    id: string;
    players: Record<string, Player>;
}

export class StairwaySocket {
    private ioNamespace;
    private rooms: Map<string, StairwayRoom>;
    private socketToRoom: Map<string, string>;

    constructor(io: Server) {
        this.ioNamespace = io.of('/stairway-shootout');
        this.rooms = new Map();
        this.socketToRoom = new Map();
    }

    public initialize() {
        this.ioNamespace.on('connection', (socket: Socket) => {
            console.log('[StairwayShootout] Player connected:', socket.id);

            socket.on('joinRoom', ({ name, roomId }: { name?: string; roomId?: string }) => {
                const cleanName = (name || 'Ragdoll_' + socket.id.substring(0, 4)).substring(0, 14);
                let targetRoomId = roomId;

                // If no specific roomId provided, find an open public room or create one
                if (!targetRoomId) {
                    for (const [rId, room] of this.rooms.entries()) {
                        if (Object.keys(room.players).length < 8) {
                            targetRoomId = rId;
                            break;
                        }
                    }
                    if (!targetRoomId) {
                        targetRoomId = `stairway_${Math.random().toString(36).substring(2, 8)}`;
                    }
                }

                let room = this.rooms.get(targetRoomId);
                if (!room) {
                    room = { id: targetRoomId, players: {} };
                    this.rooms.set(targetRoomId, room);
                }

                const colors = ['#00f3ff', '#ff007f', '#ffd700', '#00ff88', '#bd00ff', '#ff6600', '#00e5ff', '#ff3366'];
                const color = colors[Object.keys(room.players).length % colors.length];

                const player: Player = {
                    id: socket.id,
                    name: cleanName,
                    color,
                    deaths: 0,
                    hits: 0
                };

                room.players[socket.id] = player;
                this.socketToRoom.set(socket.id, targetRoomId);
                socket.join(targetRoomId);

                // Send initial join confirmation to the connecting player
                socket.emit('joined', {
                    selfId: socket.id,
                    roomId: targetRoomId,
                    color,
                    players: room.players
                });

                // Notify room peers
                socket.to(targetRoomId).emit('playerJoined', player);
                console.log(`[StairwayShootout] ${cleanName} (${socket.id}) joined ${targetRoomId}`);
            });

            // Player sync update (body positions & gun aiming orientation)
            socket.on('syncState', (data: { ragdoll: RagdollState; aim: { dirX: number; dirY: number; dirZ: number } }) => {
                const roomId = this.socketToRoom.get(socket.id);
                if (!roomId) return;
                const room = this.rooms.get(roomId);
                if (!room || !room.players[socket.id]) return;

                room.players[socket.id].ragdoll = data.ragdoll;
                room.players[socket.id].aim = data.aim;

                // Broadcast directly to other players in room
                socket.to(roomId).emit('playerSynced', {
                    id: socket.id,
                    ragdoll: data.ragdoll,
                    aim: data.aim
                });
            });

            // Player fired weapon
            socket.on('shoot', (data: { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } }) => {
                const roomId = this.socketToRoom.get(socket.id);
                if (!roomId) return;
                socket.to(roomId).emit('playerShot', {
                    shooterId: socket.id,
                    origin: data.origin,
                    dir: data.dir
                });
            });

            // Player was hit / killed
            socket.on('playerHit', (data: { victimId: string; shooterId: string }) => {
                const roomId = this.socketToRoom.get(socket.id);
                if (!roomId) return;
                const room = this.rooms.get(roomId);
                if (!room) return;

                if (room.players[data.victimId]) {
                    room.players[data.victimId].deaths++;
                }
                if (room.players[data.shooterId]) {
                    room.players[data.shooterId].hits++;
                }

                this.ioNamespace.to(roomId).emit('playerRespawned', {
                    victimId: data.victimId,
                    shooterId: data.shooterId,
                    victimDeaths: room.players[data.victimId]?.deaths || 0,
                    shooterHits: room.players[data.shooterId]?.hits || 0
                });
            });

            socket.on('disconnect', () => {
                const roomId = this.socketToRoom.get(socket.id);
                if (!roomId) return;
                const room = this.rooms.get(roomId);
                if (room) {
                    delete room.players[socket.id];
                    socket.to(roomId).emit('playerLeft', socket.id);
                    if (Object.keys(room.players).length === 0) {
                        this.rooms.delete(roomId);
                    }
                }
                this.socketToRoom.delete(socket.id);
                console.log('[StairwayShootout] Player disconnected:', socket.id);
            });
        });
    }
}
