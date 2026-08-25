// Resolve a parsed citation to something in the knowledge base.
//
// The ladder runs most-precise first and every rung carries a confidence, so a
// weak guess is recorded as weak rather than silently treated as fact. An
// unresolved citation is still stored: those rows are the work queue for
// coverage, and in Phase 7 they are what triggers on-demand case research.

import type { KbDatabase } from "./db";
import type { ParsedCitation } from "./citations";

export type Resolution = {
  documentId?: string;
  chunkId?: string;
  confidence: number;
  resolver: "exact" | "fuzzy" | "none";
};

const NONE: Resolution = { confidence: 0, resolver: "none" };

const CONSTITUTION_DOC_ID = "cons-ug-1995";

/** Strip the noise that stops two spellings of one work from matching. */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/\bthe\b/g, " ")
    .replace(/\battorney general\b/g, "ag")
    .replace(/&/g, " and ")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Dice coefficient over character bigrams — tolerant of word-order drift. */
export function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (s: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
  };
  const A = bigrams(a);
  const B = bigrams(b);
  let shared = 0;
  let total = 0;
  for (const n of A.values()) total += n;
  for (const [g, n] of B) {
    total += n;
    const inA = A.get(g);
    if (inA) shared += Math.min(inA, n);
  }
  return (2 * shared) / total;
}

type WorkRow = { id: string; title: string; citation: string | null; chapter: string | null };

/**
 * In-memory index of works and cases.
 *
 * ~290 rows today, thousands once uploads and research land. Built once and
 * reused across a graph build (which resolves tens of thousands of citations),
 * because per-citation SQL for fuzzy title matching would dominate the run.
 */
export class ResolverIndex {
  private byChapter = new Map<string, string>();
  private byTitle = new Map<string, string>();
  private works: { id: string; norm: string }[] = [];
  private cases: { id: string; norm: string; year: number | null }[] = [];

  constructor(private db: KbDatabase) {
    const rows = db
      .prepare("SELECT id, title, citation, chapter FROM documents WHERE doc_type IN ('statute','constitution')")
      .all() as WorkRow[];
    for (const r of rows) {
      if (r.chapter && !this.byChapter.has(r.chapter)) this.byChapter.set(r.chapter, r.id);
      const norm = normalizeTitle(r.title);
      if (norm && !this.byTitle.has(norm)) this.byTitle.set(norm, r.id);
      this.works.push({ id: r.id, norm });
    }
    const caseRows = db
      .prepare("SELECT id, case_name, case_year FROM documents WHERE doc_type = 'case'")
      .all() as { id: string; case_name: string | null; case_year: number | null }[];
    for (const r of caseRows) {
      this.cases.push({
        id: r.id,
        norm: normalizeTitle(r.case_name ?? ""),
        year: r.case_year,
      });
    }
  }

  workByChapter(chapter: string): string | undefined {
    return this.byChapter.get(chapter);
  }

  /** Exact normalized title, else the best bigram match above a floor. */
  workByTitle(title: string): { id: string; score: number } | null {
    const norm = normalizeTitle(title);
    if (!norm) return null;
    const exact = this.byTitle.get(norm);
    if (exact) return { id: exact, score: 1 };
    let best: { id: string; score: number } | null = null;
    for (const w of this.works) {
      const score = diceCoefficient(norm, w.norm);
      if (score > (best?.score ?? 0)) best = { id: w.id, score };
    }
    // Below this, matches are coincidental overlaps of common legal words
    // ("… Act") rather than the same statute.
    return best && best.score >= 0.72 ? best : null;
  }

  caseByName(name: string, year?: number): { id: string; score: number } | null {
    const norm = normalizeTitle(name);
    if (!norm) return null;
    let best: { id: string; score: number } | null = null;
    for (const c of this.cases) {
      let score = diceCoefficient(norm, c.norm);
      // A matching year is strong corroboration for an otherwise fuzzy name.
      if (year && c.year === year) score = Math.min(1, score + 0.12);
      if (score > (best?.score ?? 0)) best = { id: c.id, score };
    }
    return best && best.score >= 0.62 ? best : null;
  }
}

