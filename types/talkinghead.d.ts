declare module "@met4citizen/talkinghead" {
  export class TalkingHead {
    constructor(node: HTMLElement, opt?: Record<string, unknown>);
    showAvatar(
      avatar: Record<string, unknown>,
      onprogress?: (ev: ProgressEvent) => void
    ): Promise<void>;
    speakAudio(
      r: Record<string, unknown>,
      opt?: Record<string, unknown>,
      onsubtitles?: (text: string) => void
    ): void;
    speakText(text: string, opt?: Record<string, unknown>): void;
    playGesture(name: string, dur?: number, mirror?: boolean, ms?: number): void;
    setMood(mood: string): void;
    lookAtCamera(t: number): void;
    start(): void;
    stop(): void;
  }
}

declare module "@met4citizen/talkinghead/modules/lipsync-en.mjs" {
  export class LipsyncEn {
    preProcessText(s: string): string;
    wordsToVisemes(word: string): Record<string, unknown>;
  }
}
