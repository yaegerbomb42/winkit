import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

export interface PyramidCategory {
    title: string;
    items: string[];
}

const PYRAMID_BOARD: PyramidCategory[] = [
    { title: "Things that are green", items: ["Grass", "Lime", "Broccoli", "Frog", "Dollar bill", "Emerald", "Spinach"] },
    { title: "Things in a tool box", items: ["Hammer", "Screwdriver", "Nails", "Wrench", "Pliers", "Tape measure", "Flashlight"] },
    { title: "Things you do in the morning", items: ["Stretch", "Brush teeth", "Drink coffee", "Shower", "Get dressed", "Eat breakfast", "Make bed"] },
    { title: "Famous superheroes", items: ["Spider-Man", "Batman", "Superman", "Iron Man", "Wonder Woman", "Hulk", "Captain America"] },
    { title: "Types of weather", items: ["Rain", "Snow", "Sunny", "Tornado", "Foggy", "Windy", "Thunderstorm"] },
    { title: "Things with buttons", items: ["Shirt", "Remote control", "Elevator", "Computer", "Telephone", "Microwave", "Controller"] },
    { title: "Things that are cold", items: ["Ice cream", "Snow", "Ice", "Freezer", "Popsicle", "Arctic", "Lemonade"] },
    { title: "Musical instruments", items: ["Guitar", "Piano", "Drums", "Violin", "Flute", "Saxophone", "Trumpet"] },
    { title: "Things you find at the beach", items: ["Sand", "Shells", "Sun", "Ocean", "Towel", "Surfboard", "Sunscreen"] },
    { title: "Sports", items: ["Basketball", "Soccer", "Football", "Tennis", "Baseball", "Swimming", "Hockey"] },
    { title: "Things in a classroom", items: ["Desk", "Chalkboard", "Books", "Computer", "Pencil", "Globe", "Clock"] },
    { title: "Items of clothing", items: ["Shirt", "Pants", "Shoes", "Hat", "Jacket", "Socks", "Dress"] },
    { title: "Things in the sky", items: ["Clouds", "Birds", "Airplane", "Sun", "Moon", "Stars", "Helicopter"] },
    { title: "Things that are round", items: ["Ball", "Wheel", "Orange", "Earth", "Clock", "Bubble", "Plate"] },
    { title: "Things you plug in", items: ["Phone charger", "Lamp", "Computer", "Microwave", "Television", "Fan", "Fridge"] },
    { title: "Things that smell good", items: ["Perfume", "Flowers", "Bread", "Candle", "Coffee", "Pizza", "Soap"] },
    { title: "Body parts", items: ["Arm", "Leg", "Head", "Hand", "Foot", "Eye", "Nose"] },
    { title: "Things at a carnival", items: ["Ferris wheel", "Cotton candy", "Clown", "Roller coaster", "Balloons", "Games", "Popcorn"] },
    // ── New categories ──
    { title: "Things you grow in a garden", items: ["Tomatoes", "Roses", "Carrots", "Sunflowers", "Lettuce", "Cucumbers", "Herbs"] },
    { title: "Furniture in a living room", items: ["Couch", "Coffee table", "TV stand", "Bookshelf", "Armchair", "Ottoman", "Lamp"] },
    { title: "Famous landmarks", items: ["Eiffel Tower", "Statue of Liberty", "Great Wall", "Pyramids", "Taj Mahal", "Colosseum", "Big Ben"] },
    { title: "Things that fly", items: ["Bird", "Butterfly", "Kite", "Airplane", "Bee", "Bat", "Helicopter"] },
    { title: "Things in a bathroom", items: ["Toothbrush", "Towel", "Shampoo", "Toilet", "Sink", "Mirror", "Soap"] },
    { title: "U.S. Presidents", items: ["Washington", "Lincoln", "Roosevelt", "Obama", "Kennedy", "Jefferson", "Eisenhower"] },
    { title: "Candy bars", items: ["Snickers", "Milky Way", "Kit Kat", "Twix", "M&Ms", "Butterfinger", "Hershey"] },
    { title: "Things that make noise", items: ["Car horn", "Baby crying", "Thunder", "Dog barking", "Siren", "Buzzer", "Jackhammer"] },
    { title: "Fruits", items: ["Apple", "Banana", "Orange", "Grapes", "Mango", "Peach", "Watermelon"] },
    { title: "Vacation activities", items: ["Sunbathing", "Hiking", "Sightseeing", "Swimming", "Shopping", "Eating out", "Snorkeling"] },
    { title: "Things you use in cooking", items: ["Knife", "Spatula", "Pot lid", "Cutting board", "Measuring cups", "Whisk", "Tongs"] },
    { title: "Cartoon characters", items: ["SpongeBob", "Mickey Mouse", "Bugs Bunny", "Scooby Doo", "Pikachu", "Popeye", "Garfield"] },
    { title: "Things you wear in winter", items: ["Scarf", "Gloves", "Boots", "Coat", "Hat", "Sweater", "Earmuffs"] },
    { title: "Jobs kids want", items: ["Firefighter", "Doctor", "Astronaut", "Teacher", "Police officer", "Video game designer", "Singer"] },
    { title: "Things that are colorful", items: ["Rainbow", "Flowers", "Candy", "Parrot", "Christmas lights", "Butterflies", "Paint"] },
    { title: "Things in a park", items: ["Bench", "Fountain", "Swing", "Trees", "Ducks", "Path", "Picnic table"] },
    { title: "School subjects", items: ["Math", "Science", "History", "Art", "Music", "English", "Gym"] },
    { title: "Things with wheels", items: ["Car", "Bicycle", "Skateboard", "Bus", "Roller coaster", "Wheelbarrow", "Scooter"] },
];

