// LOCAL CONTENT BANKS — the anti-hang fix.
// Every new game pulls its core gameplay content from these banks. No network,
// no AI on the critical path, so a game can NEVER hang waiting on Gemini/Polly.

export function pick<T>(arr: T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
}

export function sample<T>(arr: T[], count: number): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, Math.min(count, copy.length));
}

export function shuffle<T>(arr: T[]): T[] {
    return sample(arr, arr.length);
}

// ── ACRONYM MAYHEM ──
export const ACRONYMS: { acronym: string; real: string }[] = [
    { acronym: 'LOL', real: 'Laughing Out Loud' },
    { acronym: 'NASA', real: 'National Aeronautics and Space Administration' },
    { acronym: 'SCUBA', real: 'Self-Contained Underwater Breathing Apparatus' },
    { acronym: 'WIFI', real: 'Wireless Fidelity (kind of — it actually means nothing official!)' },
    { acronym: 'PIN', real: 'Personal Identification Number' },
    { acronym: 'GIF', real: 'Graphics Interchange Format' },
    { acronym: 'SPAM', real: 'Spiced Ham' },
    { acronym: 'TASER', real: 'Thomas A. Swift Electric Rifle' },
    { acronym: 'LASER', real: 'Light Amplification by Stimulated Emission of Radiation' },
    { acronym: 'SWAT', real: 'Special Weapons And Tactics' },
    { acronym: 'BRB', real: 'Be Right Back' },
    { acronym: 'FOMO', real: 'Fear Of Missing Out' },
    { acronym: 'ASAP', real: 'As Soon As Possible' },
    { acronym: 'DIY', real: 'Do It Yourself' },
    { acronym: 'GOAT', real: 'Greatest Of All Time' },
    { acronym: 'YOLO', real: 'You Only Live Once' },
    { acronym: 'TGIF', real: 'Thank God It\'s Friday' },
    { acronym: 'TBH', real: 'To Be Honest' },
    { acronym: 'IDK', real: 'I Don\'t Know' },
    { acronym: 'SMH', real: 'Shaking My Head' },
    { acronym: 'BFF', real: 'Best Friends Forever' },
    { acronym: 'FBI', real: 'Federal Bureau of Investigation' },
    { acronym: 'CIA', real: 'Central Intelligence Agency' },
    { acronym: 'HTML', real: 'HyperText Markup Language' },
    { acronym: 'URL', real: 'Uniform Resource Locator' },
    { acronym: 'USB', real: 'Universal Serial Bus' },
    { acronym: 'RAM', real: 'Random Access Memory' },
    { acronym: 'PDF', real: 'Portable Document Format' },
    { acronym: 'BBC', real: 'British Broadcasting Corporation' },
    { acronym: 'CNN', real: 'Cable News Network' },
    { acronym: 'NBA', real: 'National Basketball Association' },
    { acronym: 'NFL', real: 'National Football League' },
    { acronym: 'PhD', real: 'Doctor of Philosophy' },
    { acronym: 'MD', real: 'Doctor of Medicine' },
    { acronym: 'DJ', real: 'Disc Jockey' },
    { acronym: 'MC', real: 'Master of Ceremonies' },
    { acronym: 'CEO', real: 'Chief Executive Officer' },
    { acronym: 'CFO', real: 'Chief Financial Officer' },
    { acronym: 'VIP', real: 'Very Important Person' },
    { acronym: 'RSVP', real: 'Respondez S\'il Vous Plait (Please Respond)' },
];

// ── FACT OR CAP ──
export const FACTS: { setup: string; real: string }[] = [
    { setup: 'Octopuses have three hearts, and one of them stops beating when they...', real: 'swim' },
    { setup: 'Bananas are technically classified as a type of...', real: 'berry' },
    { setup: 'Honey never spoils because it has natural properties that prevent...', real: 'bacteria from growing' },
    { setup: 'Wombat poop is naturally shaped like...', real: 'cubes' },
    { setup: 'A group of flamingos is called a...', real: 'flamboyance' },
    { setup: 'The shortest war in history lasted only...', real: '38 minutes' },
    { setup: 'Cows have best friends and get stressed when they are separated from...', real: 'them' },
    { setup: 'The inventor of the frisbee was turned into a...', real: 'frisbee after he died' },
    { setup: 'Sloths can hold their breath longer than dolphins by slowing their...', real: 'heart rate' },
    { setup: 'There is a species of jellyfish that is biologically...', real: 'immortal' },
    { setup: 'The Eiffel Tower grows taller in the summer because the metal...', real: 'expands' },
    { setup: 'A day on Venus is longer than a year on Venus because it rotates so...', real: 'slowly' },
    { setup: 'Sharks existed before trees, having been around for over...', real: '400 million years' },
    { setup: 'The national animal of Scotland is the...', real: 'unicorn' },
    { setup: 'Butterflies taste with their...', real: 'feet' },
    { setup: 'Humans share about 60% of their DNA with...', real: 'bananas' },
    { setup: 'A cloud can weigh more than...', real: 'a million pounds' },
    { setup: 'The heart of a blue whale is so large that a small child could...', real: 'swim through its arteries' },
    { setup: 'Cleopatra lived closer in time to the moon landing than to the building of the...', real: 'Great Pyramid of Giza' },
    { setup: 'The surface of Mars is covered in rust, giving it its signature...', real: 'red color' },
];

