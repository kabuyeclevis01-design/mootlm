// File-based vector store. Two corpus layouts coexist under data/corpus/
// (including subdirectories, e.g. data/corpus/acts/):
//
//  - legacy: <name>.json holds chunks WITH inline `embedding` arrays
//    (constitution, landmark cases — no re-ingestion required);
//  - split:  <name>.json holds chunks WITHOUT embeddings, and a sibling
//    <name>.f32 holds a contiguous Float32Array where row i is chunk i.
//
// Either way, vectors end up in one packed Float32Array per process, so a
// statute-book-scale corpus (~60k chunks × 384 dims) costs one ~90MB buffer
// and a few ms per query for the brute-force cosine scan — no ANN needed.
// When Supabase lands, this store swaps for pgvector: the split format maps
// 1:1 onto a table + vector column.

import { promises as fs } from "fs";
import path from "path";
import { embed, EMBEDDING_DIM } from "./embeddings";
import { retrieveFromKb, type RetrieveOptions } from "../kb/retrieve";

export type { RetrieveOptions };

export type LegalChunk = {
  id: string;
  source: "constitution" | "statute" | "case";
  /** Human citation, e.g. "Art. 26, Constitution of Uganda 1995" */
  ref: string;
  title: string;
  text: string;
  sectors: string[]; // law sector ids this chunk is relevant to; [] = all
  url?: string;
  /**
   * How this chunk was reached, when it was not by similarity — set by the
   * citation-graph expansion so the prompt can say why it is here.
   */
  via?: string;
  /** False when the court's record does not confirm this authority. */
  verified?: boolean;
  /** Only present in legacy corpus files; stripped at load time. */
  embedding?: number[];
};

const CORPUS_DIR = path.join(process.cwd(), "data", "corpus");

type Corpus = {
  chunks: LegalChunk[];
  /** Packed row-major vectors; row i belongs to chunks[i]. */
  vectors: Float32Array;
};

// Cache the in-flight promise, not the result: /api/judge and /api/coach fire
// concurrently, and each would otherwise build its own copy of the corpus.
let corpusPromise: Promise<Corpus> | null = null;

async function listJsonFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listJsonFiles(p)));
    else if (e.name.endsWith(".json")) out.push(p);
  }
  return out;
}

async function loadFile(
  jsonPath: string
): Promise<{ chunks: LegalChunk[]; vectors: Float32Array }> {
  const chunks = JSON.parse(await fs.readFile(jsonPath, "utf8")) as LegalChunk[];
  const f32Path = jsonPath.replace(/\.json$/, ".f32");
  let sidecar: Buffer | null = null;
  try {
    sidecar = await fs.readFile(f32Path);
  } catch {}

  if (sidecar) {
    const vectors = new Float32Array(
      sidecar.buffer,
      sidecar.byteOffset,
      sidecar.byteLength / Float32Array.BYTES_PER_ELEMENT
    );
    if (vectors.length !== chunks.length * EMBEDDING_DIM) {
      throw new Error(
        `${path.basename(f32Path)}: ${vectors.length} floats for ` +
          `${chunks.length} chunks (expected ${chunks.length * EMBEDDING_DIM})`
      );
    }
    return { chunks, vectors: vectors.slice() }; // copy off the Buffer pool
  }

  // Legacy layout: inline embedding arrays.
  const kept: LegalChunk[] = [];
  const vectors = new Float32Array(chunks.length * EMBEDDING_DIM);
  for (const c of chunks) {
    if (!c.embedding || c.embedding.length !== EMBEDDING_DIM) {
      console.warn(`corpus: skipping ${c.id} in ${path.basename(jsonPath)} — bad embedding`);
      continue;
    }
    vectors.set(c.embedding, kept.length * EMBEDDING_DIM);
    delete c.embedding;
    kept.push(c);
  }
  return { chunks: kept, vectors: vectors.subarray(0, kept.length * EMBEDDING_DIM) };
}

function getCorpus(): Promise<Corpus> {
  if (!corpusPromise) {
    corpusPromise = (async () => {
      const files = await listJsonFiles(CORPUS_DIR);
      // ~280 files, previously read strictly one at a time. Load in bounded
      // batches so the reads overlap without opening 280 descriptors at once;
      // order is preserved so chunk ids stay stable across runs.
      const CONCURRENCY = 16;
      const parts: Awaited<ReturnType<typeof loadFile>>[] = [];
      for (let i = 0; i < files.length; i += CONCURRENCY) {
        const batch = await Promise.all(
          files.slice(i, i + CONCURRENCY).map(async (f) => {
            try {
              return await loadFile(f);
            } catch (err) {
              console.warn(`corpus: failed to load ${f}:`, err instanceof Error ? err.message : err);
              return null;
            }
          })
        );
        for (const p of batch) if (p) parts.push(p);
      }
      const total = parts.reduce((n, p) => n + p.chunks.length, 0);
      const chunks: LegalChunk[] = [];
      const vectors = new Float32Array(total * EMBEDDING_DIM);
      for (const p of parts) {
        vectors.set(p.vectors, chunks.length * EMBEDDING_DIM);
        chunks.push(...p.chunks);
      }
      return { chunks, vectors };
    })();
  }
  return corpusPromise;
}

