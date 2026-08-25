// Client-side session history in localStorage. Interim persistence until
// Supabase accounts land — the shape mirrors the future `sessions` table.

import type { TranscriptEntry } from "./store";
import type { Debrief } from "@/lib/coach/types";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";

export type SavedSession = {
  id: string;
  sectorId: string;
  difficulty?: SessionDifficulty;
  startedAt: number;
  updatedAt: number;
  problemTitle: string | null;
  /** Kept in full so the review page can show what was actually argued about. */
  problem: MootProblem | null;
  transcript: TranscriptEntry[];
  /** Written once, after the session ends. Null until the review is built. */
  debrief: Debrief | null;
};

const KEY = "mootlm.sessions.v1";
const MAX_SESSIONS = 50;

export function listSessions(): SavedSession[] {
  if (typeof window === "undefined") return [];
  try {
    const all: SavedSession[] = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    // Sessions saved before difficulty field land default to "moderate".
    return all
      .map((s) => ({
        ...s,
        difficulty: s.difficulty ?? "moderate",
        problem: s.problem ?? null,
        debrief: s.debrief ?? null,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function getSession(id: string): SavedSession | null {
  return listSessions().find((s) => s.id === id) ?? null;
}

export function saveSession(session: SavedSession) {
  if (typeof window === "undefined") return;
  try {
    const rest = listSessions().filter((s) => s.id !== session.id);
    localStorage.setItem(
      KEY,
      JSON.stringify([session, ...rest].slice(0, MAX_SESSIONS))
    );
  } catch {
    // storage full or blocked — history is best-effort
  }
}

/** Attach a debrief to an already-saved session without rewriting the rest. */
export function saveDebrief(id: string, debrief: Debrief) {
  const session = getSession(id);
  if (!session) return;
  saveSession({ ...session, debrief, updatedAt: Date.now() });
}
