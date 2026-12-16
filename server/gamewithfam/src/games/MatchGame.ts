import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

export interface MatchPrompt {
    question: string;
    suggestedAnswers: string[];
}

const MATCH_PROMPTS: MatchPrompt[] = [
    // ── Classic dumb jokes ──
    { question: "Dumb Dora is so dumb, she thought a microchip was a [BLANK].", suggestedAnswers: ["cookie", "potato chip", "chocolate chip", "snack"] },
    { question: "When the magician pulled a rabbit out of his hat, the rabbit was wearing a [BLANK]!", suggestedAnswers: ["hat", "tuxedo", "cape", "bowtie", "sunglasses"] },
    { question: "Did you hear about the new gourmet restaurant? Instead of breadcrumbs, they coat their chicken in [BLANK].", suggestedAnswers: ["gold", "glitter", "cornflakes", "chips", "cereal"] },
    { question: "The fitness trainer was so lazy, he had his clients lift [BLANK] instead of weights.", suggestedAnswers: ["donuts", "pillows", "feathers", "books", "pizza"] },
    { question: "My grandma's new boyfriend is so old, his social security number is [BLANK].", suggestedAnswers: ["1", "zero", "expired", "dinosaur", "roman numerals"] },
    { question: "What do you call a dog that does magic tricks? A [BLANK]!", suggestedAnswers: ["labracadabrador", "magician", "wizard", "houndini", "poodle"] },
    { question: "Why did the scarecrow win an award? Because he was outstanding in his [BLANK].", suggestedAnswers: ["field", "job", "role", "performance", "work"] },
    { question: "The restaurant was so fancy, they served the soup in a [BLANK].", suggestedAnswers: ["gold bowl", "champagne glass", "flower", "teapot", "bathtub"] },
    { question: "The new superhero's secret power is the ability to [BLANK] really fast.", suggestedAnswers: ["nap", "fold laundry", "forget chores", "burn toast", "make excuses"] },
    { question: "I knew the date was going badly when they started talking about their [BLANK].", suggestedAnswers: ["pet", "ex", "collection", "toothbrush", "mom"] },
    { question: "The hotel was so bad, the shower only had [BLANK] water.", suggestedAnswers: ["cold", "dirty", "one temperature", "salt", "ice"] },
    { question: "The substitute teacher just walked in wearing [BLANK].", suggestedAnswers: ["pajamas", "a costume", "sunglasses", "flip flops", "a tuxedo"] },
    // ── More fill-in-the-blanks ──
    { question: "I tried to catch fog yesterday. I [BLANK].", suggestedAnswers: ["mist", "failed", "couldn't", "lost", "gave up"] },
    { question: "Scientists say the next ice age will be caused by too many people saying [BLANK].", suggestedAnswers: ["brr", "chilly", "cold", "whatever", "freeze"] },
    { question: "The dentist said I need a crown. I told him I'm more of a [BLANK] person.", suggestedAnswers: ["queen", "king", "prince", "princess", "jester"] },
    { question: "My therapist said I have a fear of [BLANK]. I told her I've got that covered.", suggestedAnswers: ["commitment", "spiders", "heights", "clowns", "failure"] },
    { question: "The new restaurant has a sign that says 'Please wait to be [BLANK]'.", suggestedAnswers: ["seated", "served", "impressed", "amazed", "vibing"] },
    { question: "I'm not saying my job is boring, but I spent three hours watching [BLANK] today.", suggestedAnswers: ["paint dry", "grass grow", "the clock", "a screensaver", "dust settle"] },
    { question: "The fashion show was a disaster — the models came out wearing [BLANK].", suggestedAnswers: ["garbage bags", "duct tape", "nothing", "socks", "cardboard"] },
    { question: "My neighbor's dog learned to [BLANK]. Now he just sits there looking smug.", suggestedAnswers: ["talk", "sing", "dance", "meditate", "cook"] },
    { question: "The movie was so predictable, I knew the ending after the first [BLANK].", suggestedAnswers: ["minute", "scene", "trailer", "title", "popcorn"] },
    { question: "I asked the genie for a million [BLANK]. He gave me a million excuses.", suggestedAnswers: ["dollars", "wishes", "friends", "laughs", "chances"] },
    { question: "The new zoo exhibit features a giant [BLANK] that nobody can find.", suggestedAnswers: ["snake", "panda", "turtle", "sloth", "unicorn"] },
    { question: "My GPS said 'turn left' so I turned left into a [BLANK].", suggestedAnswers: ["lake", "wall", "ditch", "parade", "living room"] },
    { question: "The bakery sells a cake shaped like a [BLANK]. It's the latest craze.", suggestedAnswers: ["cat", "computer", "car", "toilet", "dinosaur"] },
    { question: "The worst thing about being a [BLANK] is the uniforms.", suggestedAnswers: ["ninja", "pirate", "clown", "astronaut", "superhero"] },
    { question: "I told my computer I needed a break. It said I needed a [BLANK].", suggestedAnswers: ["upgrade", "restart", "reset", "new battery", "life"] },
    { question: "The fortune teller looked at my palm and said 'I see [BLANK] in your future.'", suggestedAnswers: ["bed", "sleep", "napping", "a nap", "laziness"] },
    { question: "What's the best thing about Switzerland? I don't know, but the flag is a big [BLANK].", suggestedAnswers: ["plus", "red cross", "sign", "white cross", "cross"] },
    { question: "My goldfish died, so I flushed him. Now I can't use the toilet because he's [BLANK] at me.", suggestedAnswers: ["staring", "glaring", "looking", "judging", "watching"] },
    { question: "The concert was so loud, my [BLANK] started vibrating.", suggestedAnswers: ["teeth", "bones", "brain", "phone", "ears"] },
];

