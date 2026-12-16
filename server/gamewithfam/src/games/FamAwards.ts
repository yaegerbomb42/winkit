import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { AWARD_PROMPTS, sample, pick } from '../data/contentBanks';

export class FamAwardsGame extends BaseGame {
    id = 'FAM_AWARDS' as const;
    name = 'Fam Awards';
    description = 'Vote a player for each "Most likely to..." award and crown the winner.';

    protected introTime = 6;
    protected voteTime = 16;
    protected revealTime = 8;
    protected totalRounds = 5;

    private deck = sample(AWARD_PROMPTS, this.totalRounds + 2);

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            prompt: '',
            votes: {}, // voterPid -> targetPid
            results: null,
            subPhase: 'NONE',
            currentRound: 0,
            totalRounds: this.totalRounds,
            roundResults: {},
        };
        this.loadRound(gameState);
    }

    private loadRound(gameState: GameState): void {
        const gd = gameState.gameData;
        gd.prompt = this.deck[gd.currentRound] || pick(AWARD_PROMPTS);
        gd.votes = {};
        gd.results = null;
    }

    private resolve(gameState: GameState, roast: (c?: string, t?: string) => void): void {
        const gd = gameState.gameData;
        const tally: Record<string, number> = {};
        Object.values(gd.votes).forEach((target: any) => { tally[target] = (tally[target] || 0) + 1; });
        let winnerPid: string | null = null;
        let max = 0;
        Object.entries(tally).forEach(([pid, count]) => { if (count > max) { max = count; winnerPid = pid; } });

        if (winnerPid) {
            this.awardPoints(gameState, winnerPid, 100);
            roast('award', winnerPid);
        }
        gd.results = {
            winnerPid,
            winnerName: winnerPid ? (gameState.players[winnerPid]?.name || 'Player') : null,
            winnerAvatar: winnerPid ? (gameState.players[winnerPid]?.avatar || '🙂') : null,
            tally: Object.entries(tally)
                .map(([pid, count]) => ({ name: gameState.players[pid]?.name || 'Player', avatar: gameState.players[pid]?.avatar || '🙂', count }))
                .sort((a: any, b: any) => b.count - a.count),
        };
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'VOTE';
            this.transitionTo(gameState, 'PLAYING', this.voteTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'VOTE') {
            this.resolve(gameState, roast);
            this.transitionTo(gameState, 'REVEAL', this.revealTime);
        } else if (this.phase === 'REVEAL') {
            if (gd.currentRound < gd.totalRounds - 1) {
                gd.currentRound++;
                this.loadRound(gameState);
                gd.subPhase = 'VOTE';
                this.transitionTo(gameState, 'PLAYING', this.voteTime);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
        }
        broadcast();
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        if (this.phase === 'PLAYING' && gd.subPhase === 'VOTE') {
            if (typeof data.vote === 'string' && gameState.players[data.vote] && !gameState.players[data.vote].isHost && !gd.votes[playerId]) {
                gd.votes[playerId] = data.vote;
                if (Object.keys(gd.votes).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }
}
