// Find the case a student meant from what the microphone heard.
//
// Three signals, because none is sufficient alone: bigram similarity catches
// typos and word-order drift, phonetic overlap catches re-spellings the
// recogniser invents, and a matching year or reporter corroborates a name that
// is otherwise only plausible.
//
// The thresholds matter more than the scoring. Anything below AUTO_ACCEPT
// reaches the student as a question, never as an assertion — a moot trainer
// that silently puts the wrong authority in counsel's mouth is worse than one
// that asks.

import { getDb } from "./db";
import { diceCoefficient, normalizeTitle } from "./resolve";
import { phoneticOverlap } from "./phonetic";

/**
 * Best per-token similarity, averaged over the query's tokens.
 *
 * Whole-string similarity is structurally unfair to how lawyers actually talk:
 * "the Matovu case" against "Uganda v Commissioner of Prisons, ex parte
 * Matovu" scores near zero on bigrams simply because one string is six times
 * longer, even though the surname is an exact hit and is precisely how the
 * case is referred to in argument.
 */
function tokenSimilarity(query: string, candidate: string): number {
  const q = normalizeTitle(query).split(/\s+/).filter(Boolean);
  const c = normalizeTitle(candidate).split(/\s+/).filter(Boolean);
  if (q.length === 0 || c.length === 0) return 0;
  let total = 0;
  for (const qt of q) {
    let best = 0;
    for (const ct of c) best = Math.max(best, diceCoefficient(qt, ct));
    total += best;
  }
  return total / q.length;
}

export type CaseCandidate = {
  documentId: string;
  caseName: string;
  citation: string | null;
  court: string | null;
  year: number | null;
  score: number;
  verified: boolean;
};

/** At or above this, use it without asking. */
export const AUTO_ACCEPT = 0.82;
/** At or above this, offer it as a candidate to confirm. */
export const SUGGEST = 0.5;

type IndexRow = {
  documentId: string;
  caseName: string;
  norm: string;
  citation: string | null;
  court: string | null;
  year: number | null;
  verified: boolean;
};

let cache: { rows: IndexRow[]; builtAt: number } | null = null;
const CACHE_MS = 30_000;

function buildIndex(scope: string | null): IndexRow[] {
  const db = getDb();
  if (!db) return [];
  const rows = db
    .prepare(
      `SELECT id, case_name, reporter, court, case_year, verified, owner_scope
       FROM documents
       WHERE doc_type = 'case' AND case_name IS NOT NULL
         AND (owner_scope IS NULL OR owner_scope = ?)`
    )
    .all(scope) as Record<string, unknown>[];
  return rows.map((r) => ({
    documentId: r.id as string,
    caseName: r.case_name as string,
    norm: normalizeTitle(r.case_name as string),
    citation: (r.reporter as string) ?? null,
    court: (r.court as string) ?? null,
    year: (r.case_year as number) ?? null,
    verified: Boolean(r.verified),
  }));
}

function index(scope: string | null): IndexRow[] {
  // Scope-specific, so the cache key has to include it; a short TTL is simpler
  // than invalidating on every upload and the index is cheap to rebuild.
  if (cache && Date.now() - cache.builtAt < CACHE_MS) return cache.rows;
  const rows = buildIndex(scope);
  cache = { rows, builtAt: Date.now() };
  return rows;
}

export function invalidateCaseIndex() {
  cache = null;
}

export function searchCases(
  q: { name: string; reporter?: string; year?: number; scope?: string | null },
  limit = 4
): CaseCandidate[] {
  const rows = index(q.scope ?? null);
  if (rows.length === 0 || !q.name.trim()) return [];
  const norm = normalizeTitle(q.name);

  return rows
    .map((r) => {
      const dice = diceCoefficient(norm, r.norm);
      const phon = phoneticOverlap(q.name, r.caseName);
      const tok = tokenSimilarity(q.name, r.caseName);

      // Two ways to be the same case, and the better one wins:
      //  - whole-name similarity, for a student who said the full citation;
      //  - token similarity, for one who said "the Matovu case".
      // The second is discounted, because a surname is genuinely less certain
      // than a full name — it should land in "confirm", not auto-accept.
      const wholeName = dice * 0.62 + phon * 0.38;
      const bySurname = (tok * 0.5 + phon * 0.5) * 0.88;
      let score = Math.max(wholeName, bySurname);
      if (q.year && r.year === q.year) score = Math.min(1, score + 0.1);
      if (
        q.reporter &&
        r.citation &&
        normalizeTitle(q.reporter) === normalizeTitle(r.citation)
      ) {
        score = Math.min(1, score + 0.12);
      }
      return {
        documentId: r.documentId,
        caseName: r.caseName,
        citation: r.citation,
        court: r.court,
        year: r.year,
        verified: r.verified,
        score,
      };
    })
    .filter((c) => c.score >= SUGGEST)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The single best match, only if it clears the auto-accept bar. */
export function bestCase(
  q: Parameters<typeof searchCases>[0]
): CaseCandidate | null {
  const [top] = searchCases(q, 1);
  return top && top.score >= AUTO_ACCEPT ? top : null;
}
