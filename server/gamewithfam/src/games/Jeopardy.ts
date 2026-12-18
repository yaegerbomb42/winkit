import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

export interface JeopardyClue {
    category: string;
    value: number;
    clue: string;
    answer: string;
    alternatives: string[];
    isDailyDouble?: boolean;
}

const JEOPARDY_DECKS: JeopardyClue[] = [
    // ── World Geography ──
    { category: "World Geography", value: 100, clue: "This capital of France is known as the City of Light.", answer: "Paris", alternatives: ["paris"] },
    { category: "World Geography", value: 200, clue: "This is the longest river in the world, flowing through northeast Africa.", answer: "Nile", alternatives: ["nile", "the nile"] },
    { category: "World Geography", value: 300, clue: "This island nation is located southeast of Africa and is known for its unique wildlife like lemurs.", answer: "Madagascar", alternatives: ["madagascar"] },
    { category: "World Geography", value: 400, clue: "This mountain is the tallest in the world above sea level.", answer: "Everest", alternatives: ["mount everest", "everest"] },
    { category: "World Geography", value: 500, clue: "This country has the most natural lakes in the world — over 60,000 of them.", answer: "Canada", alternatives: ["canada"] },
    { category: "World Geography", value: 600, clue: "This is the only country that is also a continent, spanning the entire landmass.", answer: "Australia", alternatives: ["australia"] },
    { category: "World Geography", value: 700, clue: "This desert is the largest hot desert in the world, covering most of northern Africa.", answer: "Sahara", alternatives: ["sahara", "sahara desert"] },
    { category: "World Geography", value: 800, clue: "This is the smallest country in the world by both area and population.", answer: "Vatican City", alternatives: ["vatican city", "the vatican", "holy see"] },
    // ── Science & Tech ──
    { category: "Science & Tech", value: 100, clue: "This red planet is the fourth from the sun and home to Olympus Mons.", answer: "Mars", alternatives: ["mars"] },
    { category: "Science & Tech", value: 200, clue: "This gas makes up about 78% of Earth's atmosphere.", answer: "Nitrogen", alternatives: ["nitrogen", "n2"] },
    { category: "Science & Tech", value: 300, clue: "This particle has a negative charge and orbits the atomic nucleus.", answer: "Electron", alternatives: ["electron", "electrons"] },
    { category: "Science & Tech", value: 400, clue: "This element, with atomic number 79, has been prized for its lustrous beauty for millennia.", answer: "Gold", alternatives: ["gold", "au"] },
    { category: "Science & Tech", value: 500, clue: "This force, described by Einstein's general relativity, warps space-time around massive objects.", answer: "Gravity", alternatives: ["gravity", "gravitational force"] },
    { category: "Science & Tech", value: 600, clue: "This is the largest organ in the human body, accounting for about 16% of body weight.", answer: "Skin", alternatives: ["skin", "epidermis"] },
    { category: "Science & Tech", value: 700, clue: "This subatomic particle was discovered by James Chadwick in 1932 and has no electric charge.", answer: "Neutron", alternatives: ["neutron"] },
    { category: "Science & Tech", value: 800, clue: "This is the hardest natural substance known to man, scoring a 10 on the Mohs scale.", answer: "Diamond", alternatives: ["diamond"] },
    // ── Pop Culture ──
    { category: "Pop Culture", value: 100, clue: "This pop icon released the album 'Thriller' in 1982.", answer: "Michael Jackson", alternatives: ["michael jackson", "jackson"] },
    { category: "Pop Culture", value: 200, clue: "This wizard school is the main setting of the Harry Potter books.", answer: "Hogwarts", alternatives: ["hogwarts", "hogwarts school"] },
    { category: "Pop Culture", value: 300, clue: "This movie won the Best Picture Oscar in 2020, becoming the first non-English language film to do so.", answer: "Parasite", alternatives: ["parasite"] },
    { category: "Pop Culture", value: 400, clue: "This video game plumber has been rescuing princesses since 1985.", answer: "Mario", alternatives: ["mario", "super mario"] },
    { category: "Pop Culture", value: 500, clue: "This singer, known as the 'Queen of Pop', has had number-one hits across five decades.", answer: "Madonna", alternatives: ["madonna"] },
    { category: "Pop Culture", value: 600, clue: "This sci-fi series features the TARDIS, a time-traveling police box that's bigger on the inside.", answer: "Doctor Who", alternatives: ["doctor who"] },
    { category: "Pop Culture", value: 700, clue: "This 1977 film by George Lucas introduced the world to the Force, lightsabers, and Darth Vader.", answer: "Star Wars", alternatives: ["star wars", "a new hope", "star wars episode iv"] },
    { category: "Pop Culture", value: 800, clue: "This author wrote the 'Song of Ice and Fire' series that inspired Game of Thrones.", answer: "George R.R. Martin", alternatives: ["george r.r. martin", "grrm", "george martin"] },
    // ── US History ──
    { category: "US History", value: 100, clue: "This document, signed in 1776, declared the American colonies independent from Britain.", answer: "Declaration of Independence", alternatives: ["declaration of independence", "the declaration"] },
    { category: "US History", value: 200, clue: "This was the first permanent English settlement in America, founded in 1607.", answer: "Jamestown", alternatives: ["jamestown"] },
    { category: "US History", value: 300, clue: "This president issued the Emancipation Proclamation in 1863.", answer: "Abraham Lincoln", alternatives: ["abraham lincoln", "lincoln"] },
    { category: "US History", value: 400, clue: "This constitutional amendment, ratified in 1920, granted women the right to vote.", answer: "19th Amendment", alternatives: ["19th amendment", "nineteenth amendment"] },
    { category: "US History", value: 500, clue: "This 1803 acquisition from France doubled the size of the United States.", answer: "Louisiana Purchase", alternatives: ["louisiana purchase"] },
    { category: "US History", value: 600, clue: "This battle, fought in 1775, was the first major engagement of the American Revolutionary War.", answer: "Bunker Hill", alternatives: ["bunker hill", "battle of bunker hill"] },
    { category: "US History", value: 700, clue: "This president served four terms and led the US through both the Great Depression and most of World War II.", answer: "Franklin D. Roosevelt", alternatives: ["franklin d. roosevelt", "fdr", "roosevelt"] },
    { category: "US History", value: 800, clue: "This landmark Supreme Court case in 1954 ruled that racial segregation in public schools was unconstitutional.", answer: "Brown v. Board of Education", alternatives: ["brown v. board of education", "brown vs board", "brown v board"] },
    // ── Nature & Animals ──
    { category: "Nature & Animals", value: 100, clue: "This animal is known as the 'King of the Jungle' and lives in prides.", answer: "Lion", alternatives: ["lion"] },
    { category: "Nature & Animals", value: 200, clue: "This is the largest living species of lizard, found in Indonesia.", answer: "Komodo Dragon", alternatives: ["komodo dragon", "komodo"] },
    { category: "Nature & Animals", value: 300, clue: "This ocean is the largest and deepest on Earth.", answer: "Pacific", alternatives: ["pacific", "pacific ocean"] },
    { category: "Nature & Animals", value: 400, clue: "This type of tree, known for its massive size, can live for thousands of years in California.", answer: "Sequoia", alternatives: ["sequoia", "giant sequoia", "redwood"] },
    { category: "Nature & Animals", value: 500, clue: "This is the only mammal capable of true sustained flight.", answer: "Bat", alternatives: ["bat", "bats"] },
    { category: "Nature & Animals", value: 600, clue: "This bird is known for its ability to mimic human speech and is native to Africa and South Asia.", answer: "Parrot", alternatives: ["parrot", "parakeet"] },
    { category: "Nature & Animals", value: 700, clue: "This gas, released by plants during photosynthesis, is essential for most animal life on Earth.", answer: "Oxygen", alternatives: ["oxygen", "o2"] },
    { category: "Nature & Animals", value: 800, clue: "This is the largest species of shark, reaching lengths of over 40 feet.", answer: "Whale Shark", alternatives: ["whale shark"] },
    // ── Sports & Games ──
    { category: "Sports & Games", value: 100, clue: "This sport is played on a diamond-shaped field with bases, and the batter hits a ball with a bat.", answer: "Baseball", alternatives: ["baseball"] },
    { category: "Sports & Games", value: 200, clue: "This board game features properties, houses, hotels, and a 'Go' square that pays $200.", answer: "Monopoly", alternatives: ["monopoly"] },
    { category: "Sports & Games", value: 300, clue: "This country has won the most FIFA World Cup titles, with 5 championships.", answer: "Brazil", alternatives: ["brazil"] },
    { category: "Sports & Games", value: 400, clue: "In chess, this piece moves in an 'L' shape, two squares in one direction and one perpendicular.", answer: "Knight", alternatives: ["knight", "horse"] },
    { category: "Sports & Games", value: 500, clue: "This Olympic sport involves performing routines on a 10-meter platform or a 3-meter springboard.", answer: "Diving", alternatives: ["diving"] },
    { category: "Sports & Games", value: 600, clue: "This martial art, which originated in Japan, translates to 'gentle way' and focuses on throws and grappling.", answer: "Judo", alternatives: ["judo"] },
    { category: "Sports & Games", value: 700, clue: "This annual cycling race covers approximately 2,200 miles across France and ends on the Champs-Élysées.", answer: "Tour de France", alternatives: ["tour de france"] },
    { category: "Sports & Games", value: 800, clue: "In this card game, the goal is to get rid of all your cards, and a player who has one card left must say 'UNO'.", answer: "Uno", alternatives: ["uno"] },
    // ── Food & Drink ──
    { category: "Food & Drink", value: 100, clue: "This Italian dish consists of a thin dough base topped with tomato sauce, cheese, and various toppings.", answer: "Pizza", alternatives: ["pizza"] },
    { category: "Food & Drink", value: 200, clue: "This fruit is technically a berry and is native to Madagascar, but is now grown in many tropical regions.", answer: "Vanilla", alternatives: ["vanilla", "vanilla bean"] },
    { category: "Food & Drink", value: 300, clue: "This Japanese dish consists of vinegared rice topped with various ingredients like raw fish and vegetables.", answer: "Sushi", alternatives: ["sushi"] },
    { category: "Food & Drink", value: 400, clue: "This fermented beverage is made from grapes and is often associated with celebrations and toasts.", answer: "Champagne", alternatives: ["champagne", "sparkling wine"] },
    { category: "Food & Drink", value: 500, clue: "This spice, derived from the stigma of a flower, is the most expensive spice in the world by weight.", answer: "Saffron", alternatives: ["saffron"] },
    { category: "Food & Drink", value: 600, clue: "This French pastry is made of choux dough filled with cream and topped with chocolate glaze.", answer: "Éclair", alternatives: ["eclair", "éclair"] },
    { category: "Food & Drink", value: 700, clue: "This sharp Italian cheese is typically grated over pasta dishes and has a granular texture.", answer: "Parmesan", alternatives: ["parmesan", "parmigiano reggiano"] },
    { category: "Food & Drink", value: 800, clue: "This fermented Korean side dish is made from cabbage and chili peppers and is a staple in Korean cuisine.", answer: "Kimchi", alternatives: ["kimchi", "kimchee"] },
];