/** All chunks, embeddings stripped. RAG degrades gracefully to [] pre-ingest. */
export async function loadCorpus(): Promise<LegalChunk[]> {
  return (await getCorpus()).chunks;
}

/**
 * Chunks alongside their packed vectors, row i belonging to chunks[i].
 *
 * For tooling that needs the raw embeddings — the retrieval benchmark, and
 * the SQLite migration, which copies these vectors straight into the store
 * rather than paying to re-embed ~18k chunks that have not changed.
 */
export async function loadCorpusWithVectors(): Promise<Corpus> {
  return getCorpus();
}

/**
 * Retrieve authorities for a query.
 *
 * Backed by data/kb.sqlite when it has been built, and by the file corpus
 * otherwise — so a fresh clone, or a machine where the native SQLite stack
 * won't load, still runs. `KB_BACKEND=files` forces the old path as a rollback
 * without touching any call site.
 *
 * scripts/bench-retrieve.ts asserts both backends return the same top-k.
 */
export async function retrieve(
  query: string,
  opts: RetrieveOptions = {}
): Promise<LegalChunk[]> {
  if (process.env.KB_BACKEND !== "files") {
    try {
      const fromKb = await retrieveFromKb(query, opts);
      if (fromKb) return fromKb;
    } catch (err) {
      console.warn(
        "kb: SQLite retrieval failed, falling back to the file corpus:",
        err instanceof Error ? err.message : err
      );
    }
  }
  return retrieveFromFiles(query, opts);
}

async function retrieveFromFiles(
  query: string,
  opts: RetrieveOptions = {}
): Promise<LegalChunk[]> {
  const { k = 6, sectorId, sources } = opts;
  // The corpus load and the query embedding are independent — on a cold
  // process these are the two most expensive awaits in the request, and
  // running them serially paid for both back to back.
  const [{ chunks, vectors }, [qvec]] = await Promise.all([
    getCorpus(),
    embed([query]),
  ]);
  if (chunks.length === 0) return [];

  // Single pass: score and keep only the running top-k. The previous version
  // materialised an index array over every chunk and then sorted all ~18k
  // scored objects to take 6 — a full sort and two large allocations on the
  // critical path, per request, twice per turn.
  const top: { i: number; score: number }[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (sources && !sources.includes(c.source)) continue;
    // Vectors are normalized, so dot product == cosine similarity.
    const off = i * EMBEDDING_DIM;
    let dot = 0;
    for (let d = 0; d < EMBEDDING_DIM; d++) dot += qvec[d] * vectors[off + d];
    // Sector tags are heuristic (many acts untagged or mistagged), so a
    // matching tag is a nudge, never a gate — hard filtering excluded
    // on-point law (e.g. the Succession Act from land/inheritance disputes).
    if (sectorId && c.sectors.includes(sectorId)) dot += 0.05;

    if (top.length < k) {
      top.push({ i, score: dot });
      if (top.length === k) top.sort((a, b) => b.score - a.score);
    } else if (dot > top[k - 1].score) {
      // Insert into the sorted k-window, displacing the weakest.
      let j = k - 1;
      while (j > 0 && top[j - 1].score < dot) {
        top[j] = top[j - 1];
        j--;
      }
      top[j] = { i, score: dot };
    }
  }
  if (top.length < k) top.sort((a, b) => b.score - a.score);
  return top.map(({ i }) => chunks[i]);
}

export function formatContext(chunks: LegalChunk[]): string {
  if (chunks.length === 0) return "";
  return (
    "\n\nAuthorities retrieved for this exchange (an automatic, possibly incomplete selection — prefer these and cite them precisely; you may also rely on other Ugandan law you are certain of, but NEVER guess or invent a section number or case name):\n" +
    chunks
      .map(
        (c) =>
          `- ${c.ref}${c.via ? ` [${c.via}]` : ""}${c.verified === false ? " [UNCONFIRMED — the record does not verify this; do not treat it as settled]" : ""} — ${c.title}: ${c.text.slice(0, 500)}`
      )
      .join("\n")
  );
}
