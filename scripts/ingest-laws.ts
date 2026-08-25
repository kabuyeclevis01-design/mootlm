// Ingest Ugandan Acts from the Laws.Africa Content API into the corpus.
// Free for non-commercial/education use (CC-BY-NC-SA) — register for a key at
// https://edit.laws.africa and set LAWSAFRICA_API_KEY in .env.local.
// Run: npx tsx scripts/ingest-laws.ts

import { promises as fs } from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { embed } from "../lib/rag/embeddings";
import type { LegalChunk } from "../lib/rag/store";

const API = "https://api.laws.africa/v3";

// Acts to ingest per law sector: Akoma Ntoso FRBR URIs on the ug place.
const ACTS: { frbrUri: string; name: string; sectors: string[] }[] = [
  { frbrUri: "/akn/ug/act/1998/16", name: "Land Act, Cap 227", sectors: ["land"] },
  { frbrUri: "/akn/ug/act/2012/1", name: "Companies Act, 2012", sectors: ["company"] },
  { frbrUri: "/akn/ug/act/1950/12", name: "Penal Code Act, Cap 120", sectors: ["criminal"] },
  { frbrUri: "/akn/ug/act/1997/11", name: "Income Tax Act, Cap 340", sectors: ["tax"] },
  { frbrUri: "/akn/ug/act/2010/7", name: "Contracts Act, 2010", sectors: ["contract"] },
];

const OUT = path.join(process.cwd(), "data", "corpus", "uganda-acts.json");

async function fetchAct(frbrUri: string): Promise<string | null> {
  const res = await fetch(`${API}${frbrUri}/eng.html`, {
    headers: { Authorization: `Token ${process.env.LAWSAFRICA_API_KEY}` },
  });
  if (!res.ok) {
    console.warn(`  ${frbrUri}: HTTP ${res.status} — check the FRBR URI on ulii.org/legislation`);
    return null;
  }
  return res.text();
}

async function main() {
  if (!process.env.LAWSAFRICA_API_KEY) {
    console.error(
      "LAWSAFRICA_API_KEY not set. Register (free for education) at https://edit.laws.africa, then add the key to .env.local"
    );
    process.exit(1);
  }

  const out: LegalChunk[] = [];
  for (const act of ACTS) {
    console.log(`Fetching ${act.name}…`);
    const html = await fetchAct(act.frbrUri);
    if (!html) continue;
    const $ = cheerio.load(html);

    // Akoma Ntoso HTML: sections carry .akn-section with heading inside.
    const sections: { heading: string; text: string }[] = [];
    $("section.akn-section, .akn-section").each((_, el) => {
      const heading = $(el).find("h3, .akn-heading, .akn-num").first().text().trim();
      const text = $(el).text().replace(/\s+/g, " ").trim();
      if (text.length > 80) sections.push({ heading: heading || "Section", text });
    });
    console.log(`  ${sections.length} sections`);

    const texts = sections.map((s) => s.text.slice(0, 2500));
    const BATCH = 32;
    for (let i = 0; i < texts.length; i += BATCH) {
      const vecs = await embed(texts.slice(i, i + BATCH));
      vecs.forEach((v, j) => {
        const s = sections[i + j];
        out.push({
          id: `act-${act.frbrUri}-${i + j}`,
          source: "statute",
          ref: `${s.heading}, ${act.name}`,
          title: s.heading,
          text: texts[i + j],
          sectors: act.sectors,
          url: `https://ulii.org${act.frbrUri}`,
          embedding: v,
        });
      });
    }
    await new Promise((r) => setTimeout(r, 2000)); // be polite to the API
  }

  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(out));
  console.log(`Wrote ${out.length} chunks → ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