// ── CAPTION CLASH ──
export const SCENARIOS: string[] = [
    'A penguin in a tuxedo giving a PowerPoint presentation to a room full of confused seals.',
    'A grandma riding a skateboard through a grocery store while holding a pineapple.',
    'A cat wearing sunglasses driving a tiny convertible past a group of jealous dogs.',
    'A dinosaur trying to use an iPhone with its tiny arms, looking deeply frustrated.',
    'A slice of pizza applying for a job at a fancy restaurant.',
    'A giraffe stuck in an elevator with a very patient tortoise.',
    'A squirrel discovering a treasure chest full of acorns in someone\'s backyard.',
    'A mime trying to order food at a drive-thru window.',
    'A toaster and a blender having an argument on a therapist\'s couch.',
    'A cactus wearing a winter coat and scarf, shivering in the desert.',
    'A rubber duck leading a yoga class for other bath toys.',
    'A moonwalking flamingo crashing a wedding reception.',
    'A sloth running a lemonade stand with a very long line of impatient customers.',
    'A T-Rex trying to parallel park a compact car.',
    'A slice of bread winning a Nobel Prize for being "toast of the town".',
    'A pigeon wearing a tiny backpack delivering mail to rooftop birdhouses.',
    'A potato running a marathon while being chased by a giant fork.',
    'A bowling ball rolling into a fancy opera during the dramatic finale.',
    'A crab DJing a beach party while other sea creatures dance in the waves.',
    'A sock puppet giving a motivational speech to a drawer full of mismatched socks.',
];

// ── PITCH PANIC ──
export const PRODUCTS: string[] = [
    'Toothpaste for dogs that freshens their breath AND makes them speak Shakespearean English',
    'A toaster that only toasts bread into the shape of your zodiac sign',
    'Waterproof socks designed specifically for walking on lava',
    'A pillow that absorbs your bad dreams and uploads them as podcast episodes',
    'A smartphone case made entirely of cheese that gets tastier with age',
    'A treadmill for pet rocks so they can finally get in shape',
    'An umbrella that rains confetti instead of keeping rain off',
    'A pair of sunglasses that make everything look like a 1980s music video',
    'A refrigerator that only stores emotions and keeps them at the perfect temperature',
    'A bicycle helmet that translates bird songs into rap lyrics in real time',
    'A blender that turns vegetables into motivational quotes instead of smoothies',
    'A doorbell that sings personalized diss tracks about your visitors',
    'A coffee mug that slowly changes color to reveal your deepest secrets',
    'A vacuum cleaner that blows glitter instead of sucking up dirt',
    'A pair of socks that always find their matching partner using GPS',
    'A notebook where everything you write becomes a viral TikTok sound',
    'A pair of scissors that can only cut through awkward silences',
    'A pair of headphones that replace all music with your grandma\'s advice',
    'A flashlight that only works when you tell it an embarrassing story',
    'A shower curtain that displays your most embarrassing Google searches',
];

// ── LIE WEAVER ──
export const STORY_OPENERS: string[] = [
    'It was a dark and stormy night when the package arrived at the old lighthouse.',
    'The last thing anyone expected at the county fair was a dragon in the pie-eating contest.',
    'Detective Mittens had solved hundreds of cases, but this one started with a missing lasagna.',
    'The spaceship landed in the middle of a kindergarten playground during nap time.',
    'No one believed Grandma when she said her garden gnomes were planning a revolution.',
    'The royal wedding was going perfectly until the cake started singing opera.',
    'Professor Bumbleworth\'s time machine worked, but it only sent people back to awkward middle school moments.',
    'The cruise ship set sail with 500 passengers and one very confused stowaway: a penguin in a tuxedo.',
    'At the world\'s quietest library, someone started a heavy metal band in the history section.',
    'The camping trip was peaceful until the squirrels formed a union and demanded better nuts.',
];

// ── QUIP OFF ──
export const QUIPS: string[] = [
    'The worst possible name for a hospital',
    'Something you should never say to a police officer',
    'What\'s really inside a black hole?',
    'A rejected flavor of ice cream',
    'The title of a self-help book written by a cat',
    'A pickup line that would only work on a farmer',
    'The name of a restaurant that would definitely get shut down by the health inspector',
    'What your pet really thinks about you when you\'re not home',
    'A weird thing to yell during a yoga class',
    'The title of a romance novel written by a robot',
    'What would make a terrible superhero power',
    'A slogan for a funeral home that\'s trying too hard to be fun',
    'The worst thing to hear from your surgeon mid-operation',
    'What aliens would say after their first visit to a Walmart',
    'A line from a horror movie about a killer washing machine',
    'The name of a boy band made entirely of grandpas',
    'What\'s written on the bathroom wall in the White House',
    'A terrible fortune cookie message',
    'What a snail would say in a stand-up comedy routine',
    'The title of a Broadway musical about tax accounting',
];

