import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { QUIPS, pick, shuffle } from '../data/contentBanks';

interface Matchup { a: string; b: string; }

export class QuipOffGame extends BaseGame {
    id = 'QUIP_OFF' as const;
    name = 'Quip Off';
    description = 'Answer a prompt, then face off head-to-head as the room votes for the winner.';

    protected introTime = 6;
    protected inputTime = 35;
    protected duelVoteTime = 14;
    protected duelResultTime = 6;

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            prompt: pick(QUIPS),
            submissions: {}, // pid -> text
            matchups: [] as Matchup[],
            currentMatchup: 0,
            duelVotes: {},   // voterPid -> 'A' | 'B'
            duelResult: null,
            subPhase: 'NONE',
            roundResults: {},
        };
    }

    private buildMatchups(gameState: GameState): void {
        const gd = gameState.gameData;
        const ids = shuffle(Object.keys(gd.submissions));
        const matchups: Matchup[] = [];
        for (let i = 0; i + 1 < ids.length; i += 2) {
            matchups.push({ a: ids[i], b: ids[i + 1] });
        }
        // Odd one out gets a free win
        if (ids.length % 2 === 1) {
            const lone = ids[ids.length - 1];
            this.awardPoints(gameState, lone, 100);
        }
        gd.matchups = matchups;
        gd.currentMatchup = 0;
    }

    private eligibleVoters(gameState: GameState, m: Matchup): string[] {
        const all = this.getNonHostPlayerIds(gameState);
        const others = all.filter(id => id !== m.a && id !== m.b);
        return others.length > 0 ? others : all;
    }

    private startDuel(gameState: GameState): void {
        const gd = gameState.gameData;
        gd.duelVotes = {};
        gd.duelResult = null;
        const m: Matchup = gd.matchups[gd.currentMatchup];
        gd.duel = {
            a: { pid: m.a, name: gameState.players[m.a]?.name || 'Player', avatar: gameState.players[m.a]?.avatar || '🙂', text: gd.submissions[m.a] },
            b: { pid: m.b, name: gameState.players[m.b]?.name || 'Player', avatar: gameState.players[m.b]?.avatar || '🙂', text: gd.submissions[m.b] },
            index: gd.currentMatchup,
            total: gd.matchups.length,
        };
        gd.subPhase = 'DUEL_VOTE';
        this.transitionTo(gameState, 'PLAYING', this.duelVoteTime);
    }

    private resolveDuel(gameState: GameState): void {
        const gd = gameState.gameData;
        const m: Matchup = gd.matchups[gd.currentMatchup];
        let aVotes = 0, bVotes = 0;
        Object.values(gd.duelVotes).forEach((v: any) => { if (v === 'A') aVotes++; else if (v === 'B') bVotes++; });
        this.awardPoints(gameState, m.a, aVotes * 50);
        this.awardPoints(gameState, m.b, bVotes * 50);
        let winnerPid: string | null = null;
        if (aVotes > bVotes) { winnerPid = m.a; this.awardPoints(gameState, m.a, 100); }
        else if (bVotes > aVotes) { winnerPid = m.b; this.awardPoints(gameState, m.b, 100); }
        gd.duelResult = { aVotes, bVotes, winnerPid };
        gd.subPhase = 'DUEL_RESULT';
        this.transitionTo(gameState, 'PLAYING', this.duelResultTime);
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'INPUT';
            this.transitionTo(gameState, 'PLAYING', this.inputTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'INPUT') {
            this.buildMatchups(gameState);
            if (gd.matchups.length === 0) { this.onEnd(gameState, broadcast, roast); broadcast(); return; }
            this.startDuel(gameState);
            roast('faceoff');
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'DUEL_VOTE') {
            this.resolveDuel(gameState);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'DUEL_RESULT') {
            if (gd.currentMatchup < gd.matchups.length - 1) {
                gd.currentMatchup++;
                this.startDuel(gameState);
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
                gd.submissions[playerId] = data.submission.trim().slice(0, 120);
                if (Object.keys(gd.submissions).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'DUEL_VOTE') {
            const m: Matchup = gd.matchups[gd.currentMatchup];
            const eligible = this.eligibleVoters(gameState, m);
            if ((data.vote === 'A' || data.vote === 'B') && eligible.includes(playerId) && !gd.duelVotes[playerId]) {
                gd.duelVotes[playerId] = data.vote;
                if (Object.keys(gd.duelVotes).length >= eligible.length) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }
}