export class PyramidGame extends BaseGame {
    id = 'PYRAMID' as const;
    name = 'Pyramid Game';
    description = 'Describe words to your partner before time runs out. Each tier is worth more points — up to $500 for the top of the pyramid!';

    protected initGameData(gameState: GameState): void {
        const playerIds = this.getNonHostPlayerIds(gameState);
        this.maxRounds = Math.min(playerIds.length, 5);

        const shuffledCategories = [...PYRAMID_BOARD].sort(() => Math.random() - 0.5);
        const usedCategories = shuffledCategories.slice(0, Math.min(this.maxRounds + 2, shuffledCategories.length));

        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            board: shuffledCategories,
            availableCategories: usedCategories.map((_, i) => i),
            solvedCategories: [],
            currentRound: 0,

            clueGiverId: playerIds[0] || '',
            guesserId: playerIds.length > 1 ? playerIds[1] : playerIds[0],
            subPhase: 'SELECT_CATEGORY',
            chosenCategoryIndex: -1,
            solvedItems: [],
            currentItemIndex: 0,
            roundScore: 0,
            timer: 0,
            timerMax: 0,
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

        if (gd.subPhase === 'SELECT_CATEGORY') {
            if (playerId !== gd.clueGiverId) return;
            const idx = data.categoryIndex;
            if (idx === undefined || !gd.availableCategories.includes(idx)) return;

            gd.chosenCategoryIndex = idx;
            gd.solvedCategories.push(idx);
            gd.availableCategories = gd.availableCategories.filter((i: number) => i !== idx);

            gd.subPhase = 'GAMEPLAY';
            gd.solvedItems = [];
            gd.currentItemIndex = 0;
            this.transitionTo(gameState, 'PLAYING', 45);
            return;
        }

        if (gd.subPhase === 'GAMEPLAY') {
            if (playerId !== gd.clueGiverId) return;
            const cat = gd.board[gd.chosenCategoryIndex];
            if (!cat) return;

            if (data.action === 'correct') {
                const item = cat.items[gd.currentItemIndex];
                if (item && !gd.solvedItems.includes(item)) {
                    gd.solvedItems.push(item);
                }
                gd.currentItemIndex += 1;
            } else if (data.action === 'pass') {
                gd.currentItemIndex += 1;
            }

            if (gd.solvedItems.length >= cat.items.length || gd.currentItemIndex >= cat.items.length) {
                this.endTurn(gameState, broadcast, roast);
            }
        }
    }

    private endTurn(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ) {
        const gd = gameState.gameData;
        const solved = gd.solvedItems.length;

        // Score: $100 per item, bonus for completing all 7
        let score = solved * 100;
        if (solved >= 7) score += 200; // perfect round bonus
        gd.roundScore = score;

        this.awardPoints(gameState, gd.clueGiverId, score);
        if (gd.guesserId !== gd.clueGiverId) {
            this.awardPoints(gameState, gd.guesserId, score);
        }

        gd.subPhase = 'ROUND_RESULTS';
        this.transitionTo(gameState, 'PLAYING', 5);
    }

    protected onTimerEnd(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;

        if (this.phase === 'INTRO') {
            gd.subPhase = 'SELECT_CATEGORY';
            this.transitionTo(gameState, 'PLAYING', 45);
            broadcast();
            return;
        }

        if (gd.subPhase === 'GAMEPLAY') {
            this.endTurn(gameState, broadcast, roast);
            broadcast();
            return;
        }

        if (gd.subPhase === 'ROUND_RESULTS') {
            const nextRound = gd.currentRound + 1;
            const playerIds = this.getNonHostPlayerIds(gameState);

            if (nextRound >= this.maxRounds || nextRound >= playerIds.length) {
                this.onEnd(gameState, broadcast, roast);
            } else {
                gd.currentRound = nextRound;
                gd.clueGiverId = playerIds[nextRound] || playerIds[0];
                gd.guesserId = playerIds[(nextRound + 1) % playerIds.length] || playerIds[0];
                gd.subPhase = 'SELECT_CATEGORY';
                gd.chosenCategoryIndex = -1;
                this.transitionTo(gameState, 'PLAYING', 45);
            }
            broadcast();
            return;
        }

        if (gd.subPhase === 'SELECT_CATEGORY') {
            // Clue-giver idled: auto-pick the first available category.
            const idx = (gd.availableCategories || [])[0];
            if (idx === undefined) {
                this.onEnd(gameState, broadcast, roast);
            } else {
                gd.chosenCategoryIndex = idx;
                gd.solvedCategories.push(idx);
                gd.availableCategories = gd.availableCategories.filter((i: number) => i !== idx);
                gd.subPhase = 'GAMEPLAY';
                gd.solvedItems = [];
                gd.currentItemIndex = 0;
                this.transitionTo(gameState, 'PLAYING', 45);
            }
            broadcast();
        }
    }
}