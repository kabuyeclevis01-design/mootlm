// Kokoro speech synthesis, off the main thread.
//
// This worker exists because ONNX inference is one long synchronous call. Run
// on the main thread it blocks everything — React, the three.js render loop,
// even the browser's own event handling — so the tab goes unresponsive for the
// several seconds an 82M-parameter model takes per sentence, and Chrome offers
// to kill the page. Nothing about that is fixable by yielding or chunking:
// the only answer is a different thread.
//
// The protocol is deliberately tiny: one sentence in, one audio buffer out.

/// <reference lib="webworker" />

import { KokoroTTS } from "kokoro-js";
import { Tensor, env } from "@huggingface/transformers";

function patchTensorPrototypes() {
  const patchObj = (proto: any) => {
    if (!proto) return;
    try {
      Object.defineProperty(proto, "dataLocation", {
        get() {
          return this.ort_tensor?.dataLocation || this.ort_tensor?.location || this._dataLocation || "cpu";
        },
        set(v) {
          this._dataLocation = v;
        },
        configurable: true,
      });
    } catch (e) {}

    try {
      Object.defineProperty(proto, "location", {
        get() {
          return this.ort_tensor?.location || this.ort_tensor?.dataLocation || this._location || "cpu";
        },
        set(v) {
          this._location = v;
        },
        configurable: true,
      });
    } catch (e) {}
  };

  patchObj(Tensor?.prototype);
  const ort = (env.backends?.onnx as any)?.default || env.backends?.onnx;
  patchObj(ort?.Tensor?.prototype);
  if (!(Object.prototype as any).__location_patched) {
    patchObj(Object.prototype);
    (Object.prototype as any).__location_patched = true;
  }
}
patchTensorPrototypes();

// Force single-threaded WASM. The threaded WASM backend has a known bug on
// older Macs with 64-bit integers (input_ids).
(env.backends.onnx as any).wasm.numThreads = 1;

export type TtsRequest =
  | { type: "init"; voice?: string }
  | { type: "speak"; id: number; text: string; voice?: string };

export type TtsResponse =
  | { type: "ready" }
  | { type: "audio"; id: number; text: string; audio: Float32Array; sampleRate: number }
  | { type: "error"; id?: number; message: string };

const DEFAULT_VOICE = "bm_george"; // British male — judge-appropriate

let ttsPromise: Promise<KokoroTTS> | null = null;

function load(): Promise<KokoroTTS> {
  if (!ttsPromise) {
    ttsPromise = (async () => {
      const { KokoroTTS } = await import("kokoro-js");
      patchTensorPrototypes();

      // Always q8/WASM here. WebGPU from a worker adds a second device context
      // and, on low-memory unified-memory Macs, fp32 WebGPU has starved the
      // GPU badly enough to hard-reset the machine. Off the main thread the
      // CPU path is fast enough that the tradeoff is no longer worth taking.
      return KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
        dtype: "q8",
        device: "wasm",
      });
    })();
  }
  return ttsPromise;
}

self.addEventListener("message", async (event: MessageEvent<TtsRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await load();
      (self as unknown as Worker).postMessage({ type: "ready" } satisfies TtsResponse);
      return;
    }
    if (msg.type === "speak") {
      const tts = await load();
      const voice = msg.voice || DEFAULT_VOICE;
      const raw = await tts.generate(msg.text, { voice: voice as any });
      const audio = raw.audio as Float32Array;
      // Transfer the buffer rather than copying it — these are hundreds of
      // kilobytes per sentence and the worker has no further use for them.
      (self as unknown as Worker).postMessage(
        {
          type: "audio",
          id: msg.id,
          text: msg.text,
          audio,
          sampleRate: raw.sampling_rate,
        } satisfies TtsResponse,
        [audio.buffer]
      );
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: "error",
      id: msg.type === "speak" ? msg.id : undefined,
      message: err instanceof Error ? err.message : String(err),
    } satisfies TtsResponse);
  }
});
