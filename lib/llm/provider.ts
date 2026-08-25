// LLM provider abstraction. All three free-tier providers expose an
// OpenAI-compatible chat completions endpoint, so one client covers them.
// Order of preference is env-driven; on rate-limit/failure we fall through
// to the next configured provider.

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ChatOptions = {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  /** Caller-controlled cancellation (request aborted, session ended). */
  signal?: AbortSignal;
  /** Per-provider attempt budget. Default 15s. */
  timeoutMs?: number;
  /** Restrict to specific providers, e.g. to keep a background job off the
   *  same rate-limit bucket as the live bench. */
  only?: ProviderId[];
};

export type ProviderId = "groq" | "gemini" | "openrouter";

/** Default per-attempt timeout. A judge that never answers is worse than one
 *  that fails over: without this a hung provider hung the whole bench. */
const DEFAULT_TIMEOUT_MS = 15_000;

type ProviderConfig = {
  id: ProviderId;
  baseUrl: string;
  apiKeyEnv: string;
  model: string;
};

const PROVIDERS: ProviderConfig[] = [
  {
    id: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
    model: process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",
  },
  {
    id: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKeyEnv: "GEMINI_API_KEY",
    model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
  },
  {
    id: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    model: process.env.OPENROUTER_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free",
  },
];

export function configuredProviders(only?: ProviderId[]): ProviderConfig[] {
  const preferred = process.env.LLM_PROVIDER; // optional: force one first
  let available = PROVIDERS.filter((p) => process.env[p.apiKeyEnv]);
  if (only?.length) {
    const restricted = available.filter((p) => only.includes(p.id));
    // Never strand a caller with nothing: an unavailable preference falls
    // back to the full list rather than failing the request outright.
    if (restricted.length > 0) available = restricted;
  }
  if (!preferred) return available;
  return [
    ...available.filter((p) => p.id === preferred),
    ...available.filter((p) => p.id !== preferred),
  ];
}

/** Body shared by the buffered and streaming paths. */
export function requestBody(
  p: ProviderConfig,
  messages: ChatMessage[],
  opts: ChatOptions,
  stream: boolean
) {
  return JSON.stringify({
    model: p.model,
    messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? 1024,
    ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(stream ? { stream: true } : {}),
  });
}

/**
 * Combine the caller's signal with a per-attempt timeout.
 * Returns the signal plus a cleanup that must run to avoid a dangling timer.
 */
export function attemptSignal(opts: ChatOptions): {
  signal: AbortSignal;
  done: () => void;
  timedOut: () => boolean;
  /** Abort this attempt as a timeout — used by the streaming stall watchdog. */
  abort: () => void;
} {
  const ctl = new AbortController();
  let timedOut = false;
  const fail = () => {
    timedOut = true;
    ctl.abort();
  };
  const timer = setTimeout(fail, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    },
    timedOut: () => timedOut,
    abort: fail,
  };
}

export class LLMError extends Error {}

export async function chat(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<{ content: string; provider: string; model: string }> {
  const providers = configuredProviders(opts.only);
  if (providers.length === 0) {
    throw new LLMError(
      "No LLM provider configured. Set GROQ_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY in .env.local"
    );
  }

  let lastError: unknown;
  for (const p of providers) {
    const attempt = attemptSignal(opts);
    try {
      const res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env[p.apiKeyEnv]}`,
        },
        body: requestBody(p, messages, opts, false),
        signal: attempt.signal,
      });
      if (!res.ok) {
        lastError = new LLMError(`${p.id} ${res.status}: ${await res.text()}`);
        continue; // rate limited or misconfigured — try next provider
      }
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        lastError = new LLMError(`${p.id}: empty completion`);
        continue;
      }
      return { content, provider: p.id, model: p.model };
    } catch (err) {
      // A caller-initiated abort is not a provider failure — don't burn the
      // remaining providers retrying something nobody is waiting for.
      if (opts.signal?.aborted) throw err;
      lastError = attempt.timedOut()
        ? new LLMError(`${p.id}: timed out after ${opts.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`)
        : err;
    } finally {
      attempt.done();
    }
  }
  throw lastError instanceof Error ? lastError : new LLMError(String(lastError));
}
