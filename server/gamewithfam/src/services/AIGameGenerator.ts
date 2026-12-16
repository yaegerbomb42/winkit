interface AIProvider {
    name: string;
    generateGame: (prompt: string, apiKey?: string, model?: string) => Promise<any>;
}

// SwarmConnect API integration (OpenAI-compatible)
class SwarmConnectProvider implements AIProvider {
    name = 'SwarmConnect';
    
    async generateGame(prompt: string, apiKey: string = 'yaeger', model: string = 'balanced'): Promise<any> {
        const response = await fetch('https://swarmconnect.site/api/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
                'X-Preference': model // 'balanced' for general tasks, 'smartest' for complex logic
            },
            body: JSON.stringify({
                messages: [{
                    role: 'system',
                    content: 'You are a creative game designer. Always respond with valid JSON only, no markdown or extra text.'
                }, {
                    role: 'user',
                    content: `Create a fun party game based on this prompt: "${prompt}". Return JSON with: name, description, rules (array of strings), rounds (array of round objects with prompt and type), and timer (number in seconds).`
                }],
                response_format: { type: 'json_object' }
            })
        });
        
        const data = await response.json();
        if (data.error) throw new Error(data.error.message || data.error);
        
        const text = data.choices?.[0]?.message?.content;
        if (!text) throw new Error('No response from SwarmConnect');
        
        return JSON.parse(text);
    }
}

// Gemini API integration (COMMENTED OUT - Migrated to SwarmConnect)
class GeminiProvider implements AIProvider {
    name = 'Gemini';
    
    async generateGame(prompt: string, apiKey?: string, model: string = 'gemini-2.0-flash-exp'): Promise<any> {
        if (!apiKey) {
            throw new Error('Gemini API key is required');
        }
        
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: `Create a fun party game based on this prompt: "${prompt}". Return JSON with: name, description, rules (array of strings), rounds (array of round objects with prompt and type), and timer (number in seconds).`
                        }]
                    }],
                    generationConfig: {
                        responseMimeType: 'application/json',
                        responseSchema: {
                            type: 'object',
                            properties: {
                                name: { type: 'string' },
                                description: { type: 'string' },
                                rules: { type: 'array', items: { type: 'string' } },
                                rounds: { type: 'array', items: { type: 'object' } },
                                timer: { type: 'number' }
                            },
                            required: ['name', 'description', 'rules', 'rounds', 'timer']
                        }
                    }
                })
            }
        );
        
        const data = await response.json();
        if (data.error) throw new Error(data.error.message);
        
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) throw new Error('No response from Gemini');
        
        return JSON.parse(text);
    }
}

// Ollama Cloud integration
class OllamaProvider implements AIProvider {
    name = 'Ollama';
    
    async generateGame(prompt: string, apiKey?: string, model: string = 'llama2'): Promise<any> {
        const baseUrl = apiKey || 'http://localhost:11434';
        const response = await fetch(`${baseUrl}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: model,
                prompt: `Create a fun party game based on this prompt: "${prompt}". Return ONLY valid JSON with: name, description, rules (array of strings), rounds (array of round objects with prompt and type), and timer (number in seconds). Do not include any markdown or extra text.`,
                stream: false,
                format: 'json'
            })
        });
        
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        
        const text = data.response;
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('Could not parse game data from response');
        
        return JSON.parse(jsonMatch[0]);
    }
}

// DeepSeek integration
class DeepSeekProvider implements AIProvider {
    name = 'DeepSeek';
    
    async generateGame(prompt: string, apiKey?: string, model: string = 'deepseek-chat'): Promise<any> {
        if (!apiKey) {
            throw new Error('DeepSeek API key is required');
        }
        
        const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: model,
                messages: [{
                    role: 'system',
                    content: 'You are a game designer. Always respond with valid JSON only, no markdown or extra text.'
                }, {
                    role: 'user',
                    content: `Create a fun party game based on this prompt: "${prompt}". Return JSON with: name, description, rules (array of strings), rounds (array of round objects with prompt and type), and timer (number in seconds).`
                }],
                response_format: { type: 'json_object' }
            })
        });
        
        const data = await response.json();
        if (data.error) throw new Error(data.error.message);
        
        const text = data.choices?.[0]?.message?.content;
        if (!text) throw new Error('No response from DeepSeek');
        
        return JSON.parse(text);
    }
}

export const AI_PROVIDERS: Record<string, AIProvider> = {
    swarmconnect: new SwarmConnectProvider(),
    gemini: new GeminiProvider(), // Kept as fallback
    ollama: new OllamaProvider(),
    deepseek: new DeepSeekProvider()
};

export async function generateAIGame(
    provider: string,
    prompt: string,
    apiKey?: string,
    model?: string
): Promise<any> {
    const aiProvider = AI_PROVIDERS[provider];
    if (!aiProvider) {
        throw new Error(`Unknown AI provider: ${provider}`);
    }
    
    return await aiProvider.generateGame(prompt, apiKey, model);
}

export function getAvailableProviders(): string[] {
    return Object.keys(AI_PROVIDERS);
}
