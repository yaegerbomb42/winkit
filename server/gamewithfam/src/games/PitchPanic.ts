import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { PRODUCTS, sample, pick } from '../data/contentBanks';

interface Pitch { slogan: string; drawing: string | null; locked?: boolean; }

export class PitchPanicGame extends BaseGame {
    id = 'PITCH_PANIC' as const;
    name = 'Pitch Panic';
    description = 'Pitch a ridiculous product with a slogan and a doodle, then vote the best pitch.';

    protected introTime = 6;
    protected inputTime = 60;
    protected voteTime = 20;
    protected revealTime = 9;
    protected totalRounds = 2;

    private deck = sample(PRODUCTS, this.totalRounds + 2);

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            product: '',
            submissions: {}, // pid -> { slogan, drawing }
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
        const product = this.deck[gameState.gameData.currentRound] || pick(PRODUCTS);
        gameState.gameData.product = product;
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
            const existing: Pitch = gd.submissions[playerId] || { slogan: '', drawing: null };
            if (typeof data.slogan === 'string') existing.slogan = data.slogan.trim().slice(0, 120);
            if (typeof data.drawing === 'string') existing.drawing = data.drawing.slice(0, 200000);
            gd.submissions[playerId] = existing;
            if (data.done && existing.slogan) {
                gd.submissions[playerId].locked = true;
                const locked = Object.values(gd.submissions).filter((s: any) => s.locked).length;
                if (locked >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'VOTE') {
            if (typeof data.vote === 'string' && data.vote !== playerId && gd.submissions[data.vote] && !gd.votes[playerId]) {
                gd.votes[playerId] = data.vote;
                if (Object.keys(gd.votes).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }

    private resolveVotes(gameState: GameState): void {
        const gd = gameState.gameData;
        const tally: Record<string, number> = {};
        Object.values(gd.votes).forEach((authorId: any) => { tally[authorId] = (tally[authorId] || 0) + 1; });

        const results = Object.keys(gd.submissions).map(pid => {
            const p = gameState.players[pid];
            const votes = tally[pid] || 0;
            if (votes > 0) this.awardPoints(gameState, pid, votes * 100);
            return {
                pid,
                name: p?.name || 'Player',
                avatar: p?.avatar || '🙂',
                slogan: gd.submissions[pid].slogan,
                drawing: gd.submissions[pid].drawing,
                votes,
                isWinner: false,
            };
        });
        results.sort((a: any, b: any) => b.votes - a.votes);
        const top = results[0]?.votes || 0;
        results.forEach((r: any) => { r.isWinner = top > 0 && r.votes === top; });
        gd.results = results;
    }
}
