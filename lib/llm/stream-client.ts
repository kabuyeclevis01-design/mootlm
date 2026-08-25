// Client half of the streaming bench: reads the SSE body from /api/judge and
// yields typed events, plus a helper that regroups token deltas into whole
// sentences for the TTS pipeline.

import type { Authority } from "@/lib/coach/types";

export type JudgeStreamEvent =
  | { type: "authorities"; authorities: Authority[] }
  | { type: "meta"; provider: string }
  | { type: "delta"; text: string }
  | { type: "done"; reply: string; latencyMs: number }
  | { type: "error"; message: string };

export async function* readJudgeStream(
  res: Response,
  signal?: AbortSignal
): AsyncGenerator<JudgeStreamEvent> {
  if (!res.body) throw new Error("No response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      if (signal?.aborted) return;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            yield JSON.parse(payload) as JudgeStreamEvent;
          } catch {
            // Ignore malformed frames rather than dropping the whole stream.
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Longest suffix of `buf` that could be the start of `needle`.
 * "…hear from you [[HEAR" against "[[HEAR:OPPOSING]]" returns 5.
 */
function partialSuffix(buf: string, needle: string): number {
  const max = Math.min(buf.length, needle.length - 1);
  for (let n = max; n > 0; n--) {
    if (needle.startsWith(buf.slice(buf.length - n))) return n;
  }
  return 0;
}

/**
 * Remove a control sentinel from a text stream, firing `onFound` when it
 * appears.
 *
 * The sentinel arrives split across arbitrary token boundaries, so a naive
 * per-delta `replace` would miss it and speak "[[HEAR:OPPOSING]]" aloud from
 * the bench. Text is held back only while its tail could still be the
 * beginning of the sentinel — normally nothing is delayed at all.
 */
export async function* stripSentinel(
  deltas: AsyncIterable<string>,
  sentinel: string,
  onFound: () => void
): AsyncGenerator<string> {
  let buf = "";
  for await (const delta of deltas) {
    buf += delta;
    let idx: number;
    while ((idx = buf.indexOf(sentinel)) !== -1) {
      const before = buf.slice(0, idx);
      if (before) yield before;
      buf = buf.slice(idx + sentinel.length);
      onFound();
    }
    const hold = partialSuffix(buf, sentinel);
    const emit = buf.length - hold;
    if (emit > 0) {
      yield buf.slice(0, emit);
      buf = buf.slice(emit);
    }
  }
  // Stream ended on a partial that never completed — it was ordinary text.
  if (buf) yield buf;
}

/**
 * Regroup token deltas into speakable sentences.
 *
 * Kokoro's own splitter can take partial text, but feeding it raw tokens makes
 * it synthesise fragments; grouping to sentence boundaries here keeps the
 * prosody intact while still emitting the FIRST sentence long before the
 * ruling is complete — which is the entire point of streaming.
 *
 * `SENTENCE_END` deliberately does not split on a period followed by a digit
 * or a capital immediately after a known abbreviation, so "s. 50", "Art. 26"
 * and "Cap 236" are not spoken as separate sentences.
 */
const ABBREVIATION_TAIL = /\b(?:s|ss|art|arts|cap|no|v|vs|para|sch|r|reg|ch)\.$/i;

export async function* sentences(
  deltas: AsyncIterable<string>
): AsyncGenerator<string> {
  let buf = "";
  for await (const delta of deltas) {
    buf += delta;
    // Offset past boundaries already rejected as abbreviations, so a false
    // boundary is skipped rather than re-tested (which would spin forever).
    let searchFrom = 0;
    for (;;) {
      const m = /[.!?]["')\]]?\s/.exec(buf.slice(searchFrom));
      if (!m) break;
      const cut = searchFrom + m.index + m[0].length;
      const candidate = buf.slice(0, cut);
      // Don't break mid-citation ("s. 50", "Art. 26").
      if (ABBREVIATION_TAIL.test(candidate.trimEnd())) {
        searchFrom = cut;
        continue;
      }
      const out = candidate.trim();
      buf = buf.slice(cut);
      searchFrom = 0;
      if (out) yield out;
    }
  }
  const tail = buf.trim();
  if (tail) yield tail;
}
