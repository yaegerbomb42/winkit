import { GameState } from '../../types';
import { BaseGame } from './BaseGame';

export interface SubmitVoteResult {
    pid: string;
    name: string;
    avatar: string;
    text: string;
    votes: number;
    isWinner: boolean;
}

/**
 * Shared base for "private write -> shared reveal -> vote a submission" games.
 * Used by Acronym Mayhem, Fact or Cap, and Caption Clash. No AI on the critical
 * path — every round's prompt comes from a local content bank via `nextRound`.
 */
export abstract class SubmitVoteGame extends BaseGame {
    protected introTime = 6;
    protected inputTime = 40;
    protected voteTime = 20;
    protected revealTime = 8;
    protected totalRounds = 3;

    /** Points awarded to a submission's author per vote it receives. */
    protected pointsPerVote = 100;

    /** Subclass supplies the per-round content. `reveal` is the optional "real answer". */
    protected abstract nextRound(gameState: GameState): { prompt: string; reveal?: string };

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            prompt: '',
            reveal: null,
            submissions: {}, // pid -> text
            votes: {},       // pid -> authorPid
            results: [],
            subPhase: 'NONE',
            currentRound: 0,
            totalRounds: this.totalRounds,
            roundResults: {},
        };
        this.loadRound(gameState);
    }

    private loadRound(gameState: GameState): void {
        const { prompt, reveal } = this.nextRound(gameState);
        gameState.gameData.prompt = prompt;
        gameState.gameData.reveal = reveal ?? null;
        gameState.gameData.submissions = {};
        gameState.gameData.votes = {};
        gameState.gameData.results = [];
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'INPUT';
            this.transitionTo(gameState, 'PLAYING', this.inputTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'INPUT') {
            gd.subPhase = 'VOTE';
            this.transitionTo(gameState, 'PLAYING', this.voteTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'VOTE') {
            this.resolveVotes(gameState);
            this.transitionTo(gameState, 'REVEAL', this.revealTime);
            roast('reveal');
        } else if (this.phase === 'REVEAL') {
            if (gd.currentRound < gd.totalRounds - 1) {
                gd.currentRound++;
                this.loadRound(gameState);
                gd.subPhase = 'INPUT';
                this.transitionTo(gameState, 'PLAYING', this.inputTime);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
        }
        broadcast();
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        if (this.phase === 'PLAYING' && gd.subPhase === 'INPUT') {
            if (typeof data.submission === 'string' && data.submission.trim() && !gd.submissions[playerId]) {
                gd.submissions[playerId] = data.submission.trim().slice(0, 140);
                const need = this.getActivePlayerCount(gameState);
                if (Object.keys(gd.submissions).length >= need) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'VOTE') {
            if (typeof data.vote === 'string' && data.vote !== playerId && gd.submissions[data.vote] && !gd.votes[playerId]) {
                gd.votes[playerId] = data.vote;
                const voters = this.getActivePlayerCount(gameState);
                if (Object.keys(gd.votes).length >= voters) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }

    private resolveVotes(gameState: GameState): void {
        const gd = gameState.gameData;
        const tally: Record<string, number> = {};
        Object.values(gd.votes).forEach((authorId: any) => {
            tally[authorId] = (tally[authorId] || 0) + 1;
        });

        const results: SubmitVoteResult[] = Object.keys(gd.submissions).map(pid => {
            const p = gameState.players[pid];
            const votes = tally[pid] || 0;
            if (votes > 0) this.awardPoints(gameState, pid, votes * this.pointsPerVote);
            return {
                pid,
                name: p?.name || 'Player',
                avatar: p?.avatar || '🙂',
                text: gd.submissions[pid],
                votes,
                isWinner: false,
            };
        });

        results.sort((a, b) => b.votes - a.votes);
        const top = results[0]?.votes || 0;
        results.forEach(r => { r.isWinner = top > 0 && r.votes === top; });
        gd.results = results;
    }
}
