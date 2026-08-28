// TTS for the courtroom. Two backends, tried in order:
//
// 1. **Remote** (preferred): POST /api/tts → Hugging Face Inference Providers
//    API for hexgrad/Kokoro-82M. Zero local model loading, zero WASM overhead,
//    minimal RAM. Requires HF_TOKEN in the server's .env.
//
// 2. **Local fallback**: In-browser ONNX inference via a Web Worker
//    (lib/voice/tts.worker.ts). Downloads ~80 MB of model weights and runs
//    Kokoro-82M on the CPU through WASM. Heavy on RAM but works offline and
//    without an API key. Activated automatically when the remote API returns
//    501 (no token) or any network error.
//
// Produces audio plus estimated word timings in the shape TalkingHead's
// speakAudio() expects for lip-sync.

export type SpeechForLipsync = {
  text: string;
  audio: AudioBuffer;
  words: string[];
  wtimes: number[];
  wdurations: number[];
};

type TtsResponse =
  | { type: "ready" }
  | { type: "audio"; id: number; text: string; audio: Float32Array; sampleRate: number }
  | { type: "error"; id?: number; message: string };

type Pending = {
  resolve: (v: { text: string; audio: Float32Array; sampleRate: number }) => void;
  reject: (e: Error) => void;
};

// ── Remote (HF Inference) path ──────────────────────────────────────────────

/**
 * Once set to false, we stop trying the remote API for the rest of the
 * session. This flips on a 501 (server has no HF_TOKEN) so we don't waste a
 * round-trip on every sentence.
 */
let useRemoteTTS = true;

/** A shared OfflineAudioContext is fine — we only use it for decodeAudioData. */
let decodeCtx: OfflineAudioContext | null = null;

function getDecodeCtx(): OfflineAudioContext {
  if (!decodeCtx) decodeCtx = new OfflineAudioContext(1, 1, 24000);
  return decodeCtx;
}

/**
 * Call the server-side /api/tts route which proxies to HF Inference.
 * Returns the same shape as the worker path so callers don't need to care.
 */
async function speakOneRemote(
  text: string,
  voice?: string
): Promise<{ text: string; audio: Float32Array; sampleRate: number }> {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice }),
  });

  if (res.status === 501) {
    // Server has no HF_TOKEN — permanently disable remote TTS for this session.
    useRemoteTTS = false;
    throw new Error("Remote TTS unavailable (no HF_TOKEN)");
  }
  if (!res.ok) {
    throw new Error(`Remote TTS error: ${res.status}`);
  }

  const arrayBuf = await res.arrayBuffer();
  // Decode the FLAC/WAV bytes the server returned into raw PCM samples.
  const audioBuffer = await getDecodeCtx().decodeAudioData(arrayBuf.slice(0));
  const samples = audioBuffer.getChannelData(0);
  return {
    text,
    audio: new Float32Array(samples),
    sampleRate: audioBuffer.sampleRate,
  };
}

// ── Local WASM worker path (fallback) ───────────────────────────────────────

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./tts.worker.ts", import.meta.url));
  worker.addEventListener("message", (e: MessageEvent<TtsResponse>) => {
    const msg = e.data;
    if (msg.type === "audio") {
      pending.get(msg.id)?.resolve(msg);
      pending.delete(msg.id);
    } else if (msg.type === "error") {
      if (msg.id !== undefined) {
        pending.get(msg.id)?.reject(new Error(msg.message));
        pending.delete(msg.id);
      } else {
        // A load failure has no request id — fail everything waiting.
        for (const p of pending.values()) p.reject(new Error(msg.message));
        pending.clear();
      }
    }
  });
  worker.addEventListener("error", (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || "TTS worker failed"));
    pending.clear();
  });
  return worker;
}

function speakOneLocal(text: string, voice?: string) {
  const w = getWorker();
  const id = nextId++;
  return new Promise<{ text: string; audio: Float32Array; sampleRate: number }>(
    (resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({ type: "speak", id, text, voice });
    }
  );
}

/**
 * Preload the local WASM worker. Only invoked when we actually need the
 * fallback — if remote TTS is working we never touch the worker at all.
 */
function preloadWorker(voice?: string): Promise<void> {
  if (!readyPromise) {
    readyPromise = new Promise<void>((resolve, reject) => {
      let w: Worker;
      try {
        w = getWorker();
      } catch (err) {
        return reject(err instanceof Error ? err : new Error(String(err)));
      }
      const onMessage = (e: MessageEvent<TtsResponse>) => {
        if (e.data.type === "ready") {
          w.removeEventListener("message", onMessage);
          resolve();
        } else if (e.data.type === "error" && e.data.id === undefined) {
          w.removeEventListener("message", onMessage);
          reject(new Error(e.data.message));
        }
      };
      w.addEventListener("message", onMessage);
      w.postMessage({ type: "init", voice });
    });
  }
  return readyPromise;
}

// ── Unified speak function ──────────────────────────────────────────────────

/**
 * Try remote first; on any failure, fall back to the local WASM worker.
 * If remote returns 501 the flag flips and all subsequent calls skip straight
 * to local without a round-trip.
 */
async function speakOne(
  text: string,
  voice?: string
): Promise<{ text: string; audio: Float32Array; sampleRate: number }> {
  if (useRemoteTTS) {
    try {
      return await speakOneRemote(text, voice);
    } catch (err) {
      logRemote(`[TTS] Remote failed, falling back to local: ${err}`);
      // Fall through to local
    }
  }
  // Local WASM fallback — initialise the worker on first use
  await preloadWorker(voice);
  return speakOneLocal(text, voice);
}

