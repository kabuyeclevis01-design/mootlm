"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { synthesizeStream, speakFallback, preloadTTS } from "@/lib/voice/tts";

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const piece of stream) out += piece;
  return out;
}

// TalkingHead reference avatar (ARKit + Oculus viseme morph targets), served
// locally because models.readyplayer.me is unreachable. Swap the file in
// public/avatars/ for a custom robed judge later.
const AVATAR_URL = "/avatars/judge.glb";

type TalkingHeadInstance = {
  lipsync: Record<string, unknown>;
  showAvatar(
    avatar: Record<string, unknown>,
    onprogress?: (ev: ProgressEvent) => void
  ): Promise<void>;
  speakAudio(r: Record<string, unknown>, opt?: Record<string, unknown>): void;
  playGesture?(name: string, dur?: number): void;
  setMood(mood: string): void;
  start(): void;
  stop(): void;
};

export type JudgeAvatarHandle = {
  /**
   * Speak with lip-sync, resolving when speech finishes.
   *
   * Accepts either a complete string or an async stream of text. The stream
   * form is what the live bench uses: synthesis begins on the first sentence
   * while the model is still writing the rest.
   */
  say(text: string | AsyncIterable<string>, options?: { delayMs?: number; voice?: string }): Promise<void>;
  setMood(mood: "neutral" | "happy" | "angry" | "sad"): void;
  stop(): void;
};

type Props = {
  onReady?: () => void;
  onProgress?: (label: string) => void;
  onError?: (message: string) => void;
};

