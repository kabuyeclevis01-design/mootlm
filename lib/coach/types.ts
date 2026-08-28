// Coaching and authority types.
//
// These used to live in app/api/coach/route.ts, which meant lib/store.ts
// imported its types from an API route. They are domain types, not route
// types — the debrief route, the session store and the review page all need
// them, so they live here.

/** A retrieved authority, embedding stripped — shown as clickable citations. */
export type Authority = {
  id: string;
  source: "constitution" | "statute" | "case";
  ref: string;
  title: string;
  text: string;
  url?: string;
  /** False when the court's record does not confirm it — badged in the UI. */
  verified?: boolean;
};

export type Scores = {
  legalReasoning: number;
  useOfAuthority: number;
  structure: number;
  responsiveness: number;
};

/**
 * One exchange's review, produced AFTER the session ends.
 *
 * Deliberately not shown during the moot: reading a supplied script aloud
 * teaches nothing. The value is in the comparison — what counsel actually
 * said, against what could have been said at that same moment.
 */
export type ExchangeReview = {
  /** Index into the session transcript of the counsel turn being reviewed. */
  turnIndex: number;
  /** What counsel actually said, as transcribed. */
  said: string;
  /** The judge's question counsel was answering, if any. */
  inResponseTo?: string;
  /** A speakable submission counsel could have made instead, first person. */
  couldHaveSaid: string;
  /** Why that would have landed better. */
  why: string;
  scores: Scores;
};

export type Debrief = {
  overall: Scores;
  exchanges: ExchangeReview[];
  /** Arc-level observation across the whole argument. */
  arc: string;
  /** Authorities that were on the record but never used. */
  missedAuthorities?: Authority[];
  /** The final verdict of the moot case based on submissions. */
  verdict?: {
    winner: "appellant" | "respondent";
    outcome: string;
    reason: string;
  };
  generatedAt: number;
};

export const SCORE_LABELS: Record<keyof Scores, string> = {
  legalReasoning: "Legal reasoning",
  useOfAuthority: "Use of authority",
  structure: "Structure",
  responsiveness: "Responsiveness",
};

export function averageScore(s: Scores): number {
  return Math.round(
    (s.legalReasoning + s.useOfAuthority + s.structure + s.responsiveness) / 4
  );
}
