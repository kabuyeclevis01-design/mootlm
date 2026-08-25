// Retrieval against the SQLite knowledge base.
//
// Behaviour is deliberately identical to the file-backed implementation this
// replaces — scripts/bench-retrieve.ts asserts the two return the same top-k
// for a fixture set, so the store swap is provably not a quality change.
//
// The one structural difference: vec0 returns a k-nearest list, so the sector
// bonus can no longer be applied to every chunk before ranking. We over-fetch
// a wide candidate set and apply the bonus in JS, which reproduces the old
// ordering as long as the bonus can only promote a chunk a few positions
// (0.05 on MiniLM cosine scores in the 0.3-0.7 band moves 1-3 places).

import { getDb, toBlob } from "./db";
import { embed, EMBEDDING_DIM } from "../rag/embeddings";
import type { LegalChunk } from "../rag/store";

export type RetrieveOptions = {
  k?: number;
  sectorId?: string;
  sources?: LegalChunk["source"][];
  /** Session scope for uploaded/researched documents; null = global only. */
  scope?: string | null;
  /** Include documents the court's record doesn't confirm. */
  includeUnverified?: boolean;
  /** Precomputed query embedding, when the caller has already paid for one. */
  queryVector?: Float32Array;
  /**
   * Append up to GRAPH_BUDGET related provisions from the citation graph.
   * Defaults to the KB_GRAPH_EXPAND env flag.
   */
  expand?: boolean;
};

/**
 * Extra chunks the graph may append. Deliberately small: these are added
 * AFTER the similarity results and never displace one, so the budget is
 * about prompt size, not ranking.
 */
const GRAPH_BUDGET = 3;

/**
 * How many neighbours to pull before applying the sector bonus.
 *
 * Wide enough that the +0.05 nudge can't promote a chunk from outside the
 * window into the final top-k. sqlite-vec brute-forces ~18k rows in single
 * digit milliseconds, so this costs essentially nothing.
 */
const OVERFETCH = (k: number) => Math.max(64, k * 10);

type ChunkCols = {
  id: string;
  source: LegalChunk["source"];
  ref: string;
  title: string;
  text: string;
  sectors: string;
  url: string | null;
  verified: number;
};

type Row = ChunkCols & { distance: number };

export function kbReady(): boolean {
  const db = getDb();
  if (!db) return false;
  try {
    const row = db.prepare("SELECT COUNT(*) n FROM chunks").get() as { n: number };
    return row.n > 0;
  } catch {
    return false;
  }
}

export async function retrieveFromKb(
  query: string,
  opts: RetrieveOptions = {}
): Promise<LegalChunk[] | null> {
  const db = getDb();
  if (!db) return null;

  const { k = 6, sectorId, sources, scope = null, includeUnverified = true } = opts;

  const qvec =
    opts.queryVector ?? new Float32Array((await embed([query]))[0]);
  if (qvec.length !== EMBEDDING_DIM) return null;

  const filters: string[] = [];
  const params: Record<string, unknown> = {
    qvec: toBlob(qvec),
    overfetch: OVERFETCH(k),
  };

  if (sources?.length) {
    // Inlined rather than bound: a fixed vocabulary of three literals, and
    // SQLite cannot bind a list.
    const safe = sources.filter((s) =>
      ["constitution", "statute", "case", "upload"].includes(s)
    );
    if (safe.length === 0) return [];
    filters.push(`c.source IN (${safe.map((s) => `'${s}'`).join(",")})`);
  }
  if (!includeUnverified) filters.push("d.verified = 1");
  // Uploaded and researched material belongs to the session that produced it;
  // global corpus rows (owner_scope IS NULL) are visible to everyone.
  filters.push(scope ? "(d.owner_scope IS NULL OR d.owner_scope = @scope)" : "d.owner_scope IS NULL");
  if (scope) params.scope = scope;

  const rows = db
    .prepare(
      `WITH knn AS (
         SELECT chunk_rowid, distance
         FROM vec_chunks
         WHERE embedding MATCH @qvec AND k = @overfetch
       )
       SELECT c.id, c.source, c.ref, c.title, c.text, c.sectors, c.url, d.verified, knn.distance
       FROM knn
       JOIN chunks c    ON c.rowid_pk = knn.chunk_rowid
       JOIN documents d ON d.id = c.document_id
       ${filters.length ? `WHERE ${filters.join(" AND ")}` : ""}
       ORDER BY knn.distance`
    )
    .all(params) as Row[];

  const primary = rows
    .map((r) => {
      // vec0 cosine distance on normalized vectors is 1 - cosine similarity,
      // so this recovers exactly the dot product the file store scored on.
      let score = 1 - r.distance;
      const sectors: string[] = JSON.parse(r.sectors);
      // Sector tags are heuristic (many acts untagged or mistagged), so a
      // matching tag is a nudge, never a gate — hard filtering excluded
      // on-point law (e.g. the Succession Act from land/inheritance disputes).
      if (sectorId && sectors.includes(sectorId)) score += 0.05;
      return { r, score, sectors };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ r, sectors }) => ({
      id: r.id,
      source: r.source,
      ref: r.ref,
      title: r.title,
      text: r.text,
      sectors,
      url: r.url ?? undefined,
      // Researched cases are retrievable like anything else, so their
      // unverified status has to travel with them — into the prompt, where the
      // judge is told not to rely on it, and into the panel, where it is badged.
      verified: Boolean(r.verified),
    }));

  // On by default: measured at ~1.6ms against an indexed table, and it is the
  // only thing that surfaces the constitutional hook for queries the embedder
  // ranks badly (Art. 28 sits at raw rank 33 for "fair hearing" — no similarity
  // nudge reaches it, but every statute about fair hearing cites it).
  // KB_GRAPH_EXPAND=0 is the kill switch.
  const expand = opts.expand ?? process.env.KB_GRAPH_EXPAND !== "0";
  if (!expand || primary.length === 0) return primary;
  return [...primary, ...expandWithGraph(primary.map((c) => c.id))];
}