export const JudgeAvatar = forwardRef<JudgeAvatarHandle, Props>(
  function JudgeAvatar({ onReady, onProgress, onError }, ref) {
    const mountRef = useRef<HTMLDivElement>(null);
    const headRef = useRef<TalkingHeadInstance | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
      let disposed = false;
      let head: TalkingHeadInstance | null = null;

      (async () => {
        try {
          onProgress?.("Summoning the judge…");
          // TalkingHead loads lipsync modules via a runtime-computed dynamic
          // import that bundlers can't resolve, so import the English one
          // statically and inject it below (lipsyncModules: [] disables the
          // library's own loader).
          const [{ TalkingHead }, { LipsyncEn }] = await Promise.all([
            import("@met4citizen/talkinghead"),
            import("@met4citizen/talkinghead/modules/lipsync-en.mjs"),
          ]);
          if (disposed || !mountRef.current) return;
          head = new TalkingHead(mountRef.current, {
            lipsyncModules: [],
            lipsyncLang: "en",
            cameraView: "upper",
            cameraRotateEnable: false,
            avatarMood: "neutral",
            avatarIdleEyeContact: 0.4,
            avatarIdleHeadMove: 0.6,
            lightAmbientIntensity: 1.6,
            lightDirectIntensity: 22,
            // TalkingHead multiplies this by devicePixelRatio, so a Retina
            // display renders 4x the pixels by default. Cap the effective
            // ratio at 1.25 — a big GPU/memory cut for a talking head, and
            // drop to 24fps (film rate) from 30.
            modelPixelRatio: Math.min(1, 1.25 / (window.devicePixelRatio || 1)),
            modelFPS: 24,
          }) as unknown as TalkingHeadInstance;
          head.lipsync.en = new LipsyncEn();
          headRef.current = head;
          // Kick off the ~80MB Kokoro download NOW, concurrently with the
          // avatar GLB. These are independent, and awaiting showAvatar first
          // meant TTS hadn't even started downloading by the time the avatar
          // was ready — so the first ruling waited on the whole model.
          preloadTTS().catch(() => {});
          await head.showAvatar(
            {
              url: AVATAR_URL,
              body: "F",
              lipsyncLang: "en",
              avatarMood: "neutral",
            },
            (ev) => {
              if (ev.lengthComputable) {
                onProgress?.(
                  `Loading judge… ${Math.round((ev.loaded / ev.total) * 100)}%`
                );
              }
            }
          );
          if (disposed) return;
          onReady?.();
        } catch (err) {
          console.error("JudgeAvatar init failed:", err);
          if (!disposed) {
            setFailed(true);
            onError?.(err instanceof Error ? err.message : "Avatar failed to load");
          }
        }
      })();

      return () => {
        disposed = true;
        try {
          head?.stop();
        } catch {}
        headRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useImperativeHandle(ref, () => ({
      async say(text: string | AsyncIterable<string>, options?: { delayMs?: number; voice?: string }) {
        if (options?.delayMs) {
          await new Promise((r) => setTimeout(r, options.delayMs));
        }
        const head = headRef.current;
        // The browser-speech fallback has no streaming equivalent, so collect
        // the stream before handing it over.
        if (!head) {
          await speakFallback(typeof text === "string" ? text : await collect(text));
          return;
        }
        let spokenText = typeof text === "string" ? text : "";
        try {
          let started = 0; // set when the first clip is enqueued (playback start)
          let queuedMs = 0;
          let spoke = false;

          const source =
            typeof text === "string"
              ? text
              : (async function* () {
                  for await (const piece of text) {
                    spokenText += piece;
                    yield piece;
                  }
                })();
          for await (const speech of synthesizeStream(source, options?.voice)) {
            if (!spoke) started = Date.now();
            head.speakAudio({
              audio: speech.audio,
              words: speech.words,
              wtimes: speech.wtimes,
              wdurations: speech.wdurations,
            });
            queuedMs += (speech.audio.length / speech.audio.sampleRate) * 1000;
            spoke = true;
          }
          if (!spoke) throw new Error("TTS produced no audio");
          
          const remaining = queuedMs + 300 - (Date.now() - started);
          if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));

          const h = head as unknown as { isSpeaking?: boolean };
          for (let i = 0; i < 25 && h.isSpeaking; i++) {
            await new Promise((r) => setTimeout(r, 60));
          }
        } catch (err) {
          console.warn("Kokoro TTS failed, using speechSynthesis:", err);
          if (spokenText.trim()) await speakFallback(spokenText);
        }
      },
      setMood(mood: "neutral" | "happy" | "angry" | "sad") {
        try {
          headRef.current?.setMood(mood);
        } catch {}
      },
      stop() {
        try {
          headRef.current?.stop();
        } catch {}
      }
    }));

    return (
      <div className="relative h-full w-full">
        {/* Courtroom backdrop: wood-paneled wall + bench, CSS-drawn for now */}
        <div className="absolute inset-0" aria-hidden>
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, #2a1e12 0%, #3d2c19 35%, #4a3620 60%, #2e2114 100%)",
            }}
          />
          {/* wall panels */}
          <div className="absolute inset-x-0 top-0 flex h-[55%] justify-center gap-3 px-10 pt-8 opacity-70">
            {[...Array(5)].map((_, i) => (
              <div
                key={i}
                className="h-full flex-1 rounded-t-md border border-[#5a4227]/60"
                style={{
                  background:
                    "linear-gradient(180deg, #4a3620 0%, #3a2a18 100%)",
                }}
              />
            ))}
          </div>
          {/* crest */}
          <div className="absolute left-1/2 top-[8%] -translate-x-1/2 text-4xl opacity-80">
            ⚖️
          </div>
          {/* the bench */}
          <div
            className="absolute inset-x-0 bottom-0 h-[32%]"
            style={{
              background:
                "linear-gradient(180deg, #5c4326 0%, #4a3620 20%, #332514 100%)",
              boxShadow: "0 -12px 40px rgba(0,0,0,0.55)",
              borderTop: "6px solid #6b4f2c",
            }}
          />
        </div>

        {/* TalkingHead mounts its own canvas here */}
        <div ref={mountRef} className="absolute inset-x-0 top-[6%] bottom-[26%]" />

        {failed && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-8 text-center">
            <p className="max-w-md text-stone-300">
              The 3D judge could not load (WebGL/network issue). Sessions still
              work — the judge will speak with audio only.
            </p>
          </div>
        )}
      </div>
    );
  }
);
