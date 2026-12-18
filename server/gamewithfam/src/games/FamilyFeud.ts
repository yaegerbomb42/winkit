import { BaseGame } from './logic/BaseGame';
import { GameState } from '../types';

export interface FeudAnswer {
    text: string;
    points: number;
    synonyms: string[];
}

export interface FeudPrompt {
    question: string;
    answers: FeudAnswer[];
}

const FEUD_PROMPTS: FeudPrompt[] = [
    {
        question: "Name something you do right before going to bed.",
        answers: [
            { text: "Brush Teeth", points: 38, synonyms: ["brush teeth", "brushing teeth", "toothpaste"] },
            { text: "Wash Face", points: 22, synonyms: ["wash face", "washing face", "skincare"] },
            { text: "Read", points: 15, synonyms: ["read", "reading", "read a book", "book"] },
            { text: "Check Phone", points: 12, synonyms: ["phone", "check phone", "browsing phone", "scroll", "social media"] },
            { text: "Turn Off Lights", points: 8, synonyms: ["lights", "turn off lights", "turn lights off", "light switch"] },
            { text: "Set Alarm", points: 5, synonyms: ["alarm", "set alarm", "set an alarm"] }
        ]
    },
    {
        question: "Name a food you might buy at a movie theater.",
        answers: [
            { text: "Popcorn", points: 55, synonyms: ["popcorn", "pop corn"] },
            { text: "Candy", points: 20, synonyms: ["candy", "sweets", "skittles", "m&ms", "chocolate"] },
            { text: "Soda", points: 15, synonyms: ["soda", "drink", "pop", "coke", "slurpee", "sprite"] },
            { text: "Hot Dog", points: 7, synonyms: ["hot dog", "hotdog"] },
            { text: "Nachos", points: 3, synonyms: ["nachos", "nacho"] }
        ]
    },
    {
        question: "Name something people lose all the time.",
        answers: [
            { text: "Keys", points: 45, synonyms: ["keys", "car keys", "house keys", "key"] },
            { text: "Phone", points: 25, synonyms: ["phone", "cell phone", "mobile phone"] },
            { text: "Glasses", points: 15, synonyms: ["glasses", "spectacles", "sunglasses"] },
            { text: "Wallet", points: 10, synonyms: ["wallet", "purse"] },
            { text: "Remote", points: 5, synonyms: ["remote", "tv remote", "remote control"] }
        ]
    },
    {
        question: "Name a popular pizza topping.",
        answers: [
            { text: "Pepperoni", points: 40, synonyms: ["pepperoni"] },
            { text: "Cheese", points: 25, synonyms: ["cheese", "mozzarella", "extra cheese"] },
            { text: "Mushrooms", points: 15, synonyms: ["mushrooms", "mushroom"] },
            { text: "Sausage", points: 12, synonyms: ["sausage"] },
            { text: "Bacon", points: 8, synonyms: ["bacon"] }
        ]
    },
    {
        question: "Name something you take on a camping trip.",
        answers: [
            { text: "Tent", points: 42, synonyms: ["tent"] },
            { text: "Sleeping Bag", points: 25, synonyms: ["sleeping bag", "sleeping bags"] },
            { text: "Food", points: 15, synonyms: ["food", "snacks", "campfire food"] },
            { text: "Flashlight", points: 10, synonyms: ["flashlight", "torch", "lantern"] },
            { text: "Matches", points: 8, synonyms: ["matches", "lighter", "fire starter"] }
        ]
    },
    {
        question: "Name a reason why someone calls in sick to work.",
        answers: [
            { text: "Cold/Flu", points: 38, synonyms: ["cold", "flu", "sick", "fever", "illness"] },
            { text: "Stomach Bug", points: 22, synonyms: ["stomach bug", "stomach ache", "vomiting", "food poisoning"] },
            { text: "Migraine", points: 15, synonyms: ["migraine", "headache", "head pain"] },
            { text: "Doctor Appointment", points: 12, synonyms: ["doctor appointment", "doctor", "medical appointment"] },
            { text: "Family Emergency", points: 8, synonyms: ["family emergency", "emergency"] },
            { text: "Injury", points: 5, synonyms: ["injury", "hurt", "broken bone", "sprain"] }
        ]
    },
    {
        question: "Name a common New Year's resolution.",
        answers: [
            { text: "Lose Weight", points: 38, synonyms: ["lose weight", "diet", "fitness", "work out", "exercise"] },
            { text: "Save Money", points: 22, synonyms: ["save money", "budget", "save"] },
            { text: "Quit Smoking", points: 15, synonyms: ["quit smoking", "stop smoking"] },
            { text: "Read More", points: 12, synonyms: ["read more", "read", "reading"] },
            { text: "Travel", points: 8, synonyms: ["travel", "travel more"] },
            { text: "Learn Something New", points: 5, synonyms: ["learn", "new skill", "take a class"] }
        ]
    },
    {
        question: "Name something you find in a kitchen.",
        answers: [
            { text: "Microwave", points: 30, synonyms: ["microwave"] },
            { text: "Refrigerator", points: 25, synonyms: ["refrigerator", "fridge"] },
            { text: "Stove/Oven", points: 20, synonyms: ["stove", "oven", "range"] },
            { text: "Sink", points: 15, synonyms: ["sink"] },
            { text: "Dishwasher", points: 10, synonyms: ["dishwasher"] }
        ]
    },
    {
        question: "Name a thing that gets you grounded as a teenager.",
        answers: [
            { text: "Bad Grades", points: 35, synonyms: ["bad grades", "failing", "poor grades"] },
            { text: "Breaking Curfew", points: 25, synonyms: ["curfew", "coming home late", "late"] },
            { text: "Talking Back", points: 18, synonyms: ["talking back", "back talk", "disrespect"] },
            { text: "Sneaking Out", points: 12, synonyms: ["sneaking out", "sneak out"] },
            { text: "Lying", points: 10, synonyms: ["lying", "lie", "dishonest"] }
        ]
    },
    {
        question: "Name something you take to a picnic.",
        answers: [
            { text: "Sandwiches", points: 42, synonyms: ["sandwiches", "sandwich"] },
            { text: "Beverages", points: 25, synonyms: ["beverages", "drinks", "water", "soda"] },
            { text: "Blanket", points: 15, synonyms: ["blanket", "picnic blanket"] },
            { text: "Fruit", points: 10, synonyms: ["fruit", "grapes", "apples"] },
            { text: "Chips", points: 8, synonyms: ["chips", "potato chips", "snacks"] }
        ]
    },
    {
        question: "Name a type of pet people own.",
        answers: [
            { text: "Dog", points: 48, synonyms: ["dog", "dogs", "puppy"] },
            { text: "Cat", points: 30, synonyms: ["cat", "cats", "kitten"] },
            { text: "Fish", points: 10, synonyms: ["fish", "goldfish", "tropical fish"] },
            { text: "Bird", points: 7, synonyms: ["bird", "parrot", "budgie"] },
            { text: "Hamster", points: 5, synonyms: ["hamster", "gerbil", "guinea pig"] }
        ]
    },
    {
        question: "Name something you do to relax after a long day.",
        answers: [
            { text: "Watch TV", points: 35, synonyms: ["watch tv", "tv", "netflix", "streaming"] },
            { text: "Read", points: 22, synonyms: ["read", "reading", "book"] },
            { text: "Take a Bath", points: 18, synonyms: ["bath", "shower", "hot bath"] },
            { text: "Listen to Music", points: 12, synonyms: ["music", "listen to music", "podcast"] },
            { text: "Meditate", points: 8, synonyms: ["meditate", "meditation", "yoga"] },
            { text: "Walk", points: 5, synonyms: ["walk", "walking", "go for a walk"] }
        ]
    },
    {
        question: "Name a game people play at parties.",
        answers: [
            { text: "Charades", points: 32, synonyms: ["charades"] },
            { text: "Pictionary", points: 22, synonyms: ["pictionary"] },
            { text: "Cards", points: 18, synonyms: ["cards", "card games", "poker"] },
            { text: "Board Games", points: 15, synonyms: ["board games", "board game", "monopoly"] },
            { text: "Karaoke", points: 8, synonyms: ["karaoke", "singing"] },
            { text: "Beer Pong", points: 5, synonyms: ["beer pong", "pong"] }
        ]
    },
    {
        question: "Name something you find in a school backpack.",
        answers: [
            { text: "Books", points: 38, synonyms: ["books", "textbooks", "notebooks"] },
            { text: "Pencils", points: 25, synonyms: ["pencils", "pens", "stationery"] },
            { text: "Laptop", points: 18, synonyms: ["laptop", "computer", "tablet"] },
            { text: "Lunch", points: 10, synonyms: ["lunch", "lunchbox", "food"] },
            { text: "Water Bottle", points: 5, synonyms: ["water bottle", "water"] },
            { text: "Phone", points: 4, synonyms: ["phone", "cell phone"] }
        ]
    },
    {
        question: "Name a reason people go to the mall.",
        answers: [
            { text: "Shopping", points: 45, synonyms: ["shopping", "buy clothes", "retail therapy"] },
            { text: "Food Court", points: 22, synonyms: ["food court", "eat", "restaurant"] },
            { text: "Movies", points: 15, synonyms: ["movies", "cinema", "theater"] },
            { text: "Hang Out", points: 10, synonyms: ["hang out", "meet friends", "socialize"] },
            { text: "Window Shop", points: 8, synonyms: ["window shop", "browsing", "look around"] }
        ]
    },
    {
        question: "Name a word that describes a good parent.",
        answers: [
            { text: "Loving", points: 32, synonyms: ["loving", "caring", "affectionate"] },
            { text: "Supportive", points: 25, synonyms: ["supportive", "encouraging"] },
            { text: "Patient", points: 18, synonyms: ["patient", "understanding"] },
            { text: "Responsible", points: 12, synonyms: ["responsible", "reliable"] },
            { text: "Fun", points: 8, synonyms: ["fun", "funny", "playful"] },
            { text: "Strict", points: 5, synonyms: ["strict", "disciplined"] }
        ]
    },
    {
        question: "Name something you might see at a wedding.",
        answers: [
            { text: "Flowers", points: 38, synonyms: ["flowers", "bouquet", "floral"] },
            { text: "Cake", points: 25, synonyms: ["cake", "wedding cake"] },
            { text: "Dancing", points: 15, synonyms: ["dancing", "dance", "first dance"] },
            { text: "Rings", points: 12, synonyms: ["rings", "wedding rings"] },
            { text: "Dress", points: 8, synonyms: ["dress", "wedding dress", "gown"] },
            { text: "Champagne", points: 2, synonyms: ["champagne", "toast"] }
        ]
    },
    {
        question: "Name a food that's served at a barbecue.",
        answers: [
            { text: "Burgers", points: 38, synonyms: ["burgers", "hamburgers"] },
            { text: "Hot Dogs", points: 28, synonyms: ["hot dogs", "hotdog"] },
            { text: "Steak", points: 15, synonyms: ["steak", "beef"] },
            { text: "Chicken", points: 10, synonyms: ["chicken", "bbq chicken"] },
            { text: "Corn", points: 5, synonyms: ["corn", "corn on the cob"] },
            { text: "Ribs", points: 4, synonyms: ["ribs", "pork ribs"] }
        ]
    },
    {
        question: "Name something people do when they're nervous.",
        answers: [
            { text: "Bite Nails", points: 35, synonyms: ["bite nails", "nail biting"] },
            { text: "Fidget", points: 22, synonyms: ["fidget", "fidgeting", "tap foot"] },
            { text: "Sweat", points: 18, synonyms: ["sweat", "sweating", "perspire"] },
            { text: "Pace", points: 12, synonyms: ["pace", "pacing", "walk back and forth"] },
            { text: "Talk Fast", points: 8, synonyms: ["talk fast", "rambling", "stutter"] },
            { text: "Deep Breaths", points: 5, synonyms: ["deep breaths", "breathe", "breathing"] }
        ]
    },
    {
        question: "Name a sport that uses a ball.",
        answers: [
            { text: "Basketball", points: 32, synonyms: ["basketball"] },
            { text: "Soccer", points: 25, synonyms: ["soccer", "football"] },
            { text: "Football", points: 18, synonyms: ["football", "american football"] },
            { text: "Baseball", points: 15, synonyms: ["baseball"] },
            { text: "Tennis", points: 8, synonyms: ["tennis"] },
            { text: "Volleyball", points: 2, synonyms: ["volleyball"] }
        ]
    },
    {
        question: "Name something you associate with summer.",
        answers: [
            { text: "Beach", points: 38, synonyms: ["beach", "ocean", "shore"] },
            { text: "Swimming", points: 22, synonyms: ["swimming", "pool", "lake"] },
            { text: "Ice Cream", points: 15, synonyms: ["ice cream", "popsicle"] },
            { text: "Vacation", points: 12, synonyms: ["vacation", "travel", "trip"] },
            { text: "Sun", points: 8, synonyms: ["sun", "sunshine", "hot weather"] },
            { text: "BBQ", points: 5, synonyms: ["bbq", "barbecue", "grill"] }
        ]
    },
    {
        question: "Name a reason people use their phones.",
        answers: [
            { text: "Texting", points: 35, synonyms: ["texting", "text", "message", "sms"] },
            { text: "Social Media", points: 25, synonyms: ["social media", "instagram", "tiktok", "facebook", "twitter"] },
            { text: "Calls", points: 18, synonyms: ["calls", "phone calls", "calling"] },
            { text: "Internet", points: 10, synonyms: ["internet", "browsing", "google"] },
            { text: "Games", points: 7, synonyms: ["games", "gaming", "mobile games"] },
            { text: "Camera", points: 5, synonyms: ["camera", "photos", "pictures"] }
        ]
    },
    {
        question: "Name a type of weather people complain about.",
        answers: [
            { text: "Rain", points: 35, synonyms: ["rain", "raining", "rainy"] },
            { text: "Snow", points: 22, synonyms: ["snow", "snowing", "blizzard"] },
            { text: "Heat", points: 18, synonyms: ["heat", "hot", "heatwave"] },
            { text: "Humidity", points: 12, synonyms: ["humidity", "humid", "muggy"] },
            { text: "Cold", points: 8, synonyms: ["cold", "freezing"] },
            { text: "Wind", points: 5, synonyms: ["wind", "windy"] }
        ]
    },
    {
        question: "Name something you see at a zoo.",
        answers: [
            { text: "Lions", points: 32, synonyms: ["lions", "lion"] },
            { text: "Monkeys", points: 25, synonyms: ["monkeys", "monkey", "apes", "gorilla"] },
            { text: "Elephants", points: 18, synonyms: ["elephants", "elephant"] },
            { text: "Giraffes", points: 12, synonyms: ["giraffes", "giraffe"] },
            { text: "Snakes", points: 8, synonyms: ["snakes", "snake", "reptiles"] },
            { text: "Penguins", points: 5, synonyms: ["penguins", "penguin"] }
        ]
    },
    {
        question: "Name something people do on their day off.",
        answers: [
            { text: "Sleep In", points: 38, synonyms: ["sleep in", "sleep", "nap"] },
            { text: "Watch TV", points: 22, synonyms: ["watch tv", "binge watch", "netflix"] },
            { text: "Go Out", points: 15, synonyms: ["go out", "hang out", "socialize"] },
            { text: "Hobbies", points: 12, synonyms: ["hobbies", "crafts", "projects"] },
            { text: "Exercise", points: 8, synonyms: ["exercise", "gym", "work out"] },
            { text: "Clean", points: 5, synonyms: ["clean", "cleaning", "chores"] }
        ]
    },
    {
        question: "Name a flavor of ice cream.",
        answers: [
            { text: "Chocolate", points: 38, synonyms: ["chocolate"] },
            { text: "Vanilla", points: 30, synonyms: ["vanilla"] },
            { text: "Strawberry", points: 15, synonyms: ["strawberry"] },
            { text: "Cookie Dough", points: 8, synonyms: ["cookie dough", "chocolate chip cookie dough"] },
            { text: "Mint Chip", points: 5, synonyms: ["mint chip", "mint chocolate chip"] },
            { text: "Rocky Road", points: 4, synonyms: ["rocky road"] }
        ]
    },
    {
        question: "Name a reason people buy a new car.",
        answers: [
            { text: "Old Car Broke", points: 35, synonyms: ["old car broke", "reliable", "car broke down"] },
            { text: "Need Space", points: 22, synonyms: ["need space", "bigger car", "family"] },
            { text: "Better Fuel", points: 15, synonyms: ["better fuel", "gas", "fuel economy", "efficient"] },
            { text: "New Job", points: 12, synonyms: ["new job", "commute"] },
            { text: "Upgrade", points: 10, synonyms: ["upgrade", "newer model"] },
            { text: "Accident", points: 6, synonyms: ["accident", "totaled", "wreck"] }
        ]
    },
    {
        question: "Name something people do at the airport.",
        answers: [
            { text: "Check In", points: 35, synonyms: ["check in", "check-in", "baggage"] },
            { text: "Security", points: 22, synonyms: ["security", "tsa", "screening"] },
            { text: "Board Plane", points: 18, synonyms: ["board plane", "boarding", "gate"] },
            { text: "Wait", points: 12, synonyms: ["wait", "waiting", "delay"] },
            { text: "Shop", points: 8, synonyms: ["shop", "duty free", "shopping"] },
            { text: "Eat", points: 5, synonyms: ["eat", "food", "restaurant"] }
        ]
    },
    {
        question: "Name a thing that can be found in a closet.",
        answers: [
            { text: "Clothes", points: 45, synonyms: ["clothes", "shirts", "pants", "shoes"] },
            { text: "Shoes", points: 22, synonyms: ["shoes", "sneakers", "boots"] },
            { text: "Hangers", points: 12, synonyms: ["hangers", "coathangers"] },
            { text: "Bags", points: 10, synonyms: ["bags", "purses", "backpacks"] },
            { text: "Sheets", points: 8, synonyms: ["sheets", "linens", "towels"] },
            { text: "Board Games", points: 3, synonyms: ["board games", "games"] }
        ]
    },
    {
        question: "Name a word that comes to mind when thinking about the beach.",
        answers: [
            { text: "Sand", points: 42, synonyms: ["sand", "sandy"] },
            { text: "Ocean", points: 25, synonyms: ["ocean", "sea", "waves", "water"] },
            { text: "Sun", points: 15, synonyms: ["sun", "sunny", "sunshine"] },
            { text: "Shells", points: 8, synonyms: ["shells", "seashells"] },
            { text: "Relaxation", points: 5, synonyms: ["relaxation", "relax", "vacation", "chill"] },
            { text: "Boat", points: 2, synonyms: ["boat", "sailboat", "surfing"] }
        ]
    },
    {
        question: "Name something you might order at a coffee shop.",
        answers: [
            { text: "Latte", points: 30, synonyms: ["latte", "cafe latte"] },
            { text: "Coffee", points: 28, synonyms: ["coffee", "black coffee", "drip coffee"] },
            { text: "Cappuccino", points: 18, synonyms: ["cappuccino"] },
            { text: "Espresso", points: 12, synonyms: ["espresso"] },
            { text: "Mocha", points: 8, synonyms: ["mocha"] },
            { text: "Tea", points: 4, synonyms: ["tea", "chai", "hot tea"] }
        ]
    },
];

