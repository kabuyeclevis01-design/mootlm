// Does graph expansion earn its place?
//
// Two questions: does it cost anything measurable (it must not — the budget
// is one indexed query), and does it actually surface provisions that
// similarity search missed?
//
// Run: npx tsx scripts/bench-graph-expand.ts

import { retrieveFromKb, expandWithGraph } from "../lib/kb/retrieve";
import { embed } from "../lib/rag/embeddings";

const QUERIES: { q: string; sectorId: string }[] = [
  { q: "compulsory acquisition of land without prior compensation", sectorId: "land" },
  { q: "freedom of expression and permissible limitations", sectorId: "constitutional" },
  { q: "right to a fair hearing before an impartial tribunal", sectorId: "constitutional" },
  { q: "directors fiduciary duty to the company", sectorId: "company" },
  { q: "presumption of innocence and burden of proof", sectorId: "criminal" },
  { q: "remoteness of damage in breach of contract", sectorId: "contract" },
  { q: "objection to assessment tax appeals tribunal", sectorId: "tax" },
  { q: "certificate of title indefeasibility fraud", sectorId: "land" },
];

async function main() {
  await embed(["warm"]);
  // Warm the database too, or the first timed query absorbs the connection
  // open and the cold page cache — which measured 13ms and made this
  // assertion flaky. Production runs warm; that is what the budget is about.
  const warm = await retrieveFromKb(QUERIES[0].q, { k: 6, expand: false });
  if (warm) expandWithGraph(warm.map((c) => c.id));

  let totalExpandMs = 0;
  let added = 0;
  let queriesHelped = 0;

  for (const { q, sectorId } of QUERIES) {
    const base = await retrieveFromKb(q, { k: 6, sectorId, expand: false });
    if (!base) {
      console.error("KB unavailable — run: npm run kb:migrate");
      process.exit(1);
    }
    const seeds = base.map((c) => c.id);

    const t = performance.now();
    const extra = expandWithGraph(seeds);
    const ms = performance.now() - t;
    totalExpandMs += ms;
    added += extra.length;
    if (extra.length) queriesHelped++;

    console.log(`\n${q}  [${sectorId}]  (+${extra.length} in ${ms.toFixed(2)}ms)`);
    for (const c of base.slice(0, 3)) console.log(`    similarity  ${c.ref.slice(0, 66)}`);
    for (const c of extra) console.log(`    GRAPH       ${c.ref.slice(0, 66)}  [${c.via}]`);
  }

  console.log(
    `\n${added} chunks added across ${queriesHelped}/${QUERIES.length} queries` +
      `  ·  ${(totalExpandMs / QUERIES.length).toFixed(2)}ms avg expansion`
  );
  const avg = totalExpandMs / QUERIES.length;
  console.log(
    avg < 3
      ? "within the 3ms budget"
      : `OVER BUDGET (${avg.toFixed(2)}ms) — expansion is supposed to be free next to the LLM call`
  );
  process.exit(avg < 3 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
