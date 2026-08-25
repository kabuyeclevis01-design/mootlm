// Embed the curated landmark-case seed file into the corpus.
// NOTE: ULII's robots.txt signals ai-input=no for its judgment pages, so we do
// NOT scrape ULII. This seed holds well-known landmark cases with short
// original summaries; full case-law coverage needs a data agreement with
// ULII / Laws.Africa.
// Run: npx tsx scripts/ingest-cases.ts

import { promises as fs } from "fs";
import path from "path";
import { embed } from "../lib/rag/embeddings";
import type { LegalChunk } from "../lib/rag/store";

const SEED = path.join(process.cwd(), "data", "seed", "landmark-cases.json");
const OUT = path.join(process.cwd(), "data", "corpus", "landmark-cases.json");

type SeedCase = {
  name: string;
  citation: string;
  sectors: string[];
  summary: string;
  url?: string;
};

async function main() {
  const seeds: SeedCase[] = JSON.parse(await fs.readFile(SEED, "utf8"));
  const texts = seeds.map((s) => `${s.name} ${s.citation}. ${s.summary}`);
  console.log(`Embedding ${seeds.length} landmark cases…`);
  const vecs = await embed(texts);
  const out: LegalChunk[] = seeds.map((s, i) => ({
    id: `case-${i}`,
    source: "case",
    ref: `${s.name}, ${s.citation}`,
    title: s.name,
    text: s.summary,
    sectors: s.sectors,
    url: s.url,
    embedding: vecs[i],
  }));
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(out));
  console.log(`Wrote ${out.length} chunks → ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