// Fast Money prompts — 5 rapid-fire questions for the final round
const FAST_MONEY_PROMPTS: FeudPrompt[] = [
    {
        question: "Name something you'd find in a desk drawer.",
        answers: [
            { text: "Pens", points: 35, synonyms: ["pens", "pen"] },
            { text: "Paper", points: 22, synonyms: ["paper", "notepad"] },
            { text: "Stapler", points: 15, synonyms: ["stapler"] },
            { text: "Scissors", points: 10, synonyms: ["scissors"] },
            { text: "Paperclips", points: 8, synonyms: ["paperclips"] },
            { text: "Sticky Notes", points: 5, synonyms: ["sticky notes", "post-its"] }
        ]
    },
    {
        question: "Name a breakfast food.",
        answers: [
            { text: "Eggs", points: 38, synonyms: ["eggs", "egg"] },
            { text: "Pancakes", points: 22, synonyms: ["pancakes", "pancake"] },
            { text: "Cereal", points: 18, synonyms: ["cereal"] },
            { text: "Toast", points: 12, synonyms: ["toast", "bread"] },
            { text: "Bacon", points: 8, synonyms: ["bacon"] },
            { text: "Oatmeal", points: 2, synonyms: ["oatmeal", "porridge"] }
        ]
    },
    {
        question: "Name a reason people go to the gym.",
        answers: [
            { text: "Lose Weight", points: 35, synonyms: ["lose weight", "weight loss"] },
            { text: "Get Fit", points: 25, synonyms: ["get fit", "fitness", "stay in shape"] },
            { text: "Build Muscle", points: 18, synonyms: ["build muscle", "muscle", "strength"] },
            { text: "Health", points: 12, synonyms: ["health", "healthy", "health reasons"] },
            { text: "Stress Relief", points: 8, synonyms: ["stress relief", "mental health", "de-stress"] },
            { text: "Socialize", points: 2, synonyms: ["socialize", "meet people"] }
        ]
    },
    {
        question: "Name something you do on a rainy day.",
        answers: [
            { text: "Watch Movies", points: 35, synonyms: ["watch movies", "movies", "netflix"] },
            { text: "Read", points: 22, synonyms: ["read", "reading", "book"] },
            { text: "Sleep", points: 15, synonyms: ["sleep", "nap"] },
            { text: "Play Games", points: 12, synonyms: ["play games", "video games"] },
            { text: "Stay Inside", points: 10, synonyms: ["stay inside", "stay home"] },
            { text: "Bake", points: 6, synonyms: ["bake", "baking", "cook"] }
        ]
    },
    {
        question: "Name a popular vacation destination.",
        answers: [
            { text: "Beach", points: 35, synonyms: ["beach", "mexico", "caribbean"] },
            { text: "Disney World", points: 22, synonyms: ["disney", "disney world", "disneyland"] },
            { text: "Hawaii", points: 18, synonyms: ["hawaii"] },
            { text: "Europe", points: 12, synonyms: ["europe", "paris", "london"] },
            { text: "Mountains", points: 8, synonyms: ["mountains", "ski"] },
            { text: "Cruise", points: 5, synonyms: ["cruise"] }
        ]
    },
];