// Final Jeopardy clues — one per game, shown at the end
const FINAL_JEOPARDY_CLUES: JeopardyClue[] = [
    { category: "Final Jeopardy", value: 0, clue: "This US president appears on the $5 bill.", answer: "Abraham Lincoln", alternatives: ["abraham lincoln", "lincoln"] },
    { category: "Final Jeopardy", value: 0, clue: "This is the most abundant element in the universe.", answer: "Hydrogen", alternatives: ["hydrogen"] },
    { category: "Final Jeopardy", value: 0, clue: "This famous ship sank on its maiden voyage in 1912.", answer: "Titanic", alternatives: ["titanic", "rms titanic"] },
    { category: "Final Jeopardy", value: 0, clue: "This country invented paper, gunpowder, and the compass.", answer: "China", alternatives: ["china"] },
    { category: "Final Jeopardy", value: 0, clue: "This artist painted the ceiling of the Sistine Chapel.", answer: "Michelangelo", alternatives: ["michelangelo"] },
    { category: "Final Jeopardy", value: 0, clue: "This language has the most native speakers in the world.", answer: "Mandarin", alternatives: ["mandarin", "mandarin chinese", "chinese"] },
    { category: "Final Jeopardy", value: 0, clue: "This planet is known as the 'Red Planet'.", answer: "Mars", alternatives: ["mars"] },
    { category: "Final Jeopardy", value: 0, clue: "This is the largest continent by area.", answer: "Asia", alternatives: ["asia"] },
];

