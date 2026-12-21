export const dimensions = {
  power: ["Local Ollama", "Free remote", "Paid BYOK", "Claude subscription"],
  localVm: ["Local VM", "Model only"],
  context: ["Single context", "Multiple contexts"],
  oversight: ["1 hour", "10 minutes", "Overnight", "Until done"],
  permissions: ["Within policy", "Approve each action", "Disabled"],
  effort: ["Balanced", "Fast", "Maximum"],
} as const;
export type Config = Record<keyof typeof dimensions, string>;
export const providers = [
  "OpenRouter",
  "Gemini",
  "Groq",
  "Anthropic",
  "OpenAI",
] as const;
export const defaults = {
  Ollama: "http://127.0.0.1:11434",
  OpenRouter: "",
  Gemini: "",
  Groq: "",
  Anthropic: "",
  OpenAI: "",
};
export type Keys = typeof defaults;
export function selectOllamaTierModel(ram: number) {
  const size = ram >= 64 ? "32b" : ram >= 20 ? "27b" : ram >= 12 ? "9b" : "4b";
  return {
    model: size === "32b" ? "qwen2.5-coder:32b" : `qwen3.5:${size}`,
    contextWindow:
      ram >= 64 ? 32768 : ram >= 32 ? 24576 : ram >= 12 ? 16384 : 8192,
    note:
      ram < 12
        ? "Low-memory fallback. Check available memory before pulling."
        : "Requires a matching local model. No paid fallback.",
  };
}
export type Limits = {
  ram: number;
  daily: number;
  task: number;
  provider: (typeof providers)[number];
};
export function resolveModelRoute(
  cfg: Config,
  keys: Keys,
  limits: Limits,
  spent: number,
) {
  const tier = selectOllamaTierModel(limits.ram);
  if (cfg.power === "Local Ollama")
    return keys.Ollama
      ? { provider: "Ollama" as const, model: tier.model, isPaid: false }
      : null;
  if (cfg.power === "Free remote")
    return keys.OpenRouter
      ? {
          provider: "OpenRouter" as const,
          model: "openrouter/free",
          isPaid: false,
        }
      : null;
  if (
    cfg.power !== "Paid BYOK" ||
    !(limits.task >= 0.25 && limits.daily - spent >= 0.25) ||
    !keys[limits.provider]
  )
    return null;
  return {
    provider: limits.provider,
    model: {
      OpenAI: "gpt-4o-mini",
      Anthropic: "claude-sonnet-4-5",
      Gemini: "gemini-2.5-flash",
      Groq: "llama-3.3-70b-versatile",
      OpenRouter: "openai/gpt-4o-mini",
    }[limits.provider],
    isPaid: true,
  };
}
export function localOrigin(raw: string) {
  const u = new URL(raw);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ||
    u.username ||
    u.password
  )
    throw Error("Use a loopback Ollama URL.");
  return u.origin;
}
export const dayKey = () =>
  `winkit:reserved:${new Date().toISOString().slice(0, 10)}`;
export async function infer(
  prompt: string,
  cfg: Config,
  keys: Keys,
  limits: Limits,
  route: NonNullable<ReturnType<typeof resolveModelRoute>>,
  signal: AbortSignal,
) {
  const { model, provider } = route;
  const endpoints = {
    OpenRouter: "https://openrouter.ai/api/v1/chat/completions",
    Gemini:
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    Groq: "https://api.groq.com/openai/v1/chat/completions",
    OpenAI: "https://api.openai.com/v1/chat/completions",
    Anthropic: "https://api.anthropic.com/v1/messages",
  };
  const local = provider === "Ollama";
  const url = local
    ? localOrigin(keys.Ollama) + "/api/chat"
    : endpoints[provider];
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (provider === "Anthropic")
    Object.assign(headers, {
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
      "x-api-key": keys.Anthropic,
    });
  else if (!local) headers.Authorization = "Bearer " + keys[provider];
  const max =
    cfg.effort === "Fast" ? 512 : cfg.effort === "Balanced" ? 1536 : 3072;
  const options = local
    ? {
        stream: false,
        options: {
          num_ctx: selectOllamaTierModel(limits.ram).contextWindow,
          num_predict: max,
        },
      }
    : { max_tokens: max };
  if (new TextEncoder().encode(prompt).length > 12000)
    throw Error("Prompt too large");
  if (route.isPaid) {
    await navigator.locks.request("winkit-budget", () => {
      const day = dayKey(),
        spent = Number(localStorage.getItem(day) || 0);
      if (!resolveModelRoute(cfg, keys, limits, spent))
        throw Error("Budget blocked");
      localStorage.setItem(day, String(spent + 0.25));
    });
  }
  const res = await fetch(url, {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      ...options,
    }),
  });
  if (!res.ok) throw Error("Provider rejected request");
  const d = await res.json();
  const text =
    d.message?.content ??
    d.choices?.[0]?.message?.content ??
    d.content?.[0]?.text;
  if (typeof text !== "string" || !text.trim()) throw Error("No output");
  return {
    text,
    tokens:
      d.usage?.total_tokens ??
      (d.usage
        ? d.usage.input_tokens + d.usage.output_tokens
        : d.eval_count + d.prompt_eval_count),
  };
}
