import { Server, Socket } from 'socket.io';
import { shouldReapRoom } from './roomPolicy';
import { RoomManager } from './managers/RoomManager';
import { HostManager } from './managers/HostManager';
import { AnalyticsManager } from './managers/AnalyticsManager';
import { generateAIGame, getAvailableProviders } from './services/AIGameGenerator';
import { apiKeyManager } from './services/ApiKeyManager';

export class SocketManager {
    private io: Server;
    private rooms: Map<string, RoomManager>;
    private socketToRoom: Map<string, string>;

    constructor(io: Server) {
        this.io = io;
        this.rooms = new Map();
        this.socketToRoom = new Map();

        // Cleanup interval for inactive rooms (every 5 minutes)
        setInterval(() => this.cleanupRooms(), 5 * 60 * 1000);
    }

    public initialize() {
        this.io.on('connection', (socket: Socket) => {
            console.log('Client connected:', socket.id);
            
            // Log visit
            const referrer = socket.handshake.headers.referer || 'Direct';
            AnalyticsManager.logVisit(referrer, 'Localhost');

            this.handleSocketEvents(socket);
        });
    }

    private generateRoomCode(): string {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        let code = '';
        const existingCodes = Array.from(this.rooms.keys());
        
        do {
            code = '';
            for (let i = 0; i < 4; i++) {
                code += chars[Math.floor(Math.random() * chars.length)];
            }
        } while (existingCodes.includes(code));
        
        return code;
    }

    /** Remove a socket from its current room (if any), closing the room if
     *  the host leaves — remaining players get 'roomClosed' (the client
     *  listens for it) instead of being stranded in a host-less room. */
    private async leaveCurrentRoom(socketId: string) {
        const code = this.socketToRoom.get(socketId);
        if (!code) return;
        this.socketToRoom.delete(socketId);
        const room = this.rooms.get(code);
        if (!room) return;
        const wasHost = room.state.hostId === socketId;
        await room.handleDisconnect(socketId);
        if (wasHost || Object.keys(room.state.players).length === 0) {
            this.destroyRoom(code, wasHost);
        }
    }