function buildBoard(maxClues: number = 30): JeopardyClue[] {
    const byCategory: Record<string, JeopardyClue[]> = {};
    JEOPARDY_DECKS.forEach(c => {
        if (!byCategory[c.category]) byCategory[c.category] = [];
        byCategory[c.category].push(c);
    });

    const categories = Object.keys(byCategory);
    const shuffledCats = [...categories].sort(() => Math.random() - 0.5);
    const selectedCats = shuffledCats.slice(0, Math.min(6, shuffledCats.length));
    
    const board: JeopardyClue[] = [];
    selectedCats.forEach(cat => {
        board.push(...byCategory[cat]);
    });

    // Randomly assign one Daily Double to a non-$100 clue
    const nonFirstRows = board.filter(c => c.value > 100 && !c.isDailyDouble);
    if (nonFirstRows.length > 0) {
        const ddIdx = Math.floor(Math.random() * nonFirstRows.length);
        const ddTarget = nonFirstRows[ddIdx];
        const realIdx = board.findIndex(c => c === ddTarget);
        if (realIdx !== -1) {
            board[realIdx] = { ...board[realIdx], isDailyDouble: true };
        }
    }

    return board.slice(0, maxClues);
}

export class JeopardyGame extends BaseGame {
    id = 'JEOPARDY' as const;
    name = 'Jeopardy';
    description = 'Pick clues from the board, buzz in, and type the correct answer. Watch for Daily Doubles — and don\'t forget Final Jeopardy!';