/** Shuffle and pick `count` prompts */
function pickPrompts(count: number, pool: FeudPrompt[] = FEUD_PROMPTS): FeudPrompt[] {
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, Math.min(count, shuffled.length));
}

export class FamilyFeudGame extends BaseGame {
    id = 'FAMILY_FEUD' as const;
    name = 'Family Feud';
    description = 'Face off in teams to guess the most popular survey answers. Play the board, avoid three strikes, and prepare for the steal!';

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

        this.maxRounds = 4;

        const prompts = pickPrompts(this.maxRounds);

        gameState.gameData = {
            gameName: this.name,
            gameDescription: this.description,
            prompts,
            fastMoneyPrompts: pickPrompts(5, FAST_MONEY_PROMPTS),
            currentRound: 0,
            
            teamRed,
            teamBlue,
            scores: { RED: 0, BLUE: 0 },
            
            subPhase: 'FACEOFF_BUZZ',
            faceoffRedPlayer: teamRed[0] || '',
            faceoffBluePlayer: teamBlue[0] || '',
            buzzInPlayerId: null,
            
            controllingTeam: 'RED',
            turnPlayerId: '',
            strikes: 0,
            roundPoints: 0,
            revealedAnswers: [],
            
            // Fast Money state
            fastMoneyPlayerId: '',
            fastMoneyRound: 0,
            fastMoneyScore: 0,
            fastMoneyAnswers: [],
            winningTeam: '',
            
            timer: 0,
            timerMax: 0
        };
    }

    private setupFaceoff(gameState: GameState) {
        const gd = gameState.gameData;
        const round = gd.currentRound;

        gd.faceoffRedPlayer = gd.teamRed[round % gd.teamRed.length] || '';
        gd.faceoffBluePlayer = gd.teamBlue[round % gd.teamBlue.length] || '';
        
        gd.subPhase = 'FACEOFF_BUZZ';
        gd.faceoffMisses = 0;
        gd.buzzInPlayerId = null;
        gd.strikes = 0;
        gd.roundPoints = 0;
        gd.revealedAnswers = [];
        gd.stolenAnswer = undefined;

        this.transitionTo(gameState, 'PLAYING', 15);
    }

    private getPrompt(gd: any): FeudPrompt | undefined {
        if (gd.subPhase === 'FAST_MONEY') {
            return gd.fastMoneyPrompts?.[gd.fastMoneyRound];
        }
        return gd.prompts?.[gd.currentRound];
    }

    private checkAnswer(gd: any, prompt: FeudPrompt, answer: string): number {
        const lowerAnswer = answer.toLowerCase().trim().slice(0, 50);
        if (!lowerAnswer) return -1;
        return prompt.answers.findIndex(ans =>
            ans.synonyms.some(syn =>
                syn === lowerAnswer ||
                // Substring matching needs a real word: "e" used to match
                // almost every board answer.
                (lowerAnswer.length >= 3 && (lowerAnswer.includes(syn) || syn.includes(lowerAnswer)))
            )
        );
    }

    /** Both faceoff reps missed/timed out: stop ping-ponging and play the board. */
    private faceoffMissed(gameState: GameState): void {
        const gd = gameState.gameData;
        gd.faceoffMisses = (gd.faceoffMisses || 0) + 1;
        if (gd.faceoffMisses >= 2) {
            gd.controllingTeam = gd.teamRed.includes(gd.buzzInPlayerId) ? 'BLUE' : 'RED';
            gd.subPhase = 'PLAY_BOARD';
            this.setupBoardTurn(gameState);
        } else {
            const otherPlayer = gd.buzzInPlayerId === gd.faceoffRedPlayer ? gd.faceoffBluePlayer : gd.faceoffRedPlayer;
            gd.buzzInPlayerId = otherPlayer;
            gd.subPhase = 'FACEOFF_ANSWER';
            this.transitionTo(gameState, 'PLAYING', 15);
        }
    }

    protected handlePlayerInput(
        gameState: GameState,
        playerId: string,
        data: any,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;
        const prompt: FeudPrompt | undefined = this.getPrompt(gd);
        if (!prompt) return;

        // ── Fast Money Phase ──
        if (gd.subPhase === 'FAST_MONEY') {
            if (playerId !== gd.fastMoneyPlayerId) return;
            const answer = String(data.answer || '').trim().slice(0, 50);
            if (!answer) return;

            const matchedIdx = this.checkAnswer(gd, prompt, answer);
            const alreadyRevealed = gd.fastMoneyAnswers?.some((a: any) => a.answerIdx === matchedIdx);

            if (matchedIdx !== -1 && !alreadyRevealed) {
                const pts = prompt.answers[matchedIdx].points;
                gd.fastMoneyScore = (gd.fastMoneyScore || 0) + pts;
                gd.fastMoneyAnswers.push({
                    answerIdx: matchedIdx,
                    answerText: prompt.answers[matchedIdx].text,
                    points: pts,
                    playerAnswer: answer
                });
            } else {
                gd.fastMoneyAnswers.push({
                    answerIdx: -1,
                    answerText: '',
                    points: 0,
                    playerAnswer: answer
                });
            }

            gd.fastMoneyRound = (gd.fastMoneyRound || 0) + 1;
            if (gd.fastMoneyRound >= (gd.fastMoneyPrompts?.length || 5)) {
                // Fast Money complete — double the score if all correct
                const totalAnswers = gd.fastMoneyAnswers?.length || 0;
                const correctAnswers = gd.fastMoneyAnswers?.filter((a: any) => a.answerIdx !== -1).length || 0;
                const allCorrect = correctAnswers >= totalAnswers;
                if (allCorrect) gd.fastMoneyScore *= 2;

                // Award bonus points to winning team
                const team = gd.winningTeam as 'RED' | 'BLUE';
                gd.scores[team] += gd.fastMoneyScore;
                const players = team === 'RED' ? gd.teamRed : gd.teamBlue;
                players.forEach((pid: string) => {
                    this.awardPoints(gameState, pid, gd.fastMoneyScore);
                });

                gd.subPhase = 'FAST_MONEY_RESULTS';
                this.transitionTo(gameState, 'PLAYING', 10);
            } else {
                this.transitionTo(gameState, 'PLAYING', 20);
            }
            return;
        }

        // ── Main Game Phases ──
        if (gd.subPhase === 'FACEOFF_BUZZ') {
            if (playerId !== gd.faceoffRedPlayer && playerId !== gd.faceoffBluePlayer) return;
            if (data.buzz) {
                gd.buzzInPlayerId = playerId;
                gd.subPhase = 'FACEOFF_ANSWER';
                this.transitionTo(gameState, 'PLAYING', 15);
            }
            return;
        }

        if (gd.subPhase === 'FACEOFF_ANSWER') {
            if (playerId !== gd.buzzInPlayerId) return;
            const answer = String(data.answer || '').trim().slice(0, 50);
            if (!answer) return;

            const matchedIdx = this.checkAnswer(gd, prompt, answer);

            if (matchedIdx !== -1 && !gd.revealedAnswers.includes(matchedIdx)) {
                gd.revealedAnswers.push(matchedIdx);
                gd.roundPoints += prompt.answers[matchedIdx].points;
                
                const isRed = gd.teamRed.includes(playerId);
                gd.controllingTeam = isRed ? 'RED' : 'BLUE';
                gd.subPhase = 'PLAY_OR_PASS';
                this.transitionTo(gameState, 'PLAYING', 15);
            } else {
                this.faceoffMissed(gameState);
            }
            return;
        }

        if (gd.subPhase === 'PLAY_OR_PASS') {
            const choosingPlayer = gd.controllingTeam === 'RED' ? gd.faceoffRedPlayer : gd.faceoffBluePlayer;
            if (playerId !== choosingPlayer) return;

            if (data.choice === 'pass') {
                gd.controllingTeam = gd.controllingTeam === 'RED' ? 'BLUE' : 'RED';
            }
            
            gd.subPhase = 'PLAY_BOARD';
            this.setupBoardTurn(gameState);
            return;
        }

        if (gd.subPhase === 'PLAY_BOARD') {
            if (playerId !== gd.turnPlayerId) return;
            const answer = String(data.answer || '').trim().slice(0, 50);
            if (!answer) return;

            const matchedIdx = this.checkAnswer(gd, prompt, answer);

            if (matchedIdx !== -1 && !gd.revealedAnswers.includes(matchedIdx)) {
                gd.revealedAnswers.push(matchedIdx);
                gd.roundPoints += prompt.answers[matchedIdx].points;

                if (gd.revealedAnswers.length >= prompt.answers.length) {
                    this.winRoundPoints(gameState, gd.controllingTeam);
                    this.advanceRound(gameState, broadcast, roast);
                } else {
                    this.setupBoardTurn(gameState);
                }
            } else {
                gd.strikes += 1;
                if (gd.strikes >= 3) {
                    gd.controllingTeam = gd.controllingTeam === 'RED' ? 'BLUE' : 'RED';
                    gd.subPhase = 'STEAL';
                    const stealTeam = gd.controllingTeam === 'RED' ? gd.teamRed : gd.teamBlue;
                    gd.turnPlayerId = stealTeam[0] || '';
                    this.transitionTo(gameState, 'PLAYING', 20);
                } else {
                    this.setupBoardTurn(gameState);
                }
            }
            return;
        }

        if (gd.subPhase === 'STEAL') {
            if (playerId !== gd.turnPlayerId) return;
            const answer = String(data.answer || '').trim().slice(0, 50);
            if (!answer) return;

            const matchedIdx = this.checkAnswer(gd, prompt, answer);

            if (matchedIdx !== -1 && !gd.revealedAnswers.includes(matchedIdx)) {
                gd.revealedAnswers.push(matchedIdx);
                gd.roundPoints += prompt.answers[matchedIdx].points;
                gd.stolenAnswer = prompt.answers[matchedIdx].text;
                this.winRoundPoints(gameState, gd.controllingTeam);
            } else {
                const originalTeam = gd.controllingTeam === 'RED' ? 'BLUE' : 'RED';
                this.winRoundPoints(gameState, originalTeam);
            }

            this.advanceRound(gameState, broadcast, roast);
            return;
        }
    }

    private setupBoardTurn(gameState: GameState) {
        const gd = gameState.gameData;
        const team = gd.controllingTeam === 'RED' ? gd.teamRed : gd.teamBlue;
        
        const turnIdx = (gd.revealedAnswers.length + gd.strikes) % team.length;
        gd.turnPlayerId = team[turnIdx] || '';
        
        this.transitionTo(gameState, 'PLAYING', 20);
    }

    private winRoundPoints(gameState: GameState, team: 'RED' | 'BLUE') {
        const gd = gameState.gameData;
        gd.scores[team] += gd.roundPoints;

        const players = team === 'RED' ? gd.teamRed : gd.teamBlue;
        players.forEach((pid: string) => {
            this.awardPoints(gameState, pid, gd.roundPoints);
        });
    }

    private startFastMoney(gameState: GameState) {
        const gd = gameState.gameData;

        // Determine winning team
        if (gd.scores.RED >= gd.scores.BLUE) {
            gd.winningTeam = 'RED';
            gd.fastMoneyPlayerId = gd.teamRed[0] || '';
        } else {
            gd.winningTeam = 'BLUE';
            gd.fastMoneyPlayerId = gd.teamBlue[0] || '';
        }

        gd.subPhase = 'FAST_MONEY';
        gd.fastMoneyRound = 0;
        gd.fastMoneyScore = 0;
        gd.fastMoneyAnswers = [];
        
        this.transitionTo(gameState, 'PLAYING', 20);
    }

    private advanceRound(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ) {
        const gd = gameState.gameData;
        gd.currentRound += 1;

        if (gd.currentRound >= this.maxRounds || gd.currentRound >= gd.prompts.length) {
            // After round 4, start Fast Money (or end if only 1 player)
            const nonHostCount = this.getNonHostPlayerIds(gameState).length;
            if (nonHostCount >= 1) {
                this.startFastMoney(gameState);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
        } else {
            this.setupFaceoff(gameState);
        }
    }

    protected onTimerEnd(
        gameState: GameState,
        broadcast: () => void,
        roast: (context?: string, targetId?: string) => void
    ): void {
        const gd = gameState.gameData;

        if (this.phase === 'INTRO') {
            if (!gd.teamRed.length && !gd.teamBlue.length) {
                this.onEnd(gameState, broadcast, roast);
                broadcast();
                return;
            }
            this.setupFaceoff(gameState);
            broadcast();
            return;
        }

        // Fast Money timeout — move to next question
        if (gd.subPhase === 'FAST_MONEY') {
            gd.fastMoneyAnswers = gd.fastMoneyAnswers || [];
            gd.fastMoneyAnswers.push({
                answerIdx: -1,
                answerText: '',
                points: 0,
                playerAnswer: '[TIMEOUT]'
            });
            gd.fastMoneyRound = (gd.fastMoneyRound || 0) + 1;
            if (gd.fastMoneyRound >= (gd.fastMoneyPrompts?.length || 5)) {
                const totalAnswers = gd.fastMoneyAnswers?.length || 0;
                const correctAnswers = gd.fastMoneyAnswers?.filter((a: any) => a.answerIdx !== -1).length || 0;
                const allCorrect = correctAnswers >= totalAnswers;
                if (allCorrect) gd.fastMoneyScore *= 2;

                const team = gd.winningTeam as 'RED' | 'BLUE';
                gd.scores[team] += gd.fastMoneyScore;
                const players = team === 'RED' ? gd.teamRed : gd.teamBlue;
                players.forEach((pid: string) => {
                    this.awardPoints(gameState, pid, gd.fastMoneyScore);
                });

                gd.subPhase = 'FAST_MONEY_RESULTS';
                this.transitionTo(gameState, 'PLAYING', 10);
            } else {
                this.transitionTo(gameState, 'PLAYING', 20);
            }
            broadcast();
            return;
        }

        if (gd.subPhase === 'FAST_MONEY_RESULTS') {
            this.onEnd(gameState, broadcast, roast);
            broadcast();
            return;
        }

        if (gd.subPhase === 'FACEOFF_BUZZ') {
            gd.subPhase = 'PLAY_BOARD';
            gd.controllingTeam = 'RED';
            this.setupBoardTurn(gameState);
        } else if (gd.subPhase === 'FACEOFF_ANSWER') {
            this.faceoffMissed(gameState);
        } else if (gd.subPhase === 'PLAY_OR_PASS') {
            gd.subPhase = 'PLAY_BOARD';
            this.setupBoardTurn(gameState);
        } else if (gd.subPhase === 'PLAY_BOARD') {
            gd.strikes += 1;
            if (gd.strikes >= 3) {
                gd.controllingTeam = gd.controllingTeam === 'RED' ? 'BLUE' : 'RED';
                gd.subPhase = 'STEAL';
                const stealTeam = gd.controllingTeam === 'RED' ? gd.teamRed : gd.teamBlue;
                gd.turnPlayerId = stealTeam[0] || '';
                this.transitionTo(gameState, 'PLAYING', 20);
            } else {
                this.setupBoardTurn(gameState);
            }
        } else if (gd.subPhase === 'STEAL') {
            const originalTeam = gd.controllingTeam === 'RED' ? 'BLUE' : 'RED';
            this.winRoundPoints(gameState, originalTeam);
            this.advanceRound(gameState, broadcast, roast);
        }
        broadcast();
    }
}