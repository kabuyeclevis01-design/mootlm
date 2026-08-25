// Speech-to-text via the browser's Web Speech API (free; best in Chrome).

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};

export type Recognizer = SpeechRecognitionLike & {
  /** Everything heard so far (final + current interim), for eager submits. */
  getText(): string;
  /** Mark the utterance as already submitted so onend won't re-deliver it. */
  markDelivered(): void;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

export function sttSupported(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function createRecognizer(handlers: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onEnd: () => void;
  onError: (err: string) => void;
}): Recognizer | null {
  if (!sttSupported()) return null;
  const w = window as unknown as Record<string, new () => SpeechRecognitionLike>;
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  const rec = new Ctor() as Recognizer;
  rec.lang = "en-UG"; // Ugandan English; browsers fall back to en-GB/en-US
  rec.continuous = true;
  rec.interimResults = true;

  let finalText = "";
  let interimText = "";
  let delivered = false; // ensure onFinal fires exactly once per utterance
  rec.getText = () => (finalText + interimText).trim();
  rec.markDelivered = () => {
    delivered = true;
  };
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + " ";
      else interim += r[0].transcript;
    }
    interimText = interim;
    handlers.onInterim((finalText + interim).trim());
  };
  rec.onend = () => {
    const text = finalText.trim();
    finalText = "";
    interimText = "";
    if (text && !delivered) {
      delivered = true;
      handlers.onFinal(text);
    }
    handlers.onEnd();
  };
  rec.onerror = (e) => handlers.onError(e.error);
  return rec;
}