    protected initGameData(gameState: GameState): void {
        const board = buildBoard(30);
        const playerIds = this.getNonHostPlayerIds(gameState);
        const selectorId = playerIds[0] || '';

        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            board,
            solvedClues: [],
            currentClue: null,
            subPhase: 'GRID',
            selectorId,
            buzzInPlayerId: null,
            lockedOutPlayers: [],
            submissions: {},
            hasDoneFinalJeopardy: false,
            finalJeopardyClue: null,
            finalJeopardyAnswers: {}, // pid -> answer text
            finalJeopardyWagers: {},  // pid -> wager amount
            timer: 0,
            timerMax: 0,
        };
    }

    async onPlayerLeave(gameState: GameState, playerId: string, broadcast: () => void): Promise<void> {
        const gd = gameState.gameData;
        if (gd.subPhase === 'GRID' && gd.selectorId === playerId) {
            const remaining = this.getNonHostPlayerIds(gameState).filter((id) => id !== playerId);
            if (remaining.length > 0) gd.selectorId = remaining[0];
        }
        await super.onPlayerLeave(gameState, playerId, broadcast);
    }

    protected handlePlayerInput(
        gameState: GameState,
        playerId: string,
        data: any,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;
        const subPhase = gd.subPhase;

        // ── Final Jeopardy phase ──
        if (subPhase === 'FINAL_WAGER') {
            const wager = parseInt(data.wager, 10);
            if (isNaN(wager) || wager < 0) return;
            const playerScore = gameState.players[playerId]?.score || 0;
            const maxWager = Math.max(playerScore, 1000); // can wager up to current score or $1000
            if (wager > maxWager) return;
            gd.finalJeopardyWagers[playerId] = wager;
            const nonHostCount = this.getNonHostPlayerIds(gameState).length;
            if (Object.keys(gd.finalJeopardyWagers).length >= nonHostCount) {
                gd.subPhase = 'FINAL_ANSWER';
                this.transitionTo(gameState, 'PLAYING', 30);
            }
            return;
        }

        if (subPhase === 'FINAL_ANSWER') {
            const answer = String(data.answer || '').trim();
            if (!answer) return;
            if (gd.finalJeopardyAnswers[playerId]) return; // already submitted
            gd.finalJeopardyAnswers[playerId] = answer;
            const nonHostCount = this.getNonHostPlayerIds(gameState).length;
            if (Object.keys(gd.finalJeopardyAnswers).length >= nonHostCount) {
                gd.subPhase = 'FINAL_REVEAL';
                this.transitionTo(gameState, 'PLAYING', 10);
            }
            return;
        }

        // ── Standard game phases ──
        if (subPhase === 'GRID') {
            if (playerId !== gd.selectorId) return;
            const clueIdx = data.clueIndex;
            if (clueIdx === undefined || gd.solvedClues.includes(clueIdx)) return;
            const clue = gd.board[clueIdx];
            if (!clue) return;

            gd.currentClue = { ...clue, index: clueIdx };
            gd.subPhase = 'BUZZ_IN';
            gd.lockedOutPlayers = [];
            gd.buzzInPlayerId = null;

            if (clue.isDailyDouble) {
                gd.subPhase = 'DAILY_DOUBLE_WAGER';
                this.transitionTo(gameState, 'PLAYING', 15);
            } else {
                this.transitionTo(gameState, 'PLAYING', 15);
            }
            return;
        }

        if (subPhase === 'DAILY_DOUBLE_WAGER') {
            if (playerId !== gd.selectorId) return;
            const wager = parseInt(data.wager, 10);
            const playerScore = gameState.players[playerId]?.score || 0;
            const maxWager = Math.max(playerScore, 500);
            const val = isNaN(wager) ? 500 : Math.min(Math.max(wager, 100), maxWager);
            const clue = gd.currentClue;
            if (clue) clue.value = val;
            gd.subPhase = 'ANSWER';
            gd.buzzInPlayerId = playerId;
            this.transitionTo(gameState, 'PLAYING', 15);
            return;
        }

        if (subPhase === 'BUZZ_IN') {
            if (data.buzz) {
                if (gd.lockedOutPlayers.includes(playerId)) return;
                gd.buzzInPlayerId = playerId;
                gd.subPhase = 'ANSWER';
                this.transitionTo(gameState, 'PLAYING', 15);
            }
            return;
        }

        if (subPhase === 'ANSWER') {
            if (playerId !== gd.buzzInPlayerId) return;
            const answer = String(data.answer || '').trim().toLowerCase();
            const clue = gd.currentClue;

            const isCorrect = clue.answer.toLowerCase() === answer ||
                clue.alternatives.some((alt: string) => alt.toLowerCase() === answer) ||
                answer.includes(clue.answer.toLowerCase());

            if (isCorrect) {
                this.awardPoints(gameState, playerId, clue.value);
                gd.solvedClues.push(clue.index);
                gd.selectorId = playerId;
                gd.subPhase = 'REVEAL';
                gd.currentClue.isCorrect = true;
                gd.currentClue.revealMessage = `Correct! ${gameState.players[playerId]?.name || 'Player'} gets $${clue.value}.`;
                this.transitionTo(gameState, 'PLAYING', 4);
            } else {
                this.awardPoints(gameState, playerId, -clue.value);
                gd.lockedOutPlayers.push(playerId);
                gd.buzzInPlayerId = null;

                const nonHostPlayers = this.getNonHostPlayerIds(gameState);
                const remaining = nonHostPlayers.filter((id: string) => !gd.lockedOutPlayers.includes(id));

                if (remaining.length > 0) {
                    gd.subPhase = 'BUZZ_IN';
                    this.transitionTo(gameState, 'PLAYING', 10);
                } else {
                    gd.solvedClues.push(clue.index);
                    gd.subPhase = 'REVEAL';
                    gd.currentClue.isCorrect = false;
                    gd.currentClue.revealMessage = `No one got it! The correct answer was: ${clue.answer}.`;
                    this.transitionTo(gameState, 'PLAYING', 4);
                }
            }
            return;
        }
    }

    protected onTimerEnd(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;
        const subPhase = gd.subPhase;

        if (this.phase === 'INTRO') {
            this.transitionTo(gameState, 'PLAYING', 60);
            gd.subPhase = 'GRID';
            broadcast();
            return;
        }

        // Final Jeopardy phases
        if (subPhase === 'FINAL_WAGER') {
            // Auto-wager for anyone who didn't submit
            const nonHostPlayers = this.getNonHostPlayerIds(gameState);
            nonHostPlayers.forEach((pid: string) => {
                if (!gd.finalJeopardyWagers[pid]) {
                    const score = gameState.players[pid]?.score || 0;
                    gd.finalJeopardyWagers[pid] = Math.min(500, Math.max(0, score));
                }
            });
            gd.subPhase = 'FINAL_ANSWER';
            this.transitionTo(gameState, 'PLAYING', 30);
            broadcast();
            return;
        }

        if (subPhase === 'FINAL_ANSWER') {
            // Auto-grade for anyone who didn't answer
            const fjClue = gd.finalJeopardyClue;
            if (fjClue) {
                const nonHostPlayers = this.getNonHostPlayerIds(gameState);
                nonHostPlayers.forEach((pid: string) => {
                    const ans = (gd.finalJeopardyAnswers[pid] || '').trim();
                    const isCorrect = ans.length > 0 && (fjClue.answer.toLowerCase() === ans.toLowerCase() ||
                        fjClue.alternatives.some((a: string) => a.toLowerCase() === ans.toLowerCase()));
                    const wager = gd.finalJeopardyWagers[pid] || 0;
                    this.awardPoints(gameState, pid, isCorrect ? wager : -wager);
                });
            }
            gd.subPhase = 'FINAL_REVEAL';
            this.transitionTo(gameState, 'PLAYING', 10);
            broadcast();
            return;
        }

        if (subPhase === 'FINAL_REVEAL') {
            this.onEnd(gameState, broadcast, roast);
            broadcast();
            return;
        }

        // Standard phases
        if (subPhase === 'GRID') {
            const firstUnsolved = gd.board.findIndex((_: any, i: number) => !gd.solvedClues.includes(i));
            if (firstUnsolved !== -1) {
                const clue = gd.board[firstUnsolved];
                gd.currentClue = { ...clue, index: firstUnsolved };
                gd.subPhase = 'BUZZ_IN';
                gd.lockedOutPlayers = [];
                gd.buzzInPlayerId = null;
                this.transitionTo(gameState, 'PLAYING', 15);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
            broadcast();
            return;
        }

        if (subPhase === 'DAILY_DOUBLE_WAGER') {
            // Selector didn't wager — default $500
            const clue = gd.currentClue;
            if (clue) clue.value = 500;
            gd.subPhase = 'ANSWER';
            gd.buzzInPlayerId = gd.selectorId;
            this.transitionTo(gameState, 'PLAYING', 15);
            broadcast();
            return;
        }

        if (subPhase === 'BUZZ_IN') {
            const clue = gd.currentClue;
            if (clue) {
                gd.solvedClues.push(clue.index);
                gd.subPhase = 'REVEAL';
                gd.currentClue.revealMessage = `Time's up! The correct answer was: ${clue.answer}.`;
                this.transitionTo(gameState, 'PLAYING', 4);
            }
            broadcast();
            return;
        }

        if (subPhase === 'ANSWER') {
            const clue = gd.currentClue;
            const pid = gd.buzzInPlayerId;
            if (pid && clue) {
                this.awardPoints(gameState, pid, -clue.value);
                gd.lockedOutPlayers.push(pid);
            }
            gd.buzzInPlayerId = null;

            const nonHostPlayers = this.getNonHostPlayerIds(gameState);
            const remaining = nonHostPlayers.filter((id: string) => !gd.lockedOutPlayers.includes(id));

            if (remaining.length > 0 && clue) {
                gd.subPhase = 'BUZZ_IN';
                this.transitionTo(gameState, 'PLAYING', 10);
            } else if (clue) {
                gd.solvedClues.push(clue.index);
                gd.subPhase = 'REVEAL';
                gd.currentClue.revealMessage = `Time's up! The correct answer was: ${clue.answer}.`;
                this.transitionTo(gameState, 'PLAYING', 4);
            }
            broadcast();
            return;
        }

        if (subPhase === 'REVEAL') {
            if (!gd.hasDoneFinalJeopardy && (gd.solvedClues.length >= gd.board.length || gd.solvedClues.length >= Math.floor(gd.board.length * 0.85))) {
                // Trigger Final Jeopardy when 85%+ clues solved
                const pick = FINAL_JEOPARDY_CLUES[Math.floor(Math.random() * FINAL_JEOPARDY_CLUES.length)];
                gd.finalJeopardyClue = pick;
                gd.hasDoneFinalJeopardy = true;
                gd.subPhase = 'FINAL_WAGER';
                gd.finalJeopardyWagers = {};
                gd.finalJeopardyAnswers = {};
                this.transitionTo(gameState, 'PLAYING', 20);
            } else {
                gd.subPhase = 'GRID';
                gd.currentClue = null;
                this.transitionTo(gameState, 'PLAYING', 60);
            }
            broadcast();
            return;
        }
    }
}