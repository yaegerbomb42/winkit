import { Server, Socket } from 'socket.io';
import { GameState, GameType, IGameLogic } from '../types';
import { GAME_REGISTRY } from '../games/gameRegistry';
import { AnalyticsManager } from './AnalyticsManager';
import { getOpener, getCloser, getAIQuip } from '../games/content/RoastTemplates';
import { AIGenerator } from '../utils/AIGenerator';
import { GAME_CATALOG, GameCatalogEntry } from '../data/gameCatalog';

export class RoomManager {
    public state: GameState;
    private io: Server;
    private activeGame: IGameLogic | null = null;
    private updateInterval: any = null;
    private autoNextGameTimer: NodeJS.Timeout | null = null;
    private introInterval: NodeJS.Timeout | null = null;
    private isTicking: boolean = false;
    public lastActivity: number;

    constructor(io: Server, roomCode: string, isPublic: boolean = false, roomName?: string) {
        this.io = io;
        this.lastActivity = Date.now();
        this.state = {
            roomCode: roomCode,
            roomName: RoomManager.sanitizeRoomName(roomName),
            hostId: null,
            players: {},
            status: 'LOBBY',
            gameVotes: {},
            leaderboard: [],
            isPublic: isPublic,
            continuousMode: false
        };
    }

    private static sanitizeRoomName(name?: string): string | undefined {
        if (typeof name !== 'string') return undefined;
        const trimmed = name.trim().slice(0, 24);
        return trimmed.length > 0 ? trimmed : undefined;
    }

