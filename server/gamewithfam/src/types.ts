export type GameStatus = 'LOBBY' | 'GAME_SELECT' | 'INTRO' | 'PLAYING' | 'RESULTS';

export type GameType =
    | 'ACRONYM_MAYHEM'
    | 'FACT_OR_CAP'
    | 'PITCH_PANIC'
    | 'LIE_WEAVER'
    | 'CAPTION_CLASH'
    | 'QUIP_OFF'
    | 'FIB_FINDER'
    | 'DOODLE_DASH'
    | 'MAJORITY_RULES'
    | 'FAM_AWARDS'
    | 'WORD_WIZARD'
    | 'TRIVIA'
    | 'JEOPARDY'
    | 'MATCH_GAME'
    | 'PASSWORD'
    | 'PYRAMID'
    | 'FAMILY_FEUD';

export interface Player {
    id: string;
    name: string;
    avatar: string;
    color?: string;
    score: number;
    bannedUntil?: number;
    isHost?: boolean;
    gameVote?: string; // ID of the game they voted for
    isAFK?: boolean;
    missedRoundsCount?: number;
}

export interface GameState {
    roomCode: string;
    roomName?: string;
    hostId: string | null;
    players: Record<string, Player>;
    status: GameStatus;
    currentGame?: GameType;
    gameData?: any; // Specific data for the active game
    gameVotes: Record<string, number>;
    timer?: number; // Seconds remaining
    leaderboard: { name: string; score: number }[];
    isPublic?: boolean;
    continuousMode?: boolean;
    customQuips?: Array<{text: string, mood: 'hype' | 'savage' | 'neutral' | 'sad'}>;
    phase?: string; // Sub-phase for games
    customGameConfig?: any; // Config for AI custom catalog game
}

export interface IGameLogic {
    onStart(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;
    update(dt: number, gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;
    onInput(gameState: GameState, playerId: string, data: any, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;
    onEnd(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): void;
    onPlayerLeave(gameState: GameState, playerId: string, broadcast: () => void): Promise<void> | void;
}