// ── FIB FINDER ──
export const FIB_FACTS: { question: string; answer: string }[] = [
    { question: 'What animal can sleep for three years straight?', answer: 'Snails' },
    { question: 'What was the original purpose of bubble wrap?', answer: 'Wallpaper' },
    { question: 'What fruit is technically a type of rose?', answer: 'Apple' },
    { question: 'What animal has rectangular pupils?', answer: 'Goats' },
    { question: 'What country has more kangaroos than people?', answer: 'Australia' },
    { question: 'What was the first food eaten in space?', answer: 'Applesauce' },
    { question: 'What animal can\'t jump?', answer: 'Elephants' },
    { question: 'What color is polar bear skin under their fur?', answer: 'Black' },
    { question: 'What is the only letter that doesn\'t appear in any US state name?', answer: 'Q' },
    { question: 'What was the original name of the Pokemon franchise in Japan?', answer: 'Pocket Monsters' },
    { question: 'What country has the most time zones?', answer: 'France' },
    { question: 'What animal has the largest eyes in the animal kingdom?', answer: 'The colossal squid' },
    { question: 'What is the only continent without reptiles or snakes?', answer: 'Antarctica' },
    { question: 'What was the first toy advertised on television?', answer: 'Mr. Potato Head' },
    { question: 'What fruit is made of 25% air?', answer: 'Apple' },
];

// ── DOODLE DASH ──
export const DOODLE_WORDS: string[] = [
    'pizza', 'octopus', 'robot', 'guitar', 'castle', 'rainbow', 'dragon', 'bicycle',
    'balloon', 'snowman', 'rocket', 'dinosaur', 'pineapple', 'mermaid', 'vampire',
    'submarine', 'cactus', 'ghost', 'kangaroo', 'pirate', 'volcano', 'umbrella',
    'monkey', 'carousel', 'telescope', 'glasses', 'spider', 'crown', 'ice cream',
    'spaceship', 'butterfly', 'snake', 'igloo', 'flamingo', 'treasure', 'jellyfish',
    'wizard', 'campfire', 'helicopter', 'koala', 'snowflake', 'waterfall', 'saxophone',
    'caterpillar', 'magnet', 'igloo', 'fountain', 'compass', 'torch', 'backpack',
];

// ── MAJORITY RULES ──
export const AB_PROMPTS: { a: string; b: string }[] = [
    { a: 'Pizza for every meal', b: 'Tacos for every meal' },
    { a: 'Super strength', b: 'Invisibility' },
    { a: 'Always be 10 minutes late', b: 'Always be 20 minutes early' },
    { a: 'Live in a treehouse', b: 'Live in a submarine' },
    { a: 'Talk to animals', b: 'Speak every human language' },
    { a: 'Never use social media again', b: 'Never watch TV again' },
    { a: 'Be the funniest person alive', b: 'Be the smartest person alive' },
    { a: 'Eat only sweet food', b: 'Eat only savory food' },
    { a: 'Have a rewind button for life', b: 'Have a pause button for life' },
    { a: 'Fight one horse-sized duck', b: 'Fight a hundred duck-sized horses' },
    { a: 'Always have wet socks', b: 'Always have a pebble in your shoe' },
    { a: 'Be able to fly', b: 'Be able to breathe underwater' },
    { a: 'Live without music', b: 'Live without movies' },
    { a: 'Always know when someone is lying', b: 'Always get away with lying' },
    { a: 'Have free WiFi wherever you go', b: 'Have free coffee wherever you go' },
    { a: 'Be famous but poor', b: 'Be rich but unknown' },
    { a: 'Teleportation', b: 'Time travel' },
    { a: 'Never have to sleep', b: 'Never have to eat' },
    { a: 'Live in the past', b: 'Live in the future' },
    { a: 'Control fire', b: 'Control water' },
];

// ── FAM AWARDS ──
export const AWARD_PROMPTS: string[] = [
    'Most likely to become a famous influencer... for all the wrong reasons',
    'Most likely to survive a zombie apocalypse but trip on a shoelace',
    'Most likely to argue with a GPS and lose',
    'Most likely to adopt every stray animal they meet',
    'Most likely to become a villain with a very specific grudge against slow walkers',
    'Most likely to win a hot dog eating contest then immediately regret it',
    'Most likely to become a billionaire but spend it all on fancy cheese',
    'Most likely to start a cult revolving around their favorite TV show',
    'Most likely to get lost in their own neighborhood',
    'Most likely to become president and immediately make naps mandatory',
    'Most likely to cry during a commercial for laundry detergent',
    'Most likely to accidentally join a parade and just go with it',
    'Most likely to become a professional meme reviewer',
    'Most likely to forget their own birthday but remember everyone else\'s',
    'Most likely to challenge a goose to a fight and somehow win',
    'Most likely to become a spy but get distracted by a bakery',
    'Most likely to write a bestselling novel about their houseplant',
    'Most likely to become a world-famous magician but only know one trick',
    'Most likely to start a podcast about their dreams that nobody asked for',
    'Most likely to win the lottery and immediately lose the ticket',
];
