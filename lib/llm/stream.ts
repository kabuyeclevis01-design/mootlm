// Streaming sibling of chat() in ./provider.
//
// The bench's latency was dominated by a structural problem rather than model
// speed: the whole reply had to be generated, serialised and parsed before the
// first byte of TTS input existed. Kokoro already synthesises sentence by
// sentence, so streaming the completion lets the judge start speaking while
// the rest of the ruling is still being written.
//
// chat() is left intact for the problem generator and the post-session
// review, where a buffered JSON response is what the caller actually wants.

import {
  LLMError,
  attemptSignal,
  configuredProviders,
  requestBody,
  type ChatMessage,
  type ChatOptions,
} from "./provider";

export type ChatStreamEvent =
  | { type: "meta"; provider: string; model: string }
  | { type: "delta"; text: string }
  | { type: "done"; content: string }
  | { type: "error"; message: string };

/**
 * Time allowed between tokens once a stream is flowing.
 *
 * Separate from the connect timeout: a provider that accepts the request and
 * then stalls mid-sentence would otherwise hold the bench open indefinitely,
 * and the caller has already started speaking the earlier sentences aloud.
 */
const INTER_TOKEN_TIMEOUT_MS = 20_000;

/** Parse an OpenAI-compatible SSE body into text deltas. */
async function* readDeltas(
  body: ReadableStream<Uint8Array>,
  onStall: () => void
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const resetStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(onStall, INTER_TOKEN_TIMEOUT_MS);
  };

  try {
    resetStall();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      resetStall();
      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by a blank line; a frame may span reads.
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta) yield delta;
          } catch {
            // A partial or non-JSON keepalive frame — skip it rather than
            // failing a stream the user is already listening to.
          }
        }
      }
    }
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    reader.releaseLock();
  }
}

/**
 * Stream a completion, falling through configured providers on failure.
 *
 * Fallback only applies BEFORE the first token. Once text has been emitted the
 * caller may already have spoken it aloud, so a mid-stream failure ends the
 * generator with whatever was produced instead of restarting on another
 * provider and repeating half a sentence.
 */
export async function* chatStream(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): AsyncGenerator<ChatStreamEvent> {
  const providers = configuredProviders(opts.only);
  if (providers.length === 0) {
    throw new LLMError(
      "No LLM provider configured. Set GROQ_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY in .env.local"
    );
  }

  let lastError: unknown;
  for (const p of providers) {
    const attempt = attemptSignal(opts);
    let emitted = "";
    try {
      const res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env[p.apiKeyEnv]}`,
        },
        body: requestBody(p, messages, opts, true),
        signal: attempt.signal,
      });
      if (!res.ok) {
        lastError = new LLMError(`${p.id} ${res.status}: ${await res.text()}`);
        continue;
      }
      if (!res.body) {
        lastError = new LLMError(`${p.id}: no response body`);
        continue;
      }

      yield { type: "meta", provider: p.id, model: p.model };
      for await (const delta of readDeltas(res.body, () => attempt.abort())) {
        emitted += delta;
        yield { type: "delta", text: delta };
      }

      if (!emitted.trim()) {
        lastError = new LLMError(`${p.id}: empty completion`);
        continue;
      }
      yield { type: "done", content: emitted.trim() };
      return;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      // Past the point of no return: keep what was said rather than
      // re-speaking it from a different provider.
      if (emitted.trim()) {
        yield { type: "done", content: emitted.trim() };
        return;
      }
      lastError = attempt.timedOut()
        ? new LLMError(`${p.id}: timed out before first token`)
        : err;
    } finally {
      attempt.done();
    }
  }

  yield {
    type: "error",
    message: lastError instanceof Error ? lastError.message : String(lastError),
  };
}
