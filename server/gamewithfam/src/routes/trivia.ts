import { Router } from 'express';

const router = Router();

/**
 * POST /api/trivia/generate
 * Body: { topics: string[], level?: 'low'|'medium'|'high', timer?: number }
 * Returns: { questions: TriviaQuestion[] }
 *
 * Calls the Azure-hosted DeepSeek v3 (flash) endpoint directly.
 * Falls back to SwarmConnect if no DEEPSEEK_API_KEY is configured.
 */
router.post('/generate', async (req, res) => {
    try {
        const { topics, level = 'medium', timer = 35 } = req.body as {
            topics: string[];
            level?: 'low' | 'medium' | 'high';
            timer?: number;
        };

        if (!Array.isArray(topics) || topics.length === 0) {
            return res.status(400).json({ error: 'topics array is required' });
        }

        // Map level to question count
        const countMap: Record<string, number> = { low: 30, medium: 38, high: 45 };
        const questionCount = countMap[level] ?? 38;

        const systemPrompt =
            'You are a trivia game designer. Always respond with a JSON object that has a single key "questions" whose value is a JSON array. ' +
            'Each array element must have: question (string), answer (string), options (array of 4 strings where one is the answer). ' +
            'Make questions interesting, surprising, and educational. Vary difficulty.';

        const userPrompt =
            `Generate exactly ${questionCount} trivia questions covering the following topics: ${topics.join(', ')}. ` +
            `Blend the topics naturally. Each question must have 4 multiple-choice options. ` +
            `Return ONLY valid JSON with the shape: { "questions": [ { "question": "...", "answer": "...", "options": ["...", "...", "...", "..."] } ] }`;

        const apiKey = process.env.DEEPSEEK_API_KEY;
        const azureEndpoint = process.env.DEEPSEEK_ENDPOINT; // e.g. https://xxx.azure.com/...

        let questions: any[] = [];

        if (apiKey) {
            // Use Azure or standard DeepSeek endpoint
            const url = azureEndpoint
                ? `${azureEndpoint.replace(/\/$/, '')}/chat/completions`
                : 'https://api.deepseek.com/v1/chat/completions';

            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            };

            const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';

            const body: any = {
                model,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt },
                ],
                response_format: { type: 'json_object' },
                temperature: 1.0,
                max_tokens: 8000,
            };

            const response = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            });

            if (!response.ok) {
                const errText = await response.text();
                console.error('DeepSeek API error:', errText);
                throw new Error(`DeepSeek responded with status ${response.status}`);
            }

            const data = await response.json() as any;
            const text = data.choices?.[0]?.message?.content;
            if (!text) throw new Error('No content from DeepSeek');

            const parsed = JSON.parse(text);
            // Accept { questions: [...] } or a raw array
            if (Array.isArray(parsed)) {
                questions = parsed;
            } else if (Array.isArray(parsed.questions)) {
                questions = parsed.questions;
            } else {
                throw new Error('Unexpected response shape from DeepSeek');
            }
        } else {
            // Fallback: SwarmConnect
            console.warn('[Trivia] No DEEPSEEK_API_KEY — falling back to SwarmConnect');
            const response = await fetch('https://swarmconnect.site/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer yaeger',
                    'X-Preference': 'balanced',
                },
                body: JSON.stringify({
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt },
                    ],
                    response_format: { type: 'json_object' },
                }),
            });

            if (!response.ok) throw new Error(`SwarmConnect error: ${response.status}`);
            const data = await response.json() as any;
            const text = data.choices?.[0]?.message?.content;
            if (!text) throw new Error('No content from SwarmConnect');

            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) {
                questions = parsed;
            } else if (Array.isArray(parsed.questions)) {
                questions = parsed.questions;
            } else {
                throw new Error('Unexpected response shape from SwarmConnect');
            }
        }

        // Attach per-question timer and shuffle options
        const enriched = questions.map((q: any) => {
            const opts: string[] = Array.isArray(q.options) ? q.options : [q.answer];
            return {
                question: q.question || 'Question unavailable',
                answer: q.answer || '',
                options: opts,
                timer,
            };
        });

        res.json({ questions: enriched });
    } catch (err: any) {
        console.error('Trivia generation error:', err);
        res.status(500).json({ error: err.message || 'Trivia generation failed' });
    }
});

export default router;
