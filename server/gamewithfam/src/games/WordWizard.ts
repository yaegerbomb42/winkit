import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

const WORDS = [
    'ADVENTURE', 'BRILLIANT', 'CHALLENGE', 'DISCOVER', 'EXCITING',
    'FANTASTIC', 'GLORIOUS', 'HARMONIOUS', 'INCREDIBLE', 'JOURNEY',
    'KNOWLEDGE', 'LUMINOUS', 'MAGNIFICENT', 'NATURAL', 'OPTIMISTIC',
    'POWERFUL', 'QUICKSILVER', 'RADIANT', 'SPARKLING', 'THRILLING',
    'UNIVERSAL', 'VIBRANT', 'WONDERFUL', 'XENIAL', 'YOUTHFUL', 'ZENITH'
];

const SCRAMBLE_WORD = (word: string): string => {
    const arr = word.split('');
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr.join('');
};

export class WordWizardGame extends BaseGame {
    id = 'WORD_WIZARD' as const;
    name = 'Word Wizard';
    description = 'Unscramble the letters to reveal the hidden word!';
    protected maxRounds = 5;
    protected introTime = 8;

    protected async initGameData(gameState: GameState): Promise<void> {
        const shuffled = [...WORDS].sort(() => Math.random() - 0.5);
        const selectedWords = shuffled.slice(0, this.maxRounds);
        
        gameState.gameData = {
            ...gameState.gameData,
            words: selectedWords,
            scrambled: selectedWords.map(SCRAMBLE_WORD),
            currentWordIndex: 0,
            correctAnswers: 0,
            hintsUsed: 0,
            maxHints: 3
        };
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        
        if (this.phase === 'PLAYING' && gd.subPhase === 'GUESS') {
            if (typeof data.answer === 'string' && !gd.submissions[playerId]) {
                const currentWord = gd.words[gd.currentWordIndex];
                const userAnswer = data.answer.trim().toUpperCase();
                
                gd.submissions[playerId] = userAnswer;
                
                if (userAnswer === currentWord) {
                    gd.correctAnswers++;
                    this.awardPoints(gameState, playerId, 100);
                } else {
                    this.awardPoints(gameState, playerId, 0);
                }
                
                const need = this.getNonHostPlayerIds(gameState).length;
                if (Object.keys(gd.submissions).length >= need) {
                    this.timer = Math.min(this.timer, 2);
                }
            } else if (data.useHint && gd.hintsUsed < gd.maxHints) {
                gd.hintsUsed++;
                const currentWord = gd.words[gd.currentWordIndex];
                const revealed = currentWord.slice(0, gd.hintsUsed);
                gd.hint = revealed + '_'.repeat(currentWord.length - gd.hintsUsed);
            }
        }
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        
        if (this.phase === 'INTRO') {
            this.transitionTo(gameState, 'PLAYING', 30);
            gd.subPhase = 'GUESS';
            gd.submissions = {};
            gd.hint = undefined;
            gd.hintsUsed = 0;
        } else if (this.phase === 'PLAYING') {
            // Transition to reveal phase for 6 seconds
            this.transitionTo(gameState, 'REVEAL', 6);
        } else if (this.phase === 'REVEAL') {
            gd.currentWordIndex++;
            
            if (gd.currentWordIndex >= this.maxRounds) {
                // Game over
                this.onEnd(gameState, broadcast, roast);
            } else {
                // Next round
                this.round++;
                this.transitionTo(gameState, 'PLAYING', 30);
                gd.subPhase = 'GUESS';
                gd.submissions = {};
                gd.hint = undefined;
                gd.hintsUsed = 0;
            }
        }
    }

    onEnd(gameState: GameState, broadcast: () => void, roast: (context?: string, targetId?: string) => void): void {
        const gd = gameState.gameData;
        const playerIds = this.getNonHostPlayerIds(gameState);
        
        // Award bonus points for streak
        if (gd.correctAnswers === this.maxRounds) {
            playerIds.forEach(pid => {
                this.awardPoints(gameState, pid, 50);
            });
        }
        
        this.transitionTo(gameState, 'RESULTS');
    }
}