/** First chunk of a document matching a structural address. */
function findChunk(
  db: KbDatabase,
  documentId: string,
  where: { sectionNum?: string; articleNum?: string; scheduleNum?: string; paragraph?: string }
): string | undefined {
  if (where.articleNum) {
    const row = db
      .prepare(
        "SELECT id FROM chunks WHERE document_id = ? AND article_num = ? AND split_index = 0 ORDER BY ordinal LIMIT 1"
      )
      .get(documentId, where.articleNum) as { id: string } | undefined;
    return row?.id;
  }
  if (where.scheduleNum) {
    const row = db
      .prepare(
        `SELECT id FROM chunks
         WHERE document_id = ? AND schedule_num = ? ${where.paragraph ? "AND section_num = ?" : ""}
         ORDER BY ordinal LIMIT 1`
      )
      .get(
        ...(where.paragraph
          ? [documentId, Number(where.scheduleNum), where.paragraph]
          : [documentId, Number(where.scheduleNum)])
      ) as { id: string } | undefined;
    return row?.id;
  }
  if (where.sectionNum) {
    const row = db
      .prepare(
        `SELECT id FROM chunks
         WHERE document_id = ? AND section_num = ? AND schedule_num IS NULL AND split_index = 0
         ORDER BY ordinal LIMIT 1`
      )
      .get(documentId, where.sectionNum) as { id: string } | undefined;
    return row?.id;
  }
  return undefined;
}

export function resolveCitation(
  db: KbDatabase,
  index: ResolverIndex,
  c: ParsedCitation,
  ctx: { fromDocumentId?: string } = {}
): Resolution {
  switch (c.kind) {
    case "article": {
      // Every "Article N" in Ugandan practice means the Constitution unless
      // the text says otherwise.
      const docId =
        c.workTitle && !/constitution/i.test(c.workTitle)
          ? index.workByTitle(c.workTitle)?.id
          : CONSTITUTION_DOC_ID;
      if (!docId || !c.article) return NONE;
      const chunkId = findChunk(db, docId, { articleNum: c.article });
      return chunkId
        ? { documentId: docId, chunkId, confidence: 0.95, resolver: "exact" }
        : { documentId: docId, confidence: 0.6, resolver: "exact" };
    }

    case "chapter": {
      const docId = c.chapter ? index.workByChapter(c.chapter) : undefined;
      return docId
        ? { documentId: docId, confidence: 0.95, resolver: "exact" }
        : NONE;
    }

    case "section":
    case "schedule": {
      // Chapter number is the most precise work key, then a named title, then
      // the citing document itself (statutes self-refer constantly).
      let docId: string | undefined;
      let workScore = 1;
      if (c.chapter) docId = index.workByChapter(c.chapter);
      if (!docId && c.workTitle) {
        const hit = index.workByTitle(c.workTitle);
        if (hit) {
          docId = hit.id;
          workScore = hit.score;
        }
      }
      if (!docId) docId = ctx.fromDocumentId;
      if (!docId) return NONE;

      const chunkId = findChunk(db, docId, {
        sectionNum: c.kind === "section" ? c.section : c.paragraph,
        scheduleNum: c.kind === "schedule" ? c.schedule : undefined,
        paragraph: c.paragraph,
      });
      const base = c.confidence * workScore;
      return chunkId
        ? { documentId: docId, chunkId, confidence: Math.min(0.95, base * 0.98), resolver: "exact" }
        : { documentId: docId, confidence: base * 0.6, resolver: "exact" };
    }

    case "case": {
      if (c.caseName) {
        const hit = index.caseByName(c.caseName, c.year);
        if (hit) {
          return {
            documentId: hit.id,
            confidence: Math.min(0.9, hit.score * c.confidence + 0.1),
            resolver: hit.score === 1 ? "exact" : "fuzzy",
          };
        }
      }
      // A bare reporter or docket with no name we hold. Kept unresolved
      // deliberately — this is the queue Phase 7's research reads from.
      return NONE;
    }

    default:
      return NONE;
  }
}
