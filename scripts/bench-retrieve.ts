// Guards every change to retrieval ranking.
//
// Asserts the live retrieve() — whichever backend it resolves to — returns
// exactly what the original full-scan-and-sort implementation returned over
// the packed file corpus, and reports the latency difference. This is what
// makes the SQLite migration provably a storage change and not a quality
// change; run it after touching lib/kb/retrieve.ts or lib/rag/store.ts.
//
// Run: npx tsx scripts/bench-retrieve.ts
//      KB_BACKEND=files npx tsx scripts/bench-retrieve.ts   (file path only)

import { retrieve, loadCorpusWithVectors, type LegalChunk } from "../lib/rag/store";
import { embed, EMBEDDING_DIM } from "../lib/rag/embeddings";
import { kbReady } from "../lib/kb/retrieve";

const kbLabel = () => (kbReady() ? "sqlite" : "files (no kb built)");

const QUERIES: { q: string; sectorId?: string }[] = [
  { q: "compulsory acquisition of land without prior compensation", sectorId: "land" },
  { q: "certificate of title indefeasibility fraud", sectorId: "land" },
  { q: "customary tenure and bona fide occupants", sectorId: "land" },
  { q: "directors fiduciary duty to the company", sectorId: "company" },
  { q: "minority shareholder oppression remedy", sectorId: "company" },
  { q: "winding up on just and equitable grounds", sectorId: "company" },
  { q: "presumption of innocence and burden of proof", sectorId: "criminal" },
  { q: "bail pending trial constitutional right", sectorId: "criminal" },
  { q: "sentencing discretion and mitigating factors", sectorId: "criminal" },
  { q: "objection to assessment tax appeals tribunal", sectorId: "tax" },
  { q: "input tax credit value added tax", sectorId: "tax" },
  { q: "resident person chargeable income", sectorId: "tax" },
  { q: "offer acceptance and consideration", sectorId: "contract" },
  { q: "remoteness of damage in breach of contract", sectorId: "contract" },
  { q: "frustration and impossibility of performance", sectorId: "contract" },
  { q: "freedom of expression and permissible limitations", sectorId: "constitutional" },
  { q: "right to a fair hearing before an impartial tribunal", sectorId: "constitutional" },
  { q: "judicial review of executive action", sectorId: "constitutional" },
  { q: "deprivation of property article 26", sectorId: "constitutional" },
  { q: "what is the authority for that proposition" },
];

/** The original implementation, verbatim in behaviour: score all, sort all. */
async function retrieveOriginal(
  chunks: LegalChunk[],
  vectors: Float32Array,
  query: string,
  k: number,
  sectorId?: string
): Promise<LegalChunk[]> {
  const [qvec] = await embed([query]);
  const candidates: number[] = [];
  for (let i = 0; i < chunks.length; i++) candidates.push(i);
  return candidates
    .map((i) => {
      const off = i * EMBEDDING_DIM;
      let dot = 0;
      for (let d = 0; d < EMBEDDING_DIM; d++) dot += qvec[d] * vectors[off + d];
      if (sectorId && chunks[i].sectors.includes(sectorId)) dot += 0.05;
      return { i, score: dot };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ i }) => chunks[i]);
}

async function main() {
  const K = 6;
  console.log("Loading corpus…");
  const { chunks, vectors } = await loadCorpusWithVectors();
  if (chunks.length === 0) {
    console.error("Corpus is empty — run the ingest scripts first.");
    process.exit(1);
  }
  console.log(`${chunks.length} chunks · ${QUERIES.length} queries\n`);

  // Warm the embedder so the timing comparison isn't dominated by init.
  await embed(["warm"]);

  let mismatches = 0;
  let tOld = 0;
  let tNew = 0;

  for (const { q, sectorId } of QUERIES) {
    // expand:false — this bench measures RANKING equivalence. Graph expansion
    // appends related provisions after the ranked results by design, and is
    // measured separately by scripts/bench-graph-expand.ts.
    const t1 = performance.now();
    const got = await retrieve(q, { k: K, sectorId, expand: false });
    tNew += performance.now() - t1;

    const t2 = performance.now();
    const want = await retrieveOriginal(chunks, vectors, q, K, sectorId);
    tOld += performance.now() - t2;

    const gotIds = got.map((c) => c.id).join(",");
    const wantIds = want.map((c) => c.id).join(",");
    if (gotIds !== wantIds) {
      mismatches++;
      console.error(`\nMISMATCH  ${JSON.stringify(q)}${sectorId ? ` [${sectorId}]` : ""}`);
      console.error(`  top-${K}: ${gotIds}`);
      console.error(`  full   : ${wantIds}`);
    } else {
      console.log(`ok  ${q.slice(0, 52).padEnd(54)} ${got[0].ref.slice(0, 44)}`);
    }
  }

  const backend = process.env.KB_BACKEND === "files" ? "files (forced)" : kbLabel();
  console.log(
    `\n${QUERIES.length - mismatches}/${QUERIES.length} queries agree` +
      `  ·  ${backend} ${(tNew / QUERIES.length).toFixed(1)}ms avg` +
      `  ·  reference full-sort ${(tOld / QUERIES.length).toFixed(1)}ms avg`
  );
  if (mismatches > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
