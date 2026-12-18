import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

export interface PasswordItem {
    word: string;
    category: string;
    alternatives?: string[];
}

const PASSWORD_LIST: PasswordItem[] = [
    // ── Animals ──
    { word: "PUPPY", category: "Animals", alternatives: ["dog", "pup"] },
    { word: "ELEPHANT", category: "Animals", alternatives: ["pachyderm"] },
    { word: "DOLPHIN", category: "Animals", alternatives: ["orca", "porpoise"] },
    { word: "PANDA", category: "Animals" },
    { word: "OCTOPUS", category: "Animals", alternatives: ["octo", "squid"] },
    { word: "FLAMINGO", category: "Animals" },
    { word: "KANGAROO", category: "Animals", alternatives: ["roo"] },
    { word: "PENGUIN", category: "Animals" },
    { word: "GIRAFFE", category: "Animals" },
    { word: "BUTTERFLY", category: "Animals" },
    { word: "CHAMELEON", category: "Animals" },
    { word: "JELLYFISH", category: "Animals" },
    { word: "HUMMINGBIRD", category: "Animals" },
    // ── Food ──
    { word: "BREAD", category: "Food", alternatives: ["loaf", "baguette"] },
    { word: "BROCCOLI", category: "Food", alternatives: ["broc"] },
    { word: "PINEAPPLE", category: "Food" },
    { word: "CHOCOLATE", category: "Food" },
    { word: "WATERMELON", category: "Food" },
    { word: "SPAGHETTI", category: "Food", alternatives: ["pasta", "noodles"] },
    { word: "AVOCADO", category: "Food" },
    { word: "PANCAKE", category: "Food", alternatives: ["flapjack"] },
    { word: "SUGAR", category: "Food" },
    { word: "CINNAMON", category: "Food", alternatives: ["spice"] },
    { word: "STRAWBERRY", category: "Food" },
    { word: "SANDWICH", category: "Food" },
    { word: "LASAGNA", category: "Food" },
    { word: "WAFFLE", category: "Food" },
    // ── Places ──
    { word: "SCHOOL", category: "Places", alternatives: ["classroom"] },
    { word: "HOSPITAL", category: "Places", alternatives: ["clinic"] },
    { word: "AIRPORT", category: "Places" },
    { word: "MUSEUM", category: "Places" },
    { word: "LIBRARY", category: "Places" },
    { word: "CATHEDRAL", category: "Places", alternatives: ["church"] },
    { word: "FACTORY", category: "Places", alternatives: ["plant"] },
    { word: "PHARMACY", category: "Places", alternatives: ["drugstore"] },
    { word: "GREENHOUSE", category: "Places" },
    { word: "CARNIVAL", category: "Places", alternatives: ["fair", "circus"] },
    { word: "VILLAGE", category: "Places", alternatives: ["town"] },
    { word: "OBSERVATORY", category: "Places" },
    // ── Vehicles ──
    { word: "AIRPLANE", category: "Vehicles", alternatives: ["plane", "jet"] },
    { word: "BICYCLE", category: "Vehicles", alternatives: ["bike"] },
    { word: "SUBWAY", category: "Vehicles", alternatives: ["metro"] },
    { word: "HELICOPTER", category: "Vehicles", alternatives: ["chopper"] },
    { word: "TRACTOR", category: "Vehicles" },
    { word: "AMBULANCE", category: "Vehicles" },
    { word: "SUBMARINE", category: "Vehicles", alternatives: ["sub"] },
    { word: "TRACTOR", category: "Vehicles", alternatives: ["plow"] },
    { word: "SAILBOAT", category: "Vehicles", alternatives: ["yacht", "boat"] },
    // ── Professions ──
    { word: "DENTIST", category: "Professions" },
    { word: "ASTRONAUT", category: "Professions" },
    { word: "CHEF", category: "Professions", alternatives: ["cook"] },
    { word: "DETECTIVE", category: "Professions", alternatives: ["investigator"] },
    { word: "PILOT", category: "Professions", alternatives: ["aviator"] },
    { word: "CARPENTER", category: "Professions", alternatives: ["woodworker"] },
    { word: "PLUMBER", category: "Professions" },
    { word: "SCIENTIST", category: "Professions" },
    { word: "FIREFIGHTER", category: "Professions", alternatives: ["fireman"] },
    { word: "JOURNALIST", category: "Professions", alternatives: ["reporter"] },
    { word: "ARCHITECT", category: "Professions" },
    { word: "LIFEGUARD", category: "Professions" },
    // ── Daily Life ──
    { word: "SHOWER", category: "Daily Life", alternatives: ["bathe"] },
    { word: "ALARM", category: "Daily Life", alternatives: ["clock"] },
    { word: "BREAKFAST", category: "Daily Life" },
    { word: "PILLOW", category: "Daily Life", alternatives: ["cushion"] },
    { word: "TOOTHBRUSH", category: "Daily Life" },
    { word: "CALENDAR", category: "Daily Life", alternatives: ["schedule"] },
    { word: "LAUNDRY", category: "Daily Life" },
    { word: "MICROWAVE", category: "Daily Life" },
    { word: "THERMOSTAT", category: "Daily Life" },
    // ── Entertainment ──
    { word: "MOVIE", category: "Entertainment", alternatives: ["film"] },
    { word: "GUITAR", category: "Entertainment" },
    { word: "PUZZLE", category: "Entertainment" },
    { word: "MAGIC", category: "Entertainment", alternatives: ["sorcery"] },
    { word: "THEATER", category: "Entertainment", alternatives: ["stage"] },
    { word: "KARAOKE", category: "Entertainment" },
    { word: "CIRCUS", category: "Entertainment" },
    { word: "MUSIC", category: "Entertainment", alternatives: ["song"] },
    { word: "COMEDY", category: "Entertainment" },
    { word: "DRAGON", category: "Entertainment" },
    // ── Nature ──
    { word: "MOUNTAIN", category: "Nature" },
    { word: "VOLCANO", category: "Nature" },
    { word: "LIGHTNING", category: "Nature", alternatives: ["thunder"] },
    { word: "RAINBOW", category: "Nature" },
    { word: "DESERT", category: "Nature" },
    { word: "WATERFALL", category: "Nature" },
    { word: "TORNADO", category: "Nature", alternatives: ["twister"] },
    { word: "EARTHQUAKE", category: "Nature" },
    { word: "BLIZZARD", category: "Nature" },
    { word: "FOREST", category: "Nature", alternatives: ["woods"] },
    { word: "GLACIER", category: "Nature" },
    { word: "MEADOW", category: "Nature" },
    // ── Abstract ──
    { word: "FREEDOM", category: "Abstract", alternatives: ["liberty"] },
    { word: "COURAGE", category: "Abstract", alternatives: ["bravery"] },
    { word: "JEALOUSY", category: "Abstract", alternatives: ["envy"] },
    { word: "DESTINY", category: "Abstract", alternatives: ["fate"] },
    { word: "MIRACLE", category: "Abstract" },
    { word: "NOSTALGIA", category: "Abstract" },
    { word: "HARMONY", category: "Abstract" },
    { word: "PATIENCE", category: "Abstract" },
    { word: "AMBITION", category: "Abstract" },
];