    /** Host: set or update the room's display name. */
    public setRoomName(socketId: string, name: string): void {
        if (socketId !== this.state.hostId) return;
        this.state.roomName = RoomManager.sanitizeRoomName(name);
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public setHost(socket: Socket, name: string) {
        this.state.hostId = socket.id;
        this.addPlayer(socket, name || 'Host', '📺', true);
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public handleJoinRoom(socket: Socket, name: string, avatar: string, color?: string) {
        this.addPlayer(socket, name, avatar || '🙂', false, color);
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    private addPlayer(socket: Socket, name: string, avatar: string, isHost: boolean, color?: string) {
        this.state.players[socket.id] = {
            id: socket.id,
            name: name || `Player ${Object.keys(this.state.players).length + 1}`,
            avatar,
            color,
            score: 0,
            isHost,
            isAFK: false,
            missedRoundsCount: 0,
        };
        socket.join(this.state.roomCode);
        if (!isHost) AnalyticsManager.incrementPlayers();
    }

    public async handleDisconnect(socketId: string) {
        if (this.activeGame && this.activeGame.onPlayerLeave) {
            await this.activeGame.onPlayerLeave(this.state, socketId, () => this.broadcastState());
        }

        const player = this.state.players[socketId];
        if (!player) return;

        delete this.state.players[socketId];
        
        if (socketId === this.state.hostId) {
            // Host left - room will be cleaned up by SocketManager if no one else is there
            this.state.hostId = null;
        }

        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public startGameSelect() {
        if (this.state.continuousMode) {
            const games = [
                'ACRONYM_MAYHEM', 'FACT_OR_CAP', 'PITCH_PANIC', 'LIE_WEAVER', 'CAPTION_CLASH',
                'QUIP_OFF', 'FIB_FINDER', 'DOODLE_DASH', 'MAJORITY_RULES', 'FAM_AWARDS', 'WORD_WIZARD'
            ] as GameType[];
            const nonHostCount = Object.values(this.state.players).filter((p) => !p.isHost).length;

            // Retry up to 5 times to find a game that fits the current player count
            let selectedGame: GameType | null = null;
            for (let attempt = 0; attempt < 5; attempt++) {
                const candidate = games[Math.floor(Math.random() * games.length)];
                const entry = GAME_CATALOG.find((g: GameCatalogEntry) => g.id === candidate);
                if (!entry || nonHostCount >= entry.minPlayers) {
                    selectedGame = candidate;
                    break;
                }
            }

            if (!selectedGame) {
                // Fallback: Caption Clash works with 1+ player
                console.warn('[ContinuousMode] Could not find suitable game after 5 attempts, falling back to CAPTION_CLASH');
                selectedGame = 'CAPTION_CLASH' as GameType;
            }

            if (this.autoNextGameTimer) {
                clearTimeout(this.autoNextGameTimer);
                this.autoNextGameTimer = null;
            }
            this.selectGame(selectedGame);
            return;
        }

        this.state.status = 'GAME_SELECT';
        this.state.customGameConfig = undefined;
        this.state.gameVotes = {};
        Object.values(this.state.players).forEach(p => p.gameVote = undefined);
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public handleOpenGameSelect(socketId: string) {
        if (socketId !== this.state.hostId) return;
        this.startGameSelect();
    }

    public handleVote(socketId: string, gameId: string) {
        if (!this.state.players[socketId]) return;
        this.state.players[socketId].gameVote = gameId;

        // Tally
        const votes: Record<string, number> = {};
        Object.values(this.state.players).forEach(p => {
            if (p.gameVote) votes[p.gameVote] = (votes[p.gameVote] || 0) + 1;
        });
        this.state.gameVotes = votes;
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public async selectGame(gameId: GameType | { type: GameType; customGame: any }) {
        let type: GameType;
        let customGame: any = null;

        if (typeof gameId === 'object' && gameId !== null && 'type' in gameId) {
            type = gameId.type;
            customGame = gameId.customGame;
        } else {
            type = gameId as GameType;
        }

        if (!customGame && !GAME_REGISTRY[type]) {
            // Unknown game id: refuse instead of INTRO -> PLAYING with no
            // active game and no tick (room stuck until host bails).
            this.state.status = 'GAME_SELECT';
            this.state.currentGame = undefined;
            this.state.gameData = { pickWarning: 'That game is not available. Pick another.' };
            this.lastActivity = Date.now();
            this.broadcastState();
            return;
        }

        const nonHostCount = Object.values(this.state.players).filter((p) => !p.isHost).length;
        const gameEntry = customGame 
            ? { id: type, name: customGame.name, minPlayers: customGame.minPlayers || 1 }
            : GAME_CATALOG.find((g: GameCatalogEntry) => g.id === type);
        
        if (gameEntry && nonHostCount < gameEntry.minPlayers) {
            this.state.status = 'GAME_SELECT';
            this.state.currentGame = undefined;
            this.state.gameData = { 
                pickWarning: `Need at least ${gameEntry.minPlayers} players to start ${gameEntry.name}.` 
            };
            this.lastActivity = Date.now();
            this.broadcastState();
            return;
        }

        if (nonHostCount === 0) {
            this.state.status = 'GAME_SELECT';
            this.state.currentGame = undefined;
            this.state.gameData = { pickWarning: 'Need at least one player before starting a game.' };
            this.lastActivity = Date.now();
            this.broadcastState();
            return;
        }

        // Store custom game config if present
        if (customGame) {
            this.state.customGameConfig = customGame;
        } else {
            this.state.customGameConfig = undefined;
        }

        this.state.status = 'INTRO';
        this.state.currentGame = type;
        // Room-level intro: longer in category mode so players can read rules;
        // continuous keeps it snappy; trivia holds for host question generation.
        const introCountdown = type === 'TRIVIA' ? 120 : (this.state.continuousMode ? 8 : 14);
        this.state.gameData = {
            introCountdown,
            introMax: introCountdown,
            continuousMode: !!this.state.continuousMode,
        };
        this.lastActivity = Date.now();
        this.broadcastState();

        // Timer Safety: Clear any existing timers
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }
        if (this.autoNextGameTimer) {
            clearInterval(this.autoNextGameTimer);
            this.autoNextGameTimer = null;
        }

        if (this.introInterval) clearInterval(this.introInterval);
        this.introInterval = setInterval(() => {
            if (this.state.status !== 'INTRO' || this.state.currentGame !== type) {
                if (this.introInterval) clearInterval(this.introInterval);
                this.introInterval = null;
                return;
            }

            if (this.state.gameData.introCountdown > 0) {
                this.state.gameData.introCountdown--;
                this.broadcastState();
            } else {
                if (this.introInterval) clearInterval(this.introInterval);
                this.introInterval = null;
                this.actuallyStartGame(type);
            }
        }, 1000);
    }

    private async actuallyStartGame(gameId: GameType) {
        this.state.status = 'PLAYING';
        this.state.currentGame = gameId;
        this.state.gameData = {}; // Clear stale data

        // Generate custom quips if this is the first game of the room
        if (!this.state.customQuips) {
            const playerNames = Object.values(this.state.players).filter(p => !p.isHost).map(p => p.name);
            AIGenerator.generateNarratorQuips(playerNames).then(quips => {
                this.state.customQuips = quips;
                this.broadcastState();
            }).catch(e => console.error('Narrator quip error:', e));
        }

        try {
            this.initActiveGame(gameId);

            if (this.activeGame) {
                try {
                    await this.activeGame.onStart(this.state, () => this.broadcastState(), (c, t) => this.narratorRoast(c, t));
                } catch (err) {
                    console.error(`Game ${gameId} onStart failed:`, err);
                    this.activeGame = null;
                    this.state.status = 'GAME_SELECT';
                    this.state.gameData = { pickWarning: 'Failed to start game. Please try again.' };
                    this.broadcastState();
                    return;
                }
                if (this.updateInterval) clearInterval(this.updateInterval);
                this.updateInterval = setInterval(() => this.tick(), 200); 
            }
        } catch (error) {
            console.error(`CRITICAL: Failed to start game ${gameId}:`, error);
            this.state.status = 'GAME_SELECT'; // Fallback
            this.broadcastState();
        }

        this.lastActivity = Date.now();
        this.broadcastState();
    }

    private initActiveGame(gameId: GameType) {
        const GameClass = GAME_REGISTRY[gameId];
        if (GameClass) {
            this.activeGame = new GameClass();
        } else {
            this.activeGame = null;
            this.state.gameData = { phase: 'WIP' };
        }
    }

    public async handleInput(socketId: string, data: any) {
        if (this.state.status === 'PLAYING' && this.activeGame) {
            try {
                await this.activeGame.onInput(this.state, socketId, data, () => this.broadcastState(), (c, t) => this.narratorRoast(c, t));
                this.lastActivity = Date.now();

                if (this.state.gameData?.phase === 'RESULTS') {
                    this.endCurrentGame(); // endCurrentGame runs onEnd once
                } else {
                    this.broadcastState();
                }
            } catch (error) {
                console.error(`Non-fatal input error in ${this.state.currentGame}:`, error);
            }
        }
    }

    private async tick() {
        if (this.isTicking) return;
        this.isTicking = true;

        try {
            if (this.state.status !== 'PLAYING' || !this.activeGame) {
                if (this.updateInterval) {
                    clearInterval(this.updateInterval);
                    this.updateInterval = null;
                }
                return;
            }

            if (this.activeGame.update) {
                await this.activeGame.update(0.2, this.state, () => this.broadcastState(), (c, t) => this.narratorRoast(c, t));
            }

            if (this.state.gameData?.phase === 'RESULTS') {
                this.endCurrentGame();
            }
        } catch (err) {
            console.error(`[TICK] Game crash in ${this.state.currentGame}:`, err);
            // Force-end the crashed game to prevent the room from hanging
            try { this.endCurrentGame(); } catch (e) { /* last resort */ }
        } finally {
            this.isTicking = false;
        }
    }

    private endCurrentGame() {
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }
        if (this.activeGame) {
            this.activeGame.onEnd(this.state, () => this.broadcastState(), (c, t) => this.narratorRoast(c, t));
        }
        this.activeGame = null;
        this.state.status = 'RESULTS';


        // Continuous Mode: Auto-advance after 10s
        if (this.state.continuousMode) {
            let countdown = 10;
            this.state.gameData = { ...this.state.gameData, nextGameCountdown: countdown };
            
            if (this.autoNextGameTimer) {
                clearInterval(this.autoNextGameTimer);
                this.autoNextGameTimer = null;
            }
            
            this.autoNextGameTimer = setInterval(() => {
                countdown--;
                if (this.state.gameData) {
                    this.state.gameData.nextGameCountdown = countdown;
                }
                
                if (countdown <= 0) {
                    if (this.autoNextGameTimer) {
                        clearInterval(this.autoNextGameTimer);
                        this.autoNextGameTimer = null;
                    }
                    this.startGameSelect();
                } else {
                    this.broadcastState();
                }
            }, 1000);
        }

        this.broadcastState();
    }

    /** Stops timers and drops the active game without running onEnd (host bailout). */
    private stopActiveGameSilently(): void {
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }
        if (this.introInterval) {
            clearInterval(this.introInterval);
            this.introInterval = null;
        }
        this.activeGame = null;
    }

    /** Host: force the current round to end and show RESULTS (same as normal completion). */
    public hostForceEndRound(hostSocketId: string): void {
        if (hostSocketId !== this.state.hostId) return;
        if (this.state.status !== 'PLAYING' || !this.activeGame) return;
        this.endCurrentGame();
    }

    /** Host: leave play/results and open the game picker (category mode flow). */
    public hostBackToGameMenu(hostSocketId: string): void {
        if (hostSocketId !== this.state.hostId) return;
        this.stopActiveGameSilently();
        if (this.autoNextGameTimer) {
            clearInterval(this.autoNextGameTimer);
            this.autoNextGameTimer = null;
        }
        this.state.status = 'GAME_SELECT';
        this.state.currentGame = undefined;
        this.state.gameData = undefined;
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    /** Host: full reset to party lobby (QR / players). */
    public hostReturnToPartyLobby(hostSocketId: string): void {
        if (hostSocketId !== this.state.hostId) return;
        this.stopActiveGameSilently();
        if (this.autoNextGameTimer) {
            clearInterval(this.autoNextGameTimer);
            this.autoNextGameTimer = null;
        }
        this.state.status = 'LOBBY';
        this.state.currentGame = undefined;
        this.state.gameData = undefined;
        this.state.gameVotes = {};
        Object.values(this.state.players).forEach((p) => {
            p.gameVote = undefined;
        });
        this.lastActivity = Date.now();
        this.broadcastState();
    }

    public async narratorRoast(context?: string, targetId?: string) {
        const players = Object.values(this.state.players).filter(p => !p.isHost);
        if (players.length === 0) return;

        let target = targetId ? this.state.players[targetId] : players[Math.floor(Math.random() * players.length)];
        if (!target) target = players[0];

        // Collect some context about current scores to feed the AI
        const recentEvents = players.map(p => `${p.name} has ${p.score} points`);
        
        try {
            const roast = await AIGenerator.generateDynamicRoast(target.name, context || 'gameplay', recentEvents);
            
            this.io.to(this.state.roomCode).emit('narratorMessage', {
                text: roast.text,
                quip: roast.text, // For now, same as text
                mood: roast.mood
            });
        } catch (e) {
            console.error('Failed to generate dynamic roast:', e);
        }
    }

    public broadcastState() {
        this.updateLeaderboard();
        this.io.to(this.state.roomCode).emit('gameState', this.state);
    }

    private updateLeaderboard() {
        this.state.leaderboard = Object.values(this.state.players)
            .filter(p => !p.isHost)
            .map(p => ({ name: p.name, score: p.score }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 10);
    }

    public cleanup() {
        if (this.updateInterval) clearInterval(this.updateInterval);
        if (this.introInterval) {
            clearInterval(this.introInterval);
            this.introInterval = null;
        }
        if (this.autoNextGameTimer) {
            clearInterval(this.autoNextGameTimer);
            this.autoNextGameTimer = null;
        }
    }
}
