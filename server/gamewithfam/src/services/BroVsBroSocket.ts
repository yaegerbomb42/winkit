import { Server, Socket } from 'socket.io';

interface Player {
    id: string;
    name: string;
    colorIndex: number;
    pos: { x: number; z: number };
    rot: number;
    score: number;
    health: number;
}

interface Lobby {
    id: string;
    players: Record<string, Player>;
}

export class BroVsBroSocket {
    private ioNamespace;
    private lobbies: Map<string, Lobby>;
    private socketToLobby: Map<string, string>;

    constructor(io: Server) {
        this.ioNamespace = io.of('/bro-vs-bro');
        this.lobbies = new Map();
        this.socketToLobby = new Map();
    }

    public initialize() {
        this.ioNamespace.on('connection', (socket: Socket) => {
            console.log('[BroVsBro] Player connected:', socket.id);

            socket.on('join', ({ name }: { name: string }) => {
                const cleanName = (name || 'BRO').substring(0, 10);
                
                // Matchmaking: Find a lobby with less than 10 players
                let targetLobby: Lobby | null = null;
                for (const lobby of this.lobbies.values()) {
                    if (Object.keys(lobby.players).length < 10) {
                        targetLobby = lobby;
                        break;
                    }
                }

                // Create new lobby if none available
                if (!targetLobby) {
                    const lobbyId = `bro_lobby_${Math.random().toString(36).substring(2, 9)}`;
                    targetLobby = {
                        id: lobbyId,
                        players: {}
                    };
                    this.lobbies.set(lobbyId, targetLobby);
                    console.log(`[BroVsBro] Created new matchmaking lobby: ${lobbyId}`);
                }

                const lobbyId = targetLobby.id;
                const playerColorIndex = Object.keys(targetLobby.players).length;

                const newPlayer: Player = {
                    id: socket.id,
                    name: cleanName,
                    colorIndex: playerColorIndex,
                    pos: { x: 0, z: 0 },
                    rot: 0,
                    score: 0,
                    health: 100
                };

                targetLobby.players[socket.id] = newPlayer;
                this.socketToLobby.set(socket.id, lobbyId);
                socket.join(lobbyId);

                // Initialize client
                socket.emit('init', {
                    id: socket.id,
                    name: cleanName,
                    colorIndex: playerColorIndex
                });

                console.log(`[BroVsBro] Pilot ${cleanName} joined lobby ${lobbyId}`);

                // Broadcast lobby state update immediately
                this.broadcastLobbyState(lobbyId);
            });

            socket.on('updateState', ({ pos, rot }: { pos: { x: number; z: number }; rot: number }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    const lobby = this.lobbies.get(lobbyId);
                    if (lobby && lobby.players[socket.id]) {
                        lobby.players[socket.id].pos = pos;
                        lobby.players[socket.id].rot = rot;
                    }
                }
            });

            socket.on('shoot', ({ pos, dir, type }: { pos: { x: number; z: number }; dir: { x: number; z: number }; type: number }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    socket.to(lobbyId).emit('playerShoot', {
                        id: socket.id,
                        pos,
                        dir,
                        type
                    });
                }
            });

            socket.on('deployShield', ({ pos, rot }: { pos: { x: number; z: number }; rot: number }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    socket.to(lobbyId).emit('playerShield', {
                        id: socket.id,
                        pos,
                        rot
                    });
                }
            });

            socket.on('takeDamage', ({ damage }: { damage: number }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    const lobby = this.lobbies.get(lobbyId);
                    if (lobby && lobby.players[socket.id]) {
                        lobby.players[socket.id].health = Math.max(0, lobby.players[socket.id].health - damage);
                    }
                }
            });

            socket.on('playerKilled', ({ attackerId }: { attackerId: string }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    const lobby = this.lobbies.get(lobbyId);
                    if (lobby) {
                        const victim = lobby.players[socket.id];
                        const attacker = lobby.players[attackerId];

                        if (victim) {
                            victim.health = 0;
                            
                            if (attacker) {
                                attacker.score += 10;
                            }

                            // Log kill to all players in lobby
                            this.ioNamespace.to(lobbyId).emit('killLogged', {
                                killerId: attackerId,
                                victimId: socket.id,
                                killerName: attacker ? attacker.name : 'Vortex / Grid',
                                victimName: victim.name
                            });
                        }
                    }
                }
            });

            socket.on('respawn', ({ pos }: { pos: { x: number; z: number } }) => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    const lobby = this.lobbies.get(lobbyId);
                    if (lobby && lobby.players[socket.id]) {
                        lobby.players[socket.id].health = 100;
                        lobby.players[socket.id].pos = pos;
                    }
                }
            });

            socket.on('disconnect', () => {
                const lobbyId = this.socketToLobby.get(socket.id);
                if (lobbyId) {
                    const lobby = this.lobbies.get(lobbyId);
                    if (lobby) {
                        delete lobby.players[socket.id];
                        socket.to(lobbyId).emit('playerDisconnected', socket.id);
                        
                        // Destroy empty lobbies
                        if (Object.keys(lobby.players).length === 0) {
                            this.lobbies.delete(lobbyId);
                            console.log(`[BroVsBro] Lobby destroyed: ${lobbyId}`);
                        } else {
                            this.broadcastLobbyState(lobbyId);
                        }
                    }
                    this.socketToLobby.delete(socket.id);
                }
                console.log('[BroVsBro] Player disconnected:', socket.id);
            });
        });

        // 30Hz tick state synchronization loop
        setInterval(() => {
            for (const lobbyId of this.lobbies.keys()) {
                this.broadcastLobbyState(lobbyId);
            }
        }, 33);
    }

    private broadcastLobbyState(lobbyId: string) {
        const lobby = this.lobbies.get(lobbyId);
        if (lobby) {
            this.ioNamespace.to(lobbyId).emit('lobbyState', {
                players: lobby.players
            });
        }
    }
}