function pickPasswords(count: number): PasswordItem[] {
    const shuffled = [...PASSWORD_LIST].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, Math.min(count, shuffled.length));
}

export class PasswordGame extends BaseGame {
    id = 'PASSWORD' as const;
    name = 'Password Game';
    description = 'Give one-word clues to help your partner guess the secret password. Correct on first try earns $400, then $300, $200, $100. Opponents can steal on a miss!';

    protected initGameData(gameState: GameState): void {
        const playerIds = this.getNonHostPlayerIds(gameState);

        const teamRed: string[] = [];
        const teamBlue: string[] = [];
        playerIds.forEach((pid, idx) => {
            if (idx % 2 === 0) teamRed.push(pid);
            else teamBlue.push(pid);
        });
        if (teamBlue.length === 0 && teamRed.length > 0) {
            teamBlue.push(teamRed[0]);
        }

        this.maxRounds = 6;
        const passwords = pickPasswords(this.maxRounds);

        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            passwords,
            currentRound: 0,
            teamRed,
            teamBlue,
            scores: { RED: 0, BLUE: 0 },

            activeTeam: 'RED',
            turnType: 'CLUE',
            clueGiverId: teamRed[0] || '',
            guesserId: teamRed.length > 1 ? teamRed[1] : teamRed[0],
            pointsAtStake: 400,
            clueHistory: [],
            currentClue: '',
            failedAttempts: 0,
            timer: 0,
            timerMax: 0,
        };
    }

    private setupTurn(gameState: GameState) {
        const gd = gameState.gameData;
        const roundIdx = gd.currentRound;

        if (!gd.teamRed.length || !gd.teamBlue.length) {
            this.onEnd(gameState, () => {}, () => {});
            return;
        }

        const redGiver = gd.teamRed[roundIdx % gd.teamRed.length];
        const redGuesser = gd.teamRed[(roundIdx + 1) % gd.teamRed.length];
        const blueGiver = gd.teamBlue[roundIdx % gd.teamBlue.length];
        const blueGuesser = gd.teamBlue[(roundIdx + 1) % gd.teamBlue.length];

        if (gd.activeTeam === 'RED') {
            gd.clueGiverId = redGiver;
            gd.guesserId = redGuesser;
        } else {
            gd.clueGiverId = blueGiver;
            gd.guesserId = blueGuesser;
        }

        gd.turnType = 'CLUE';
        gd.currentClue = '';
        this.transitionTo(gameState, 'PLAYING', 15);
    }

    private normalize(word: string): string {
        return word.replace(/[^a-zA-Z0-9\s]/g, '').trim().toLowerCase();
    }

    private isMatch(guess: string, passwordItem: PasswordItem): boolean {
        const ng = this.normalize(guess);
        const nw = this.normalize(passwordItem.word);
        if (ng === nw) return true;
        if (passwordItem.alternatives?.some(alt => this.normalize(alt) === ng)) return true;
        return false;
    }

    protected handlePlayerInput(
        gameState: GameState,
        playerId: string,
        data: any,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;

        if (gd.turnType === 'CLUE') {
            if (playerId !== gd.clueGiverId) return;
            const raw = String(data.clue || '').trim();
            const clue = raw.split(/\s+/)[0];
            if (!clue) return;

            const passwordItem = gd.passwords[gd.currentRound];
            if (passwordItem && this.isMatch(clue, passwordItem)) {
                roast("Don't just say the password!", gd.clueGiverId);
                return;
            }

            gd.currentClue = clue;
            gd.turnType = 'GUESS';
            this.transitionTo(gameState, 'PLAYING', 15);
            return;
        }

        if (gd.turnType === 'GUESS') {
            if (playerId !== gd.guesserId) return;
            const guess = String(data.guess || '').trim();
            if (!guess) return;

            const passwordItem = gd.passwords[gd.currentRound];
            const isCorrect = passwordItem && this.isMatch(guess, passwordItem);

            gd.clueHistory.push({
                team: gd.activeTeam,
                clue: gd.currentClue,
                guess,
                isCorrect,
            });

            if (isCorrect) {
                const pts = gd.pointsAtStake;
                gd.scores[gd.activeTeam] += pts;
                this.awardPoints(gameState, gd.clueGiverId, pts);
                if (gd.guesserId !== gd.clueGiverId) {
                    this.awardPoints(gameState, gd.guesserId, pts);
                }
                this.advanceWord(gameState, broadcast, roast);
            } else {
                gd.failedAttempts = (gd.failedAttempts || 0) + 1;
                // 4-3-2-1 scoring: first miss drops to 300, second to 200, third to 100, fourth = steal
                if (gd.failedAttempts >= 5 || (gd.failedAttempts >= 4 && gd.stealUsed)) {
                    // Move to next word
                    this.advanceWord(gameState, broadcast, roast);
                } else if (gd.failedAttempts >= 4) {
                    // Steal opportunity — other team can answer for remaining points
                    gd.stealUsed = true;
                    gd.activeTeam = gd.activeTeam === 'RED' ? 'BLUE' : 'RED';
                    this.setupTurn(gameState);
                    broadcast();
                } else {
                    // Drop point value and give same giver one more clue
                    gd.pointsAtStake = Math.max(gd.pointsAtStake - 100, 100);
                    gd.turnType = 'CLUE';
                    this.transitionTo(gameState, 'PLAYING', 15);
                }
            }
        }
    }

    private advanceWord(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ) {
        const gd = gameState.gameData;
        gd.currentRound += 1;

        if (gd.currentRound >= this.maxRounds || gd.currentRound >= gd.passwords.length) {
            this.onEnd(gameState, broadcast, roast);
        } else {
            gd.activeTeam = gd.currentRound % 2 === 0 ? 'RED' : 'BLUE';
            gd.pointsAtStake = 400;
            gd.clueHistory = [];
            gd.currentClue = '';
            gd.failedAttempts = 0;
            gd.stealUsed = false;
            this.setupTurn(gameState);
        }
    }

    protected onTimerEnd(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;

        if (this.phase === 'INTRO') {
            if (gd.teamRed.length === 0 && gd.teamBlue.length === 0) {
                this.onEnd(gameState, broadcast, roast);
                broadcast();
                return;
            }
            this.setupTurn(gameState);
            broadcast();
            return;
        }

        if (gd.turnType === 'CLUE') {
            // Clue-giver timed out — drop points and pass to other team
            gd.failedAttempts = (gd.failedAttempts || 0) + 2;
            if (gd.failedAttempts >= 6 || (gd.failedAttempts >= 4 && gd.stealUsed)) {
                this.advanceWord(gameState, broadcast, roast);
            } else if (gd.failedAttempts >= 4) {
                gd.stealUsed = true;
                gd.activeTeam = gd.activeTeam === 'RED' ? 'BLUE' : 'RED';
                this.setupTurn(gameState);
            } else {
                gd.pointsAtStake = Math.max(gd.pointsAtStake - 100, 100);
                this.setupTurn(gameState);
            }
        } else if (gd.turnType === 'GUESS') {
            gd.clueHistory.push({
                team: gd.activeTeam,
                clue: gd.currentClue,
                guess: "[TIMEOUT]",
                isCorrect: false,
            });
            gd.failedAttempts = (gd.failedAttempts || 0) + 1;
            if (gd.failedAttempts >= 5 || (gd.failedAttempts >= 4 && gd.stealUsed)) {
                this.advanceWord(gameState, broadcast, roast);
            } else if (gd.failedAttempts >= 4) {
                gd.stealUsed = true;
                gd.activeTeam = gd.activeTeam === 'RED' ? 'BLUE' : 'RED';
                this.setupTurn(gameState);
            } else {
                gd.pointsAtStake = Math.max(gd.pointsAtStake - 100, 100);
                gd.turnType = 'CLUE';
                this.transitionTo(gameState, 'PLAYING', 15);
            }
        }
        broadcast();
    }
}