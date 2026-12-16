import { GameState, IGameLogic, GameType, Player } from '../../types';

export abstract class BaseGame implements IGameLogic {
    abstract id: GameType;
    abstract name: string;
    abstract description: string;

    // Standard Phases: 'LOBBY' | 'INTRO' | 'PLAYING' | 'REVEAL' | 'RESULTS' | 'LEADERBOARD'
    protected phase: string = 'LOBBY';
    protected timer: number = 0;
    protected round: number = 0;
    protected maxRounds: number = 5;
    protected phaseStartTime: number = 0;
    protected minPhaseTime: number = 0;
    protected introTime: number = 10;
    protected pendingTransition?: { phase: string; timer: number };

    // Hook for sub-classes to initialize their specific data
    protected abstract initGameData(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;

    async onStart(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> {
        this.round = 0;
        
        // Deep reset of gameData ensuring no leakage from previous games
        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            phase: 'INTRO',
            submissions: {},
            votes: {},
            roundResults: {},
            timer: 0,
            timerMax: 0,
            continuousMode: !!gameState.continuousMode,
        };

        await this.initGameData(gameState, broadcast, roast);
        
        // Room intro already taught the rules — continuous mode only flashes a short GO!
        const introSecs = gameState.continuousMode
            ? Math.min(this.introTime, 2)
            : this.introTime;
        this.transitionTo(gameState, 'INTRO', introSecs); 
        broadcast();
    }

    async update(dt: number, gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> {
        if (this.timer > 0) {
            this.timer -= dt;
            if (!gameState.gameData) gameState.gameData = {};
            gameState.gameData.timer = this.timer <= 0 ? 0 : Math.ceil(this.timer);
            
            if (this.timer <= 0) {
                this.timer = 0;
                if (this.phase === 'LEADERBOARD' && this.pendingTransition) {
                    const next = this.pendingTransition;
                    this.pendingTransition = undefined;
                    
                    // Clear round results so points don't persist into the next round
                    if (gameState.gameData.roundResults) {
                        gameState.gameData.roundResults = {};
                    }
                    
                    this.transitionTo(gameState, next.phase, next.timer);
                    broadcast();
                } else {
                    await this.onTimerEnd(gameState, broadcast, roast);
                }
            }
        }
    }

    protected abstract onTimerEnd(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;

    async onInput(gameState: GameState, playerId: string, data: any, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> {
        // Base Guard: Only accept input from registered players who are not the Host
        const player = gameState.players[playerId];
        if (!player || player.isHost) {
            return;
        }

        // Systemic AFK reset: any active input from player recovers them from AFK
        player.missedRoundsCount = 0;
        player.isAFK = false;

        // Base Guard: Only accept input during the correct phase 
        // (Most games only accept input during PLAYING, but we allow games to override this)
        const currentPhase = this.phase;
        if (currentPhase === 'RESULTS' || currentPhase === 'INTRO') {
            return;
        }

        await this.handlePlayerInput(gameState, playerId, data, broadcast, roast);
        broadcast(); // Systemic broadcast to ensure UI updates (e.g. checkmarks)
    }

    protected abstract handlePlayerInput(gameState: GameState, playerId: string, data: any, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> | void;

    async onPlayerLeave(gameState: GameState, playerId: string, broadcast: () => void): Promise<void> {
        // Only auto-resolve during active play phases — not during transitions
        if (['RESULTS', 'REVEAL', 'LEADERBOARD', 'INTRO'].includes(this.phase)) return;

        // Robustness: Check if we should auto-resolve if this was the last player we were waiting for
        const playersNeeded = this.getActivePlayerCount(gameState);
        const submissions = Object.keys(gameState.gameData.submissions || {}).length;

        if (playersNeeded > 0 && submissions >= playersNeeded) {
            // We need a way to call onTimerEnd with roast here. 
            // For now, we'll assume leave doesn't trigger a Roast directly or we'll pass a dummy.
            await this.onTimerEnd(gameState, broadcast, () => {});
        } else if (playersNeeded === 0) {
            this.onEnd(gameState, broadcast, () => {});
            broadcast();
        }
    }

    onEnd(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): void {
        this.transitionTo(gameState, 'RESULTS');
    }

    protected transitionTo(gameState: GameState, phase: string, timer: number = 0) {
        // Systemic AFK check: transition out of PLAYING into a resolving phase
        if (this.phase === 'PLAYING' && ['REVEAL', 'RESULTS', 'LEADERBOARD'].includes(phase)) {
            const submissions = gameState.gameData?.submissions || {};
            Object.values(gameState.players).forEach(p => {
                if (p.isHost) return;
                const submitted = submissions[p.id] !== undefined;
                if (submitted) {
                    p.missedRoundsCount = 0;
                    p.isAFK = false;
                } else {
                    p.missedRoundsCount = (p.missedRoundsCount || 0) + 1;
                    if (p.missedRoundsCount >= 2) {
                        p.isAFK = true;
                    }
                }
            });
        }

        // Intercept transitions from REVEAL/RESULTS -> PLAYING to inject LEADERBOARD standings
        if (phase === 'PLAYING' && (this.phase === 'REVEAL' || this.phase === 'RESULTS') && !this.pendingTransition) {
            this.pendingTransition = { phase, timer };
            phase = 'LEADERBOARD';
            timer = 5; // 5 second intermediate standings
        }

        this.phase = phase;
        this.timer = timer;
        this.phaseStartTime = Date.now();
        // Continuous mode already ran a full room intro — don't force a long min hold
        const continuous = !!gameState.continuousMode;
        this.minPhaseTime = phase === 'INTRO'
            ? (continuous ? 800 : 4000)
            : 0;
        
        if (!gameState.gameData) gameState.gameData = {};
        gameState.phase = phase; // Set top-level for Host screens
        gameState.gameData.phase = phase; // Set in gameData for Player screens
        const ceilTimer = Math.ceil(timer);
        gameState.gameData.timer = ceilTimer;
        // timerMax is set once per phase so UI rings don't shrink with each tick
        gameState.gameData.timerMax = ceilTimer;
        gameState.gameData.continuousMode = continuous;
    }

    protected canTransitionInstantly(): boolean {
        if (this.phase !== 'INTRO') return true;
        const elapsed = Date.now() - this.phaseStartTime;
        return elapsed >= this.minPhaseTime;
    }

    // Helper: Get count of human players (non-hosts), filtering out AFK players to speed up rounds
    protected getActivePlayerCount(gameState: GameState): number {
        return this.getNonHostPlayerIds(gameState).length;
    }

    protected getNonHostPlayerIds(gameState: GameState): string[] {
        const active = Object.values(gameState.players).filter(p => !p.isHost && !p.isAFK).map(p => p.id);
        // Fallback: if all non-host players are marked AFK, return all non-host players so round can proceed/resolve normally
        return active.length > 0 ? active : Object.values(gameState.players).filter(p => !p.isHost).map(p => p.id);
    }

    // Helper: Award points with a beautiful 'Glow' metadata for the client
    protected awardPoints(gameState: GameState, playerId: string, points: number) {
        if (gameState.players[playerId]) {
            gameState.players[playerId].score += points;
            // Add to round results for animation
            if (!gameState.gameData.roundResults) gameState.gameData.roundResults = {};
            gameState.gameData.roundResults[playerId] = {
                points,
                total: gameState.players[playerId].score,
                glow: points > 0 ? 'GOLD' : 'NONE'
            };
        }
    }
}
