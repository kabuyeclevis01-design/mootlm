// Ingest the Constitution of Uganda (1995, rev. 2017) from the Constitute
// Project API into the local vector corpus.
// Run: npx tsx scripts/ingest-constitution.ts

import { promises as fs } from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { embed } from "../lib/rag/embeddings";
import type { LegalChunk } from "../lib/rag/store";

const CONS_ID = "Uganda_2017";
const URL = `https://www.constituteproject.org/service/html?cons_id=${CONS_ID}&lang=en`;
const OUT = path.join(process.cwd(), "data", "corpus", "constitution-uganda.json");

async function main() {
  console.log(`Fetching ${CONS_ID} from Constitute…`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`Constitute API ${res.status}`);
  const { html } = (await res.json()) as { html: string };
  const $ = cheerio.load(html);

  // h2 = chapters, h3 = articles. Collect text under each h3, tracking chapter.
  type Section = { chapter: string; article: string; text: string[] };
  const sections: Section[] = [];
  let chapter = "";
  let current: Section | null = null;

  $("h2, h3, p").each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (!text) return;
    const isBody = tag === "p" && $(el).hasClass("content");
    // Article headings inside chapters are plain <p> (section type "title"),
    // e.g. "26. Protection from deprivation of property".
    const isHeading = tag === "h2" || tag === "h3" || (tag === "p" && !isBody);
    if (tag === "h2") {
      chapter = text;
      current = null;
    } else if (isHeading) {
      current = { chapter, article: text, text: [] };
      sections.push(current);
    } else if (current) {
      current.text.push(text);
    } else if (chapter) {
      // preamble / objectives text with no h3 yet
      current = { chapter, article: chapter, text: [text] };
      sections.push(current);
    }
  });

  const chunks: Omit<LegalChunk, "embedding">[] = sections
    .filter((s) => s.text.length > 0)
    .map((s) => {
      const artMatch = s.article.match(/^(\d+)\.\s*(.*)/);
      const ref = artMatch
        ? `Art. ${artMatch[1]}, Constitution of the Republic of Uganda, 1995`
        : `${s.article}, Constitution of the Republic of Uganda, 1995`;
      return {
        id: `cons-ug-${sections.indexOf(s)}`,
        source: "constitution" as const,
        ref,
        title: artMatch ? artMatch[2] : s.article,
        text: `${s.chapter} — ${s.article}: ${s.text.join(" ")}`.slice(0, 2500),
        // Every provision of the Constitution is constitutional law. This was
        // [] — which reads as "relevant to all sectors" but actually means
        // "never nudged", so retrieve()'s +0.05 sector bonus was lifting
        // statutes *tagged* constitutional ABOVE the Constitution itself in a
        // constitutional-law moot. The Constitution is still retrievable in
        // every other sector on cosine similarity alone, exactly as before.
        sectors: ["constitutional"],
        url: `https://www.constituteproject.org/constitution/${CONS_ID}`,
      };
    });

  console.log(`Parsed ${chunks.length} sections. Embedding…`);
  const out: LegalChunk[] = [];
  const BATCH = 32;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    const vecs = await embed(batch.map((c) => c.text));
    batch.forEach((c, j) => out.push({ ...c, embedding: vecs[j] }));
    console.log(`  ${Math.min(i + BATCH, chunks.length)}/${chunks.length}`);
  }

  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(out));
  console.log(`Wrote ${out.length} chunks → ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