    private handleSocketEvents(socket: Socket) {
        // Room Events
        socket.on('createRoom', async (payload: { name: string, isPublic?: boolean, roomName?: string } | null) => {
            const { name, isPublic, roomName } = payload || ({} as any);
            await this.leaveCurrentRoom(socket.id);
            const code = this.generateRoomCode();
            const room = new RoomManager(this.io, code, !!isPublic, roomName);
            room.setHost(socket, name);
            
            this.rooms.set(code, room);
            this.socketToRoom.set(socket.id, code);
            
            console.log(`Room created: ${code} by ${socket.id} (Public: ${!!isPublic})`);
            socket.emit('gameState', room.state);
        });

        socket.on('joinRoom', async (payload: { name: string, code: string, avatar?: string, color?: string } | null) => {
            const { name, code, avatar, color } = payload || ({} as any);
            const roomCode = String(code || '').toUpperCase();
            const room = this.rooms.get(roomCode);
            
            if (!room) {
                socket.emit('error', { message: 'Room not found' });
                return;
            }

            if (this.socketToRoom.get(socket.id) === roomCode && room.state.players[socket.id]) {
                socket.emit('gameState', room.state); // already in — don't reset score/host flag
                return;
            }
            await this.leaveCurrentRoom(socket.id);
            const nonHostCount = Object.values(room.state.players).filter((p) => !p.isHost).length;
            if (nonHostCount >= 20) {
                socket.emit('error', { message: 'Room is full (20 players max)' });
                return;
            }

            room.handleJoinRoom(socket, name || 'Guest', avatar || '🙂', color);
            this.socketToRoom.set(socket.id, roomCode);
            
            console.log(`Player ${socket.id} joined room ${roomCode}`);
            socket.emit('gameState', room.state);
        });

        socket.on('disconnect', async () => {
            await this.leaveCurrentRoom(socket.id);
            console.log('Client disconnected:', socket.id);
        });

        // Game Flow & Inputs - Route to correct room (with error isolation)
        const routeToRoom = (eventName: string, handler: (room: RoomManager, ...args: any[]) => any) => {
            socket.on(eventName, (...args: any[]) => {
                const code = this.socketToRoom.get(socket.id);
                if (code) {
                    const room = this.rooms.get(code);
                    if (room) {
                        try {
                            const result = handler(room, ...args);
                            // Catch async errors from handlers that return Promises
                            if (result instanceof Promise) {
                                (result as Promise<any>).catch(err => 
                                    console.error(`[${eventName}] Async error in room ${code}:`, err)
                                );
                            }
                        } catch (err) {
                            console.error(`[${eventName}] Error in room ${code}:`, err);
                        }
                    }
                }
            });
        };

        routeToRoom('startGame', (room) => { if (socket.id === room.state.hostId) room.startGameSelect(); });
        routeToRoom('openGameSelect', (room) => room.handleOpenGameSelect(socket.id));
        routeToRoom('voteGame', (room, gameId) => room.handleVote(socket.id, gameId));
        routeToRoom('selectGame', (room, gameId) => { if (socket.id === room.state.hostId) room.selectGame(gameId); });
        routeToRoom('gameInput', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('backToLobby', (room) => room.hostBackToGameMenu(socket.id));

        // Trivia: host pushes generated questions into room state before starting
        routeToRoom('setTriviaQuestions', (room, questions: any[]) => {
            if (socket.id !== room.state.hostId) return;
            if (!room.state.gameData) room.state.gameData = {};
            room.state.gameData.triviaQuestions = questions;
            // Fast-forward intro countdown so game starts in ~5 seconds
            if (room.state.status === 'INTRO' && room.state.currentGame === 'TRIVIA') {
                room.state.gameData.introCountdown = 3;
                room.state.gameData.introMax = 3;
            }
            room.broadcastState();
        });

        routeToRoom('hostForceEndRound', (room) => room.hostForceEndRound(socket.id));

        routeToRoom('returnToPartyLobby', (room) => room.hostReturnToPartyLobby(socket.id));

        routeToRoom('setRoomName', (room, roomName: string) => room.setRoomName(socket.id, roomName));

        // Game-specific inputs mapped to room.handleInput
        routeToRoom('submitAnswer', (room, idx) => room.handleInput(socket.id, { answerIndex: idx }));
        routeToRoom('submitTriviaAnswer', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitMashupIdea', (room, idea) => room.handleInput(socket.id, idea));
        routeToRoom('submitMashupAnswer', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitAverageGuess', (room, guess) => room.handleInput(socket.id, guess));
        routeToRoom('submitSkillResult', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitTruths', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitBluff', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitVote', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitChain', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitMeld', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitStory', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitDrawing', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitWord', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitReaction', (room, data) => room.handleInput(socket.id, data));
        routeToRoom('submitRoast', (room, data) => room.handleInput(socket.id, data));

        routeToRoom('setContinuousMode', (room, isContinuous: boolean) => {
            if (socket.id !== room.state.hostId) return;
            room.state.continuousMode = !!isContinuous;
            room.broadcastState();
        });

        // Public Room Viewer
        socket.on('request_public_rooms', () => {
             this.sendRoomViewerData(socket);
        });

        // Host Account Events
        socket.on('host_login', (payload: any) => {
            const { username, password, geminiKey } = payload || {};
            const host = HostManager.registerOrLogin(username, password, geminiKey);
            if (host) {
                socket.emit('host_login_success', host);
            } else {
                socket.emit('host_login_error', { message: 'Invalid credentials or login failed' });
            }
        });

        socket.on('get_host_key', (payload: any) => {
            const { username, password } = payload || {};
            const host = HostManager.registerOrLogin(username, password);
            if (host) {
                socket.emit('host_key_data', { geminiKey: host.geminiKey });
            }
        });

        // AI Game Generation
        socket.on('get_ai_providers', () => {
            socket.emit('ai_providers', getAvailableProviders());
        });

        socket.on('generate_ai_game', async (payload: any) => {
            const { provider, prompt, apiKey, model } = payload || {};
            try {
                const gameData = await generateAIGame(provider, prompt, apiKey, model);
                socket.emit('ai_game_generated', gameData);
            } catch (error: any) {
                socket.emit('ai_game_error', { message: error.message });
            }
        });

        // API Key Management
        socket.on('save_api_key', (payload: any) => {
            const { userId, provider, apiKey, model } = payload || {};
            try {
                apiKeyManager.saveApiKey(userId, provider, apiKey, model);
                socket.emit('api_key_saved', { provider });
            } catch (error: any) {
                socket.emit('api_key_error', { message: error.message });
            }
        });

        socket.on('get_api_keys', (payload: any) => {
            const { userId } = payload || {};
            try {
                const keys = apiKeyManager.getAllApiKeys(userId);
                // Don't send full API keys back, just masked versions
                const maskedKeys = keys.map(k => ({
                    provider: k.provider,
                    model: k.model,
                    hasKey: !!k.apiKey,
                    lastUsed: k.lastUsed
                }));
                socket.emit('api_keys', maskedKeys);
            } catch (error: any) {
                socket.emit('api_key_error', { message: error.message });
            }
        });

        socket.on('delete_api_key', (payload: any) => {
            const { userId, provider } = payload || {};
            try {
                apiKeyManager.deleteApiKey(userId, provider);
                socket.emit('api_key_deleted', { provider });
            } catch (error: any) {
                socket.emit('api_key_error', { message: error.message });
            }
        });

        socket.on('validate_api_key', async (payload: any) => {
            const { provider, apiKey, model } = payload || {};
            try {
                // Test the API key with a simple request
                const testPrompt = 'test';
                await generateAIGame(provider, testPrompt, apiKey, model);
                socket.emit('api_key_valid', { provider, valid: true });
            } catch (error: any) {
                socket.emit('api_key_valid', { provider, valid: false, error: error.message });
            }
        });

        // Admin Analytics
        socket.on('admin_login', (payload: any) => {
            const { password } = payload || {};
            const adminPassword = process.env.ADMIN_PASSWORD;
            if (!adminPassword) {
                socket.emit('admin_login_error', { message: 'Admin access not configured on server' });
                return;
            }
            if (password === adminPassword) {
                socket.emit('admin_login_success');
            } else {
                socket.emit('admin_login_error', { message: 'Incorrect password' });
            }
        });

        socket.on('request_analytics', (payload: any) => {
            const { password } = payload || {};
            const adminPassword = process.env.ADMIN_PASSWORD;
            if (!adminPassword || password !== adminPassword) return;

            const stats = AnalyticsManager.getStats();
            const activePlayers = Array.from(this.rooms.values()).reduce((acc, r) => acc + Object.keys(r.state.players).length, 0);
            const activeRooms = this.rooms.size;
            
            socket.emit('analytics_data', {
                ...stats,
                activePlayers,
                activeRooms
            });
        });
    }

    private sendRoomViewerData(socket: Socket) {
        const roomData = Array.from(this.rooms.values()).map(r => ({
            code: r.state.roomCode,
            name: r.state.roomName,
            players: Object.values(r.state.players).filter(p => !p.isHost).length,
            status: r.state.status,
            game: r.state.currentGame,
            lastActivity: r.lastActivity,
            isPublic: !!r.state.isPublic
        }));
        socket.emit('room_viewer_data', roomData);
    }

    private destroyRoom(code: string, notifyPlayers: boolean = true) {
        const room = this.rooms.get(code);
        if (room) {
            if (notifyPlayers && Object.keys(room.state.players).length > 0) {
                this.io.to(code).emit('roomClosed');
            }
            for (const pid of Object.keys(room.state.players)) {
                if (this.socketToRoom.get(pid) === code) this.socketToRoom.delete(pid);
            }
            room.cleanup();
            this.rooms.delete(code);
            console.log(`Room destroyed: ${code}`);
        }
    }

    public roomCount(): number {
        return this.rooms.size;
    }

    private cleanupRooms() {
        const now = Date.now();
        
        for (const [code, room] of this.rooms.entries()) {
            const hasPlayers = Object.keys(room.state.players).length > 0;
            const idleTime = now - room.lastActivity;
            
            // Nuke empty rooms immediately if idle for just 60 seconds.
            // Nuke active rooms if idle for 60 minutes.
            if (shouldReapRoom(hasPlayers, idleTime)) {
                console.log(`Garbage collecting inactive room: ${code}`);
                this.destroyRoom(code);
            }
        }
    }
}
