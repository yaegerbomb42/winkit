import dotenv from 'dotenv';
dotenv.config();

const WATSONX_API_URL =
    process.env.WATSONX_API_URL ||
    'https://us-south.ml.cloud.ibm.com/ml/v1/text/generation?version=2023-05-29';
const WATSONX_API_KEY = process.env.WATSONX_API_KEY || '';
const WATSONX_PROJECT_ID = process.env.WATSONX_PROJECT_ID || '';

// ── IAM Token Cache ──────────────────────────────────────────────────────────
// IBM Cloud IAM tokens last ~60 min. We cache and reuse to avoid overhead.
let cachedToken: string | null = null;
let tokenExpiry: number = 0;

async function getIAMToken(): Promise<string> {
    if (cachedToken && Date.now() < tokenExpiry) return cachedToken;

    const resp = await fetch('https://iam.cloud.ibm.com/identity/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=urn:ibm:params:oauth:grant-type:apikey&apikey=${WATSONX_API_KEY}`
    });
    if (!resp.ok) throw new Error(`IAM token fetch failed: ${resp.status} ${await resp.text()}`);

    const data = await resp.json();
    cachedToken = data.access_token as string;
    tokenExpiry = Date.now() + (data.expires_in - 60) * 1000; // 1 min safety buffer
    return cachedToken;
}

export interface WatsonXOptions {
    maxTokens?: number;
    temperature?: number;
    stopSequences?: string[];
    modelId?: string;
}

/**
 * Generate text using IBM WatsonX (Llama 3.3 70B by default).
 * Returns the generated text, trimmed.
 */
export async function watsonxGenerate(prompt: string, opts: WatsonXOptions = {}): Promise<string> {
    const token = await getIAMToken();

    const body = {
        model_id: opts.modelId ?? 'meta-llama/llama-3-3-70b-instruct',
        project_id: WATSONX_PROJECT_ID,
        input: prompt,
        parameters: {
            decoding_method: 'greedy',
            max_new_tokens: opts.maxTokens ?? 300,
            temperature: opts.temperature ?? 0.85,
            stop_sequences: opts.stopSequences ?? ['<END>']
        }
    };

    const resp = await fetch(WATSONX_API_URL, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
        },
        body: JSON.stringify(body)
    });

    if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`WatsonX API error ${resp.status}: ${errText}`);
    }

    const data = await resp.json();
    return (data?.results?.[0]?.generated_text ?? '').trim();
}

/**
 * Generate multiple narration lines concurrently — fires all prompts in parallel.
 * Ideal for pre-loading a game session's worth of narration lines.
 */
export async function watsonxGenerateBatch(
    prompts: string[],
    opts: WatsonXOptions = {}
): Promise<string[]> {
    return Promise.all(prompts.map((p) => watsonxGenerate(p, opts)));
}
