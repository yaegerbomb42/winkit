/**
 * LEGACY — superseded by src/index.ts (the entrypoint `npm run build` +
 * Dockerfile actually compile: tsconfig includes src/** only, CMD runs
 * dist/src/index.js). Kept for reference during the source-recovery cleanup;
 * do not deploy from this file. Safe to delete once the VPS is confirmed on
 * the src/ build (it is: gamewithfam-server container healthcheck passes).
 */
import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { generateMashupGame } from './src/utils/ai.js';

const app = express();
app.use(cors());

app.get('/', (req, res) => {
    res.send('FamGame Server is Running! 🚀');
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

const PORT = process.env.PORT || 3000;

// SwarmConnect API for Mind Meld similarity checking
const SWARMCONNECT_ENDPOINT = 'https://swarmconnect.site/api/v1/chat/completions';
const SWARMCONNECT_TOKEN = process.env.SWARMCONNECT_TOKEN || '';

async function checkSimilarity(answer1: string, answer2: string): Promise<number> {
    try {
        const response = await fetch(SWARMCONNECT_ENDPOINT, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${SWARMCONNECT_TOKEN}`
            },
            body: JSON.stringify({
                model: 'deepseek-v4-flash',
                messages: [{
                    role: 'user',
                    content: `Rate the semantic similarity between these two answers on a scale of 0 to 1, where 1 means identical meaning and 0 means completely unrelated. Only respond with a number between 0 and 1.\n\nAnswer 1: "${answer1}"\nAnswer 2: "${answer2}"\n\nSimilarity score:`
                }],
                temperature: 0.1,
                max_tokens: 10
            })
        });
        
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content || '0';
        const score = parseFloat(text.match(/[\d.]+/)?.[0] || '0');
        return Math.min(1, Math.max(0, score));
    } catch (error) {
        console.error('SwarmConnect API error:', error);
        // Fallback: simple text matching
        return answer1.toLowerCase().trim() === answer2.toLowerCase().trim() ? 1 : 0;
    }
}

// Helper: Generate random room code
function generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let code = '';
    for (let i = 0; i < 4; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
}

interface Player {
    id: string;
    name: string;
    avatar?: string;
    score: number;
    bannedUntil?: number;
    isHost?: boolean;
    gameVote?: string;
}

export const GAME_SEQUENCE: string[] = ['TRIVIA', 'BRAIN_BURST', 'GLOBAL_AVERAGES', 'SKILL_SHOWDOWN', 'AI_MASHUP'];

interface GameState {
    roomCode: string;
    hostId: string | null;
    players: Record<string, Player>;
    status: 'LOBBY' | 'GAME_SELECT' | 'PLAYING' | 'RESULTS';
    currentGame?: 'TRIVIA' | '2TRUTHS' | 'HOT_TAKES' | 'POLL' | 'BUZZ_IN' | 'WORD_RACE' | 'REACTION' | 'EMOJI_STORY' | 'BLUFF' | 'THIS_OR_THAT' | 'SPEED_DRAW' | 'CHAIN_REACTION' | 'MIND_MELD' | 'COMPETE' | 'BRAIN_BURST' | 'GLOBAL_AVERAGES' | 'SKILL_SHOWDOWN' | 'AI_MASHUP';
    currentSequenceIndex?: number;
    gameData?: any;
    gameVotes: Record<string, number>;
    timer?: number;
    leaderboard: { name: string; score: number }[];
}

let gameState: GameState = {
    roomCode: generateRoomCode(),
    hostId: null,
    players: {},
    status: 'LOBBY',
    gameVotes: {},
    leaderboard: [],
};

// Timer management
let currentTimer: NodeJS.Timeout | null = null;

function startTimer(seconds: number, onComplete: () => void) {
    if (currentTimer) clearTimeout(currentTimer);
    gameState.timer = seconds;
    io.emit('gameState', gameState);

    const tick = () => {
        if (gameState.timer && gameState.timer > 0) {
            gameState.timer--;
            io.emit('timer', gameState.timer);
            if (gameState.timer > 0) {
                currentTimer = setTimeout(tick, 1000);
            } else {
                onComplete();
            }
        }
    };
    currentTimer = setTimeout(tick, 1000);
}

function updateLeaderboard() {
    gameState.leaderboard = Object.values(gameState.players)
        .map(p => ({ name: p.name, score: p.score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);
}

// --- CONTENT LIBRARIES ---
const TRIVIA_CATEGORIES: Record<string, { q: string; a: string[]; correct: number }[]> = {
    "General": [
        { q: "What is the capital of Australia?", a: ["Sydney", "Melbourne", "Canberra", "Perth"], correct: 2 },
        { q: "Which planet is known as the Red Planet?", a: ["Venus", "Jupiter", "Mars", "Saturn"], correct: 2 },
        { q: "What does HTML stand for?", a: ["Hyper Text Markup Language", "High Tech Modern Life", "Hyperlinks and Text Markup Language", "Home Tool Markup Language"], correct: 0 },
        { q: "Where is the Eiffel Tower located?", a: ["London", "Berlin", "Paris", "Rome"], correct: 2 },
        { q: "Which is the largest ocean?", a: ["Atlantic", "Indian", "Arctic", "Pacific"], correct: 3 },
    ],
    "Pop Culture": [
        { q: "What is the highest grossing media franchise of all time?", a: ["Star Wars", "Marvel", "Pokemon", "Mickey Mouse"], correct: 2 },
        { q: "Which artist released the album 'Midnights' in 2022?", a: ["Taylor Swift", "Adele", "Beyonce", "Harry Styles"], correct: 0 },
        { q: "In 'The Office', what is the name of Dwight's beet farm?", a: ["Schrute Farms", "Beet Haven", "Dwight's Dirt", "The Root"], correct: 0 },
        { q: "What is the name of the fictional kingdom in 'Frozen'?", a: ["Agrabah", "Arendelle", "Genovia", "Far Far Away"], correct: 1 },
        { q: "Who played the character of Iron Man?", a: ["Chris Evans", "Robert Downey Jr.", "Chris Pratt", "Tom Hiddleston"], correct: 1 },
    ],
    "Science & Tech": [
        { q: "Which gas do plants absorb?", a: ["Oxygen", "Nitrogen", "Carbon Dioxide", "Helium"], correct: 2 },
        { q: "What is the hardest natural substance?", a: ["Gold", "Iron", "Diamond", "Platinum"], correct: 2 },
        { q: "What does DNA stand for?", a: ["Deoxyribonucleic Acid", "Dioxin Natural Acid", "Dynamic Neural Acid", "Digital Network Array"], correct: 0 },
        { q: "Which element has the chemical symbol 'O'?", a: ["Gold", "Silver", "Oxygen", "Iron"], correct: 2 },
        { q: "How many bones does an adult human have?", a: ["106", "156", "206", "306"], correct: 2 },
    ],
    "History & Geo": [
        { q: "What year did the Titanic sink?", a: ["1912", "1905", "1920", "1899"], correct: 0 },
        { q: "Which country is shaped like a boot?", a: ["France", "Spain", "Italy", "Greece"], correct: 2 },
        { q: "Who was the first person to walk on the moon?", a: ["Buzz Aldrin", "Neil Armstrong", "Yuri Gagarin", "Michael Collins"], correct: 1 },
        { q: "What is the smallest country in the world?", a: ["Monaco", "Vatican City", "Nauru", "Malta"], correct: 1 },
        { q: "Which ancient civilization built the pyramids of Giza?", a: ["Mayan", "Roman", "Egyptian", "Aztec"], correct: 2 },
    ],
    "Food & Drink": [
        { q: "Which fruit has its seeds on the outside?", a: ["Apple", "Banana", "Strawberry", "Kiwi"], correct: 2 },
        { q: "What is the main ingredient in hummus?", a: ["Lentils", "Black Beans", "Chickpeas", "Edamame"], correct: 2 },
        { q: "What is sushi traditionally wrapped in?", a: ["Lettuce", "Seaweed", "Rice Paper", "Tortilla"], correct: 1 },
        { q: "Which country invented ice cream?", a: ["Italy", "France", "China", "USA"], correct: 2 },
        { q: "What is the most stolen food in the world?", a: ["Candy", "Bread", "Cheese", "Meat"], correct: 2 },
    ],
    "Sports": [
        { q: "How many rings are on the Olympic flag?", a: ["3", "4", "5", "6"], correct: 2 },
        { q: "Which sport is played at Wimbledon?", a: ["Golf", "Cricket", "Tennis", "Rugby"], correct: 2 },
        { q: "In which sport would you use a 'shuttlecock'?", a: ["Badminton", "Squash", "Tennis", "Lacrosse"], correct: 0 },
        { q: "Who has won the most Ballon d'Or awards?", a: ["Cristiano Ronaldo", "Lionel Messi", "Pele", "Zinedine Zidane"], correct: 1 },
        { q: "What is the maximum score possible in a single frame of bowling?", a: ["10", "20", "30", "50"], correct: 2 },
    ],
    "Movies & TV": [
        { q: "Which movie won the first ever Academy Award for Best Picture?", a: ["The Jazz Singer", "Wings", "Sunrise", "Metropolis"], correct: 1 },
        { q: "What is the name of the main protagonist in 'Die Hard'?", a: ["Jack Traven", "John McClane", "Ethan Hunt", "Jason Bourne"], correct: 1 },
        { q: "Which TV show features a character named Eleven?", a: ["Stranger Things", "Lost", "Black Mirror", "Dark"], correct: 0 },
        { q: "In 'Star Wars', what is the name of Han Solo's ship?", a: ["Enterprise", "Serenity", "Millennium Falcon", "Discovery"], correct: 2 },
        { q: "Who directed 'Jurassic Park'?", a: ["James Cameron", "Steven Spielberg", "George Lucas", "Christopher Nolan"], correct: 1 },
    ],
};

const TRIVIA_QUESTIONS = TRIVIA_CATEGORIES["General"]; // Default for legacy code

const POLL_PROMPTS = [
    "Who would survive the longest in a zombie apocalypse?",
    "Who is mostly likely to become a billionaire?",
    "Who spends the most time on their phone?",
    "Who is the worst driver?",
    "Who would accidentally join a cult?",
    "Who has the best fashion sense?",
    "Who is the clumsiest?",
    "Who talks the loudest?",
    "Who is most likely to become famous?",
    "Who gives the best advice?",
    "Who is the pickiest eater?",
    "Who would die first in a horror movie?",
    "Who is most likely to forget their own birthday?",
    "Who is the best cook?",
    "Who laughs at the worst times?",
    "Who is secretly a superhero?"
];

const WORD_RACE_CATEGORIES = [
    "Animals", "Fruits", "Countries", "Brands", "Movies", "Colors", "Sports",
    "Vegetables", "Cities", "Cars", "Body Parts", "Jobs", "Clothes",
    "Furniture", "Tools", "Instruments", "Toys", "Drinks", "Flowers"
];

// Brain Burst — Millionaire-style trivia (50 fun questions, escalating tiers)
const BRAIN_BURST_QUESTIONS = [
    // Pop Culture & General Fun (Tier 1-5)
    { q: "What is the highest grossing media franchise of all time?", a: ["Star Wars", "Marvel Cinematic Universe", "Pokemon", "Mickey Mouse"], correct: 2 },
    { q: "Which of these animals is legally allowed to be mayor of a town in the US?", a: ["A Cat", "A Dog", "A Goat", "All of the Above"], correct: 3 },
    { q: "What is the tiny piece of plastic at the end of a shoelace called?", a: ["Aglet", "Grommet", "Ferrule", "Flange"], correct: 0 },
    { q: "Which of these is NOT a real flavor of Doritos ever released?", a: ["Mountain Dew", "Clam Chowder", "Late Night Cheeseburger", "Spicy Watermelon"], correct: 3 },
    { q: "In the game Monopoly, what is the name of the mascot character?", a: ["Rich Uncle Pennybags", "Mr. Monopoly", "Milburn Pennybags", "Arthur Property"], correct: 2 },
    { q: "What is the fear of being without your mobile phone called?", a: ["Telephobia", "Phonophobia", "Nomophobia", "Cellophobia"], correct: 2 },
    { q: "Which US state's name ends in three consecutive vowels?", a: ["Hawaii", "Ohio", "Iowa", "None of them"], correct: 0 },
    { q: "What was the original color of the Statue of Liberty?", a: ["Green", "Copper", "Gold", "White"], correct: 1 },
    { q: "Which of these is a real animal?", a: ["Jackalope", "Drop Bear", "Binturong", "Snipe"], correct: 2 },
    { q: "What is the main ingredient in the popular Middle Eastern dip, hummus?", a: ["Lentils", "Black Beans", "Chickpeas", "Edamame"], correct: 2 },
    { q: "What is the only state in the US that does not participate in Daylight Saving Time across the whole state?", a: ["Arizona", "Hawaii", "Both Arizona and Hawaii", "None, they all do"], correct: 2 },
    { q: "Which planet is known as the 'Morning Star' or 'Evening Star'?", a: ["Mars", "Venus", "Mercury", "Jupiter"], correct: 1 },

    // Medium-Easy (Tier 4-6)
    { q: "What is the largest planet in our solar system?", a: ["Mars", "Saturn", "Jupiter", "Neptune"], correct: 2 },
    { q: "Which country is shaped like a boot?", a: ["France", "Spain", "Italy", "Greece"], correct: 2 },
    { q: "What is baby kangaroo called?", a: ["Cub", "Joey", "Kit", "Pup"], correct: 1 },
    { q: "How many bones does an adult human have?", a: ["106", "156", "206", "306"], correct: 2 },
    { q: "What is the hardest rock?", a: ["Granite", "Diamond", "Marble", "Quartz"], correct: 1 },
    { q: "Which ocean is the biggest?", a: ["Atlantic", "Indian", "Pacific", "Arctic"], correct: 2 },
    { q: "What gas do we breathe in?", a: ["Carbon Dioxide", "Nitrogen", "Oxygen", "Helium"], correct: 2 },
    { q: "How many continents are there?", a: ["5", "6", "7", "8"], correct: 2 },
    { q: "What is the tallest animal?", a: ["Elephant", "Giraffe", "Horse", "Camel"], correct: 1 },
    { q: "Who wrote 'Romeo and Juliet'?", a: ["Charles Dickens", "William Shakespeare", "Jane Austen", "Mark Twain"], correct: 1 },
    { q: "What do pandas eat?", a: ["Bamboo", "Fish", "Berries", "Insects"], correct: 0 },
    { q: "Which insect is known for making silk?", a: ["Spider", "Silkworm", "Beetle", "Ant"], correct: 1 },

    // Medium (Tier 7-9)
    { q: "Which planet is closest to the Sun?", a: ["Venus", "Earth", "Mercury", "Mars"], correct: 2 },
    { q: "What is the fastest bird?", a: ["Eagle", "Peregrine Falcon", "Hawk", "Ostrich"], correct: 1 },
    { q: "In which city is the Eiffel Tower?", a: ["London", "Rome", "Berlin", "Paris"], correct: 3 },
    { q: "What is a group of lions called?", a: ["Pack", "Herd", "Pride", "Flock"], correct: 2 },
    { q: "How many Harry Potter books are there?", a: ["5", "6", "7", "8"], correct: 2 },
    { q: "What is sushi traditionally wrapped in?", a: ["Lettuce", "Seaweed", "Rice Paper", "Tortilla"], correct: 1 },
    { q: "Which superhero is from Wakanda?", a: ["Iron Man", "Black Panther", "Spider-Man", "Thor"], correct: 1 },
    { q: "What is the currency of Japan?", a: ["Won", "Yuan", "Yen", "Dollar"], correct: 2 },
    { q: "How many teeth does an adult human normally have?", a: ["28", "30", "32", "36"], correct: 2 },
    { q: "What is the world's largest desert?", a: ["Sahara", "Gobi", "Antarctic", "Arabian"], correct: 2 },
    { q: "Which artist painted the Mona Lisa?", a: ["Michelangelo", "Vincent van Gogh", "Leonardo da Vinci", "Pablo Picasso"], correct: 2 },
    { q: "What is the rarest blood type?", a: ["O-", "B-", "AB-", "A-"], correct: 2 },

    // Medium-Hard (Tier 10-12)
    { q: "What year did the first iPhone come out?", a: ["2005", "2006", "2007", "2008"], correct: 2 },
    { q: "Which country has the most people?", a: ["USA", "India", "China", "Indonesia"], correct: 1 },
    { q: "What is the smallest country in the world?", a: ["Monaco", "Vatican City", "Nauru", "Malta"], correct: 1 },
    { q: "How many rings are on the Olympic flag?", a: ["3", "4", "5", "6"], correct: 2 },
    { q: "What element does 'Au' represent?", a: ["Silver", "Aluminum", "Gold", "Argon"], correct: 2 },
    { q: "Which animal can sleep for 3 years?", a: ["Sloth", "Snail", "Bear", "Koala"], correct: 1 },
    { q: "What is the longest river in the world?", a: ["Amazon", "Nile", "Mississippi", "Yangtze"], correct: 1 },
    { q: "What does DNA stand for?", a: ["Deoxyribonucleic Acid", "Dioxin Natural Acid", "Dynamic Neural Acid", "Digital Network Array"], correct: 0 },
    { q: "Which planet has the most moons?", a: ["Jupiter", "Saturn", "Uranus", "Neptune"], correct: 1 },
    { q: "What is the national animal of Scotland?", a: ["Dragon", "Lion", "Unicorn", "Griffin"], correct: 2 },
    { q: "What is the only mammal capable of sustained flight?", a: ["Flying Squirrel", "Bat", "Lemur", "Sugar Glider"], correct: 1 },
    { q: "What temperature does water boil at in Fahrenheit?", a: ["100", "150", "212", "300"], correct: 2 },

    // Hard (Tier 13-15)
    { q: "What is a group of flamingos called?", a: ["Flock", "Flamboyance", "Colony", "Brigade"], correct: 1 },
    { q: "Which fruit has the most seeds?", a: ["Watermelon", "Pomegranate", "Strawberry", "Kiwi"], correct: 2 },
    { q: "What color are aircraft black boxes?", a: ["Black", "Orange", "Yellow", "Red"], correct: 1 },
    { q: "How long is a goldfish's memory?", a: ["3 seconds", "Months", "1 minute", "1 hour"], correct: 1 },
    { q: "Which country invented ice cream?", a: ["Italy", "France", "China", "USA"], correct: 2 },
    { q: "What is the fear of long words called?", a: ["Logophobia", "Hippopotomonstrosesquipedaliophobia", "Sesquiphobia", "Verbophobia"], correct: 1 },
    { q: "How many hearts does an octopus have?", a: ["1", "2", "3", "4"], correct: 2 },
    { q: "What was the first toy advertised on TV?", a: ["Barbie", "Mr. Potato Head", "Slinky", "LEGO"], correct: 1 },
    { q: "Which Disney princess has a raccoon friend?", a: ["Rapunzel", "Pocahontas", "Moana", "Mulan"], correct: 1 },
    { q: "What is the most stolen food in the world?", a: ["Candy", "Bread", "Cheese", "Meat"], correct: 2 },
    { q: "How many times does the heart beat per day on average?", a: ["10,000", "50,000", "100,000", "500,000"], correct: 2 },
    { q: "What geometric shape is generally used for stop signs?", a: ["Hexagon", "Octagon", "Decagon", "Pentagon"], correct: 1 },
    { q: "What is the only metal that is liquid at room temperature?", a: ["Lead", "Iron", "Zinc", "Mercury"], correct: 3 },
    { q: "What was the first feature-length animated movie ever released?", a: ["Fantasia", "Bambi", "Snow White", "Pinocchio"], correct: 2 },

    // Extreme (Tier 16-18)
    { q: "What is the capital city of Mongolia?", a: ["Ulaanbaatar", "Astana", "Tashkent", "Bishkek"], correct: 0 },
    { q: "What is the rarest naturally occurring element on Earth?", a: ["Astatine", "Francium", "Promethium", "Technetium"], correct: 0 },
    { q: "Who was the Byzantine Emperor during the Nika Riots?", a: ["Justinian I", "Constantine the Great", "Heraclius", "Basil II"], correct: 0 },
    { q: "What is the heaviest naturally occurring element by atomic weight?", a: ["Uranium", "Plutonium", "Thorium", "Lead"], correct: 0 },
    { q: "In Greek mythology, who was the muse of history?", a: ["Clio", "Calliope", "Thalia", "Melpomene"], correct: 0 },
    { q: "Which composer wrote the 'Moonlight Sonata'?", a: ["Ludwig van Beethoven", "Wolfgang Amadeus Mozart", "Johann Sebastian Bach", "Frédéric Chopin"], correct: 0 },
    { q: "What is the main language spoken in Andorra?", a: ["Catalan", "Spanish", "French", "Andorran"], correct: 0 },
    { q: "Who discovered the neutron?", a: ["James Chadwick", "Niels Bohr", "Ernest Rutherford", "J.J. Thomson"], correct: 0 },
    { q: "What is the longest bone in the human body?", a: ["Femur", "Tibia", "Fibula", "Humerus"], correct: 0 },
    { q: "Which pharaoh's tomb was discovered by Howard Carter in 1922?", a: ["Tutankhamun", "Ramses II", "Khufu", "Akhenaten"], correct: 0 },

    // Master (Tier 19-21)
    { q: "What is the deepest known point in the Earth's oceans?", a: ["Mariana Trench", "Tonga Trench", "Philippine Trench", "Kermadec Trench"], correct: 0 },
    { q: "What is the only even prime number?", a: ["2", "4", "6", "8"], correct: 0 },
    { q: "Who authored the philosophical work 'Critique of Pure Reason'?", a: ["Immanuel Kant", "Friedrich Nietzsche", "Rene Descartes", "John Locke"], correct: 0 },
    { q: "What is the chemical symbol for Tungsten?", a: ["W", "Tu", "Tn", "Tg"], correct: 0 },
    { q: "What year did the Ottoman Empire officially end?", a: ["1922", "1918", "1920", "1925"], correct: 0 },
    { q: "Who is the longest-reigning monarch in world history (verifiable)?", a: ["Louis XIV of France", "Queen Elizabeth II", "King Bhumibol Adulyadej", "Emperor Franz Joseph I"], correct: 0 },
    { q: "Which planet in our solar system has the shortest day?", a: ["Jupiter", "Saturn", "Neptune", "Uranus"], correct: 0 },
    { q: "What is the highest grossing movie of all time (as of 2024 unadjusted)?", a: ["Avatar", "Avengers: Endgame", "Titanic", "Star Wars: The Force Awakens"], correct: 0 },
    { q: "Who was the first woman to win a Nobel Prize?", a: ["Marie Curie", "Rosalind Franklin", "Ada Lovelace", "Jane Goodall"], correct: 0 },
    { q: "What is the smallest bone in the human body?", a: ["Stapes", "Incus", "Malleus", "Pisiform"], correct: 0 },

    // Grandmaster (Tier 22-25)
    { q: "What is the most abundant gas in the Earth's atmosphere?", a: ["Nitrogen", "Oxygen", "Argon", "Carbon Dioxide"], correct: 0 },
    { q: "Who painted 'The Persistence of Memory'?", a: ["Salvador Dalí", "Pablo Picasso", "Vincent van Gogh", "Claude Monet"], correct: 0 },
    { q: "What is the capital of Burkina Faso?", a: ["Ouagadougou", "Bamako", "Niamey", "Dakar"], correct: 0 },
    { q: "Which element has the highest melting point?", a: ["Tungsten", "Carbon", "Rhenium", "Osmium"], correct: 0 },
    { q: "Who was the first Roman Emperor?", a: ["Augustus", "Julius Caesar", "Nero", "Caligula"], correct: 0 },
    { q: "What is the name of the largest moon of Saturn?", a: ["Titan", "Enceladus", "Europa", "Ganymede"], correct: 0 },
    { q: "In what year was the Magna Carta signed?", a: ["1215", "1066", "1314", "1415"], correct: 0 },
    { q: "What is the hardest natural substance known?", a: ["Lonsdaleite", "Diamond", "Wurtzite Boron Nitride", "Graphene"], correct: 1 },
    { q: "Who wrote 'One Hundred Years of Solitude'?", a: ["Gabriel García Márquez", "Jorge Luis Borges", "Julio Cortázar", "Mario Vargas Llosa"], correct: 0 },
    { q: "What is the speed of light in a vacuum (approx)?", a: ["299,792 km/s", "300,000 km/s", "290,000 km/s", "310,000 km/s"], correct: 0 },

    // Demigod (Adding buffer for Random Shuffle length)
    { q: "What is the name of the first artificial Earth satellite?", a: ["Sputnik 1", "Explorer 1", "Vanguard 1", "Luna 1"], correct: 0 },
    { q: "Who discovered penicillin?", a: ["Alexander Fleming", "Louis Pasteur", "Joseph Lister", "Robert Koch"], correct: 0 },
    { q: "What is the largest organ in the human body?", a: ["Skin", "Liver", "Brain", "Heart"], correct: 0 },
    { q: "Which animal has the largest brain relative to its body size?", a: ["Sperm Whale", "Dolphin", "Human", "Elephant"], correct: 0 },
    { q: "What is the boiling point of liquid nitrogen?", a: ["-196 °C", "-273 °C", "-100 °C", "-50 °C"], correct: 0 },
    { q: "Who was the first human to journey into outer space?", a: ["Yuri Gagarin", "Neil Armstrong", "Buzz Aldrin", "Alan Shepard"], correct: 0 },
    { q: "What is the most spoken language of the world?", a: ["Mandarin Chinese", "English", "Spanish", "Hindi"], correct: 1 },
    { q: "Which country is the largest in the world by land area?", a: ["Russia", "Canada", "China", "USA"], correct: 0 },
    { q: "What is the highest mountain in the world?", a: ["Mount Everest", "K2", "Kangchenjunga", "Lhotse"], correct: 0 },
    { q: "Who is known as the 'Father of Computer Science'?", a: ["Alan Turing", "Charles Babbage", "John von Neumann", "Ada Lovelace"], correct: 0 },

    // Mythological & Legendary (Buffer for 35)
    { q: "What is the name of King Arthur's sword?", a: ["Excalibur", "Caliburn", "Durandal", "Joyeuse"], correct: 0 },
    { q: "Who was the Greek god of the underworld?", a: ["Zeus", "Poseidon", "Ares", "Hades"], correct: 3 },
    { q: "What creature has the head of an eagle and the body of a lion?", a: ["Griffin", "Chimera", "Manticore", "Sphinx"], correct: 0 },
    { q: "Who was the Norse god of thunder?", a: ["Odin", "Loki", "Thor", "Tyr"], correct: 2 },
    { q: "What is the Japanese equivalent of a dragon called?", a: ["Ryu", "Kappa", "Oni", "Kitsune"], correct: 0 },
    { q: "What legendary city is said to be lost underwater?", a: ["El Dorado", "Atlantis", "Shangri-La", "Camelot"], correct: 1 },
    { q: "Who was the Roman goddess of love and beauty?", a: ["Juno", "Minerva", "Venus", "Diana"], correct: 2 },
    { q: "What mythical creature rises from its own ashes?", a: ["Dragon", "Phoenix", "Pegasus", "Unicorn"], correct: 1 },
    { q: "Who was the hero of the epic poem 'The Odyssey'?", a: ["Achilles", "Hector", "Aeneas", "Odysseus"], correct: 3 },
    { q: "What monster did Perseus defeat using a mirrored shield?", a: ["Chimera", "Minotaur", "Medusa", "Hydra"], correct: 2 },
];

const BRAIN_BURST_TIERS = [
    { level: 1, prize: '50 PTS', points: 50 },
    { level: 2, prize: '100 PTS', points: 100 },
    { level: 3, prize: '150 PTS', points: 150 },
    { level: 4, prize: '200 PTS', points: 200 },
    { level: 5, prize: '250 PTS', points: 250 },
    { level: 6, prize: '300 PTS', points: 300 },
    { level: 7, prize: '350 PTS', points: 350 },
    { level: 8, prize: '400 PTS', points: 400 },
    { level: 9, prize: '450 PTS', points: 450 },
    { level: 10, prize: '500 PTS', points: 500 },
    { level: 11, prize: '550 PTS', points: 550 },
    { level: 12, prize: '600 PTS', points: 600 },
    { level: 13, prize: '650 PTS', points: 650 },
    { level: 14, prize: '700 PTS', points: 700 },
    { level: 15, prize: '750 PTS', points: 750 },
    { level: 16, prize: '800 PTS', points: 800 },
    { level: 17, prize: '850 PTS', points: 850 },
    { level: 18, prize: '900 PTS', points: 900 },
    { level: 19, prize: '950 PTS', points: 950 },
    { level: 20, prize: '1000 PTS', points: 1000 },
    { level: 21, prize: '1050 PTS', points: 1050 },
    { level: 22, prize: '1100 PTS', points: 1100 },
    { level: 23, prize: '1150 PTS', points: 1150 },
    { level: 24, prize: '1200 PTS', points: 1200 },
    { level: 25, prize: '1250 PTS', points: 1250 },
    { level: 26, prize: '1300 PTS', points: 1300 },
    { level: 27, prize: '1350 PTS', points: 1350 },
    { level: 28, prize: '1400 PTS', points: 1400 },
    { level: 29, prize: '1450 PTS', points: 1450 },
    { level: 30, prize: '1500 PTS', points: 1500 },
    { level: 31, prize: '1550 PTS', points: 1550 },
    { level: 32, prize: '1600 PTS', points: 1600 },
    { level: 33, prize: '1650 PTS', points: 1650 },
    { level: 34, prize: '1700 PTS', points: 1700 },
    { level: 35, prize: '1750 PTS', points: 1750 },
];

const GLOBAL_AVERAGES_QUESTIONS = [
    { q: "What percentage of the world's population is left-handed?", correct: 10 },
    { q: "What percentage of people have never seen snow in real life?", correct: 50 },
    { q: "What percentage of the human body is made of water?", correct: 60 },
    { q: "What percentage of people admit to checking their phones on the toilet?", correct: 75 },
    { q: "What percentage of people can roll their tongues?", correct: 70 },
    { q: "What percentage of the world's surface is covered by water?", correct: 71 },
    { q: "What percentage of people have brown eyes?", correct: 79 },
    { q: "What percentage of New Year's resolutions fail by February?", correct: 80 },
    { q: "What percentage of communication is non-verbal?", correct: 93 },
    { q: "What percentage of Americans drink coffee daily?", correct: 62 },
    { q: "What percentage of the world's population lives in the Northern Hemisphere?", correct: 90 },
    { q: "What percentage of DNA do humans share with chimpanzees?", correct: 98 },
    { q: "What percentage of the universe is made up of dark energy?", correct: 68 },
    { q: "What percentage of adults sleep with a stuffed animal?", correct: 40 },
    { q: "What percentage of start-up businesses fail within the first year?", correct: 20 },
    { q: "What percentage of people have a fear of public speaking?", correct: 75 },
    { q: "What percentage of people own a smartphone globally?", correct: 85 },
    { q: "What percentage of the brain is water?", correct: 73 },
    { q: "What percentage of millionaires are self-made?", correct: 80 },
    { q: "What percentage of people snooze their alarms at least once?", correct: 57 }
];

const revealGlobalAveragesLogic = () => {
    if (gameState.currentGame !== 'GLOBAL_AVERAGES' || gameState.gameData?.phase !== 'WAITING') return;

    gameState.gameData.phase = 'REVEAL';

    const correct = gameState.gameData.correct;
    const differences = Object.entries(gameState.gameData.guesses).map(([pid, guess]: [string, any]) => ({
        pid, diff: Math.abs(guess - correct)
    }));

    // Sort by closest to correct answer
    differences.sort((a, b) => a.diff - b.diff);

    const pointsDistribution = [200, 150, 100, 50]; // 1st, 2nd, 3rd, 4th place
    differences.forEach((result, idx) => {
        const pts = pointsDistribution[idx] || 10;
        if (gameState.players[result.pid]) {
            gameState.players[result.pid].score += pts;
        }
        if (idx === 0) {
            gameState.gameData.closestPid = result.pid;
            gameState.gameData.pointsAwarded = pts;
        }
    });

    updateLeaderboard();
    io.emit('gameState', gameState);

    // Auto-Next Timer (10 Seconds total)
    setTimeout(() => {
        if (gameState.currentGame === 'GLOBAL_AVERAGES' && gameState.gameData?.phase === 'REVEAL') {
            if (gameState.gameData.round < 5) {
                // Next Round Routine
                const question = GLOBAL_AVERAGES_QUESTIONS[Math.floor(Math.random() * GLOBAL_AVERAGES_QUESTIONS.length)];
                gameState.gameData = {
                    phase: 'WAITING',
                    round: gameState.gameData.round + 1,
                    question: question.q,
                    correct: question.correct,
                    guesses: {},
                    timerEnd: Date.now() + 30000,
                    submissionCount: 0,
                    totalPlayers: Object.values(gameState.players).filter(p => !p.isHost).length,
                };
                io.emit('gameState', gameState);

                // Auto-Reveal Timer for the new round (30s)
                const currentRound = gameState.gameData.round;
                setTimeout(() => {
                    if (gameState.currentGame === 'GLOBAL_AVERAGES' && gameState.gameData?.phase === 'WAITING' && gameState.gameData?.round === currentRound) {
                        revealGlobalAveragesLogic();
                    }
                }, 30000);
            } else {
                // Game complete — go to RESULTS
                gameState.status = 'RESULTS';
                updateLeaderboard();
                io.emit('gameState', gameState);
            }
        }
    }, 10000);
};

// --- SKILL SHOWDOWN CHALLENGE DEFINITIONS ---
const SKILL_SHOWDOWN_CHALLENGES = [
    { type: 'CIRCLE_DRAW', title: '🎯 Perfect Circle', instruction: 'Draw the most perfect circle you can!', timeLimit: 15 },
    { type: 'MEMORY_GRID', title: '🧠 Memory Grid', instruction: 'Memorize the pattern, then recreate it!', timeLimit: 18, gridSize: 4, litCount: 6 },
    { type: 'TEMPO_TAP', title: '⏱️ Tempo Tap', instruction: 'Tap to the beat! Keep a steady rhythm.', timeLimit: 15, targetBPM: 120 },
    { type: 'COLOR_MATCH', title: '🎨 Color Match', instruction: 'Match the target color as closely as possible!', timeLimit: 15 },
    { type: 'ANGLE_GUESS', title: '📐 Angle Guess', instruction: 'Estimate the angle shown on screen!', timeLimit: 12 },
];

const startSkillShowdown = () => {
    const challenge = SKILL_SHOWDOWN_CHALLENGES[0];
    let challengeData: any = { ...challenge };

    // Generate challenge-specific data
    if (challenge.type === 'MEMORY_GRID') {
        const grid = Array(16).fill(false);
        const indices: number[] = [];
        while (indices.length < (challenge.litCount || 6)) {
            const idx = Math.floor(Math.random() * 16);
            if (!indices.includes(idx)) { indices.push(idx); grid[idx] = true; }
        }
        challengeData.grid = grid;
    } else if (challenge.type === 'COLOR_MATCH') {
        challengeData.targetColor = {
            r: Math.floor(Math.random() * 200) + 30,
            g: Math.floor(Math.random() * 200) + 30,
            b: Math.floor(Math.random() * 200) + 30,
        };
    } else if (challenge.type === 'ANGLE_GUESS') {
        challengeData.targetAngle = Math.floor(Math.random() * 340) + 10; // 10-350 degrees
    }

    gameState.gameData = {
        phase: 'PREVIEW',
        challengeIndex: 0,
        challenge: challengeData,
        submissions: {},
        scores: {},
    };
    io.emit('gameState', gameState);

    // After 3s preview, switch to PLAYING
    setTimeout(() => {
        if (gameState.currentGame === 'SKILL_SHOWDOWN' && gameState.gameData?.phase === 'PREVIEW' && gameState.gameData?.challengeIndex === 0) {
            gameState.gameData.phase = 'PLAYING';
            io.emit('gameState', gameState);

            // Auto-close after timeLimit
            setTimeout(() => {
                if (gameState.currentGame === 'SKILL_SHOWDOWN' && gameState.gameData?.phase === 'PLAYING' && gameState.gameData?.challengeIndex === 0) {
                    scoreAndRevealSkillShowdown();
                }
            }, (challengeData.timeLimit || 10) * 1000);
        }
    }, 3000);
};

const scoreAndRevealSkillShowdown = () => {
    if (gameState.currentGame !== 'SKILL_SHOWDOWN' || gameState.gameData?.phase !== 'PLAYING') return;

    gameState.gameData.phase = 'REVEAL';
    const challenge = gameState.gameData.challenge;
    const submissions = gameState.gameData.submissions;

    // Score each player based on challenge type
    const playerScores: Record<string, number> = {};

    Object.entries(submissions).forEach(([pid, data]: [string, any]) => {
        let score = 0;
        switch (challenge.type) {
            case 'CIRCLE_DRAW': {
                // Score is the circularity value (0-100) sent by the client
                score = Math.round(Math.max(0, Math.min(100, data.circularity || 0)));
                break;
            }
            case 'MEMORY_GRID': {
                // Score = number of correct tiles out of gridSize^2
                const correct = challenge.grid;
                const player = data.grid || [];
                let matches = 0;
                for (let i = 0; i < 16; i++) {
                    if (correct[i] === (player[i] || false)) matches++;
                }
                score = Math.round((matches / 16) * 100);
                break;
            }
            case 'TEMPO_TAP': {
                // Score = consistency (0-100) from client
                score = Math.round(Math.max(0, Math.min(100, data.consistency || 0)));
                break;
            }
            case 'COLOR_MATCH': {
                // Score = inverse color distance
                const target = challenge.targetColo