function pickPrompts(count: number): MatchPrompt[] {
    const shuffled = [...MATCH_PROMPTS].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, Math.min(count, shuffled.length));
}

export class MatchGameGame extends BaseGame {
    id = 'MATCH_GAME' as const;
    name = 'Match Game';
    description = 'Match answers to funny fill-in-the-blank prompts. Celebrities write down answers, and the contestant tries to match them!';

    protected initGameData(gameState: GameState): void {
        const playerIds = this.getNonHostPlayerIds(gameState);
        this.maxRounds = Math.min(Math.max(playerIds.length - 1, 1), 5);

        const prompts = pickPrompts(this.maxRounds);

        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            prompts,
            currentRound: 0,
            contestantId: playerIds[0] || '',
            submissions: {},
            subPhase: 'SUBMIT',
            revealedCelebs: [],
            timer: 0,
            timerMax: 0
        };
    }

    protected handlePlayerInput(
        gameState: GameState,
        playerId: string,
        data: any,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;
        if (gd.subPhase !== 'SUBMIT') return;

        const answer = String(data.answer || '').trim();
        if (!answer || answer.length > 100) return;
        if (gd.submissions[playerId]) return; // already submitted

        gd.submissions[playerId] = answer;

        const activeIds = this.getNonHostPlayerIds(gameState);
        if (Object.keys(gd.submissions).length >= activeIds.length) {
            gd.subPhase = 'REVEAL';
            gd.revealedCelebs = [];
            this.transitionTo(gameState, 'PLAYING', 30);
        }
    }

    protected onTimerEnd(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;

        if (this.phase === 'INTRO') {
            this.transitionTo(gameState, 'PLAYING', 45);
            gd.subPhase = 'SUBMIT';
            broadcast();
            return;
        }

        if (gd.subPhase === 'SUBMIT') {
            gd.subPhase = 'REVEAL';
            gd.revealedCelebs = [];
            this.transitionTo(gameState, 'PLAYING', 30);
            broadcast();
            return;
        }

        if (gd.subPhase === 'REVEAL') {
            const contestantAns = String(gd.submissions[gd.contestantId] || '').trim().toLowerCase();
            const celebIds = this.getNonHostPlayerIds(gameState).filter((id: string) => id !== gd.contestantId);

            let matches = 0;
            const matchedCelebIds: string[] = [];

            celebIds.forEach((cid: string) => {
                const celebAns = String(gd.submissions[cid] || '').trim().toLowerCase();
                if (celebAns && celebAns === contestantAns) {
                    matches++;
                    matchedCelebIds.push(cid);
                }
            });

            // Scoring: contestant gets 100 per match (up from 50), celebrity gets 50 per match
            celebIds.forEach((cid: string) => {
                if (matchedCelebIds.includes(cid)) {
                    this.awardPoints(gameState, cid, 50);
                }
            });
            this.awardPoints(gameState, gd.contestantId, matches * 100);

            const nextRound = gd.currentRound + 1;
            const playerIds = this.getNonHostPlayerIds(gameState);

            if (nextRound >= this.maxRounds || nextRound >= playerIds.length) {
                this.onEnd(gameState, broadcast, roast);
            } else {
                gd.currentRound = nextRound;
                // Rotate contestant — skip the current one
                const currentIdx = playerIds.indexOf(gd.contestantId);
                const nextContestant = playerIds[(currentIdx + 1) % playerIds.length] || playerIds[0];
                gd.contestantId = nextContestant;
                gd.submissions = {};
                gd.subPhase = 'SUBMIT';
                this.transitionTo(gameState, 'PLAYING', 45);
            }
            broadcast();
            return;
        }
    }
}