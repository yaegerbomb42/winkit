import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { STORY_OPENERS, pick, shuffle } from '../data/contentBanks';

export class LieWeaverGame extends BaseGame {
    id = 'LIE_WEAVER' as const;
    name = 'Lie Weaver';
    description = 'Build a story one line at a time. One secret Chaos Weaver tries to derail it — vote who.';

    protected introTime = 8;
    protected writeTime = 45;
    protected readTime = 12;
    protected accuseTime = 18;
    protected revealTime = 10;

    protected initGameData(gameState: GameState): void {
        const players = this.getNonHostPlayerIds(gameState);
        const weaverId = players.length > 0 ? pick(players) : null;
        gameState.gameData = {
            ...gameState.gameData,
            opener: pick(STORY_OPENERS),
            weaverId,                // secret-ish: client only reveals to the weaver themselves
            sentences: {},           // pid -> text
            story: [],               // ordered [{name, avatar, text, pid}]
            accusations: {},         // voterPid -> suspectPid
            results: null,
            subPhase: 'NONE',
            roundResults: {},
        };
    }

    private assembleStory(gameState: GameState): void {
        const gd = gameState.gameData;
        const ids = shuffle(Object.keys(gd.sentences));
        gd.story = ids.map(pid => ({
            pid,
            name: gameState.players[pid]?.name || 'Player',
            avatar: gameState.players[pid]?.avatar || '🙂',
            text: gd.sentences[pid],
        }));
    }

    private resolve(gameState: GameState): void {
        const gd = gameState.gameData;
        const weaverId: string | null = gd.weaverId;
        const tally: Record<string, number> = {};
        Object.values(gd.accusations).forEach((suspect: any) => { tally[suspect] = (tally[suspect] || 0) + 1; });

        let caughtVotes = 0;
        Object.entries(gd.accusations).forEach(([voter, suspect]: [string, any]) => {
            if (weaverId && suspect === weaverId) {
                this.awardPoints(gameState, voter, 100);
                caughtVotes++;
            }
        });
        const voterCount = Object.keys(gd.accusations).length;
        const caught = voterCount > 0 && caughtVotes * 2 > voterCount; // caught by majority
        if (weaverId && !caught) this.awardPoints(gameState, weaverId, 150);

        gd.results = {
            weaverId,
            weaverName: weaverId ? (gameState.players[weaverId]?.name || 'Player') : null,
            weaverAvatar: weaverId ? (gameState.players[weaverId]?.avatar || '🙂') : null,
            caught,
            tally: Object.entries(tally)
                .map(([pid, count]) => ({ name: gameState.players[pid]?.name || 'Player', avatar: gameState.players[pid]?.avatar || '🙂', count, isWeaver: pid === weaverId }))
                .sort((a: any, b: any) => b.count - a.count),
        };
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'WRITE';
            this.transitionTo(gameState, 'PLAYING', this.writeTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'WRITE') {
            this.assembleStory(gameState);
            gd.subPhase = 'READ';
            this.transitionTo(gameState, 'PLAYING', this.readTime);
            roast('story');
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'READ') {
            gd.subPhase = 'ACCUSE';
            this.transitionTo(gameState, 'PLAYING', this.accuseTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'ACCUSE') {
            this.resolve(gameState);
            this.transitionTo(gameState, 'REVEAL', this.revealTime);
        } else if (this.phase === 'REVEAL') {
            this.onEnd(gameState, broadcast, roast);
        }
        broadcast();
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        if (this.phase === 'PLAYING' && gd.subPhase === 'WRITE') {
            if (typeof data.sentence === 'string' && data.sentence.trim() && !gd.sentences[playerId]) {
                gd.sentences[playerId] = data.sentence.trim().slice(0, 160);
                if (Object.keys(gd.sentences).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'ACCUSE') {
            if (typeof data.accuse === 'string' && data.accuse !== playerId && gameState.players[data.accuse] && !gameState.players[data.accuse].isHost && !gd.accusations[playerId]) {
                gd.accusations[playerId] = data.accuse;
                if (Object.keys(gd.accusations).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }
}