/**
 * Preload TTS. For the remote path this is a no-op (the API is stateless).
 * For the local fallback it downloads the ONNX model. We probe the API once
 * to decide which path we'll use; if remote works, we skip the heavy
 * worker init entirely.
 */
export async function preloadTTS(voice?: string): Promise<void> {
  if (useRemoteTTS) {
    try {
      // Lightweight probe — synthesize a tiny string to confirm the API works.
      // The result is discarded; we just want to know if 501 comes back.
      await speakOneRemote(".", voice);
      logRemote("[TTS] Remote HF Inference API available — skipping local model download");
      return;
    } catch {
      // Remote unavailable, fall through to worker init
      logRemote("[TTS] Remote unavailable, preloading local WASM model…");
    }
  }
  return preloadWorker(voice);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

// Kokoro doesn't emit word timestamps, so distribute the clip duration across
// words weighted by character count — close enough for viseme animation.
function estimateTimings(text: string, durationMs: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const wtimes: number[] = [];
  const wdurations: number[] = [];
  let t = 0;
  for (const w of weights) {
    const d = (w / total) * durationMs;
    wtimes.push(t);
    wdurations.push(d);
    t += d;
  }
  return { words, wtimes, wdurations };
}

function logRemote(msg: string) {
  console.log(msg);
  fetch("/api/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: msg }) }).catch(() => {});
}

function toSpeech(text: string, samples: Float32Array, sampleRate: number): SpeechForLipsync {
  logRemote(`[TTS] Synthesized "${text.substring(0, 20)}...", samples: ${samples.length}, rate: ${sampleRate}`);
  // AudioBuffer's bare constructor avoids spinning up (and leaking until GC)
  // a whole AudioContext per synthesized sentence.
  const buffer = new AudioBuffer({ length: samples.length, sampleRate, numberOfChannels: 1 });
  buffer.getChannelData(0).set(samples);
  const durationMs = (samples.length / sampleRate) * 1000;
  
  // Calculate average amplitude to check if the audio is completely silent
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
  const rms = Math.sqrt(sumSq / (samples.length || 1));
  logRemote(`[TTS] Audio RMS amplitude: ${rms}`);
  
  return { text, audio: buffer, ...estimateTimings(text, durationMs) };
}

/** Rough sentence split, for callers that hand over a whole block of text. */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Synthesize sentence by sentence, yielding each clip as soon as it is ready
 * so the judge starts speaking after the FIRST sentence rather than the whole
 * reply. Accepts either a complete string or a stream of sentences, which is
 * what the live bench passes as the model produces them.
 */
export async function* synthesizeStream(
  text: string | AsyncIterable<string>,
  voice?: string
): AsyncGenerator<SpeechForLipsync> {
  const source: AsyncIterable<string> =
    typeof text === "string"
      ? (async function* () {
          for (const s of splitSentences(text)) yield s;
        })()
      : text;

  for await (const sentence of source) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    const clip = await speakOne(trimmed, voice);
    if (!clip.audio.length) continue;
    yield toSpeech(clip.text, clip.audio, clip.sampleRate);
  }
}

export async function synthesize(text: string, voice?: string): Promise<SpeechForLipsync> {
  const clip = await speakOne(text, voice);
  return toSpeech(clip.text, clip.audio, clip.sampleRate);
}

// Fallback when Kokoro can't load (no worker support, no WASM, offline): plain
// browser speech synthesis — audible but without lip-sync.
export function speakFallback(text: string): Promise<void> {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.95;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

let sharedCtx: AudioContext | null = null;

export function unlockAudio() {
  if (!sharedCtx) {
    const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    sharedCtx = new AudioContext();
    logRemote(`[TTS] AudioContext created, state: ${sharedCtx.state}`);
  }
  if (sharedCtx.state === "suspended") {
    logRemote("[TTS] Resuming suspended AudioContext...");
    sharedCtx.resume().catch((err) => logRemote(`[TTS] Resume failed: ${err}`));
  }
}

const activeSources = new Set<AudioBufferSourceNode>();

export function abortAllSpeech() {
  logRemote(`[TTS] Aborting ${activeSources.size} active audio sources...`);
  for (const source of activeSources) {
    try {
      source.stop();
    } catch {}
  }
  activeSources.clear();
}

/** Helper to play SpeechForLipsync directly without a talking head.
 *  `speed` adjusts playback rate (default 1.15 — slightly faster for tighter
 *  simulation pacing without sounding unnatural). */
export function playSpeech(speech: SpeechForLipsync, speed = 1.15): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      unlockAudio();
      const ctx = sharedCtx!;
      logRemote(`[TTS] Playing audio, state: ${ctx.state}, duration: ${speech.audio.duration}s, speed: ${speed}x`);
      const source = ctx.createBufferSource();
      source.buffer = speech.audio;
      source.playbackRate.value = speed;
      source.connect(ctx.destination);
      
      activeSources.add(source);

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        activeSources.delete(source);
        try {
          source.stop();
        } catch {}
        logRemote(`[TTS] Finished playing audio`);
        resolve();
      };

      source.onended = finish;
      
      const durationMs = (speech.audio.duration / speed) * 1000;
      setTimeout(finish, durationMs + 500); // 500ms safety margin to allow full completion
      
      source.start();
    } catch (err) {
      logRemote(`[TTS] Error in playSpeech: ${err}`);
      reject(err);
    }
  });
}
