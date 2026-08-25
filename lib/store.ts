import { create } from "zustand";
import type { Authority } from "@/lib/coach/types";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";

/**
 * "counsel" is the student. "opposing" is the AI advocate for the other
 * party, who speaks only when the bench turns to them, and only in writing —
 * their submissions appear on screen so counsel can read and rebut them.
 */
export type Speaker = "counsel" | "judge" | "opposing";

export type TranscriptEntry = {
  speaker: Speaker;
  text: string;
  at: number;
};

/** A case counsel has confirmed they rely on, put before the bench. */
export type CitedCase = {
  documentId: string;
  caseName: string;
  citation: string | null;
  /** False when the court's record does not confirm it — the judge is told. */
  verified: boolean;
};

export type CaseMentionPrompt = {
  /** Exactly as transcribed, so counsel can see what needs correcting. */
  raw: string;
  name: string;
  year?: number;
};

export type SessionStatus =
  | "loading-avatar"
  | "idle"
  | "listening"
  | "thinking"
  | "judge-speaking"
  | "counsel-speaking"
  | "error";

type SessionState = {
  sectorId: string;
  difficulty: SessionDifficulty;
  status: SessionStatus;
  statusDetail: string;
  problem: MootProblem | null;
  transcript: TranscriptEntry[];
  authorities: Authority[];
  lastLatencyMs: number | null;
  opposingPending: boolean;
  pendingMention: CaseMentionPrompt | null;
  citedCases: CitedCase[];
  timings: Record<string, number>;
  setSector: (id: string) => void;
  setDifficulty: (d: SessionDifficulty) => void;
  setStatus: (s: SessionStatus, detail?: string) => void;
  setProblem: (p: MootProblem) => void;
  addEntry: (e: TranscriptEntry) => void;
  setAuthorities: (a: Authority[]) => void;
  setLatency: (ms: number) => void;
  setOpposingPending: (pending: boolean) => void;
  setMention: (m: CaseMentionPrompt | null) => void;
  clearMention: () => void;
  addCitedCase: (c: CitedCase) => void;
  setTiming: (name: string, ms: number) => void;
  reset: () => void;
};

export const useSession = create<SessionState>((set) => ({
  sectorId: "constitutional",
  difficulty: "moderate",
  status: "loading-avatar",
  statusDetail: "",
  problem: null,
  transcript: [],
  authorities: [],
  lastLatencyMs: null,
  opposingPending: false,
  pendingMention: null,
  citedCases: [],
  timings: {},
  setSector: (id) => set({ sectorId: id }),
  setDifficulty: (difficulty) => set({ difficulty }),
  setStatus: (status, statusDetail = "") => set({ status, statusDetail }),
  setProblem: (problem) => set({ problem }),
  addEntry: (e) => set((s) => ({ transcript: [...s.transcript, e] })),
  setAuthorities: (authorities) => set({ authorities }),
  setLatency: (lastLatencyMs) => set({ lastLatencyMs }),
  setOpposingPending: (opposingPending) => set({ opposingPending }),
  setMention: (pendingMention) => set({ pendingMention }),
  clearMention: () => set({ pendingMention: null }),
  addCitedCase: (c) =>
    set((s) => ({
      pendingMention: null,
      citedCases: s.citedCases.some((x) => x.documentId === c.documentId)
        ? s.citedCases
        : [...s.citedCases, c],
    })),
  setTiming: (name, ms) => set((s) => ({ timings: { ...s.timings, [name]: ms } })),
  reset: () =>
    set({
      difficulty: "moderate",
      status: "idle",
      statusDetail: "",
      problem: null,
      transcript: [],
      authorities: [],
      lastLatencyMs: null,
      opposingPending: false,
      pendingMention: null,
      citedCases: [],
      timings: {},
    }),
}));
