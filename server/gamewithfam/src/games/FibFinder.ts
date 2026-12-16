import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { FIB_FACTS, sample, pick, shuffle } from '../data/contentBanks';

interface FibOption { id: string; text: string; isReal: boolean; owners: string[]; }

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ');

export class FibFinderGame extends BaseGame {
    id = 'FIB_FINDER' as const;
    name = 'Fib Finder';
    description = 'Write a fake answer to fool the room, then spot the real truth in the lineup.';

    protected introTime = 6;
    protected inputTime = 35;
    protected pickTime = 22;
    protected revealTime = 9;
    protected totalRounds = 3;

    private deck = sample(FIB_FACTS, this.totalRounds + 2);

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            question: '',
            realAnswer: '',
            lies: {},        // pid -> text
            lineup: [] as FibOption[],
            picks: {},       // pid -> optionId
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
        const entry = this.deck[gd.currentRound] || pick(FIB_FACTS);
        gd.question = entry.question;
        gd.realAnswer = entry.answer;
        gd.lies = {};
        gd.lineup = [];
        gd.picks = {};
        gd.results = null;
    }

    private buildLineup(gameState: GameState): void {
        const gd = gameState.gameData;
        const realKey = norm(gd.realAnswer);
        const byText = new Map<string, FibOption>();
        Object.entries(gd.lies).forEach(([pid, text]: [string, any]) => {
            const key = norm(text);
            if (!key || key === realKey) return; // dropped: empty or accidentally correct
            const existing = byText.get(key);
            if (existing) existing.owners.push(pid);
            else byText.set(key, { id: '', text, isReal: false, owners: [pid] });
        });
        const options: FibOption[] = [...byText.values()];
        options.push({ id: '', text: gd.realAnswer, isReal: true, owners: [] });
        const finalOptions = shuffle(options).map((o, i) => ({ ...o, id: `opt${i}` }));
        gd.lineup = finalOptions;
    }

    private resolve(gameState: GameState): void {
        const gd = gameState.gameData;
        const optById = new Map<string, FibOption>(gd.lineup.map((o: FibOption) => [o.id, o]));
        const fooledCount: Record<string, number> = {};
        const foundTruth: string[] = [];

        Object.entries(gd.picks).forEach(([pid, optId]: [string, any]) => {
            const opt = optById.get(optId);
            if (!opt) return;
            if (opt.isReal) {
                this.awardPoints(gameState, pid, 100);
                foundTruth.push(pid);
            } else {
                opt.owners.forEach(owner => {
                    if (owner !== pid) {
                        this.awardPoints(gameState, owner, 50);
                        fooledCount[owner] = (fooledCount[owner] || 0) + 1;
                    }
                });
            }
        });

        gd.results = {
            realAnswer: gd.realAnswer,
            lineup: gd.lineup.map((o: FibOption) => ({
                ...o,
                pickedBy: Object.entries(gd.picks).filter(([, v]) => v === o.id).map(([p]) => ({
                    name: gameState.players[p]?.name || 'Player', avatar: gameState.players[p]?.avatar || '🙂',
                })),
                ownerNames: o.owners.map(ow => gameState.players[ow]?.name || 'Player'),
            })),
            foundTruth: foundTruth.map(p => gameState.players[p]?.name || 'Player'),
        };
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'INPUT';
            this.transitionTo(gameState, 'PLAYING', this.inputTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'INPUT') {
            this.buildLineup(gameState);
            gd.subPhase = 'PICK';
            this.transitionTo(gameState, 'PLAYING', this.pickTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'PICK') {
            this.resolve(gameState);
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
            if (typeof data.lie === 'string' && data.lie.trim() && !gd.lies[playerId]) {
                gd.lies[playerId] = data.lie.trim().slice(0, 80);
                if (Object.keys(gd.lies).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'PICK') {
            if (typeof data.pick === 'string' && !gd.picks[playerId]) {
                const opt = gd.lineup.find((o: FibOption) => o.id === data.pick);
                if (opt && !opt.owners.includes(playerId)) { // can't pick your own lie
                    gd.picks[playerId] = data.pick;
                    if (Object.keys(gd.picks).length >= this.getActivePlayerCount(gameState)) {
                        this.timer = Math.min(this.timer, 3);
                    }
                }
            }
        }
    }
}
