import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { SocketManager } from './SocketManager';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { BroVsBroSocket } from './services/BroVsBroSocket';
import { StairwaySocket } from './services/StairwaySocket';
import triviaRouter from './routes/trivia';
import authRouter from './routes/auth';

const app = express();
app.use(cors());
app.use(express.json());

// Initialize Polly client using standard environment configuration
const awsAccessKeyId = process.env.AWS_ACCESS_KEY_ID;
const awsSecretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
const awsRegion = process.env.AWS_REGION || 'us-east-1';

let pollyClient: PollyClient | null = null;
if (awsAccessKeyId && awsSecretAccessKey) {
    pollyClient = new PollyClient({
        region: awsRegion,
        credentials: {
            accessKeyId: awsAccessKeyId,
            secretAccessKey: awsSecretAccessKey
        }
    });
    console.log('PollyClient initialized with explicit environment credentials.');
} else {
    try {
        pollyClient = new PollyClient({ region: awsRegion });
        console.log('PollyClient initialized with default SDK credentials lookup.');
    } catch (e) {
        console.warn('Polly client initialization warning:', e);
    }
}

/**
 * Compiles plain text into standard Matthew Neural SSML with emotional ranges and breathing.
 */
function compileSSML(text: string): string {
    // 1. Sanitize text: replace & with ' and ', strip < and >, remove double/single quotes to prevent SSML parse faults
    let sanitized = text
        .replace(/&/g, ' and ')
        .replace(/</g, ' ')
        .replace(/>/g, ' ')
        .replace(/"/g, '')
        .replace(/'/g, '');

    // 2. Inject natural breathing pauses at logical boundaries (commas)
    sanitized = sanitized.replace(/,/g, ', <amazon:breath duration="short" volume="medium"/>');

    // 3. Inject breath pause at intervals of roughly 12 words in raw text segments
    const words = sanitized.split(/\s+/).filter(Boolean);
    let compiledWords: string[] = [];
    let wordCountSincePause = 0;

    for (const word of words) {
        compiledWords.push(word);
        
        // If word contains a comma, the comma breath is already attached/processed
        if (word.includes(',')) {
            wordCountSincePause = 0;
        } else {
            wordCountSincePause++;
        }

        if (wordCountSincePause >= 12) {
            compiledWords.push('<amazon:breath duration="short" volume="medium"/>');
            wordCountSincePause = 0;
        }
    }
    let textWithBreaths = compiledWords.join(' ');

    // 4. Emotional Range: Split into sentences and wrap keywords in dynamic Neural emotional zones
    const sentences = textWithBreaths.match(/[^.!?]+[.!?]*/g) || [textWithBreaths];
    
    const excitedKeywords = ['win', 'winner', 'winning', 'amazing', 'awesome', 'yes', 'triumphant', 'perfect', 'congratulations', 'congrats', 'correct', 'victory', 'hooray', 'incredible', 'wow', 'hurrah'];
    const disappointedKeywords = ['fail', 'failure', 'incorrect', 'wrong', 'lost', 'lose', 'losing', 'disappointment', 'error', 'warning', 'sorry', 'unfortunately', 'failed'];

    const compiledSentences = sentences.map(sentence => {
        const lower = sentence.toLowerCase();
        
        const hasExcited = excitedKeywords.some(keyword => {
            const regex = new RegExp(`\\b${keyword}\\b`, 'i');
            return regex.test(lower);
        });
        
        if (hasExcited) {
            return `<amazon:emotion name="excited" intensity="high">${sentence}</amazon:emotion>`;
        }
        
        const hasDisappointed = disappointedKeywords.some(keyword => {
            const regex = new RegExp(`\\b${keyword}\\b`, 'i');
            return regex.test(lower);
        });
        
        if (hasDisappointed) {
            return `<amazon:emotion name="disappointed" intensity="medium">${sentence}</amazon:emotion>`;
        }
        
        return sentence;
    });

    const bodyText = compiledSentences.join(' ');

    // 5. Wrap in voice tags with prosody 110% speed rate and an initial natural breath
    return `<speak><voice name="Matthew"><prosody rate="110%"><amazon:breath duration="short" volume="medium"/> ${bodyText}</prosody></voice></speak>`;
}

app.all('/api/tts', async (req, res) => {
    try {
        const text = (req.method === 'POST' ? req.body.text : req.query.text) as string;
        if (!text) {
            return res.status(400).json({ error: 'Text parameter is required' });
        }

        // Try Amazon Polly First (Matthew-Neural voice)
        if (pollyClient) {
            try {
                const rawSSML = compileSSML(text);
                const ssmlPayload = rawSSML.replace(/<amazon:breath[^>]*\/>/g, '<break time="150ms"/>');
                const command = new SynthesizeSpeechCommand({
                    Engine: 'neural',
                    OutputFormat: 'mp3',
                    Text: ssmlPayload,
                    TextType: 'ssml',
                    VoiceId: 'Matthew'
                });

                const response = await pollyClient.send(command);
                if (response.AudioStream) {
                    res.setHeader('Content-Type', 'audio/mpeg');
                    const audioStream = response.AudioStream as any;
                    audioStream.pipe(res);

                    req.on('close', () => {
                        if (audioStream.destroy) audioStream.destroy();
                    });
                    return;
                }
            } catch (pollyError) {
                console.error('Amazon Polly TTS Synthesis failed, falling back to other providers:', pollyError);
            }
        }

        // Fallback to Cartesia or ElevenLabs
        const cartesiaKey = process.env.CARTESIA_API_KEY;
        const elevenlabsKey = process.env.ELEVENLABS_API_KEY;

        if (cartesiaKey) {
            const voiceId = process.env.CARTESIA_VOICE_ID || 'e00d0e4c-a5c8-443f-a8a3-473eb9a62355'; // Friendly Sidekick
            const response = await fetch('https://api.cartesia.ai/tts/bytes', {
                method: 'POST',
                headers: {
                    'X-API-Key': cartesiaKey,
                    'Cartesia-Version': '2024-06-10',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model_id: 'sonic-english',
                    voice: {
                        mode: 'id',
                        id: voiceId
                    },
                    output_format: {
                        container: 'mp3',
                        sample_rate: 44100,
                        bit_rate: 128000
                    },
                    transcript: text
                })
            });

            if (!response.ok) {
                const errText = await response.text();
                console.error('Cartesia API error:', errText);
                throw new Error(`Cartesia API responded with status ${response.status}`);
            }

            res.setHeader('Content-Type', 'audio/mpeg');
            const arrayBuffer = await response.arrayBuffer();
            return res.send(Buffer.from(arrayBuffer));
        } else if (elevenlabsKey) {
            const voiceId = process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB'; // Adam
            const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream`, {
                method: 'POST',
                headers: {
                    'xi-api-key': elevenlabsKey,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    text: text,
                    model_id: 'eleven_monolingual_v1',
                    voice_settings: {
                        stability: 0.5,
                        similarity_boost: 0.75
                    }
                })
            });

            if (!response.ok) {
                const errText = await response.text();
                console.error('ElevenLabs API error:', errText);
                throw new Error(`ElevenLabs API responded with status ${response.status}`);
            }

            res.setHeader('Content-Type', 'audio/mpeg');
            const arrayBuffer = await response.arrayBuffer();
            return res.send(Buffer.from(arrayBuffer));
        } else {
            console.warn('Polly failed and neither CARTESIA_API_KEY nor ELEVENLABS_API_KEY is defined in environment.');
            return res.status(501).json({ error: 'All configured cloud TTS engines failed or are unconfigured' });
        }
    } catch (error: any) {
        console.error('Cloud TTS generation error:', error);
        return res.status(500).json({ error: error.message || 'Internal server error during TTS generation' });
    }
});

app.post('/api/chat/completions', async (req, res) => {
    try {
        const customEndpoint = (req.headers['x-custom-endpoint'] as string) || process.env.VITE_LLM_ENDPOINT || null;
        const customApiKey = (req.headers['x-custom-api-key'] as string) || process.env.VITE_LLM_API_KEY || null;
        const customModel = (req.headers['x-custom-model'] as string) || process.env.VITE_LLM_MODEL || null;

        const url = customEndpoint || 'https://swarmconnect.site/api/v1/chat/completions';
        const headers: Record<string, string> = {
            'Content-Type': 'application/json'
        };
        if (customApiKey) {
            headers['Authorization'] = `Bearer ${customApiKey}`;
        } else if (!customEndpoint) {
            headers['Authorization'] = 'Bearer yaeger';
            headers['X-Preference'] = 'balanced';
        }

        const bodyPayload = { ...req.body };
        if (customEndpoint) {
            bodyPayload.model = customModel || 'gpt-4';
            if (customEndpoint.includes('ollama')) {
                bodyPayload.response_format = { type: 'json' };
            } else {
                bodyPayload.response_format = { type: 'json_object' };
            }
        }

        const response = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(bodyPayload)
        });

        if (!response.ok) {
            const errText = await response.text();
            console.error('LLM proxy request failed:', errText);
            return res.status(response.status).send(errText);
        }

        const data = await response.json();
        return res.json(data);
    } catch (error: any) {
        console.error('LLM completions proxy error:', error);
        return res.status(500).json({ error: error.message || 'Internal server error during LLM proxy call' });
    }
});

app.use('/api/trivia', triviaRouter);
app.use('/api/auth', authRouter);

app.get('/', (req, res) => {
    res.send('FamGame Server 2.0 is Running! 🚀');
});

// Machine-readable health probe (proxy/doctor). `/` stays for the legacy
// Docker HEALTHCHECK, which expects a 200 text response.
app.get('/healthz', (req, res) => {
    res.json({ ok: true, service: 'gamewithfam-server', uptime_s: Math.round(process.uptime()) });
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

const socketManager = new SocketManager(io);
socketManager.initialize();

app.get('/health', (_req, res) => {
    res.json({
        ok: true,
        service: 'gamewithfam',
        rooms: socketManager.roomCount(),
        uptime: process.uptime(),
    });
});

const broSocket = new BroVsBroSocket(io);
broSocket.initialize();

const stairwaySocket = new StairwaySocket(io);
stairwaySocket.initialize();

// ─── StickShot Co-Op: Public Lobby Matchmaking ─────────────────────────────
// Public FIFO matchmaking — no room codes needed.
// P1 (first to join) hosts the game simulation and streams snapshots.
// P2 (second to join) sends inputs and receives snapshot frames.

interface StickshotSession {
    p1Id: string;
    p2Id: string;
}

const stickshotQueue: string[] = []; // socket IDs waiting for a partner
const stickshotSessions = new Map<string, StickshotSession>(); // sessionId → session
const stickshotSocketToSession = new Map<string, string>(); // socketId → sessionId

function makeStickshotSessionId(): string {
    return `ss_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

io.on('connection', (socket) => {
    // ----- StickShot: Find public match -----
    socket.on('stickshot:find_match', () => {
        // Idempotent: already queued or already in a session -> no-op.
        // (Double-emit used to queue a socket twice and pair it with itself.)
        if (stickshotQueue.includes(socket.id) || stickshotSocketToSession.has(socket.id)) return;
        // Drop stale queue entries (disconnected sockets) before pairing.
        for (let i = stickshotQueue.length - 1; i >= 0; i--) {
            if (!io.sockets.sockets.has(stickshotQueue[i])) stickshotQueue.splice(i, 1);
        }
        // If someone is already waiting, pair them
        if (stickshotQueue.length > 0) {
            const p1Id = stickshotQueue.shift()!;
            const sessionId = makeStickshotSessionId();
            const session: StickshotSession = { p1Id, p2Id: socket.id };

            stickshotSessions.set(sessionId, session);
            stickshotSocketToSession.set(p1Id, sessionId);
            stickshotSocketToSession.set(socket.id, sessionId);

            // Notify P1 (they are the host/game runner)
            io.to(p1Id).emit('stickshot:match_found', { sessionId, role: 'P1' });
            // Notify P2 (they send inputs, receive snapshots)
            socket.emit('stickshot:match_found', { sessionId, role: 'P2' });

            console.log(`[StickShot] Session ${sessionId}: P1=${p1Id} P2=${socket.id}`);
        } else {
            // No one waiting — join the queue as P1
            stickshotQueue.push(socket.id);
            console.log(`[StickShot] ${socket.id} queued (waiting for P2)`);
        }
    });

    // ----- StickShot: P2 → P1 input relay -----
    socket.on('stickshot:input', (data: { sessionId: string; inp: object } | null) => {
        if (!data || typeof data.sessionId !== 'string') return;
        const session = stickshotSessions.get(data.sessionId);
        if (!session) return;
        if (socket.id === session.p2Id) {
            // Relay P2's input to P1
            io.to(session.p1Id).emit('stickshot:input', data.inp);
        }
    });

    // ----- StickShot: P1 → P2 snapshot relay -----
    socket.on('stickshot:snapshot', (data: { sessionId: string; snap: object } | null) => {
        if (!data || typeof data.sessionId !== 'string') return;
        const session = stickshotSessions.get(data.sessionId);
        if (!session) return;
        if (socket.id === session.p1Id) {
            // Relay P1's snapshot to P2
            io.to(session.p2Id).emit('stickshot:snapshot', data.snap);
        }
    });

    // ----- StickShot: Player leaves -----
    socket.on('stickshot:leave', (data?: { sessionId?: string }) => {
        cleanupStickshotSocket(socket.id);
    });

    // ----- Auto-cleanup on disconnect -----
    socket.on('disconnect', () => {
        // Remove from queue if waiting
        const qIdx = stickshotQueue.indexOf(socket.id);
        if (qIdx !== -1) stickshotQueue.splice(qIdx, 1);

        // Notify partner and cleanup session
        cleanupStickshotSocket(socket.id);
    });
});

function cleanupStickshotSocket(socketId: string) {
    const sessionId = stickshotSocketToSession.get(socketId);
    if (!sessionId) return;

    const session = stickshotSessions.get(sessionId);
    if (session) {
        // Notify the other player
        const partnerId = session.p1Id === socketId ? session.p2Id : session.p1Id;
        io.to(partnerId).emit('stickshot:p2_left');
        stickshotSocketToSession.delete(session.p1Id);
        stickshotSocketToSession.delete(session.p2Id);
        stickshotSessions.delete(sessionId);
        console.log(`[StickShot] Session ${sessionId} ended`);
    }
    stickshotSocketToSession.delete(socketId);
}

const PORT = Number(process.env.PORT || 3000) || 3000;
const HOST = process.env.HOST || "0.0.0.0";

httpServer.listen(PORT, HOST, () => {
    console.log(`Server is running on ${HOST}:${PORT}`);
});