/**
 * Pull in provisions the retrieved ones are connected to.
 *
 * Similarity search finds text that reads like the query; it cannot find the
 * constitutional hook a statute is subject to, or the case that interpreted
 * it, because those say different words. Students are systematically marked
 * down for missing exactly that link, so one hop of the citation graph is
 * worth more here than a wider cosine net.
 *
 * Strictly ONE indexed query, depth 1, no recursion. If this ever shows up in
 * a latency profile it is wrong — the whole point is that it is free next to
 * the LLM call it feeds.
 */
export function expandWithGraph(seedIds: string[]): LegalChunk[] {
  const db = getDb();
  if (!db || seedIds.length === 0) return [];
  const placeholders = seedIds.map(() => "?").join(",");

  const rows = db
    .prepare(
      `SELECT ch.id, ch.source, ch.ref, ch.title, ch.text, ch.sectors, ch.url, ch.verified,
              MAX(ct.confidence) conf,
              MAX(CASE WHEN ch.source = 'constitution' THEN 1 ELSE 0 END) is_const,
              MAX(CASE WHEN ct.edge_type = 'interprets' THEN 1 ELSE 0 END) interprets
       FROM citations ct
       JOIN chunks ch ON ch.id = ct.dst_chunk_id
       WHERE ct.src_chunk_id IN (${placeholders})
         AND ct.dst_chunk_id IS NOT NULL
         AND ct.dst_chunk_id NOT IN (${placeholders})
         AND ct.confidence >= 0.7
       GROUP BY ch.id
       -- Constitutional hooks first, then judicial interpretation, then
       -- whatever the citation was most confident about.
       ORDER BY is_const DESC, interprets DESC, conf DESC
       LIMIT ?`
    )
    .all(...seedIds, ...seedIds, GRAPH_BUDGET) as (ChunkCols & {
    conf: number;
    is_const: number;
    interprets: number;
  })[];

  return rows.map((r) => ({
    id: r.id,
    source: r.source,
    ref: r.ref,
    title: r.title,
    text: r.text,
    sectors: JSON.parse(r.sectors),
    url: r.url ?? undefined,
    verified: Boolean(r.verified),
    // Tells the bench this arrived by citation rather than similarity, so it
    // reads as "the provision your authority is subject to" rather than
    // "another thing that sounded relevant".
    via: r.interprets ? "interpreted by an authority above" : "cited by an authority above",
  }));
}

/** Counts by source, for the library page — replaces materialising the corpus. */
export function corpusCounts(): Record<string, number> | null {
  const db = getDb();
  if (!db) return null;
  const rows = db
    .prepare("SELECT source, COUNT(*) n FROM chunks GROUP BY source")
    .all() as { source: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.source, r.n]));
}

export type CaseSummary = {
  id: string;
  caseName: string;
  citation: string | null;
  court: string | null;
  year: number | null;
  sectors: string[];
  url: string | null;
  text: string;
  verified: boolean;
};

/** Landmark cases for the library page. */
export function listCases(): CaseSummary[] | null {
  const db = getDb();
  if (!db) return null;
  const rows = db
    .prepare(
      `SELECT d.id, d.case_name, d.reporter, d.court, d.case_year, d.sectors, d.url, d.verified,
              (SELECT text FROM chunks c WHERE c.document_id = d.id ORDER BY c.ordinal LIMIT 1) AS text
       FROM documents d
       WHERE d.doc_type = 'case'
       ORDER BY d.case_year IS NULL, d.case_year`
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    caseName: (r.case_name as string) ?? "",
    citation: (r.reporter as string) ?? null,
    court: (r.court as string) ?? null,
    year: (r.case_year as number) ?? null,
    sectors: JSON.parse((r.sectors as string) ?? "[]"),
    url: (r.url as string) ?? null,
    text: (r.text as string) ?? "",
    verified: Boolean(r.verified),
  }));
}
