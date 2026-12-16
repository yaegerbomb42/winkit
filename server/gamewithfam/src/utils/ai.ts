import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
dotenv.config();

// SwarmConnect API configuration
const SWARMCONNECT_API_URL = 'https://swarmconnect.site/api/v1/chat/completions';
const SWARMCONNECT_API_KEY = process.env.SWARMCONNECT_API_KEY || 'yaeger';

// Gemini API configuration (kept as fallback)
const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export interface GeneratedRound {
    type: 'TRIVIA' | 'PROMPT';
    prompt: string;
    answers?: string[]; // Only for TRIVIA (must be exactly 4)
    correctIndex?: number; // Only for TRIVIA (0-3)
}

export interface GeneratedMeshupGame {
    title: string;
    tagline: string;
    rounds: GeneratedRound[];
}

export async function generateMashupGame(ideas: string[]): Promise<GeneratedMeshupGame | null> {
    const uniqueIdeas = Array.from(new Set(ideas)).filter(Boolean);
    const promptText = `
You are a chaotic, hilarious game show host AI.
The players have submitted the following ideas/topics for a mini-game:
[${uniqueIdeas.join(', ')}]

Create a 3-round mini-game that mashes these concepts together in a funny way.
The rounds can jump between topics or merge them (e.g., if topics are "pirates" and "math", a question could be "What is the square root of a doubloon?").

RULES:
- Generate EXACTLY 3 rounds.
- Each round must be EITHER 'TRIVIA' or 'PROMPT'.
- For TRIVIA: Provide a question ('prompt'), exactly 4 'answers', and the 'correctIndex' (0-3). Make the wrong answers funny.
- For PROMPT: Provide an open-ended scenario/fill-in-the-blank ('prompt') where players will type their own funny response. No 'answers' or 'correctIndex'.
- Keep it highly engaging, slightly snarky, and very creative.

Return ONLY valid JSON with this structure:
{
  "title": "A catchy, chaotic title for the game",
  "tagline": "A short, funny subtitle",
  "rounds": [
    {
      "type": "TRIVIA" or "PROMPT",
      "prompt": "The question or prompt",
      "answers": ["answer1", "answer2", "answer3", "answer4"], // Only for TRIVIA
      "correctIndex": 0-3 // Only for TRIVIA
    }
  ]
}
    `.trim();

    // Try SwarmConnect first
    try {
        console.log('[AI] Attempting SwarmConnect for mashup game generation...');
        const response = await fetch(SWARMCONNECT_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${SWARMCONNECT_API_KEY}`,
                'X-Preference': 'smartest' // Use smartest for complex game logic
            },
            body: JSON.stringify({
                messages: [{
                    role: 'system',
                    content: 'You are a creative game designer. Always respond with valid JSON only.'
                }, {
                    role: 'user',
                    content: promptText
                }],
                response_format: { type: 'json_object' }
            })
        });

        if (response.ok) {
            const data = await response.json();
            const text = data.choices?.[0]?.message?.content;
            if (text) {
                const parsed: GeneratedMeshupGame = JSON.parse(text);
                if (parsed.rounds.length > 3) parsed.rounds = parsed.rounds.slice(0, 3);
                console.log('[AI] SwarmConnect mashup game generated successfully');
                return parsed;
            }
        }
        console.warn('[AI] SwarmConnect failed, falling back to Gemini');
    } catch (error) {
        console.error('[AI] SwarmConnect error:', error);
        console.log('[AI] Falling back to Gemini...');
    }

    // Fallback to Gemini (original implementation)
    try {
        console.log('[AI] Using Gemini for mashup game generation...');
        const response = await genai.models.generateContent({
            model: 'gemini-2.0-flash',
            contents: promptText,
            config: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                        title: { type: Type.STRING, description: "A catchy, chaotic title for the game" },
                        tagline: { type: Type.STRING, description: "A short, funny subtitle" },
                        rounds: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    type: { type: Type.STRING, enum: ['TRIVIA', 'PROMPT'] },
                                    prompt: { type: Type.STRING, description: "The trivia question or the fill-in-the-blank prompt" },
                                    answers: {
                                        type: Type.ARRAY,
                                        items: { type: Type.STRING },
                                        description: "Exactly 4 answers for TRIVIA. Leave undefined/null for PROMPT."
                                    },
                                    correctIndex: { type: Type.INTEGER, description: "0-3. Leave undefined/null for PROMPT." }
                                },
                                required: ["type", "prompt"]
                            }
                        }
                    },
                    required: ["title", "tagline", "rounds"]
                }
            }
        });

        const text = response.text;
        if (!text) return null;

        const parsed: GeneratedMeshupGame = JSON.parse(text);
        if (parsed.rounds.length > 3) parsed.rounds = parsed.rounds.slice(0, 3);
        console.log('[AI] Gemini mashup game generated successfully');
        return parsed;

    } catch (error) {
        console.error("[AI] Error generating mashup game with Gemini:", error);
        return null;
    }
}
